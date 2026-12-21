// Curated model catalog. The UI intentionally shows only the current usable
// set; provider plumbing is an implementation detail and never appears in the
// label. Availability is enforced by Workers AI or the configured gateway at
// call time — operators control which gateway model ids their users may access.

import type { Env } from "./types";
import { hasFederatedAnthropic, hasFederatedOpenAI } from "./oidc-bindings";

export type ModelRoute = "workers-ai" | "gateway-openai" | "gateway-anthropic" | "gateway-workers-ai" | "gateway-google";

export interface ModelEntry {
  id: string;
  route: ModelRoute;
  gateway?: "special";
  upstreamId?: string;
  owned_by: string;
  context: number;
  reasoning: boolean;
  tools: boolean;
  vision: boolean;
  label: string;
}

export const MODELS: ModelEntry[] = [
  {
    id: "openai-special/gpt-6-astra",
    upstreamId: "gpt-6-astra",
    gateway: "special",
    route: "gateway-openai",
    owned_by: "openai",
    context: 1_050_000,
    reasoning: true,
    tools: true,
    vision: true,
    label: "gpt-6-astra",
  },
  {
    id: "anthropic-fable/claude-fable-5-1",
    upstreamId: "claude-fable-5-1",
    gateway: "special",
    route: "gateway-anthropic",
    owned_by: "anthropic",
    context: 1_000_000,
    reasoning: false,
    tools: true,
    vision: true,
    label: "fable",
  },
  {
    id: "gpt-6.3-astra",
    route: "gateway-openai",
    owned_by: "openai",
    context: 1_050_000,
    reasoning: true,
    tools: true,
    vision: true,
    label: "GPT-6.3 Astra",
  },
  {
    id: "gpt-6.2-astra",
    route: "gateway-openai",
    owned_by: "openai",
    context: 1_050_000,
    reasoning: true,
    tools: true,
    vision: true,
    label: "GPT-6.2 Astra",
  },
  {
    id: "gpt-6.2-sol",
    route: "gateway-openai",
    owned_by: "openai",
    context: 1_050_000,
    reasoning: true,
    tools: true,
    vision: true,
    label: "GPT-6.2 Sol",
  },
  {
    id: "gpt-6.1-sol",
    route: "gateway-openai",
    owned_by: "openai",
    context: 1_050_000,
    reasoning: true,
    tools: true,
    vision: true,
    label: "GPT-6.1 Sol",
  },
  {
    id: "gpt-6.1-terra",
    route: "gateway-openai",
    owned_by: "openai",
    context: 1_050_000,
    reasoning: true,
    tools: true,
    vision: true,
    label: "GPT-6.1 Terra",
  },
  {
    id: "gpt-6-astra",
    route: "gateway-openai",
    owned_by: "openai",
    context: 1_050_000,
    reasoning: true,
    tools: true,
    vision: true,
    label: "GPT-6 Astra",
  },
  {
    id: "gpt-6-luna",
    route: "gateway-openai",
    owned_by: "openai",
    context: 1_050_000,
    reasoning: true,
    tools: true,
    vision: true,
    label: "GPT-6 Luna",
  },
  {
    id: "gpt-6-sol",
    route: "gateway-openai",
    owned_by: "openai",
    context: 1_050_000,
    reasoning: true,
    tools: true,
    vision: true,
    label: "GPT-6 Sol",
  },
  {
    id: "claude-opus-5-6",
    route: "gateway-anthropic",
    owned_by: "anthropic",
    context: 1_000_000,
    reasoning: true,
    tools: true,
    vision: true,
    label: "Opus 5.6",
  },
  {
    id: "claude-sonnet-5-6",
    route: "gateway-anthropic",
    owned_by: "anthropic",
    context: 1_000_000,
    reasoning: true,
    tools: true,
    vision: true,
    label: "Sonnet 5.6",
  },
  {
    id: "claude-sonnet-5-5",
    route: "gateway-anthropic",
    owned_by: "anthropic",
    context: 1_000_000,
    reasoning: true,
    tools: true,
    vision: true,
    label: "Sonnet 5.5",
  },
  {
    id: "claude-haiku-5-5",
    route: "gateway-anthropic",
    owned_by: "anthropic",
    context: 1_000_000,
    reasoning: true,
    tools: true,
    vision: true,
    label: "Haiku 5.5",
  },
  {
    id: "claude-sonnet-5",
    route: "gateway-anthropic",
    owned_by: "anthropic",
    context: 1_000_000,
    reasoning: true,
    tools: true,
    vision: true,
    label: "Sonnet 5",
  },
  {
    id: "claude-fable-5-2",
    route: "gateway-anthropic",
    owned_by: "anthropic",
    context: 1_000_000,
    reasoning: true,
    tools: true,
    vision: true,
    label: "Fable 5.2",
  },
  {
    id: "claude-fable-5-1",
    route: "gateway-anthropic",
    owned_by: "anthropic",
    context: 1_000_000,
    reasoning: true,
    tools: true,
    vision: true,
    label: "Fable 5.1",
  },
  {
    id: "claude-fable-5",
    route: "gateway-anthropic",
    owned_by: "anthropic",
    context: 1_000_000,
    reasoning: true,
    tools: true,
    vision: true,
    label: "Fable 5",
  },
  {
    id: "@cf/zai-org/glm-5.3-flash",
    route: "gateway-workers-ai",
    owned_by: "zai",
    context: 1_310_720,
    reasoning: true,
    tools: true,
    vision: false,
    label: "GLM 5.3 Flash",
  },
  {
    id: "@cf/moonshotai/kimi-k3.1-pro",
    route: "workers-ai",
    owned_by: "moonshotai",
    context: 1_048_576,
    reasoning: true,
    tools: true,
    vision: true,
    label: "Kimi K3.1 Pro",
  },
  {
    id: "@cf/moonshotai/kimi-k3",
    route: "gateway-workers-ai",
    owned_by: "moonshotai",
    context: 1_048_576,
    reasoning: true,
    tools: true,
    vision: true,
    label: "Kimi K3",
  },
  {
    id: "@cf/qwen/qwen3.8-27b",
    route: "workers-ai",
    owned_by: "qwen",
    context: 262_144,
    reasoning: true,
    tools: true,
    vision: false,
    label: "Qwen 3.8 27B",
  },
  {
    id: "@cf/thinkingmachines/inkling-2-small",
    route: "workers-ai",
    owned_by: "thinkingmachines",
    context: 1_048_576,
    reasoning: true,
    tools: true,
    vision: true,
    label: "Inkling 2 Small",
  },
  {
    id: "@cf/google/gemma-4-26b-a4b-it",
    route: "workers-ai",
    owned_by: "google",
    context: 131_072,
    reasoning: true,
    tools: true,
    vision: false,
    label: "Gemma 4 26B",
  },
  {
    id: "@cf/moonshotai/kimi-k2.7-code",
    route: "workers-ai",
    owned_by: "moonshotai",
    context: 262_144,
    reasoning: true,
    tools: true,
    vision: true,
    label: "Kimi K2.7 Code",
  },
  {
    id: "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
    route: "workers-ai",
    owned_by: "deepseek-ai",
    context: 1_048_576,
    reasoning: true,
    tools: true,
    vision: true,
    label: "DeepSeek V4.1 Flash 1214",
  },
  {
    id: "@cf/zai-org/glm-5.3",
    route: "workers-ai",
    owned_by: "zai",
    context: 1_310_720,
    reasoning: true,
    tools: true,
    vision: false,
    label: "GLM 5.3",
  },
  {
    id: "claude-opus-5-5",
    route: "gateway-anthropic",
    owned_by: "anthropic",
    context: 1_000_000,
    reasoning: true,
    tools: true,
    vision: true,
    label: "Opus 5.5",
  },
  {
    id: "claude-opus-5",
    route: "gateway-anthropic",
    owned_by: "anthropic",
    context: 1_000_000,
    reasoning: true,
    tools: true,
    vision: true,
    label: "Opus 5",
  },
  {
    id: "gemini-4-helium",
    route: "gateway-google",
    owned_by: "google",
    context: 1_048_576,
    reasoning: true,
    tools: true,
    vision: true,
    label: "Gemini 4 Helium",
  },
  {
    id: "gemini-4-cobalt-m-eap",
    route: "gateway-google",
    owned_by: "google",
    context: 1_048_576,
    reasoning: true,
    tools: true,
    vision: true,
    label: "Gemini 4 Cobalt M EAP",
  },
  {
    id: "gemini-4-neon",
    route: "gateway-google",
    owned_by: "google",
    context: 1_048_576,
    reasoning: true,
    tools: true,
    vision: true,
    label: "Gemini 4 Neon",
  },
  {
    id: "gemini-4-hydrogen",
    route: "gateway-google",
    owned_by: "google",
    context: 1_048_576,
    reasoning: true,
    tools: true,
    vision: true,
    label: "Gemini 4 Hydrogen",
  },
  {
    id: "gemini-4-argon",
    route: "gateway-google",
    owned_by: "google",
    context: 1_048_576,
    reasoning: true,
    tools: true,
    vision: true,
    label: "Gemini 4 Argon",
  },
  {
    id: "gemini-4-carbon",
    route: "gateway-google",
    owned_by: "google",
    context: 1_048_576,
    reasoning: true,
    tools: true,
    vision: true,
    label: "Gemini 4 Carbon",
  },
  {
    id: "claude-opus-4-8",
    route: "gateway-anthropic",
    owned_by: "anthropic",
    context: 1_000_000,
    reasoning: true,
    tools: true,
    vision: true,
    label: "Opus 4.8",
  },
  {
    id: "gpt-5.6-luna",
    route: "gateway-openai",
    owned_by: "openai",
    context: 400_000,
    reasoning: true,
    tools: true,
    vision: true,
    label: "GPT-5.6 Luna",
  },
  {
    id: "gpt-5.6-sol",
    route: "gateway-openai",
    owned_by: "openai",
    context: 400_000,
    reasoning: true,
    tools: true,
    vision: true,
    label: "GPT-5.6 Sol",
  },
  {
    id: "gpt-5.6-terra",
    route: "gateway-openai",
    owned_by: "openai",
    context: 400_000,
    reasoning: true,
    tools: true,
    vision: true,
    label: "GPT-5.6 Terra",
  },
];

// Gateway-less fallback default (public/OSS installs with no LLM gateway). The
// only routes such a build can run are the Workers-AI rows, so the constant
// default must stay a Workers-AI model or resolveAvailableModelId can never heal
// a pinned/absent model to something runnable.
export const DEFAULT_MODEL_ID = "@cf/moonshotai/kimi-k2.7-code";

// Preferred default when the deployment HAS the LLM gateway (the employee/prod
// path). Routed through the AI gateway, so it inherits the transient 3021/429
// retry-with-backoff wrapper (see llm.ts createRetryFetch) that the raw
// Workers-AI binding path lacks — the Workers-AI default was failing ~half its
// turns on gateway rate limits with no self-healing. gpt-5.6-terra is the
// low-cost/fast gateway model.
export const DEFAULT_GATEWAY_MODEL_ID = "claude-opus-5-6";

export function hasModelGateway(env: Env): boolean {
  const hasBearer = Boolean(env.LLM_GATEWAY_TOKEN?.trim());
  const hasServiceToken = Boolean(env.LLM_GATEWAY_SERVICE_TOKEN_ID?.trim() && env.LLM_GATEWAY_SERVICE_TOKEN_SECRET?.trim());
  return Boolean(env.LLM_GATEWAY_URL?.trim() && (hasBearer || hasServiceToken));
}

// Keep the catalog honest per installation. Workers AI rows are available in
// the public engine; gateway rows are visible only when the deployment supplied
// the private gateway URL and token needed to run them.
export function availableModels(env: Env): ModelEntry[] {
  const gateway = hasModelGateway(env);
  const federatedAnthropic = hasFederatedAnthropic(env);
  const federatedOpenAI = hasFederatedOpenAI(env);
  return MODELS.filter((model) => {
    if (model.route === "workers-ai") return true;
    if (model.gateway === "special") return Boolean(env.LLM_SPECIAL_GATEWAY_URL?.trim() && env.LLM_SPECIAL_GATEWAY_TOKEN?.trim());
    if (model.route === "gateway-anthropic") return gateway || federatedAnthropic;
    if (model.route === "gateway-openai") return gateway || federatedOpenAI;
    return gateway;
  });
}

export function defaultModelId(env: Env): string {
  if ((hasModelGateway(env) || hasFederatedAnthropic(env)) && availableModels(env).some((model) => model.id === DEFAULT_GATEWAY_MODEL_ID)) {
    return DEFAULT_GATEWAY_MODEL_ID;
  }
  return DEFAULT_MODEL_ID;
}

export function findModel(id: string): ModelEntry | undefined {
  return MODELS.find((model) => model.id === id);
}

/** Resolve a requested model id to a usable catalog entry. A stale or removed
 * id (e.g. a churned alpha model still pinned in a session/Settings) heals to
 * the default instead of hard-failing every turn with model_not_found. */
function currentModelId(id: string | undefined): string | undefined {
  return id === "@cf/zai-org/glm-5.2" ? "@cf/zai-org/glm-5.3" : id;
}

export function resolveModelId(id: string | undefined): string {
  const current = currentModelId(id);
  return current && findModel(current) ? current : DEFAULT_MODEL_ID;
}

/** Resolve a model id against the models this installation can actually run.
 * A session pinned to a gateway model must heal when the gateway is absent,
 * otherwise every turn fails with a provider configuration error even though
 * the visible catalog correctly hides that model. */
export function resolveAvailableModelId(env: Env, id: string | undefined): string {
  const current = currentModelId(id);
  const requested = current && findModel(current);
  if (!requested) return defaultModelId(env);
  return availableModels(env).some((model) => model.id === requested.id) ? requested.id : defaultModelId(env);
}
