import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { availableModels, DEFAULT_GATEWAY_MODEL_ID, DEFAULT_MODEL_ID, MODELS, defaultModelId, findModel, resolveAvailableModelId, resolveModelId } from "./models";
import type { Env } from "./types";

const minimalEnv = {} as Env;
const gatewayEnv = { LLM_GATEWAY_URL: "https://gateway.example/openai", LLM_GATEWAY_TOKEN: "token" } as Env;
const serviceGatewayEnv = { LLM_GATEWAY_URL: "https://gateway.example/openai", LLM_GATEWAY_SERVICE_TOKEN_ID: "id", LLM_GATEWAY_SERVICE_TOKEN_SECRET: "secret" } as Env;

describe("model catalog", () => {
  it("exposes special models only with their own gateway credentials", () => {
    const special = { LLM_SPECIAL_GATEWAY_URL: "https://special.example", LLM_SPECIAL_GATEWAY_TOKEN: "token" } as Env;
    for (const [id, label] of [["openai-special/gpt-6-astra", "gpt-6-astra"], ["anthropic-fable/claude-fable-5-1", "fable"]]) {
      assert.equal(findModel(id)?.label, label);
      assert.ok(availableModels(special).some((m) => m.id === id));
      assert.ok(!availableModels(gatewayEnv).some((m) => m.id === id));
      assert.ok(!availableModels({ ...special, LLM_SPECIAL_GATEWAY_TOKEN: "" }).some((m) => m.id === id));
      assert.equal(resolveAvailableModelId(special, id), id);
    }
    assert.equal(findModel("anthropic-fable/claude-fable-5-1")?.reasoning, false);
    assert.equal(findModel("openai-special/gpt-6-astra")?.reasoning, true);
  });
  it("keeps Workers AI and AI Gateway rows in the full catalog", () => {
    assert.ok(findModel("@cf/moonshotai/kimi-k2.7-code"));
    assert.equal(findModel("@cf/deepseek-ai/deepseek-v4.1-flash-1214")?.context, 1_048_576);
    assert.equal(findModel("@cf/zai-org/glm-5.3")?.context, 1_310_720);
    assert.equal(findModel("@cf/zai-org/glm-5.2"), undefined);
    assert.equal(findModel("gpt-5.5"), undefined);
    assert.equal(findModel("gpt-5.6-luna")?.route, "gateway-openai");
    assert.equal(findModel("gpt-5.6-sol")?.route, "gateway-openai");
    assert.equal(findModel("gpt-5.6-terra")?.route, "gateway-openai");
    assert.equal(findModel("claude-opus-5-6")?.route, "gateway-anthropic");
    assert.equal(findModel("claude-sonnet-5-6")?.route, "gateway-anthropic");
    assert.equal(findModel("claude-opus-5-5")?.route, "gateway-anthropic");
    assert.equal(findModel("claude-opus-5")?.route, "gateway-anthropic");
    assert.equal(findModel("claude-opus-4-8")?.route, "gateway-anthropic");
    for (const model of MODELS) assert.equal(model.tools, true, model.id);
  });

  it("shows gateway rows only when the installation has gateway config", () => {
    assert.deepEqual(availableModels(minimalEnv).map((m) => m.id), [
      "@cf/moonshotai/kimi-k3.1-pro",
      "@cf/qwen/qwen3.8-27b",
      "@cf/thinkingmachines/inkling-2-small",
      "@cf/google/gemma-4-26b-a4b-it",
      "@cf/moonshotai/kimi-k2.7-code",
      "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
      "@cf/zai-org/glm-5.3",
    ]);
    assert.deepEqual(availableModels(gatewayEnv).map((m) => m.id), [
      "gpt-6.3-astra",
      "gpt-6.2-astra",
      "gpt-6.2-sol",
      "gpt-6.1-sol",
      "gpt-6.1-terra",
      "gpt-6-astra",
      "gpt-6-luna",
      "gpt-6-sol",
      "claude-opus-5-6",
      "claude-sonnet-5-6",
      "claude-sonnet-5-5",
      "claude-haiku-5-5",
      "claude-sonnet-5",
      "claude-fable-5-2",
      "claude-fable-5-1",
      "claude-fable-5",
      "@cf/zai-org/glm-5.3-flash",
      "@cf/moonshotai/kimi-k3.1-pro",
      "@cf/moonshotai/kimi-k3",
      "@cf/qwen/qwen3.8-27b",
      "@cf/thinkingmachines/inkling-2-small",
      "@cf/google/gemma-4-26b-a4b-it",
      "@cf/moonshotai/kimi-k2.7-code",
      "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
      "@cf/zai-org/glm-5.3",
      "claude-opus-5-5",
      "claude-opus-5",
      "gemini-4-helium",
      "gemini-4-cobalt-m-eap",
      "gemini-4-neon",
      "gemini-4-hydrogen",
      "gemini-4-argon",
      "gemini-4-carbon",
      "claude-opus-4-8",
      "gpt-5.6-luna",
      "gpt-5.6-sol",
      "gpt-5.6-terra",
    ]);
    assert.deepEqual(availableModels(serviceGatewayEnv).map((m) => m.id), availableModels(gatewayEnv).map((m) => m.id));
  });

  it("migrates saved GLM 5.2 selections to GLM 5.3", () => {
    assert.equal(resolveModelId("@cf/zai-org/glm-5.2"), "@cf/zai-org/glm-5.3");
    for (const env of [minimalEnv, gatewayEnv, serviceGatewayEnv]) {
      assert.equal(resolveAvailableModelId(env, "@cf/zai-org/glm-5.2"), "@cf/zai-org/glm-5.3");
    }
  });

  it("removes alpha rows while healing stale alpha ids", () => {
    for (const model of MODELS) assert.equal(/alpha/i.test(`${model.id} ${model.label}`), false, model.id);
    assert.equal(resolveModelId("kindle-alpha-api"), DEFAULT_MODEL_ID);
    assert.equal(resolveModelId("mercury-alpha"), DEFAULT_MODEL_ID);
  });

  it("uses a visible default and preserves valid gateway ids", () => {
    assert.ok(findModel(DEFAULT_MODEL_ID));
    assert.equal(resolveModelId(undefined), DEFAULT_MODEL_ID);
    assert.equal(resolveModelId("gpt-5.5"), DEFAULT_MODEL_ID);
    assert.equal(resolveModelId("gpt-5.6-luna"), "gpt-5.6-luna");
    assert.equal(resolveModelId("gpt-5.6-sol"), "gpt-5.6-sol");
    assert.equal(resolveModelId("gpt-5.6-terra"), "gpt-5.6-terra");
    assert.equal(resolveModelId("claude-opus-5"), "claude-opus-5");
    assert.equal(resolveModelId("claude-opus-4-8"), "claude-opus-4-8");
  });

  it("heals stale gateway selections when this installation has no gateway", () => {
    // Gateway-less: the only runnable rows are Workers-AI, so a stale gateway id
    // heals to the Workers-AI fallback default.
    assert.equal(resolveAvailableModelId(minimalEnv, "gpt-5.5"), DEFAULT_MODEL_ID);
    assert.equal(resolveAvailableModelId(minimalEnv, "claude-opus-5"), DEFAULT_MODEL_ID);
    assert.equal(resolveAvailableModelId(minimalEnv, "claude-opus-4-8"), DEFAULT_MODEL_ID);
    assert.equal(resolveAvailableModelId(gatewayEnv, "claude-opus-5-6"), "claude-opus-5-6");
    assert.equal(resolveAvailableModelId(gatewayEnv, "claude-opus-5-5"), "claude-opus-5-5");
    assert.equal(resolveAvailableModelId(gatewayEnv, "claude-opus-5"), "claude-opus-5");
    assert.equal(resolveAvailableModelId(gatewayEnv, "gpt-5.5"), DEFAULT_GATEWAY_MODEL_ID);
    assert.equal(resolveAvailableModelId(gatewayEnv, "gpt-5.6-luna"), "gpt-5.6-luna");
    assert.equal(resolveAvailableModelId(gatewayEnv, "gpt-5.6-sol"), "gpt-5.6-sol");
    assert.equal(resolveAvailableModelId(gatewayEnv, "gpt-5.6-terra"), "gpt-5.6-terra");
  });

  it("prefers the resilient gateway model as the default on gateway installs", () => {
    // The gateway default routes through the AI gateway (createRetryFetch 3021
    // backoff); the Workers-AI binding default had no rate-limit self-healing.
    assert.equal(DEFAULT_GATEWAY_MODEL_ID, "claude-opus-5-6");
    assert.equal(findModel(DEFAULT_GATEWAY_MODEL_ID)?.route, "gateway-anthropic");
    // Gateway present -> default is the gateway model.
    assert.equal(defaultModelId(gatewayEnv), "claude-opus-5-6");
    // Gateway absent -> default heals back to the Workers-AI fallback (the
    // gateway model is not runnable / not in the available catalog).
    assert.equal(defaultModelId(minimalEnv), DEFAULT_MODEL_ID);
    // A fresh turn (no requested model) starts on the env-appropriate default.
    assert.equal(resolveAvailableModelId(gatewayEnv, undefined), "claude-opus-5-6");
    assert.equal(resolveAvailableModelId(minimalEnv, undefined), DEFAULT_MODEL_ID);
  });
});
