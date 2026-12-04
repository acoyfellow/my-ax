import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  appendLayerBeat,
  FAST_ROUTED_MODEL_ID,
  isSlowFlagshipModel,
  layerBeatFromFrame,
  summarizeLayerBeats,
  type LayerBeat,
} from "./model-layers";
import { LayerTurnController, runClefJointRouter, runFrontLayerOpener, type LayerAiBinding, type LayerFrame } from "./pi-engine/model-layers-runner";
import { injectScoutIntoHtmlResponse, renderScoutPreviewScript, shouldInjectScout } from "./scout-preview";

test("isSlowFlagshipModel recognizes bare and provider-prefixed flagship models and skips fast models", () => {
  assert.equal(isSlowFlagshipModel("claude-opus-5-5"), true);
  assert.equal(isSlowFlagshipModel("anthropic/claude-opus-5-5"), true);
  assert.equal(isSlowFlagshipModel("anthropic/claude-sonnet-4-6"), true);
  assert.equal(isSlowFlagshipModel("google/gemini-4-neon"), true);
  assert.equal(isSlowFlagshipModel("gemini-4-hydrogen"), false);
  assert.equal(isSlowFlagshipModel("google/gemini-3-flash"), false);
  assert.equal(isSlowFlagshipModel("claude-haiku-4-5"), false);
});

test("Clef router forks provider-prefixed flagship models to fast lane and Clairic returns structured slots", async () => {
  const ai: LayerAiBinding = {
    async run(model) {
      if (model.includes("clef")) return { answers: { topic: { choice: "other" }, needs_worker: { noul: 0.08 } } };
      if (model.includes("clairic")) return { answers: { action: { value: "Fixing" }, thing: { value: "iOS thread lockup" } } };
      return { response: "Checking the thread now." };
    },
  };
  const route = await runClefJointRouter(ai, "What is 17 * 24?", "anthropic/claude-opus-5-5", false);
  assert.equal(route.route, "fast");
  assert.equal(route.targetModel, FAST_ROUTED_MODEL_ID);
  assert.equal(route.reaction, "⚡");

  const clairic = await runFrontLayerOpener(ai, "clairic-flash", "Fix the iOS lockup");
  assert.deepEqual(clairic.slots, { action: "Fixing", thing: "iOS thread lockup" });
  assert.equal(clairic.layerKind, "clairic");
});

test("stacked parallel layers emit all distinct beats even if a higher layer resolves first", async () => {
  const frames: LayerFrame[] = [];
  const controller = new LayerTurnController("t-stack", ["clef-flash", "clairic-flash"]);
  const ai: LayerAiBinding = {
    async run(model) {
      if (model.includes("clef")) {
        await new Promise((r) => setTimeout(r, 15));
        return { answers: { topic: { choice: "files" } } };
      }
      return { answers: { action: { value: "Checking" }, thing: { value: "Chat.svelte" } } };
    },
  };
  await controller.start(ai, "check Chat.svelte", (f) => frames.push(f));
  const openers = frames.filter((f) => f.kind === "opener");
  assert.equal(openers.length, 2);
  let beats: LayerBeat[] = [];
  for (const [idx, frame] of openers.entries()) {
    const beat = layerBeatFromFrame(frame as unknown as Record<string, unknown>, 120, idx + 1);
    assert.ok(beat);
    beats = appendLayerBeat(beats, beat);
  }
  const routeBeat = layerBeatFromFrame({ kind: "route", route: "fast", targetModel: FAST_ROUTED_MODEL_ID, topic: "other", ms: 180 }, 180, 9);
  assert.ok(routeBeat);
  beats = appendLayerBeat(beats, routeBeat);
  assert.match(summarizeLayerBeats(beats), /3 beats/);
  assert.match(summarizeLayerBeats(beats), /fast: gemini-4-hydrogen/);
  assert.doesNotMatch(summarizeLayerBeats(beats), /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
  for (const beat of beats) {
    assert.doesNotMatch(beat.badge, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
  }
});

test("Chat.svelte includes LRU markdown cache, no highlightAuto, rAF batching, content-visibility, persistent layer traces, and icon-only ack", () => {
  const chat = readFileSync(new URL("./ui/Chat.svelte", import.meta.url), "utf8");
  assert.match(chat, /markdownRenderCache/);
  assert.doesNotMatch(chat, /highlightAuto/);
  assert.match(chat, /schedulePiTranscriptRender/);
  assert.match(chat, /content-visibility:\s*auto/);
  assert.match(chat, /data-layer-trace/);
  assert.match(chat, /commitLiveLayerBeats/);
  assert.match(chat, /reactionIconSvg\(ackIcon\)/);
  assert.doesNotMatch(chat, /<span>\{reactionsByMsg\[m\.id\]\.emoji\}<\/span>/);
});

test("Scout auto-injects on authenticated prod requests and reports longtask perf invariants", async () => {
  const html = "<!doctype html><html><head><title>my-ax</title></head><body>ok</body></html>";
  const unauthProd = new Request("https://app.example.dev/");
  assert.equal(shouldInjectScout(unauthProd, false), false);
  const authProd = new Request("https://app.example.dev/", {
    headers: { "Cf-Access-Jwt-Assertion": "valid-jwt" },
  });
  assert.equal(shouldInjectScout(authProd, false), true);
  const artifactIframe = new Request("https://app.example.dev/api/artifacts/abc/preview?tile=1", {
    headers: { "Cf-Access-Jwt-Assertion": "valid-jwt" },
  });
  assert.equal(shouldInjectScout(artifactIframe, true), false);
  const injected = await injectScoutIntoHtmlResponse(
    authProd,
    new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } }),
    "local-sha",
  );
  assert.match(await injected.text(), /\/__scout\/auto\.js/);
  const script = renderScoutPreviewScript("app.example.dev", "local-sha");
  assert.match(script, /no_severe_long_tasks/);
  assert.match(script, /no_hidden_iframes/);
  assert.match(script, /no_storage_write_storm/);
  assert.match(script, /no_raf_stalls/);
  assert.match(script, /layer_traces_preserved/);
  assert.match(script, /PerformanceObserver/);
  assert.match(script, /domNodeCount/);
});
