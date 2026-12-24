import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activeLayerIds,
  dedupeLayerIds,
  FALLBACK_LAYER_OPENER,
  FAST_ROUTED_MODEL_ID,
  findModelLayerOption,
  isSafeOpenerText,
  reactionForTool,
  sanitizeLayerIds,
  VERIFIED_LAYER_OPTIONS,
} from "../model-layers";
import {
  isFastRouteEligiblePrompt,
  LayerTurnController,
  runClefJointRouter,
  runFrontLayerOpener,
  type LayerAiBinding,
  type LayerFrame,
} from "./model-layers-runner";
import type { SpanRecord } from "./span-log";
import { ingestRow, LAYER_OPENER_SPAN_NAME, LAYER_ROUTE_SPAN_NAME, SpanBuffer } from "./span-store";

test("verified dropdown catalog prunes the five 100%-timeout models and includes Clef Flash Router", () => {
  const verifiedIds = new Set(VERIFIED_LAYER_OPTIONS.map((opt) => opt.id));
  for (const dropped of ["gemma-4-26b", "granite-4-micro", "inkling-2-small", "deepseek-v4.1-flash", "gpt-oss-20b"]) {
    assert.equal(verifiedIds.has(dropped), false, `${dropped} should not appear in verified dropdown`);
  }
  assert.equal(findModelLayerOption("clef-router")?.kind, "clef-router");
  assert.equal(verifiedIds.has("clef-router"), true);
  assert.ok(VERIFIED_LAYER_OPTIONS.every((opt) => opt.p50Ms <= 500));
});

test("past-tense and fact-leak guard blocks hallucinated completion lines like PhoneLLM's", async () => {
  assert.equal(isSafeOpenerText("Just executed the command, now replying."), false);
  assert.equal(isSafeOpenerText("Found 42 zones in your account."), false);
  assert.equal(isSafeOpenerText("Already fixed the bug."), false);
  assert.equal(isSafeOpenerText("Checking your files now."), true);
  assert.equal(isSafeOpenerText("Scanning your workspace for TODOs right now."), true);

  const lyingAi: LayerAiBinding = {
    async run() {
      return { response: "Just executed the command, now replying." };
    },
  };
  const guarded = await runFrontLayerOpener(lyingAi, "phonellm-mini", "run uname");
  assert.equal(guarded.text, FALLBACK_LAYER_OPENER);
  assert.equal(guarded.fellBack, true);
});

test("joint Clef router answers topic + fast/worker route in one single call", async () => {
  let calls = 0;
  const ai: LayerAiBinding = {
    async run(_model, input) {
      calls++;
      const state = String(input.state ?? "");
      if (state.includes("2+2")) return { answers: { topic: { choice: "other" }, needs_worker: { value: false } } };
      return { answers: { topic: { choice: "computer" }, needs_worker: { value: true } } };
    },
  };

  const trivial = await runClefJointRouter(ai, "What is 2+2?", "gemini-4-neon", false);
  assert.equal(calls, 1);
  assert.equal(trivial.route, "fast");
  assert.equal(trivial.targetModel, FAST_ROUTED_MODEL_ID);
  assert.equal(trivial.reaction, "⚡");

  const withImage = await runClefJointRouter(ai, "What is 2+2?", "gemini-4-neon", true);
  assert.equal(withImage.route, "worker");
  assert.equal(withImage.targetModel, "gemini-4-neon");

  const shell = await runClefJointRouter(ai, "Run uname -s on my machine", "gemini-4-neon", false);
  assert.equal(shell.route, "worker");
  assert.equal(shell.targetModel, "gemini-4-neon");
  assert.equal(shell.reaction, "💻");
  assert.equal(reactionForTool("ask_user"), "✋");
  assert.equal(reactionForTool("exec"), "💻");
});

test("runClefJointRouter keeps long and analytical no-tool prompts on the flagship model", async () => {
  const aiAlwaysFast: LayerAiBinding = {
    async run() {
      return { answers: { topic: { choice: "other" }, needs_worker: { noul: 0.05, value: false } } };
    },
  };

  assert.equal(isFastRouteEligiblePrompt("What is 2+2?"), true);
  assert.equal(isFastRouteEligiblePrompt("Compare Raft and Paxos trade-offs for geo-distributed consensus"), false);
  assert.equal(isFastRouteEligiblePrompt("Explain why TCP slow start interacts badly with short-lived HTTP connections"), false);
  assert.equal(isFastRouteEligiblePrompt("A ".repeat(95).trim()), false);
  assert.equal(isFastRouteEligiblePrompt("Line one\nLine two"), false);

  const analytical = await runClefJointRouter(
    aiAlwaysFast,
    "Compare the trade-offs of CRDTs versus OT for collaborative rich text editing",
    "claude-opus-5-5",
    false,
  );
  assert.equal(analytical.route, "worker");
  assert.equal(analytical.targetModel, "claude-opus-5-5");

  const longPrompt = await runClefJointRouter(
    aiAlwaysFast,
    "I am thinking through how to structure our multi-region caching layer for user profiles when reads are mostly local but writes happen from any continent and stale reads are noticeable.",
    "gemini-4-neon",
    false,
  );
  assert.equal(longPrompt.route, "worker");
  assert.equal(longPrompt.targetModel, "gemini-4-neon");

  const borderlineAi: LayerAiBinding = {
    async run() {
      return { answers: { topic: { choice: "other" }, needs_worker: { noul: 0.28 } } };
    },
  };
  const borderline = await runClefJointRouter(borderlineAi, "What is a monad?", "claude-opus-5-5", false);
  assert.equal(borderline.route, "worker");
  assert.equal(borderline.targetModel, "claude-opus-5-5");
});

test("short replies, confirmations, and context-dependent follow-ups stay on the chosen model", async () => {
  const aiAlwaysFast: LayerAiBinding = {
    async run() {
      return { answers: { topic: { choice: "other" }, needs_worker: { noul: 0.01, value: false } } };
    },
  };
  const replies = [
    "yes",
    "Yes, deploy it",
    "ok",
    "ok do it",
    "go ahead",
    "sounds good",
    "hold off for now",
    "thanks",
    "option 2",
    "1",
    "why?",
    "how?",
    "did it work?",
    "is that right?",
    "can you check?",
    "which version is live?",
    "what about the other one?",
    "should we deploy?",
  ];
  for (const text of replies) {
    assert.equal(isFastRouteEligiblePrompt(text), false, `expected ineligible: ${text}`);
    const route = await runClefJointRouter(aiAlwaysFast, text, "claude-opus-5-6", false);
    assert.equal(route.route, "worker", `expected worker route for: ${text}`);
    assert.equal(route.targetModel, "claude-opus-5-6", `expected chosen model for: ${text}`);
  }
});

test("dedupeLayerIds drops redundant clef and clef-2 when clef-router or clef-2-router is active", () => {
  assert.deepEqual(dedupeLayerIds(["clef-2-router", "clef-2", "llama-3.1-8b"]), ["clef-2-router", "llama-3.1-8b"]);
  assert.deepEqual(dedupeLayerIds(["clef-2", "clef-2-router", "clairic-flash"]), ["clef-2-router", "clairic-flash"]);
  assert.deepEqual(dedupeLayerIds(["clef-router", "clef", "clef-flash"]), ["clef-router"]);
  assert.deepEqual(sanitizeLayerIds(["clef-2-router", "clef", "clef-2", "llama-3.3-70b"]), ["clef-2-router", "llama-3.3-70b"]);
  assert.deepEqual(
    activeLayerIds({ count: 3, layers: ["clef-2-router", "clef-2", "clairic-flash"], showMetrics: false }),
    ["clef-2-router", "clairic-flash"],
  );
  assert.deepEqual(sanitizeLayerIds(["fixed", "clef-flash", "clef"]), ["fixed", "clef-flash", "clef"]);
});

test("layer route and opener spans emit latency, fallback, and suppression and flush to pi_spans", async () => {
  const spans: SpanRecord[] = [];
  const batches: unknown[][] = [];
  const fakeDb = {
    prepare(sql: string) {
      return {
        bind(...params: unknown[]) {
          return { sql, params };
        },
      };
    },
    async batch(stmts: unknown[]) {
      batches.push(stmts);
      return [];
    },
  } as unknown as D1Database;
  const scheduled: Promise<void>[] = [];
  const buffer = new SpanBuffer(fakeDb, () => "owner@example.test", (p) => scheduled.push(p));
  const onSpan = (record: SpanRecord) => {
    spans.push(record);
    buffer.add(record);
  };

  let clock = 1000;
  const now = () => clock;
  const ai: LayerAiBinding = {
    async run(model) {
      clock += 45;
      if (model.includes("clef")) return { answers: { topic: { choice: "files" }, needs_worker: { noul: 0.9 } } };
      return { response: "Just finished everything." };
    },
  };

  const decision = await runClefJointRouter(ai, "check my files", "claude-opus-5-5", false, {
    now,
    model: "@cf/cloudflare/clef-2",
    layerId: "clef-2-router",
    chatId: "chat-42",
    traceId: "11111111-2222-4333-8444-555555555555",
    onSpan,
  });
  const controller = new LayerTurnController("11111111-2222-4333-8444-555555555555", ["clef-2-router", "clef-2", "phonellm-mini", "llama-3.1-8b"], {
    now,
    chatId: "chat-42",
    onSpan,
  });
  assert.deepEqual(controller.layers, ["clef-2-router", "phonellm-mini", "llama-3.1-8b"]);

  const frames: LayerFrame[] = [];
  controller.recordPrecomputedOpener(1, "clef-2-router", decision.opener, decision.reaction, decision.ms, decision.fellBack, (f) => frames.push(f), decision.topic);
  await controller.start(ai, "check my files", (f) => frames.push(f), 500, new Set([1]));

  controller.onViewEvents([{ type: "message_update", changes: [{ type: "text_delta", delta: "Done." }] }], (f) => frames.push(f));
  controller.recordPrecomputedOpener(1, "clef-2-router", "Late", "👀", 12, false, (f) => frames.push(f));

  await Promise.all(scheduled);

  const routeSpan = spans.find((s) => s.name === LAYER_ROUTE_SPAN_NAME);
  assert.ok(routeSpan);
  assert.equal(routeSpan.attrs.phase, "worker");
  assert.equal(routeSpan.attrs["tool.name"], "clef-2-router");
  assert.equal(routeSpan.attrs.model, "claude-opus-5-5");
  assert.equal(routeSpan.durMs, 45);

  const openerSpans = spans.filter((s) => s.name === LAYER_OPENER_SPAN_NAME);
  assert.ok(openerSpans.some((s) => s.attrs["tool.name"] === "clef-2-router" && s.attrs.phase === "emitted"));
  assert.ok(openerSpans.some((s) => s.attrs["tool.name"] === "phonellm-mini" && s.attrs.phase === "suppressed_fallback" && s.status === "error"));
  assert.ok(openerSpans.some((s) => s.attrs["tool.name"] === "clef-2-router" && s.attrs.phase === "suppressed_worker"));
  assert.ok(batches.length > 0);

  const ingested = ingestRow(
    {
      span_id: "0123456789abcdef",
      trace_id: "0123456789abcdef0123456789abcdef",
      chat_id: "chat-42",
      name: LAYER_ROUTE_SPAN_NAME,
      phase: "fast",
      task_name: "pi.layer",
      tool_name: "clef-2-router",
      model: FAST_ROUTED_MODEL_ID,
      status: "ok",
      started_ms: 1000,
      dur_ms: 42,
    },
    "owner@example.test",
    "pi-local",
  );
  assert.equal(ingested?.name, LAYER_ROUTE_SPAN_NAME);
});
