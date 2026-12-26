import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createRegistry, defineExtension, defineTool, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { LiveDoc } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { PiChatAgent } from "./pi-chat-agent";
import { stoppableRegistry, toolStopExtension, ToolStops } from "./tool-stop";

type Slot = { callId: string; status?: string; taskId?: unknown };

async function chat(calls: string[], options: { signalAware?: boolean } = {}) {
  const seen: string[] = [];
  const ran: string[] = [];
  const faux = fauxProvider();
  faux.setResponses([
    () => fauxAssistantMessage(calls.map((name) => fauxToolCall(name, {}, { id: `call-${name}` })), { stopReason: "toolUse" }),
    (context) => { seen.push(JSON.stringify((context as { messages: unknown[] }).messages)); return fauxAssistantMessage("carried on"); },
  ]);
  const models = createModels();
  models.setProvider(faux.provider);
  const stops = new ToolStops();
  const registry = stoppableRegistry(createRegistry(), stops);
  registry.install(toolStopExtension(stops));
  registry.install(defineExtension({
    name: "test.tools",
    tools: [
      defineTool({
        name: "hangs", description: "never returns", parameters: obj({}),
        execute: (_args, api, context) => new Promise((_resolve, reject) => {
          ran.push("hangs");
          if (options.signalAware) context.abortSignal?.addEventListener("abort", () => { api.output("half done\n"); reject(new DOMException("x", "AbortError")); });
        }),
      }),
      defineTool({ name: "quick", description: "returns", parameters: obj({}), execute: async () => { ran.push("quick"); return { output: [{ type: "text" as const, text: "quick answer" }] }; } }),
    ],
  }));
  const harness = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
  const model = faux.getModel();
  const root = await harness.root(ctx, { agent: { model: { provider: model.provider, modelId: model.id } } });
  const live = async () => {
    const doc = (await root.commit(async (tx) => JSON.parse(JSON.stringify(await tx.doc(LiveDoc, root.id))), ctx)) as { run?: unknown; tools?: Slot[] };
    return { busy: Boolean(doc.run), tools: doc.tools ?? [], entries: [], partial: null, queued: 0, retry: null };
  };
  const agent = { live, rawHarness: Promise.resolve(harness), toolStops: stops };
  const stop = (ids: string[], reason?: "owner" | "stuck") => PiChatAgent.prototype.stopTools.call(agent as unknown as PiChatAgent, ids, reason);
  const until = async (done: () => unknown) => {
    const limit = Date.now() + 8_000;
    while (!(await done())) { if (Date.now() > limit) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 10)); }
  };
  return { harness, root, live, agent, stop, until, seen, ran, stops };
}

test("stopping one hung tool keeps the other result and the turn goes on", { timeout: 15_000 }, async () => {
  const run = await chat(["hangs", "quick"]);
  const submission = await run.root.submit({ type: "input", content: "go" }, ctx);
  await run.until(() => run.ran.length === 2);
  assert.deepEqual(await run.stop(["call-hangs"]), { "call-hangs": "stopping" });
  assert.equal((await submission.wait(ctx)).status, "done");
  assert.match(run.seen[0]!, /quick answer/);
  assert.match(run.seen[0]!, /The owner stopped hangs after/);
  assert.equal(run.stops.reasons.size + run.stops.reports.size, 0);
  assert.deepEqual(await run.stop(["call-hangs"]), { "call-hangs": "finished" });
  await run.harness.close(ctx);
});

test("a tool that handles the stop itself keeps its own report", { timeout: 15_000 }, async () => {
  const run = await chat(["hangs"], { signalAware: true });
  const submission = await run.root.submit({ type: "input", content: "go" }, ctx);
  await run.until(() => run.ran.length === 1);
  const startedAt = Date.now();
  await run.stop(["call-hangs"]);
  await submission.wait(ctx);
  assert.ok(Date.now() - startedAt < 1_500, "no need to wait out the grace time");
  assert.match(run.seen[0]!, /half done/);
  assert.doesNotMatch(run.seen[0]!, /The owner stopped/);
  await run.harness.close(ctx);
});

test("a stop that arrives before the tool starts keeps it from running", { timeout: 15_000 }, async () => {
  const run = await chat(["hangs", "quick"]);
  run.stops.reasons.set("call-hangs", "owner");
  const submission = await run.root.submit({ type: "input", content: "go" }, ctx);
  assert.equal((await submission.wait(ctx)).status, "done");
  assert.deepEqual(run.ran, ["quick"]);
  assert.match(run.seen[0]!, /before it started, so it did not run/);
  await run.harness.close(ctx);
});

test("stopping the whole turn no longer waits for a tool that ignores the stop", { timeout: 15_000 }, async () => {
  const run = await chat(["hangs"]);
  await run.root.submit({ type: "input", content: "go" }, ctx);
  await run.until(() => run.ran.length === 1);
  const startedAt = Date.now();
  await run.root.abort(ctx);
  assert.ok(Date.now() - startedAt < 4_500, "ends before the 5s point where the chat is restarted");
  assert.equal((await run.live()).busy, false);
  await run.harness.close(ctx);
});

test("a tool stuck too long is stopped alone, then the turn finishes", { timeout: 15_000 }, async () => {
  const run = await chat(["hangs"]);
  const submission = await run.root.submit({ type: "input", content: "go" }, ctx);
  await run.until(() => run.ran.length === 1);
  let aborted = 0;
  const signature = JSON.stringify([0, null, (await run.live()).tools, 0, null]);
  const agent = Object.assign(Object.create(PiChatAgent.prototype), {});
  const define = (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) Object.defineProperty(agent, key, { value, writable: true, configurable: true }); };
  define({ ...run.agent, state: { chatId: "test" }, env: {}, autoStoppedTools: new Set(), readAgentSettings: () => ({}), progressSample: { signature, at: 1 }, indexConversation: async () => {}, abortAll: async () => { aborted += 1; }, broadcast: () => {} });
  await agent.checkTurnProgress();
  assert.equal(aborted, 0);
  assert.equal((await submission.wait(ctx)).status, "done");
  assert.match(run.seen[0]!, /My AX stopped hangs after/);
  assert.match(run.seen[0]!, /The owner did not stop it/);
  await run.harness.close(ctx);
});
