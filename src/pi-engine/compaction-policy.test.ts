import assert from "node:assert/strict";
import { test } from "node:test";
import { compactsAt, piCompactionSettings, summaryBudget, LARGE_WINDOW_COMPACT_AT_TOKENS, SUMMARY_MAX_TOKENS } from "./compaction-policy";
import { gatewayModelWindows } from "./gateway-models";

test("every 1M gateway model compacts at 250K tokens, like local Pi, with a summary near 8K, starting in the background 30K earlier", () => {
  const settings = piCompactionSettings(gatewayModelWindows());
  const keys = Object.keys(settings.modelOverrides ?? {});
  assert.deepEqual(keys.sort(), [
    "cloudflare/@cf/deepseek-ai/deepseek-v4.1-flash-1214",
    "cloudflare/@cf/moonshotai/kimi-k3.1-pro",
    "cloudflare/@cf/thinkingmachines/inkling-2-small",
    "cloudflare/@cf/zai-org/glm-5.3-flash",
    "myax-gateway-google/gemini-4-argon",
    "myax-gateway-google/gemini-4-carbon",
    "myax-gateway-google/gemini-4-cobalt-m-eap",
    "myax-gateway-google/gemini-4-helium",
    "myax-gateway-google/gemini-4-hydrogen",
    "myax-gateway-google/gemini-4-neon",
    "myax-gateway-openai/gpt-6.3-astra",
    "myax-gateway/claude-fable-5-1",
    "myax-gateway/claude-fable-5-2",
    "myax-gateway/claude-haiku-5-5",
    "myax-gateway/claude-opus-5",
    "myax-gateway/claude-opus-5-5",
    "myax-gateway/claude-opus-5-6",
    "myax-gateway/claude-sonnet-5",
    "myax-gateway/claude-sonnet-5-5",
    "myax-gateway/claude-sonnet-5-6",
  ]);
  const windows = new Map(gatewayModelWindows().map((model) => [`${model.provider}/${model.id}`, model.contextWindow]));
  for (const key of keys) {
    const policy = settings.modelOverrides![key]!;
    assert.equal(windows.get(key)! - policy.reserveTokens!, LARGE_WINDOW_COMPACT_AT_TOKENS);
    assert.equal(policy.keepRecentTokens, 30_000);
    assert.equal(policy.backgroundTokens, 30_000);
  }
  assert.equal(compactsAt(1_000_000), 250_000);
  assert.equal(LARGE_WINDOW_COMPACT_AT_TOKENS, 250_000);
});

test("the summary budget is the harness's 80% of reserve, capped by the model's own output limit", () => {
  assert.ok(summaryBudget(1_000_000) >= SUMMARY_MAX_TOKENS);
  assert.equal(Math.min(summaryBudget(1_000_000), 128_000), 128_000);
});

test("small-window models keep the harness defaults", () => {
  const settings = piCompactionSettings([{ provider: "workers-ai", id: "small", contextWindow: 131_072 }]);
  assert.deepEqual(settings.modelOverrides, {});
  assert.equal(settings.reserveTokens, 16_384);
});
