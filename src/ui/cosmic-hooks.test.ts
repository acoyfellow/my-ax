import test from "node:test";
import assert from "node:assert/strict";
import { createCosmicHooks, type CosmicChatView } from "./cosmic-hooks";

type Tool = { id: string; name: string; state: "pending" | "done" | "error" };
const reply = (content: string, ...tools: Tool[]) => ({ role: "assistant", content, parts: tools.map((tool) => ({ kind: "tool", tool })) });

function setup() {
  let clock = 1_000;
  const hooks = createCosmicHooks({ now: () => clock, locate: ({ id }) => ({ x: id.length, y: 0, w: 10, h: 10, r: 0 }) });
  const read = hooks.reader();
  const base: CosmicChatView = { session: "a", visible: true, settled: true, busy: false, streaming: false, failed: false, messages: [reply("old")], question: null };
  const view = (change: Partial<CosmicChatView> = {}) => hooks.view({ ...base, ...change });
  const names = () => read().map((hook) => hook.name);
  return { hooks, read, view, names, wait: (ms: number) => { clock += ms; } };
}

test("a chat turn arrives as hooks, once each", () => {
  const { hooks, read, view, names, wait } = setup();
  view();
  assert.deepEqual(names(), ["open"]);
  wait(1_000);
  view();
  hooks.note("send", { size: 12 });
  view({ busy: true });
  assert.deepEqual(names(), ["send"]);
  view({ busy: true, streaming: true, messages: [reply("H")] });
  view({ busy: true, streaming: true, messages: [reply("Hello", { id: "t1", name: "exec", state: "pending" })] });
  assert.deepEqual(names(), ["reply-start", "tool-start"]);
  wait(400);
  view({ busy: true, streaming: true, messages: [reply("Hello", { id: "t1", name: "exec", state: "error" })] });
  assert.deepEqual(read(), [{ name: "tool-end", id: "t1", tool: "exec", ok: false, ms: 400, rect: { x: 2, y: 0, w: 10, h: 10, r: 0 } }]);
  view({ busy: true, messages: [reply("Hello")] });
  assert.deepEqual(names(), [], "a pause between steps is not the end of the reply");
  view({ messages: [reply("Hello there")] });
  const [end] = read();
  assert.deepEqual([end.name, end.ok, end.size, end.ms], ["reply-end", true, 11, 400]);
  view();
  assert.deepEqual(names(), []);
});

test("history, reconnects and a reply already running are not news", () => {
  const { view, names, wait } = setup();
  const old: Tool[] = [{ id: "t1", name: "exec", state: "done" }];
  view({ visible: false, settled: false, messages: [] });
  view({ settled: false, busy: true, streaming: true, messages: [reply("half", ...old)], question: "q1" });
  assert.deepEqual(names(), ["open"]);
  view({ busy: true, streaming: true, messages: [reply("half", ...old)], question: "q1" });
  assert.deepEqual(names(), [], "a reply that was already coming in did not just start");
  wait(1_000);
  view({ busy: true, settled: false, streaming: true, messages: [reply("half", ...old)] });
  view({ busy: true, messages: [reply("half", ...old)] });
  view({ busy: true, streaming: true, messages: [reply("half", ...old, { id: "t2", name: "exec", state: "done" }, { id: "t3", name: "exec", state: "done" })] });
  assert.deepEqual(names(), [], "work missed while offline is not replayed");
  wait(1_000);
  view({ messages: [reply("half and the rest", ...old)] });
  assert.deepEqual(names(), ["reply-end"]);
});

test("switching chats starts over and drops the old chat's hooks", () => {
  const { hooks, view, read, names, wait } = setup();
  view({ busy: true, streaming: true });
  hooks.note("send");
  view({ session: "b", messages: [reply("1"), reply("2")] });
  const [open, ...rest] = read();
  assert.deepEqual([open.name, open.size, rest.length], ["open", 2, 0]);
  wait(1_000);
  view({ session: "b" });
  assert.deepEqual(names(), []);
});

test("every reader gets each hook, and old news is dropped except the opening", () => {
  const { hooks, view, names, wait } = setup();
  view();
  hooks.note("send");
  const late = hooks.reader();
  assert.deepEqual(names(), ["open", "send"]);
  wait(2_000);
  assert.deepEqual(late().map((hook) => hook.name), ["open"]);
  hooks.note("stop");
  wait(2_000);
  assert.deepEqual(late(), []);
});

test("a question is asked once, a stopped reply is not ok, and only a real absence is a return", () => {
  const { hooks, view, read, names, wait } = setup();
  view();
  wait(1_000);
  view();
  names();
  view({ question: "q" });
  view();
  view({ question: "q" });
  assert.deepEqual(names(), ["question"]);
  view({ busy: true, streaming: true });
  hooks.note("stop");
  view();
  assert.deepEqual(read().map((hook) => [hook.name, hook.ok]), [["reply-start", undefined], ["stop", undefined], ["reply-end", false]]);
  hooks.shown(false);
  wait(500);
  hooks.shown(true);
  assert.deepEqual(names(), []);
  hooks.shown(false);
  wait(60_000);
  hooks.shown(true);
  const [back] = read();
  assert.deepEqual([back.name, back.ms], ["return", 60_000]);
});

test("reply speed follows the text and falls to zero when it stops", () => {
  const { hooks, view, wait } = setup();
  view();
  for (let i = 0; i <= 10; i++) { view({ busy: true, streaming: true, messages: [reply("x".repeat(i * 20))] }); wait(100); }
  assert.ok(Math.abs(hooks.replySpeed() - 182) < 20, String(hooks.replySpeed()));
  wait(2_000);
  assert.equal(hooks.replySpeed(), 0);
});
