import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import sveltePlugin from "esbuild-svelte";
import { JSDOM } from "jsdom";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const bundle = await build({
  stdin: { contents: `import Terminal from "./Terminal.svelte"; import { mount, unmount } from "svelte"; window.__t = { Terminal, mount, unmount };`, resolveDir: here("."), loader: "ts" },
  bundle: true, format: "iife", platform: "browser", target: "es2022", conditions: ["browser"], write: false, logLevel: "silent",
  plugins: [
    { name: "fake-cloudterm", setup(b) {
      b.onResolve({ filter: /^cloudterm$/ }, () => ({ path: "cloudterm", namespace: "fake" }));
      b.onLoad({ filter: /.*/, namespace: "fake" }, () => ({ contents: "export const mount = (el, options) => window.__mountTerm(el, options);" }));
    } },
    sveltePlugin({ compilerOptions: { generate: "client", dev: false, css: "injected" } }),
  ],
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
const MACHINES = { ok: true, machines: [
  { name: "work", title: "Work Mac", connected: true, tools: ["shell"] },
  { name: "air", title: "air", connected: false, tools: [] },
  { name: "r36s", title: "r36s", connected: true, tools: ["screenshot"] },
] };

async function open() {
  const dom = new JSDOM("<!doctype html><body><main></main></body>", { url: "https://ax.test/", runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  const sockets = [];
  const fetched = [];
  const term = { cols: 100, rows: 30, written: [], write(data) { this.written.push(typeof data === "string" ? data : new TextDecoder().decode(data)); }, destroy() {} };
  w.WebSocket = class {
    constructor(url) { this.url = new URL(url); this.readyState = 0; this.sent = []; sockets.push(this); }
    send(data) { this.sent.push(data); }
    // Real sockets report their close later, after a new one may exist.
    close() { this.readyState = 2; setTimeout(() => { this.readyState = 3; this.onclose?.(); }, 3); }
    ready() { this.readyState = 1; this.onmessage({ data: JSON.stringify({ type: "ready" }) }); }
    bytes(text) { this.onmessage({ data: new w.Uint8Array([...new TextEncoder().encode(text)]).buffer }); }
  };
  w.fetch = async (url, init) => { fetched.push(`${init?.method ?? "GET"} ${url}`); return { ok: true, json: async () => MACHINES }; };
  w.__mountTerm = async (_el, options) => { term.options = options; return term; };
  w.eval(bundle.outputFiles[0].text);
  const component = w.__t.mount(w.__t.Terminal, { target: w.document.querySelector("main"), props: {} });
  await settle();
  const pick = async (selector, value) => {
    const element = w.document.querySelector(selector);
    element.value = value;
    if (element.tagName === "INPUT") element.dispatchEvent(new w.Event("input", { bubbles: true }));
    element.dispatchEvent(new w.Event("change", { bubbles: true }));
    await settle();
  };
  const pill = () => w.document.querySelector(".term-pill").textContent;
  return { w, sockets, fetched, term, pick, pill, close: async () => { await w.__t.unmount(component); await settle(); } };
}

test("the terminal still opens on the Sandbox and saves it on close", async () => {
  const app = await open();
  assert.equal(app.sockets.length, 1);
  assert.equal(app.sockets[0].url.pathname + app.sockets[0].url.search, "/api/workspace/terminal?cols=100&rows=30");
  assert.equal(app.w.document.querySelector("select").value, "");
  assert.equal(app.w.document.querySelector(".term-session"), null);
  app.sockets[0].ready();
  app.sockets[0].bytes("$ ");
  await settle();
  assert.equal(app.pill(), "live");
  assert.equal(app.sockets[0].sent.length, 0, "the Sandbox gets no extra frames");
  await app.close();
  assert.ok(app.fetched.includes("POST /api/workspace/snapshot"));
});

test("only connected machines with a shell are offered", async () => {
  const app = await open();
  assert.deepEqual([...app.w.document.querySelectorAll("select option")].map((option) => option.textContent), ["Sandbox", "Work Mac"]);
  await app.close();
});

test("choosing a machine opens its session, and the old socket's late close does not break it", async () => {
  const app = await open();
  app.sockets[0].ready();
  app.sockets[0].bytes("sandbox $ ");
  await app.pick("select", "work");
  assert.equal(app.sockets.length, 2);
  const machine = app.sockets[1];
  assert.equal(machine.url.pathname, "/api/machinectl/terminal");
  assert.deepEqual(Object.fromEntries(machine.url.searchParams), { machine: "work", cols: "100", rows: "30", session: "main" });
  machine.ready();
  machine.bytes("work % ");
  app.sockets[0].bytes("late sandbox bytes");
  await settle();
  assert.equal(app.pill(), "live");
  assert.deepEqual(app.term.written, ["sandbox $ ", "\x1bc", "work % "]);
  app.term.options.onData(new app.w.Uint8Array([108, 115]));
  assert.deepEqual([...machine.sent.at(-1)], [108, 115]);
  await app.close();
});

test("a resize on a machine keeps the connection, and a new session name reconnects", async () => {
  const app = await open();
  await app.pick("select", "work");
  const machine = app.sockets[1];
  Object.assign(app.term, { cols: 110, rows: 31 });
  app.term.options.onResize(110, 31);
  machine.ready();
  assert.deepEqual(JSON.parse(machine.sent.at(-1)), { type: "resize", cols: 110, rows: 31 }, "a size change while connecting is sent once ready");
  Object.assign(app.term, { cols: 120, rows: 40 });
  app.term.options.onResize(120, 40);
  assert.deepEqual(JSON.parse(machine.sent.at(-1)), { type: "resize", cols: 120, rows: 40 });
  assert.equal(app.sockets.length, 2);
  await app.pick(".term-session", "pi");
  assert.equal(app.sockets.length, 3);
  assert.equal(app.sockets[2].url.searchParams.get("session"), "pi");
  await app.pick(".term-session", "a;b");
  assert.equal(app.sockets.length, 3);
  assert.match(app.w.document.querySelector(".term-detail").textContent, /session name/);
  await app.close();
});

test("a machine error stays on screen after the socket closes", async () => {
  const app = await open();
  await app.pick("select", "work");
  const machine = app.sockets[1];
  machine.readyState = 1;
  machine.onmessage({ data: JSON.stringify({ type: "error", message: "The machine disconnected." }) });
  machine.close();
  await settle();
  assert.equal(app.pill(), "error");
  assert.equal(app.w.document.querySelector(".term-detail").textContent, "The machine disconnected.");
  await app.close();
});
