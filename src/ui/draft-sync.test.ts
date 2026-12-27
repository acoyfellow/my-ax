import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { draftSync } from "./draft-sync";

type Stored = { text: string; at: number };

function server(t: TestContext, initial: Record<string, Stored> = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const saved = new Map(Object.entries(initial));
  const statuses: number[] = [];
  const puts: Stored[] = [];
  const state = { saved, statuses, puts, gets: 0 };
  t.mock.method(globalThis, "fetch", async (url: string, init: { method?: string; body?: string } = {}) => {
    const id = decodeURIComponent(url.split("/")[3]);
    const status = statuses.shift() ?? 200;
    if (init.method === "PUT") puts.push(JSON.parse(init.body ?? "{}"));
    else state.gets += 1;
    if (status === 0) throw new TypeError("Failed to fetch");
    if (status !== 200) return new Response("", { status });
    if (init.method === "PUT") {
      const draft = JSON.parse(init.body ?? "{}") as Stored;
      if ((saved.get(id)?.at ?? 0) < draft.at) saved.set(id, draft);
      return Response.json({ ok: true });
    }
    return Response.json({ ok: true, result: saved.get(id) ?? { text: "", at: 0 } });
  });
  return state;
}

async function settle() { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise((resolve) => setImmediate(resolve)); }
async function pass(t: TestContext, ms: number) { for (let left = ms; left > 0; left -= 500) { t.mock.timers.tick(Math.min(500, left)); await settle(); } }

test("a draft the server refused with a 500 is sent again until it is saved", async (t) => {
  const s = server(t);
  const drafts = draftSync();
  drafts.open("a", "", 0, () => {});
  await settle();
  s.statuses.push(500, 0, 500);
  drafts.update("a", "keep me");
  await pass(t, 30_000);
  assert.equal(s.saved.get("a")?.text, "keep me");
  assert.equal(s.puts.length, 4);
});

test("a retry never puts older text over newer text, and still lands after switching chats", async (t) => {
  const s = server(t);
  const drafts = draftSync();
  drafts.open("a", "", 0, () => {});
  await settle();
  s.statuses.push(500);
  drafts.update("a", "old");
  await pass(t, 500);
  drafts.update("a", "old and new");
  drafts.open("b", "", 0, () => {});
  await pass(t, 30_000);
  assert.equal(s.saved.get("a")?.text, "old and new");
  assert.ok(!s.saved.has("b"));
  assert.equal(s.puts.filter((put) => put.text === "old").length, 1);
});

test("a rejected draft is not retried and a dead server is not hammered", async (t) => {
  const s = server(t);
  const drafts = draftSync();
  drafts.open("a", "", 0, () => {});
  await settle();
  s.statuses.push(400);
  drafts.update("a", "too big");
  await pass(t, 60_000);
  assert.equal(s.puts.length, 1);
  s.statuses.push(...Array(500).fill(500));
  drafts.update("a", "hello");
  await pass(t, 10 * 60_000);
  assert.ok(s.puts.length <= 25, `sent ${s.puts.length} times`);
});

test("opening a chat reads its saved draft again after a 500", async (t) => {
  const s = server(t, { a: { text: "from my phone", at: 5 } });
  s.statuses.push(500);
  let restored = "";
  draftSync().open("a", "", 0, (text) => { restored = text; });
  await pass(t, 10_000);
  assert.equal(restored, "from my phone");
});

test("opening a chat sends up a local draft the server never got", async (t) => {
  const s = server(t, { a: { text: "stale", at: 5 } });
  draftSync().open("a", "newer local text", 900_000, () => assert.fail("must not restore older text"));
  await pass(t, 2_000);
  assert.deepEqual(s.saved.get("a"), { text: "newer local text", at: 900_000 });
});

test("a chat's local draft does not expire, only the unsaved new-chat draft does", () => {
  const chat = readFileSync(new URL("./Chat.svelte", import.meta.url), "utf8");
  assert.match(chat, /if \(!id && \(!draft\.at \|\| Date\.now\(\) - draft\.at > DRAFT_MAX_AGE_MS\)\) \{/);
});
