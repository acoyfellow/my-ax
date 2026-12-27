import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { renderScoutPreviewScript } from "./scout-preview";

const CHAT_A = "b0b4882e-aa3c-4a32-ad56-626c7e6bdb67";
const CHAT_B = "af515bf3-2cca-40c6-bbef-2890056ce6f1";

function page(url = "https://app.example.dev/", head = "") {
  const dom = new JSDOM(`<!doctype html><html><head>${head}</head><body></body></html>`, { url, runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  const reports = [];
  const answers = new Map();
  let reportOk = true;
  w.fetch = async (input, init) => {
    const path = String(input);
    if (path.includes("/api/scout/report")) {
      if (reportOk) reports.push(JSON.parse(init.body));
      return { ok: reportOk, status: reportOk ? 200 : 500 };
    }
    const status = answers.get(path) ?? 200;
    if (status === 0) throw new Error("Failed to fetch");
    return { ok: status < 400, status };
  };
  let now = 0;
  let queue = [];
  let id = 0;
  w.setTimeout = (run, ms = 0) => { queue.push({ id: ++id, at: now + ms, run }); return id; };
  w.setInterval = (run, ms) => { const mine = ++id; const again = () => { queue.push({ id: mine, at: now + ms, run: () => { again(); run(); } }); }; again(); return mine; };
  w.clearTimeout = w.clearInterval = (gone) => { queue = queue.filter((item) => item.id !== gone); };
  w.requestAnimationFrame = () => 0;
  w.eval(renderScoutPreviewScript("app.example.dev", "build-1"));
  const advance = async (ms) => {
    for (const end = now + ms; ;) {
      const next = queue.filter((item) => item.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) { now = end; break; }
      queue.splice(queue.indexOf(next), 1);
      now = next.at;
      next.run();
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const fail = async (path, status, times = 1, method = "GET") => {
    answers.set(path, status);
    for (let i = 0; i < times; i++) await w.fetch(path, { method }).catch(() => {});
  };
  const findings = () => reports.flatMap((report) => report.findings);
  return { w, advance, fail, findings, reports, setReportOk: (ok) => { reportOk = ok; } };
}

test("one failing request is one finding whose repeats arrive as counts, not as a growing list", async () => {
  const p = page();
  for (let i = 0; i < 8; i++) { await p.fail("/api/save", 409, 1, "POST"); await p.advance(20_000); }
  await p.advance(600_000);
  const details = new Set(p.findings().map((f) => f.detail));
  assert.deepEqual([...details], ["POST /api/save -> 409"]);
  assert.equal(p.findings().reduce((sum, f) => sum + f.count, 0), 8);
  assert.ok(p.reports.length <= 4, `sent ${p.reports.length} reports for 8 repeats`);
});

test("the same endpoint in two chats is one problem and a different status is another", async () => {
  const p = page();
  await p.fail(`/api/sessions/${CHAT_A}/canvas`, 500);
  await p.fail(`/api/sessions/${CHAT_B}/canvas`, 500);
  await p.fail(`/api/sessions/${CHAT_B}/canvas`, 404);
  await p.fail("/api/sessions?limit=50", 0);
  await p.advance(7_000);
  assert.deepEqual(p.findings().map((f) => [f.detail, f.count]), [
    ["GET /api/sessions/:id/canvas -> 500", 2],
    ["GET /api/sessions/:id/canvas -> 404", 1],
    ["GET /api/sessions -> ERR", 1],
  ]);
});

test("every distinct failure is reported even when there are many", async () => {
  const p = page();
  for (let i = 0; i < 25; i++) await p.fail(`/api/thing-${String.fromCharCode(97 + i)}`, 500);
  await p.advance(180_000);
  assert.equal(new Set(p.findings().map((f) => f.detail)).size, 25);
});

test("a report the server could not take is sent again with nothing lost", async () => {
  const p = page();
  p.setReportOk(false);
  await p.fail("/api/sessions?limit=50", 500, 3);
  await p.advance(60_000);
  assert.equal(p.findings().length, 0);
  p.setReportOk(true);
  await p.advance(40_000);
  assert.deepEqual(p.findings().map((f) => [f.detail, f.count]), [["GET /api/sessions -> 500", 3]]);
});

test("a personal app's relative request keeps the app in its address", async () => {
  const p = page("https://app.example.dev/p/outworld/live/", '<base href="/p/outworld/live/">');
  await p.fail("./api/save", 409, 1, "POST");
  await p.advance(7_000);
  assert.equal(p.findings()[0].detail, "POST /p/outworld/live/api/save -> 409");
});

test("a stray ResizeObserver notice stays quiet, a steady layout loop is reported once", async () => {
  const p = page();
  const notice = () => p.w.dispatchEvent(new p.w.ErrorEvent("error", { message: "ResizeObserver loop completed with undelivered notifications." }));
  for (let i = 0; i < 4; i++) notice();
  await p.advance(30_000);
  assert.equal(p.findings().length, 0);
  for (let i = 0; i < 40; i++) notice();
  await p.advance(30_000);
  assert.equal(new Set(p.findings().map((f) => f.detail)).size, 1);
  assert.match(p.findings()[0].detail, /layout loop/i);
});

test("distinct page errors are separate findings", async () => {
  const p = page();
  for (const message of ["TypeError: a is undefined", "TypeError: b is undefined", "TypeError: a is undefined"]) p.w.dispatchEvent(new p.w.ErrorEvent("error", { message }));
  await p.advance(10_000);
  assert.deepEqual(p.findings().map((f) => [f.detail, f.count]), [["window: TypeError: a is undefined", 2], ["window: TypeError: b is undefined", 1]]);
});
