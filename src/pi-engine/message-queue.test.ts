import assert from "node:assert/strict";
import test from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createRegistry, defineExtension, defineTool, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import type { Attachment } from "../types";
import { MessageQueue, MESSAGE_QUEUE_MAX_BYTES, readQueuedMessage, type QueuedTurn } from "./message-queue";
import { queuePauseExtension } from "./message-queue-pause";
import { PiChatAgent } from "./pi-chat-agent";

function memoryStore() {
  const values = new Map<string, string>();
  return {
    get: <T>(key: string) => (values.has(key) ? (JSON.parse(values.get(key)!) as T) : undefined),
    put: (key: string, value: unknown) => void values.set(key, JSON.stringify(value)),
  };
}

const message = (id: string, text = id, more: object = {}) => ({ id: `queued-${id}`, text, ...more });
const image = (key: string, visionBytes = 1) => ({ id: key, kind: "image", mime: "image/png", key, bytes: 1, visionBytes }) as unknown as Attachment;

test("waiting messages become one turn, in order, with the newest settings", () => {
  const queue = new MessageQueue(memoryStore());
  queue.add(message("a", "first", { model: "old", attachments: [image("one")] }));
  queue.add(message("b", "second", { model: "new", reasoning: "high", layers: ["x"], attachments: [image("two")] }));
  const turn = queue.claim()!;
  assert.equal(turn.text, "first\n\nsecond");
  assert.deepEqual(turn.attachments.map((item) => item.key), ["one", "two"]);
  assert.deepEqual([turn.model, turn.reasoning, turn.layers], ["new", "high", ["x"]]);
  queue.sent();
  assert.equal(queue.size, 0);
  assert.equal(queue.claim(), null);
});

test("a retried add never queues or sends a message twice", () => {
  const queue = new MessageQueue(memoryStore());
  queue.add(message("a"));
  queue.add(message("a"));
  assert.equal(queue.size, 1);
  queue.claim();
  queue.sent();
  queue.add(message("a"));
  assert.equal(queue.size, 0);
});

test("a crash while sending reuses the same turn id and leaves later messages waiting", () => {
  const store = memoryStore();
  const before = new MessageQueue(store);
  before.add(message("a"));
  const first = before.claim()!;
  const after = new MessageQueue(store);
  after.add(message("b"));
  const second = after.claim()!;
  assert.equal(second.operationId, first.operationId);
  assert.equal(second.text, first.text);
  after.sent();
  assert.deepEqual(after.view().items.map((item) => item.id), ["queued-b"]);
});

test("taking back works until the message is being sent, and beats a late add", () => {
  const queue = new MessageQueue(memoryStore());
  queue.add(message("a"));
  assert.deepEqual(queue.remove(["queued-a", "queued-late"]), { sent: [] });
  queue.add(message("late"));
  assert.equal(queue.size, 0);
  queue.add(message("b"));
  queue.claim();
  assert.deepEqual(queue.remove(["queued-b"]), { sent: ["queued-b"] });
  queue.sent();
  assert.deepEqual(queue.remove(["queued-b"]), { sent: ["queued-b"] });
});

test("each change raises the revision so old copies can be ignored", () => {
  const queue = new MessageQueue(memoryStore());
  const revisions = [queue.view().rev];
  queue.add(message("a"));
  revisions.push(queue.view().rev);
  queue.remove(["queued-a"]);
  revisions.push(queue.view().rev);
  assert.deepEqual([...revisions].sort((x, y) => x - y), revisions);
  assert.equal(new Set(revisions).size, 3);
});

test("a turn stays inside the image limits and the rest waits", () => {
  const queue = new MessageQueue(memoryStore());
  queue.add(message("a", "a", { attachments: Array.from({ length: 20 }, (_, n) => image(`a${n}`)) }));
  queue.add(message("b", "b", { attachments: Array.from({ length: 20 }, (_, n) => image(`b${n}`)) }));
  assert.equal(queue.claim()!.text, "a");
  queue.sent();
  assert.equal(queue.claim()!.text, "b");
});

test("an oversized queue is refused and keeps what it had", () => {
  const queue = new MessageQueue(memoryStore());
  queue.add(message("a"));
  assert.throws(() => queue.add(message("b", "x".repeat(MESSAGE_QUEUE_MAX_BYTES))), /queue is full/);
  assert.equal(queue.size, 1);
});

test("request bodies are checked before they are queued", () => {
  assert.equal(readQueuedMessage(null), null);
  assert.equal(readQueuedMessage({ id: "short", text: "hi" }), null);
  assert.equal(readQueuedMessage({ id: "queued-1", text: "  " }), null);
  assert.equal(readQueuedMessage({ id: "queued-1", text: "hi", attachments: [{}] }), null);
  assert.deepEqual(readQueuedMessage({ id: "queued-1", text: "hi", model: 4, extra: 1 }), { id: "queued-1", text: "hi" });
  assert.ok(readQueuedMessage({ id: "queued-1", text: "", attachments: [image("one")] }));
});

type FakeAgent = Record<string, any>;

/** A PiChatAgent over a real pi harness and its real event stream, with no browser connected. */
async function agentWithoutClients(replies: Array<string | { tool: string }>, store = memoryStore()) {
  const faux = fauxProvider({ tokensPerSecond: 60, tokenSize: { min: 3, max: 3 } });
  const read: string[] = [];
  faux.setResponses(replies.map((reply, index) => (context: unknown) => {
    read.push(JSON.stringify((context as { messages: unknown[] }).messages));
    return typeof reply === "string" ? fauxAssistantMessage([fauxText(reply)]) : fauxAssistantMessage([fauxToolCall("slow", {}, { id: `call-${index}` })], { stopReason: "toolUse" });
  }));
  const models = createModels();
  models.setProvider(faux.provider);
  const agent = Object.create(PiChatAgent.prototype) as FakeAgent;
  const running: Array<() => void> = [];
  const registry = createRegistry();
  registry.install(queuePauseExtension({ betweenSteps: () => agent.joinQueuedMessages(), beforeNextTurn: () => agent.joinQueuedMessages({ onlyIfPassedOver: true }) }));
  registry.install(defineExtension({
    name: "test.tools",
    tools: [defineTool({
      name: "slow", description: "runs until told to finish", parameters: obj({}),
      execute: () => new Promise((resolve) => running.push(() => resolve({ output: [{ type: "text" as const, text: "slow answer" }] }))),
    })],
  }));
  const harness = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
  const model = faux.getModel();
  const root = await harness.root(ctx, { agent: { model: { provider: model.provider, modelId: model.id } } });
  const waiting: Promise<unknown>[] = [];
  const frames: Array<{ type: string; [key: string]: unknown }> = [];
  const submitted: QueuedTurn[] = [];
  const define = (values: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(values)) Object.defineProperty(agent, key, { value, writable: true, configurable: true });
  };
  const none = async () => undefined;
  define({
    ctx: { waitUntil: (work: Promise<unknown>) => void waiting.push(work), storage: { kv: store } },
    env: {},
    state: { ownerEmail: "owner@example.com", chatId: "chat-0001" },
    harness: {
      session: () => ({ watch: () => root.watch(ctx), busy: async () => false }),
      abort: () => root.abort(ctx),
      conversation: async () => ({ id: root.id, commit: none }),
    },
    eventStream: null, watchedView: null, eventStreamInFlight: null, cachedSlimView: null, activeLayerTurn: null,
    stopping: 0, lastStoppedEntryAt: 0, lastBaroLoopId: "",
    messageQueue: new MessageQueue(store),
    getConnections: () => [],
    broadcast: (frame: string) => void frames.push(JSON.parse(frame)),
    keepAliveWhile: <T>(work: () => Promise<T>) => work(),
    recordEntryTimes: () => ({}),
    armTurnWatchdog: none, disarmTurnWatchdog: none, indexConversation: none, publishCurrentRunStatus: none, publishRunStatus: none,
    offerReply: none, checkpointSporeTurn: none, generateReplyPrompt: none, maybeSpeculateReply: none, saveWorkspaceAt: none,
    submitWithLayers: async (turn: QueuedTurn, _voice: boolean, joining: boolean) => {
      submitted.push(turn);
      return root.submit({ type: "input", content: turn.text, requestId: turn.operationId, whenBusy: joining ? "steer" : "followUp" }, ctx);
    },
  });
  define({ messageQueueRelease: agent.createMessageQueueRelease() });
  const until = async (done: () => unknown) => {
    const limit = Date.now() + 8_000;
    while (!done()) {
      if (Date.now() > limit) throw new Error("timed out");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  const idle = () => !agent.watchedView?.docs["pi.live"]?.run;
  const say = (text: string, requestId: string) => root.submit({ type: "input", content: text, requestId, whenBusy: "followUp" }, ctx);
  return { agent, root, frames, submitted, until, idle, define, read, running, say, close: () => harness.close(ctx) };
}

test("queued messages run when the turn ends with no browser connected", { timeout: 15_000 }, async () => {
  const run = await agentWithoutClients(["A first answer that takes a moment to stream out.", "Second answer."]);
  try {
    await run.agent.onStart();
    await run.agent.ensureEventStream();
    await run.root.submit({ type: "input", content: "start", requestId: "start-turn", whenBusy: "followUp" }, ctx);
    await run.until(() => !run.idle());
    await run.agent.queueMessage(message("one", "do this next"));
    await run.agent.queueMessage(message("two", "and then this"));
    assert.equal(run.submitted.length, 0, "nothing is sent while the turn is running");
    await run.until(() => run.submitted.length === 1);
    assert.equal(run.submitted[0]!.text, "do this next\n\nand then this");
    await run.until(() => run.idle() && JSON.stringify(run.agent.watchedView?.entries).includes("Second answer."));
    assert.equal(run.agent.messageQueue.size, 0);
    assert.equal(run.submitted.length, 1);
    assert.deepEqual((run.frames.filter((frame) => frame.type === "pi_queue").at(-1)!.queue as { items: unknown[] }).items, []);
  } finally {
    await run.close();
  }
});

test("Stop ends the turn first, then the queued message runs", { timeout: 15_000 }, async () => {
  const run = await agentWithoutClients(["A long answer. ".repeat(60), "After stop."]);
  try {
    await run.agent.ensureEventStream();
    await run.root.submit({ type: "input", content: "start", requestId: "start-turn", whenBusy: "followUp" }, ctx);
    await run.until(() => !run.idle());
    await run.until(() => run.agent.watchedView.docs["pi.live"].generation?.message);
    await run.agent.queueMessage(message("one", "do this instead"));
    await run.agent.abortAll();
    await run.until(() => run.submitted.length === 1);
    const order = run.frames.map((frame) => frame.type === "pi_queue" && !(frame.queue as { items: unknown[] }).items.length ? "released" : frame.type).filter((type) => type === "released" || type === "pi_aborted");
    assert.deepEqual(order, ["pi_aborted", "released"]);
    await run.until(() => run.idle() && JSON.stringify(run.agent.watchedView?.entries).includes("After stop."));
  } finally {
    await run.close();
  }
});

test("a message queued just after the turn ended is sent straight away", { timeout: 15_000 }, async () => {
  const run = await agentWithoutClients(["Only answer."]);
  try {
    await run.agent.queueMessage(message("one", "late one"));
    await run.until(() => run.submitted.length === 1);
  } finally {
    await run.close();
  }
});

test("a restarted chat sends what it was holding", { timeout: 15_000 }, async () => {
  const store = memoryStore();
  new MessageQueue(store).add(message("one", "held over a restart"));
  const run = await agentWithoutClients(["Answer."], store);
  try {
    await run.agent.onStart();
    await run.until(() => run.submitted.length === 1);
    assert.equal(run.submitted[0]!.text, "held over a restart");
  } finally {
    await run.close();
  }
});

test("a refused turn stays queued, says why, and is not retried until something changes", { timeout: 15_000 }, async () => {
  const run = await agentWithoutClients(["Answer."]);
  let attempts = 0;
  run.define({ submitWithLayers: async () => { attempts += 1; throw new Error("model unavailable"); } });
  try {
    await run.agent.queueMessage(message("one", "please"));
    await run.until(() => run.frames.some((frame) => frame.type === "pi_error"));
    run.agent.releaseMessageQueue();
    await run.agent.messageQueueRelease.run();
    assert.equal(attempts, 1);
    assert.equal(run.agent.messageQueue.size, 1);
    assert.equal(run.agent.messageQueue.view().error, "model unavailable");
    await run.agent.queueMessage(message("two", "again"));
    await run.until(() => attempts === 2);
  } finally {
    await run.close();
  }
});

test("a waiting message is read at the next pause in a long turn, not after it", { timeout: 15_000 }, async () => {
  const run = await agentWithoutClients([{ tool: "slow" }, { tool: "slow" }, "All done."]);
  try {
    await run.agent.ensureEventStream();
    await run.say("start", "start-turn");
    await run.until(() => run.running.length === 1);
    await run.agent.queueMessage(message("one", "look at this too"));
    assert.equal(run.submitted.length, 0, "it can still be taken back while the step runs");
    run.running[0]!();
    await run.until(() => run.running.length === 2);
    assert.ok(!run.idle(), "the same turn is still going");
    assert.match(run.read[1]!, /slow answer.*look at this too/);
    assert.equal(run.agent.messageQueue.size, 0);
    run.running[1]!();
    await run.until(() => run.idle() && run.read.length === 3);
    assert.equal(run.submitted.length, 1);
  } finally {
    await run.close();
  }
});

test("messages from other chats cannot keep the owner's message waiting", { timeout: 15_000 }, async () => {
  const run = await agentWithoutClients(["First answer, slow enough to queue behind.", "Second answer, also slow enough.", "Third answer.", "Fourth.", "Fifth."]);
  try {
    await run.agent.ensureEventStream();
    await run.say("start", "start-turn");
    await run.until(() => run.agent.watchedView.docs["pi.live"].generation?.message);
    await run.say("news from child one", "child-1");
    await run.say("news from child two", "child-2");
    await run.agent.queueMessage(message("one", "owner speaking"));
    await run.until(() => run.read.length === 2);
    assert.match(run.read[1]!, /owner speaking/, "the very next turn reads it");
    assert.doesNotMatch(run.read[1]!, /child two/);
    await run.until(() => run.idle() && run.read.length === 3);
    assert.equal(run.submitted.length, 1);
    assert.equal(run.agent.messageQueue.size, 0);
  } finally {
    await run.close();
  }
});

test("taking a message back during a step keeps it out of the turn", { timeout: 15_000 }, async () => {
  const run = await agentWithoutClients([{ tool: "slow" }, "Done."]);
  try {
    await run.agent.ensureEventStream();
    await run.say("start", "start-turn");
    await run.until(() => run.running.length === 1);
    await run.agent.queueMessage(message("one", "never mind this"));
    await run.agent.unqueueMessages(["queued-one"]);
    run.running[0]!();
    await run.until(() => run.idle() && run.read.length === 2);
    assert.equal(run.submitted.length, 0);
    assert.doesNotMatch(run.read[1]!, /never mind/);
  } finally {
    await run.close();
  }
});

test("a message that cannot join goes at the end of the turn, and the turn is not broken", { timeout: 15_000 }, async () => {
  const run = await agentWithoutClients([{ tool: "slow" }, "Done.", "Answer to the owner."]);
  const submit = run.agent.submitWithLayers;
  run.define({ submitWithLayers: async (turn: QueuedTurn, voice: boolean, joining: boolean) => { if (joining) throw new Error("not now"); return submit(turn, voice, joining); } });
  try {
    await run.agent.ensureEventStream();
    await run.say("start", "start-turn");
    await run.until(() => run.running.length === 1);
    await run.agent.queueMessage(message("one", "hello"));
    run.running[0]!();
    await run.until(() => run.idle() && run.read.length === 3);
    assert.equal(run.submitted.length, 1);
    assert.ok(!run.frames.some((frame) => frame.type === "pi_error"));
  } finally {
    await run.close();
  }
});

test("joining a turn keeps its opener and settings check, and steers instead of starting a turn", async () => {
  const calls: string[] = [];
  const sent: Array<Record<string, unknown>> = [];
  const opener = { stop: () => calls.push("opener stopped") };
  const agent = Object.assign(Object.create(PiChatAgent.prototype), { activeLayerTurn: opener }) as FakeAgent;
  const none = async () => undefined;
  const values: Record<string, unknown> = {
    state: { ownerEmail: "owner@example.com", chatId: "chat-0001" }, env: {}, progressSample: undefined,
    readAgentSettings: () => ({ layers: ["fixed"], classifier: { enabled: false } }),
    applyModelChoice: async (id: string) => void calls.push(`model ${id}`), applyThinkingLevel: none, ensureAvailableModel: none, ensureEventStream: none,
    refreshMcpTools: async () => void calls.push("tools refreshed"), publishCurrentRunStatus: none, armTurnWatchdog: none,
    harness: { submit: async (content: unknown, options: object) => { sent.push({ content, ...options }); return { operationId: "queue-one", accepted: true }; } },
  };
  for (const [key, value] of Object.entries(values)) Object.defineProperty(agent, key, { value, writable: true, configurable: true });
  await agent.submitWithLayers({ text: "look here", operationId: "queue-one", model: "claude-opus-5-6", layers: ["fixed"] }, false, true);
  assert.deepEqual(sent, [{ content: "look here", whenBusy: "steer", operationId: "queue-one" }]);
  assert.equal(agent.activeLayerTurn, opener);
  assert.deepEqual(calls, ["model claude-opus-5-6"]);
});

test("coalesces consecutive child DONE envelopes without merging across a human message", () => {
  const mem = new Map<string, unknown>();
  const q = new MessageQueue({ get: (k) => mem.get(k) as never, put: (k, v) => mem.set(k, v) });
  q.add({ id: "child-done-01", text: "[message from child conversation A (id1)]\nDONE: built A" });
  q.add({ id: "child-done-02", text: "[message from child conversation B (id2)]\nDONE: built B" });
  q.add({ id: "human-msg-03", text: "Wait, check B first" });
  q.add({ id: "child-done-04", text: "[Child idle: C (id3)]\nIdle" });

  const b1 = q.claim();
  assert.ok(b1);
  assert.ok(b1.text.includes("DONE: built A") && b1.text.includes("DONE: built B"));
  assert.ok(!b1.text.includes("Wait, check B first"));
  q.sent();

  const b2 = q.claim();
  assert.ok(b2);
  assert.equal(b2.text, "Wait, check B first");
  q.sent();

  const b3 = q.claim();
  assert.ok(b3);
  assert.ok(b3.text.includes("[Child idle: C"));
  q.sent();
});
