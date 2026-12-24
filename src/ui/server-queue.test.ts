import assert from "node:assert/strict";
import { test } from "node:test";
import { MessageQueue } from "../pi-engine/message-queue";
import { queuedLabel, ServerQueue, shouldRecallLastMessage, shouldRecallQueue, type OutgoingQueuedMessage } from "./server-queue";

const CHAT = "chat-0001";
const message = (id: string, text = id): OutgoingQueuedMessage => ({ id: `queued-${id}`, display: text, text, attachments: [] });
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
    clear: () => values.clear(),
  };
}

/** The real server queue behind a fake network. */
function server() {
  const values = new Map<string, unknown>();
  const queue = new MessageQueue({ get: <T>(key: string) => values.get(key) as T | undefined, put: (key, value) => void values.set(key, structuredClone(value)) });
  const net = { online: true, status: 0, loseReplies: false, calls: [] as string[] };
  const fetch = async (_path: string, init: RequestInit) => {
    net.calls.push(String(init.method));
    if (!net.online) throw new TypeError("offline");
    if (net.status) return new Response(JSON.stringify({ ok: false, error: { message: "refused" } }), { status: net.status });
    const body = JSON.parse(String(init.body));
    const removed = init.method === "DELETE" ? queue.remove(body.ids) : (queue.add(body), {});
    if (net.loseReplies) throw new TypeError("reply lost");
    return new Response(JSON.stringify({ ok: true, result: { ...removed, queue: queue.view() } }));
  };
  return { queue, net, fetch };
}

function client(fetch: ReturnType<typeof server>["fetch"], storage = memoryStorage()) {
  const timers: Array<() => void> = [];
  const refused: string[] = [];
  const queue = new ServerQueue({ fetch, storage, changed: () => undefined, refused: (_chat, item, reason) => void refused.push(`${item.display}: ${reason}`), later: (task) => void timers.push(task) });
  return { queue, storage, timers, refused, shown: (chat = CHAT) => queue.messages(chat).map((item) => item.display) };
}

test("a queued message shows at once and is on the server without the chat staying open", async () => {
  const { queue, fetch } = server();
  const tab = client(fetch);
  const adding = tab.queue.add(CHAT, message("one"));
  assert.deepEqual(tab.shown(), ["one"]);
  assert.deepEqual(tab.shown("chat-0002"), []);
  await adding;
  assert.deepEqual(queue.view().items.map((item) => item.display), ["one"]);
  assert.deepEqual(tab.shown(), ["one"]);
  assert.equal(tab.storage.length, 0);
});

test("a message queued offline survives closing the tab", async () => {
  const { queue, net, fetch } = server();
  net.online = false;
  const tab = client(fetch);
  await tab.queue.add(CHAT, message("one"));
  assert.equal(queue.size, 0);
  net.online = true;
  const nextTab = client(fetch, tab.storage);
  nextTab.queue.resume();
  assert.deepEqual(nextTab.shown(), ["one"]);
  await settle();
  assert.equal(queue.size, 1);
  assert.equal(tab.storage.length, 0);
});

test("a lost reply is retried without queueing the message twice", async () => {
  const { queue, net, fetch } = server();
  net.loseReplies = true;
  const tab = client(fetch);
  await tab.queue.add(CHAT, message("one"));
  net.loseReplies = false;
  assert.equal(tab.timers.length, 1);
  tab.timers[0]!();
  await settle();
  assert.equal(queue.size, 1);
  assert.deepEqual(tab.shown(), ["one"]);
});

test("a retry after the agent took the message does not bring it back", async () => {
  const { queue, net, fetch } = server();
  net.loseReplies = true;
  const tab = client(fetch);
  await tab.queue.add(CHAT, message("one"));
  queue.claim();
  queue.sent();
  net.loseReplies = false;
  tab.queue.resume();
  await settle();
  assert.equal(queue.size, 0);
  assert.deepEqual(tab.shown(), []);
});

test("an older server copy never replaces a newer one", () => {
  const tab = client(server().fetch);
  tab.queue.apply(CHAT, { rev: 5, items: [], error: null });
  tab.queue.apply(CHAT, { rev: 4, items: [{ id: "queued-old", display: "old", attachments: [] }], error: null });
  assert.deepEqual(tab.shown(), []);
});

test("taking a message back removes it, even while it is still being saved", async () => {
  const { queue, fetch } = server();
  const tab = client(fetch);
  const adding = tab.queue.add(CHAT, message("one"));
  const result = await tab.queue.takeBack(CHAT, ["queued-one"]);
  await adding;
  assert.deepEqual(result, { sent: [], failed: false });
  assert.equal(queue.size, 0);
  assert.deepEqual(tab.shown(), []);
});

test("taking back reports a message the agent already has", async () => {
  const { queue, fetch } = server();
  const tab = client(fetch);
  await tab.queue.add(CHAT, message("one"));
  queue.claim();
  assert.deepEqual(await tab.queue.takeBack(CHAT, ["queued-one"]), { sent: ["queued-one"], failed: false });
});

test("a message stays queued when taking it back cannot reach the server", async () => {
  const { net, fetch } = server();
  const tab = client(fetch);
  await tab.queue.add(CHAT, message("one"));
  net.online = false;
  assert.deepEqual(await tab.queue.takeBack(CHAT, ["queued-one"]), { sent: [], failed: true });
  assert.deepEqual(tab.shown(), ["one"]);
});

test("a refused message is handed back once, a server fault is retried", async () => {
  const { net, fetch } = server();
  const tab = client(fetch);
  net.status = 422;
  await tab.queue.add(CHAT, message("one"));
  assert.deepEqual(tab.refused, ["one: refused"]);
  assert.deepEqual(tab.shown(), []);
  net.status = 503;
  await tab.queue.add(CHAT, message("two"));
  assert.deepEqual(tab.shown(), ["two"]);
  assert.equal(tab.timers.length, 1);
});

test("expanded text is what the agent gets, typed text is what you see", async () => {
  const { queue, fetch } = server();
  const tab = client(fetch);
  await tab.queue.add(CHAT, message("one", "/plan"), async () => "full plan instructions");
  assert.deepEqual(tab.shown(), ["/plan"]);
  assert.equal(queue.claim()!.text, "full plan instructions");
  await tab.queue.add(CHAT, message("two", "/voice"), async () => null);
  assert.deepEqual(tab.shown().includes("/voice"), false);
});

test("images are counted in the label", () => {
  assert.equal(queuedLabel({ id: "a", display: "look", attachments: [{ key: "1" }] }), "look\n[1 image]");
  assert.equal(queuedLabel({ id: "a", display: "", attachments: [{ key: "1" }, { key: "2" }] }), "[2 images]");
});

test("up arrow recalls only when the composer is empty and something is queued", () => {
  const base = { key: "ArrowUp", composerText: "", queued: 1, modifier: false };
  assert.equal(shouldRecallQueue(base), true);
  assert.equal(shouldRecallQueue({ ...base, composerText: "typing" }), false);
  assert.equal(shouldRecallQueue({ ...base, queued: 0 }), false);
  assert.equal(shouldRecallQueue({ ...base, modifier: true }), false);
  assert.equal(shouldRecallQueue({ ...base, key: "ArrowDown" }), false);
  assert.equal(shouldRecallLastMessage(base), false);
  assert.equal(shouldRecallLastMessage({ ...base, queued: 0 }), true);
  assert.equal(shouldRecallLastMessage({ ...base, queued: 0, composerText: "typing" }), false);
  assert.equal(shouldRecallLastMessage({ ...base, queued: 0, modifier: true }), false);
});
