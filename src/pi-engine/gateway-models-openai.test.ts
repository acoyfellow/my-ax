import assert from "node:assert/strict";
import { test } from "node:test";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  gatewayModelWindows,
  installOpenAIGatewayModels,
  isGatewayProvider,
  OPENAI_GATEWAY_API_KEY_PLACEHOLDER,
  openaiGatewayBaseUrl,
  openaiGatewayHeaders,
  PI_ENGINE_MODEL_CHOICES,
  PI_GATEWAY_MODEL_IDS,
  PI_OPENAI_GATEWAY_MODEL_IDS,
  PI_OPENAI_GATEWAY_PROVIDER_ID,
  resolvePiModelChoice,
} from "./gateway-models";
import { findModel } from "../models";

test("gpt-6.3-astra and new gateway models are present in both MODELS and PI_ENGINE_MODEL_CHOICES", () => {
  for (const id of [
    "gpt-6.3-astra",
    "gpt-6.2-astra",
    "gpt-6.2-sol",
    "gpt-6.1-sol",
    "gpt-6.1-terra",
    "gpt-6-astra",
    "gpt-6-luna",
    "gpt-6-sol",
    "claude-sonnet-5-5",
    "claude-haiku-5-5",
    "claude-sonnet-5",
    "claude-fable-5-2",
    "claude-fable-5-1",
  ]) {
    assert.ok(findModel(id), `expected ${id} in MODELS`);
    assert.ok(
      PI_ENGINE_MODEL_CHOICES.some((choice) => choice.id === id),
      `expected ${id} in PI_ENGINE_MODEL_CHOICES`,
    );
  }
  assert.ok(PI_GATEWAY_MODEL_IDS.includes("claude-haiku-5-5"));
  assert.ok(PI_GATEWAY_MODEL_IDS.includes("claude-fable-5-2"));
  assert.ok(PI_OPENAI_GATEWAY_MODEL_IDS.includes("gpt-6.3-astra"));
});

test("openaiGatewayBaseUrl normalizes the gateway url and openaiGatewayHeaders preserves cf-access-token", () => {
  assert.equal(openaiGatewayBaseUrl("https://gw.example/openai"), "https://gw.example/openai");
  assert.equal(openaiGatewayBaseUrl("https://gw.example/openai/"), "https://gw.example/openai");
  assert.equal(openaiGatewayBaseUrl("https://gw.example"), "https://gw.example/openai");
  assert.deepEqual(openaiGatewayHeaders({ "cf-access-token": "tok" }), { "cf-access-token": "tok" });
  assert.deepEqual(openaiGatewayHeaders({ authorization: "Bearer tok" }), { "cf-access-token": "tok" });
});

test("installOpenAIGatewayModels registers gpt-6.3-astra and strips placeholder Authorization header on fetch", async () => {
  const models = createModels();
  const ok = installOpenAIGatewayModels(models as never, {
    baseURL: "https://gw.example/openai",
    headers: { "cf-access-token": "access-jwt" },
  });
  assert.equal(ok, true);
  assert.equal(isGatewayProvider(PI_OPENAI_GATEWAY_PROVIDER_ID), true);

  const astra63 = models.getModel(PI_OPENAI_GATEWAY_PROVIDER_ID, "gpt-6.3-astra");
  assert.ok(astra63, "gpt-6.3-astra must be registered on myax-gateway-openai");
  assert.equal(astra63.baseUrl, "https://gw.example/openai");
  assert.equal(astra63.name, "GPT-6.3 Astra");
  assert.ok(astra63.contextWindow >= 400_000);

  const resolved = resolvePiModelChoice("gpt-6.3-astra");
  assert.deepEqual(resolved, {
    provider: PI_OPENAI_GATEWAY_PROVIDER_ID,
    id: "gpt-6.3-astra",
    label: "GPT-6.3 Astra",
  });

  const fallback = resolvePiModelChoice("gpt-6.3-astra", { gatewayAvailable: false });
  assert.equal(fallback?.id, "@cf/zai-org/glm-5.3");

  const windows = gatewayModelWindows().filter((w) => w.provider === PI_OPENAI_GATEWAY_PROVIDER_ID);
  assert.ok(windows.some((w) => w.id === "gpt-6.3-astra"));

  const provider = models.getProvider(PI_OPENAI_GATEWAY_PROVIDER_ID);
  assert.ok(provider);
  let capturedAuth: string | null = "unset";
  let capturedAccess: string | null = null;
  const fakeFetch: typeof fetch = async (_input, init) => {
    const h = new Headers(init?.headers);
    capturedAuth = h.get("authorization");
    capturedAccess = h.get("cf-access-token");
    return new Response(JSON.stringify({ error: { message: "stop-early" } }), { status: 400 });
  };
  const stream = provider.streamSimple(
    astra63,
    { messages: [{ role: "user", content: "hi", timestamp: Date.now() }] } as never,
    {
      apiKey: OPENAI_GATEWAY_API_KEY_PLACEHOLDER,
      headers: { "cf-access-token": "access-jwt" },
      fetch: fakeFetch,
    } as never,
  );
  for await (const _ev of stream) {
    break;
  }
  assert.equal(capturedAuth, null, "placeholder Authorization: Bearer gateway must be stripped");
  assert.equal(capturedAccess, "access-jwt");
});
