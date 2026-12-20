import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Api, Model, Provider } from "@earendil-works/pi-ai";
import { findModel } from "../models";
import { findModelLayerOption } from "../model-layers";
import { createLayerModelCompleter, runFrontLayerOpener, type LayerAiBinding } from "./model-layers-runner";
import { PI_ENGINE_MODEL_CHOICES } from "./pi-model-choices";
import {
  DEEPSEEK_V41_FLASH_ID,
  mapPiReasoningToDeepSeekEffort,
  normalizeDeepSeekReasoningEffort,
  normalizeWorkersAiPayload,
  workersAiNoReasoningInput,
  wrapCloudflareProvider,
  wrapWorkersAiBinding,
} from "./workers-ai-compat";
import type { Env } from "../types";

const DEEPSEEK_MODEL: Model<Api> = {
  id: DEEPSEEK_V41_FLASH_ID,
  name: "DeepSeek V4.1 Flash 1214",
  api: "cloudflare-ai" as Api,
  provider: "cloudflare",
  baseUrl: "",
  reasoning: true,
  input: ["text", "image"],
  cost: { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 },
  contextWindow: 1_048_576,
  maxTokens: 32_768,
};

const OTHER_MODEL: Model<Api> = {
  ...DEEPSEEK_MODEL,
  id: "@cf/zai-org/glm-5.3",
  name: "GLM 5.3",
};

test("DeepSeek V4.1 Flash reasoning normalization never emits medium and covers none/low/high/max", () => {
  assert.equal(normalizeDeepSeekReasoningEffort("none"), "none");
  assert.equal(normalizeDeepSeekReasoningEffort("off"), "none");
  assert.equal(normalizeDeepSeekReasoningEffort(null), "none");
  assert.equal(normalizeDeepSeekReasoningEffort("minimal"), "low");
  assert.equal(normalizeDeepSeekReasoningEffort("low"), "low");
  assert.equal(normalizeDeepSeekReasoningEffort("medium"), "high");
  assert.equal(normalizeDeepSeekReasoningEffort("high"), "high");
  assert.equal(normalizeDeepSeekReasoningEffort("xhigh"), "max");
  assert.equal(normalizeDeepSeekReasoningEffort("max"), "max");

  assert.equal(mapPiReasoningToDeepSeekEffort("off"), "none");
  assert.equal(mapPiReasoningToDeepSeekEffort("low"), "low");
  assert.equal(mapPiReasoningToDeepSeekEffort("medium"), "high");
  assert.equal(mapPiReasoningToDeepSeekEffort("high"), "max");
});

test("normalizeWorkersAiPayload rewrites reasoning_effort and strips redundant enable_thinking for DeepSeek only", () => {
  const fromMedium = normalizeWorkersAiPayload(DEEPSEEK_V41_FLASH_ID, {
    messages: [{ role: "user", content: "hi" }],
    stream: true,
    tools: [{ type: "function", function: { name: "exec" } }],
    reasoning_effort: "medium",
  }) as Record<string, unknown>;
  assert.equal(fromMedium.reasoning_effort, "high");
  assert.equal(fromMedium.stream, true);
  assert.ok(Array.isArray(fromMedium.tools));

  const fromChatTemplateOff = normalizeWorkersAiPayload(DEEPSEEK_V41_FLASH_ID, {
    messages: [{ role: "user", content: "hi" }],
    chat_template_kwargs: { enable_thinking: false },
  }) as Record<string, unknown>;
  assert.equal(fromChatTemplateOff.reasoning_effort, "none");
  assert.equal("chat_template_kwargs" in fromChatTemplateOff, false);

  const untouchedOther = normalizeWorkersAiPayload("@cf/zai-org/glm-5.3", {
    messages: [{ role: "user", content: "hi" }],
    reasoning_effort: "medium",
  }) as Record<string, unknown>;
  assert.equal(untouchedOther.reasoning_effort, "medium");
});

test("wrapCloudflareProvider maps Pi thinking levels to valid DeepSeek efforts while keeping tools and streaming intact", async () => {
  const observed: Record<string, unknown>[] = [];
  const baseProvider = {
    id: "cloudflare",
    getModels: () => [DEEPSEEK_MODEL, OTHER_MODEL],
    stream: (model: Model<Api>, _context: Parameters<Provider["stream"]>[1], options?: { onPayload?: (p: unknown, m: Model<Api>) => Promise<unknown> | unknown }) => {
      const baseBody = {
        messages: [{ role: "user", content: "call tool" }],
        stream: true,
        tools: [{ type: "function", function: { name: "read_file" } }],
        reasoning_effort: "medium",
      };
      void Promise.resolve(options?.onPayload ? options.onPayload(baseBody, model) : baseBody).then((out) => {
        observed.push(out as Record<string, unknown>);
      });
      return {} as ReturnType<Provider["stream"]>;
    },
    streamSimple: (model: Model<Api>, _context: Parameters<Provider["streamSimple"]>[1], options?: { onPayload?: (p: unknown, m: Model<Api>) => Promise<unknown> | unknown }) => {
      const baseBody = {
        messages: [{ role: "user", content: "hello" }],
        stream: true,
        reasoning_effort: "medium",
      };
      void Promise.resolve(options?.onPayload ? options.onPayload(baseBody, model) : baseBody).then((out) => {
        observed.push(out as Record<string, unknown>);
      });
      return {} as ReturnType<Provider["streamSimple"]>;
    },
  } as unknown as Provider;

  const wrapped = wrapCloudflareProvider(baseProvider, () => [DEEPSEEK_MODEL, OTHER_MODEL]);
  const ctx = { messages: [] } as unknown as Parameters<Provider["stream"]>[1];
  wrapped.streamSimple(DEEPSEEK_MODEL, ctx, { reasoning: "medium" });
  wrapped.streamSimple(DEEPSEEK_MODEL, ctx, { reasoning: "high" });
  wrapped.streamSimple(DEEPSEEK_MODEL, ctx, { reasoning: "low" });
  wrapped.stream(DEEPSEEK_MODEL, ctx, { reasoningEffort: "off" } as unknown as Parameters<Provider["stream"]>[2]);
  wrapped.streamSimple(OTHER_MODEL, ctx, { reasoning: "medium" });
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(observed.length, 5);
  assert.equal(observed[0].reasoning_effort, "high");
  assert.equal(observed[1].reasoning_effort, "max");
  assert.equal(observed[2].reasoning_effort, "low");
  assert.equal(observed[3].reasoning_effort, "none");
  assert.equal(observed[3].stream, true);
  assert.ok(Array.isArray(observed[3].tools));
  assert.equal(observed[4].reasoning_effort, "medium");
});

test("DeepSeek V4.1 Flash layer opener disables reasoning via reasoning_effort=none and succeeds without fallback", async () => {
  const calls: Array<{ model: string; input: Record<string, unknown> }> = [];
  const ai: LayerAiBinding = {
    async run(model, input) {
      calls.push({ model, input });
      if (input.reasoning_effort !== "none") {
        return { choices: [{ finish_reason: "length", message: { content: "", reasoning_content: "thinking..." } }] };
      }
      return { choices: [{ finish_reason: "stop", message: { content: "Checking your files now." } }] };
    },
  };

  const completeModel = createLayerModelCompleter({ AI: ai } as unknown as Env);
  const byModelId = await runFrontLayerOpener(ai, DEEPSEEK_V41_FLASH_ID, "check my files", { completeModel });
  assert.equal(byModelId.fellBack, false);
  assert.equal(byModelId.text, "Checking your files now.");
  assert.equal(calls[0].model, DEEPSEEK_V41_FLASH_ID);
  assert.equal(calls[0].input.reasoning_effort, "none");
  assert.ok(Number(calls[0].input.max_tokens) >= 64);

  const byCatalogId = await runFrontLayerOpener(ai, "deepseek-v4.1-flash", "check my files");
  assert.equal(byCatalogId.fellBack, false);
  assert.equal(byCatalogId.text, "Checking your files now.");
  assert.equal(findModelLayerOption("deepseek-v4.1-flash")?.providerModel, DEEPSEEK_V41_FLASH_ID);
  assert.equal(calls[1].input.reasoning_effort, "none");
});

test("wrapWorkersAiBinding normalizes Think engine / AI SDK calls for DeepSeek V4.1 Flash", async () => {
  const seen: Array<{ model: string; input: Record<string, unknown> }> = [];
  const wrapped = wrapWorkersAiBinding({
    async run(model: string, input: Record<string, unknown>) {
      seen.push({ model, input });
      return { choices: [{ message: { content: "OK" } }] };
    },
  });

  await wrapped.run(DEEPSEEK_V41_FLASH_ID, { messages: [{ role: "user", content: "hi" }], reasoning_effort: "medium", stream: true });
  await wrapped.run(DEEPSEEK_V41_FLASH_ID, { messages: [{ role: "user", content: "hi" }], reasoning_effort: null });
  await wrapped.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", { messages: [{ role: "user", content: "hi" }], reasoning_effort: "medium" });

  assert.equal(seen[0].input.reasoning_effort, "high");
  assert.equal(seen[0].input.stream, true);
  assert.equal(seen[1].input.reasoning_effort, "none");
  assert.equal(seen[2].input.reasoning_effort, "medium");
  assert.deepEqual(workersAiNoReasoningInput(DEEPSEEK_V41_FLASH_ID), { reasoning_effort: "none" });
});

test("DeepSeek V4.1 Flash 1214 catalog, Pi choices, and predictive reply wiring stay aligned", () => {
  const entry = findModel(DEEPSEEK_V41_FLASH_ID);
  assert.ok(entry);
  assert.equal(entry.context, 1_048_576);
  assert.equal(entry.reasoning, true);
  assert.equal(entry.tools, true);
  assert.equal(entry.vision, true);
  assert.ok(PI_ENGINE_MODEL_CHOICES.some((choice) => choice.id === DEEPSEEK_V41_FLASH_ID && choice.provider === "cloudflare"));

  const agent = readFileSync(new URL("./pi-chat-agent.ts", import.meta.url), "utf8");
  assert.match(agent, /models\.setProvider\(wrapCloudflareProvider\(cloudflare, getModels\)\)/);
  assert.match(agent, /\.\.\.workersAiNoReasoningInput\(modelId\)/);
});
