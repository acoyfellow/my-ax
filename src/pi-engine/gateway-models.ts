import { createProvider, type MutableModels, type Provider } from "@earendil-works/pi-ai/models";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import type { Api, Model } from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { googleGenerativeAIApi } from "@earendil-works/pi-ai/api/google-generative-ai.lazy";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { gatewayConfig } from "../llm";
import {
  ANTHROPIC_DIRECT_BASE_URL,
  createFederatedFetch,
  getFederatedBinding,
  OIDC_MANAGED_API_KEY,
  OPENAI_DIRECT_BASE_URL,
  preferFederatedLlm,
} from "../oidc-bindings";
import type { Env, FederatedCredentialBinding } from "../types";
import {
  PI_ENGINE_MODEL_CHOICES,
  PI_OPENAI_GATEWAY_PROVIDER_ID,
  type PiModelChoice,
} from "./pi-model-choices";
import {
  buildPersistentReasoningPayload,
  isPersistentReasoningActive,
  wrapPersistentReasoningFetch,
  type PersistentOutputItem,
  type PersistentReasoningRuntime,
  type PersistentTranscriptMessage,
} from "./persistent-reasoning";

export const PI_GATEWAY_PROVIDER_ID = "myax-gateway";
export const PI_GATEWAY_MODEL_IDS = [
  "claude-opus-5-6",
  "claude-sonnet-5-6",
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-haiku-5-5",
  "claude-opus-5",
  "claude-sonnet-5",
  "claude-fable-5-2",
  "claude-fable-5-1",
] as const;
export const PI_ENGINE_GATEWAY_DEFAULT_MODEL = "claude-opus-5-6";
export { PI_OPENAI_GATEWAY_PROVIDER_ID };
export const PI_OPENAI_GATEWAY_MODEL_IDS = [
  "gpt-6.3-astra",
  "gpt-6.2-astra",
  "gpt-6.2-sol",
  "gpt-6.1-sol",
  "gpt-6.1-terra",
  "gpt-6-astra",
  "gpt-6-luna",
  "gpt-6-sol",
] as const;
export const OPENAI_GATEWAY_API_KEY_PLACEHOLDER = "gateway";
export const PI_GOOGLE_GATEWAY_PROVIDER_ID = "myax-gateway-google";
export const PI_GOOGLE_GATEWAY_MODEL_IDS = [
  "gemini-4-helium",
  "gemini-4-cobalt-m-eap",
  "gemini-4-neon",
  "gemini-4-hydrogen",
  "gemini-4-argon",
  "gemini-4-carbon",
] as const;
export const GOOGLE_GATEWAY_API_KEY_PLACEHOLDER = "gateway";

export function openaiGatewayBaseUrl(baseURL: string): string {
  const clean = baseURL.replace(/\/+$/, "");
  return /\/openai$/.test(clean) ? clean : `${clean}/openai`;
}

export function openaiGatewayHeaders(headers: Record<string, string>): Record<string, string> {
  return googleGatewayHeaders(headers);
}

function withoutPlaceholderOpenAIAuthorization(fetcher: typeof fetch): typeof fetch {
  return (input, init) => {
    const headers = new Headers(init?.headers);
    if (headers.get("authorization") === `Bearer ${OPENAI_GATEWAY_API_KEY_PLACEHOLDER}`) {
      headers.delete("authorization");
    }
    return fetcher(input, { ...init, headers });
  };
}

function buildOpenAIGatewayCatalog(baseUrl: string): Model<Api>[] {
  const upstream = openaiProvider().getModels();
  const byId = new Map(upstream.map((model) => [model.id, model]));
  const template = byId.get("gpt-6.2-astra") ?? byId.get("gpt-6-astra") ?? upstream[0];
  const out: Model<Api>[] = [];
  for (const id of PI_OPENAI_GATEWAY_MODEL_IDS) {
    const found = byId.get(id);
    if (found) {
      out.push({ ...found, provider: PI_OPENAI_GATEWAY_PROVIDER_ID, baseUrl });
    } else if (template) {
      const label = PI_ENGINE_MODEL_CHOICES.find((choice) => choice.id === id)?.label ?? id;
      out.push({
        ...template,
        id,
        name: label,
        contextWindow: Math.max(template.contextWindow ?? 0, 1_050_000),
        provider: PI_OPENAI_GATEWAY_PROVIDER_ID,
        baseUrl,
      });
    }
  }
  return out;
}

export function googleGatewayBaseUrl(baseURL: string): string {
  return /\/openai\/?$/.test(baseURL) ? baseURL.replace(/\/openai\/?$/, "/google-ai-studio/v1beta") : `${baseURL.replace(/\/$/, "")}/google-ai-studio/v1beta`;
}

export function googleGatewayHeaders(headers: Record<string, string>): Record<string, string> {
  const accessToken = Object.entries(headers).find(([name]) => name.toLowerCase() === "cf-access-token")?.[1];
  const bearer = Object.entries(headers).find(([name]) => name.toLowerCase() === "authorization")?.[1]?.replace(/^Bearer\s+/i, "");
  const token = accessToken ?? bearer;
  const rest = Object.fromEntries(Object.entries(headers).filter(([name]) => !["authorization", "cf-access-token"].includes(name.toLowerCase())));
  return token ? { ...rest, "cf-access-token": token } : rest;
}

export function anthropicGatewayBaseUrl(baseURL: string): string {
  return /\/openai\/?$/.test(baseURL) ? baseURL.replace(/\/openai\/?$/, "/anthropic") : baseURL.replace(/\/$/, "");
}

export function gatewayRequestHeaders(headers: Record<string, string>): Record<string, string> {
  const hasAuthorization = Object.keys(headers).some((name) => name.toLowerCase() === "authorization");
  if (hasAuthorization) return headers;
  const accessToken = Object.entries(headers).find(([name]) => name.toLowerCase() === "cf-access-token")?.[1];
  return accessToken ? { ...headers, authorization: `Bearer ${accessToken}` } : headers;
}

export type GatewayInstallOptions = {
  persistentReasoning?: PersistentReasoningRuntime;
};

function buildAnthropicGatewayCatalog(baseUrl: string): Model<Api>[] {
  const upstream = anthropicProvider().getModels();
  const byId = new Map(upstream.map((model) => [model.id, model]));
  const opusTemplate = byId.get("claude-opus-5-5") ?? byId.get("claude-opus-5") ?? upstream[0];
  const sonnetTemplate = byId.get("claude-sonnet-5-5") ?? byId.get("claude-sonnet-5") ?? opusTemplate;
  const out: Model<Api>[] = [];
  for (const id of PI_GATEWAY_MODEL_IDS) {
    const found = byId.get(id);
    if (found) {
      out.push({ ...found, provider: PI_GATEWAY_PROVIDER_ID, baseUrl });
    } else {
      const template = id.includes("sonnet") ? sonnetTemplate : opusTemplate;
      if (template) {
        const label = PI_ENGINE_MODEL_CHOICES.find((choice) => choice.id === id)?.label ?? id;
        out.push({
          ...template,
          id,
          name: label,
          contextWindow: Math.max(template.contextWindow ?? 0, 1_000_000),
          provider: PI_GATEWAY_PROVIDER_ID,
          baseUrl,
        });
      }
    }
  }
  return out;
}

export function installFederatedAnthropicModels(models: MutableModels, binding: FederatedCredentialBinding): boolean {
  const catalog = buildAnthropicGatewayCatalog(ANTHROPIC_DIRECT_BASE_URL);
  if (!catalog.length) return false;
  const federatedFetch = createFederatedFetch(binding);
  const baseProvider: Provider = createProvider({
    id: PI_GATEWAY_PROVIDER_ID,
    name: "Anthropic (OIDC federated)",
    baseUrl: ANTHROPIC_DIRECT_BASE_URL,
    auth: {
      apiKey: {
        name: "Anthropic (OIDC federated)",
        resolve: async () => ({ auth: { apiKey: OIDC_MANAGED_API_KEY }, source: "oidc-federated" }),
      },
    },
    models: catalog,
    api: anthropicMessagesApi(),
  });
  models.setProvider(withRefusalFallback({
    ...baseProvider,
    getModels: () => baseProvider.getModels(),
    streamSimple: (model, context, streamOptions) =>
      baseProvider.streamSimple(model, context, {
        ...streamOptions,
        fetch: streamOptions?.fetch ?? federatedFetch,
      }),
  }));
  return true;
}

export function installFederatedOpenAIModels(
  models: MutableModels,
  binding: FederatedCredentialBinding,
  installOptions?: GatewayInstallOptions,
): boolean {
  const catalog = buildOpenAIGatewayCatalog(OPENAI_DIRECT_BASE_URL);
  if (!catalog.length) return false;
  const federatedFetch = createFederatedFetch(binding);
  const baseProvider = createProvider({
    id: PI_OPENAI_GATEWAY_PROVIDER_ID,
    name: "OpenAI (OIDC federated)",
    baseUrl: OPENAI_DIRECT_BASE_URL,
    auth: {
      apiKey: {
        name: "OpenAI (OIDC federated)",
        resolve: async () => ({ auth: { apiKey: OIDC_MANAGED_API_KEY }, source: "oidc-federated" }),
      },
    },
    models: catalog,
    api: openAIResponsesApi(),
  });
  models.setProvider({
    ...baseProvider,
    getModels: () => baseProvider.getModels(),
    streamSimple: (model, context, options) => {
      const baseFetch = options?.fetch ?? federatedFetch;
      const persistent = installOptions?.persistentReasoning;
      if (!persistent || !isPersistentReasoningActive(persistent.isEnabled(), model.id)) {
        return baseProvider.streamSimple(model, context, {
          ...options,
          fetch: baseFetch,
        });
      }
      const doneItems = new Map<number, PersistentOutputItem>();
      const priorOnPayload = options?.onPayload;
      const priorOnProviderStreamEvent = options?.onProviderStreamEvent;
      const persistentFetch = wrapPersistentReasoningFetch(baseFetch, {
        onExpiredRejected: () => {
          persistent.markPendingRenewal("reasoning_deadline_exceeded");
        },
      });
      return baseProvider.streamSimple(model, context, {
        ...options,
        reasoning: undefined,
        fetch: persistentFetch,
        onPayload: async (rawPayload, targetModel) => {
          const upstreamPayload = priorOnPayload ? await priorOnPayload(rawPayload, targetModel) : undefined;
          const current = (upstreamPayload ?? rawPayload) as Record<string, unknown>;
          return buildPersistentReasoningPayload({
            params: current,
            messages: (context?.messages ?? []) as readonly PersistentTranscriptMessage[],
            modelId: targetModel.id,
            meta: persistent.readMeta(),
            readRecord: persistent.readRecord,
            now: persistent.now(),
          }).params;
        },
        onProviderStreamEvent: async (rawEvent, targetModel) => {
          await priorOnProviderStreamEvent?.(rawEvent, targetModel);
          if (!rawEvent || typeof rawEvent !== "object") return;
          const event = rawEvent as Record<string, unknown>;
          if (event.type === "response.output_item.done" && typeof event.output_index === "number" && event.item && typeof event.item === "object") {
            doneItems.set(event.output_index, structuredClone(event.item as PersistentOutputItem));
          } else if (event.type === "response.completed" || event.type === "response.incomplete") {
            persistent.recordResponse(event.response, doneItems);
          }
        },
      });
    },
  });
  return true;
}

export function installGatewayModels(models: MutableModels, env: Env, options?: GatewayInstallOptions): boolean {
  let config: { baseURL: string; headers: Record<string, string> } | null = null;
  try {
    config = gatewayConfig(env);
  } catch {
    config = null;
  }

  const federatedAnthropic = getFederatedBinding(env, "ANTHROPIC");
  const federatedOpenAI = getFederatedBinding(env, "OPENAI");
  const preferFederated = preferFederatedLlm(env);

  let installedAny = false;
  if (federatedAnthropic && (!config || preferFederated)) {
    if (installFederatedAnthropicModels(models, federatedAnthropic)) installedAny = true;
  } else if (config) {
    const baseUrl = anthropicGatewayBaseUrl(config.baseURL);
    const headers = gatewayRequestHeaders(config.headers);
    const catalog = buildAnthropicGatewayCatalog(baseUrl);
    if (catalog.length) {
      models.setProvider(withRefusalFallback(createProvider({
        id: PI_GATEWAY_PROVIDER_ID,
        name: "My AX gateway",
        baseUrl,
        auth: { apiKey: { name: "My AX gateway", resolve: async () => ({ auth: { headers }, source: "gateway" }) } },
        models: catalog,
        api: anthropicMessagesApi(),
      })));
      installedAny = true;
    }
  }

  if (federatedOpenAI && (!config || preferFederated)) {
    if (installFederatedOpenAIModels(models, federatedOpenAI, options)) installedAny = true;
  } else if (config) {
    if (installOpenAIGatewayModels(models, config, options)) installedAny = true;
  }

  if (config && installGoogleGatewayModels(models, config)) {
    installedAny = true;
  }
  return installedAny;
}

export function installOpenAIGatewayModels(
  models: MutableModels,
  config: { baseURL: string; headers: Record<string, string> },
  installOptions?: GatewayInstallOptions,
): boolean {
  const baseUrl = openaiGatewayBaseUrl(config.baseURL);
  const headers = openaiGatewayHeaders(config.headers);
  const catalog = buildOpenAIGatewayCatalog(baseUrl);
  if (!catalog.length) return false;
  const baseProvider = createProvider({
    id: PI_OPENAI_GATEWAY_PROVIDER_ID,
    name: "My AX gateway (OpenAI)",
    baseUrl,
    auth: {
      apiKey: {
        name: "My AX gateway (OpenAI)",
        resolve: async () => ({
          auth: { apiKey: OPENAI_GATEWAY_API_KEY_PLACEHOLDER, headers },
          source: "gateway",
        }),
      },
    },
    models: catalog,
    api: openAIResponsesApi(),
  });
  models.setProvider({
    ...baseProvider,
    getModels: () => baseProvider.getModels(),
    streamSimple: (model, context, options) => {
      const baseFetch = withoutPlaceholderOpenAIAuthorization(options?.fetch ?? globalThis.fetch);
      const persistent = installOptions?.persistentReasoning;
      if (!persistent || !isPersistentReasoningActive(persistent.isEnabled(), model.id)) {
        return baseProvider.streamSimple(model, context, {
          ...options,
          fetch: baseFetch,
        });
      }
      const doneItems = new Map<number, PersistentOutputItem>();
      const priorOnPayload = options?.onPayload;
      const priorOnProviderStreamEvent = options?.onProviderStreamEvent;
      const persistentFetch = wrapPersistentReasoningFetch(baseFetch, {
        onExpiredRejected: () => {
          const updated = persistent.markPendingRenewal("reasoning_deadline_exceeded");
          console.info("astra_persistent_deadline_renewal_queued", {
            model: model.id,
            deadline: updated.deadline,
          });
        },
      });
      return baseProvider.streamSimple(model, context, {
        ...options,
        reasoning: undefined,
        fetch: persistentFetch,
        onPayload: async (rawPayload, targetModel) => {
          const upstreamPayload = priorOnPayload ? await priorOnPayload(rawPayload, targetModel) : undefined;
          const current = (upstreamPayload ?? rawPayload) as Record<string, unknown>;
          const transformed = buildPersistentReasoningPayload({
            params: current,
            messages: (context?.messages ?? []) as readonly PersistentTranscriptMessage[],
            modelId: targetModel.id,
            meta: persistent.readMeta(),
            readRecord: persistent.readRecord,
            now: persistent.now(),
          });
          console.info("astra_persistent_request", {
            model: targetModel.id,
            replayedResponses: transformed.replayedResponses,
            renewalAppended: transformed.renewalAppended,
            inputCount: Array.isArray(transformed.params.input) ? transformed.params.input.length : 0,
            toolCount: Array.isArray(transformed.params.tools) ? transformed.params.tools.length : 0,
          });
          return transformed.params;
        },
        onProviderStreamEvent: async (rawEvent, targetModel) => {
          await priorOnProviderStreamEvent?.(rawEvent, targetModel);
          if (!rawEvent || typeof rawEvent !== "object") return;
          const event = rawEvent as Record<string, unknown>;
          if (event.type === "response.output_item.done" && typeof event.output_index === "number" && event.item && typeof event.item === "object") {
            doneItems.set(event.output_index, structuredClone(event.item as PersistentOutputItem));
          } else if (event.type === "response.completed" || event.type === "response.incomplete") {
            const updated = persistent.recordResponse(event.response, doneItems);
            console.info("astra_persistent_response", {
              model: targetModel.id,
              responseId: updated.lastResponseId,
              status: updated.lastStatus,
              incompleteReason: updated.lastIncompleteReason,
              deadline: updated.deadline,
              deadlineReason: updated.deadlineReason,
              outputCount: updated.lastOutputCount,
            });
          }
        },
      });
    },
  });
  return true;
}

function buildGoogleGatewayCatalog(baseUrl: string): Model<Api>[] {
  const upstream = googleProvider().getModels();
  const byId = new Map(upstream.map((model) => [model.id, model]));
  const template = byId.get("gemini-4-neon") ?? byId.get("gemini-4-hydrogen") ?? upstream[0];
  const out: Model<Api>[] = [];
  for (const id of PI_GOOGLE_GATEWAY_MODEL_IDS) {
    const found = byId.get(id);
    if (found) {
      out.push({ ...found, provider: PI_GOOGLE_GATEWAY_PROVIDER_ID, baseUrl });
    } else if (template) {
      const label = PI_ENGINE_MODEL_CHOICES.find((choice) => choice.id === id)?.label ?? id;
      out.push({
        ...template,
        id,
        name: label,
        contextWindow: Math.max(template.contextWindow ?? 0, 1_048_576),
        provider: PI_GOOGLE_GATEWAY_PROVIDER_ID,
        baseUrl,
      });
    }
  }
  return out;
}

export function installGoogleGatewayModels(models: MutableModels, config: { baseURL: string; headers: Record<string, string> }): boolean {
  const baseUrl = googleGatewayBaseUrl(config.baseURL);
  const headers = googleGatewayHeaders(config.headers);
  const catalog = buildGoogleGatewayCatalog(baseUrl);
  if (!catalog.length) return false;
  models.setProvider(createProvider({
    id: PI_GOOGLE_GATEWAY_PROVIDER_ID,
    name: "My AX gateway (Google)",
    baseUrl,
    auth: { apiKey: { name: "My AX gateway (Google)", resolve: async () => ({ auth: { apiKey: GOOGLE_GATEWAY_API_KEY_PLACEHOLDER, headers }, source: "gateway" }) } },
    models: catalog,
    api: googleGenerativeAIApi(),
  }));
  return true;
}

export function gatewayModelWindows(): Array<{ provider: string; id: string; contextWindow: number }> {
  return [
    { provider: "cloudflare", id: "@cf/moonshotai/kimi-k3.1-pro", contextWindow: 1_048_576 },
    { provider: "cloudflare", id: "@cf/deepseek-ai/deepseek-v4.1-flash-1214", contextWindow: 1_048_576 },
    { provider: "cloudflare", id: "@cf/zai-org/glm-5.3-flash", contextWindow: 1_310_720 },
    { provider: "cloudflare", id: "@cf/qwen/qwen3.8-27b", contextWindow: 262_144 },
    { provider: "cloudflare", id: "@cf/thinkingmachines/inkling-2-small", contextWindow: 1_048_576 },
    { provider: "cloudflare", id: "@cf/google/gemma-4-26b-a4b-it", contextWindow: 131_072 },
    ...buildAnthropicGatewayCatalog("https://gateway.invalid/anthropic").map((model) => ({ provider: PI_GATEWAY_PROVIDER_ID, id: model.id, contextWindow: model.contextWindow })),
    ...buildOpenAIGatewayCatalog("https://gateway.invalid/openai").map((model) => ({ provider: PI_OPENAI_GATEWAY_PROVIDER_ID, id: model.id, contextWindow: model.contextWindow })),
    ...buildGoogleGatewayCatalog("https://gateway.invalid/google-ai-studio/v1beta").map((model) => ({ provider: PI_GOOGLE_GATEWAY_PROVIDER_ID, id: model.id, contextWindow: model.contextWindow })),
  ];
}

export { PI_ENGINE_MODEL_CHOICES, type PiModelChoice };

export const PI_REFUSAL_FALLBACK_CHAIN: Readonly<Record<string, string>> = {
  "claude-opus-5-6": "claude-opus-5-5",
  "claude-opus-5-5": "claude-opus-5",
  "claude-opus-5": "claude-sonnet-5-5",
};

export function isRefusal(message: { stopReason?: string; errorMessage?: string; content?: unknown[] }): boolean {
  if (message.stopReason !== "error") return false;
  return /usage policy|refus|violative/i.test(message.errorMessage ?? "");
}

function hasToolCall(message: { content?: unknown[] }): boolean {
  return Array.isArray(message.content) && message.content.some((block) => typeof block === "object" && block !== null && (block as { type?: unknown }).type === "toolCall");
}

export function refusalFallbackModel(modelId: string): string | undefined {
  return PI_REFUSAL_FALLBACK_CHAIN[modelId];
}

type StreamSimple = Provider["streamSimple"];

export function withRefusalFallback(provider: Provider): Provider {
  const streamWithFallback: StreamSimple = (model, context, options) => {
    const out = createAssistantMessageEventStream();
    void (async () => {
      let current: Model<Api> = model;
      for (;;) {
        const buffered: Parameters<typeof out.push>[0][] = [];
        let refused = false;
        for await (const event of provider.streamSimple(current, context, options)) {
          if (event.type === "error" && isRefusal(event.error) && !hasToolCall(event.error)) {
            const next = refusalFallbackModel(current.id);
            const nextModel = next ? provider.getModels().find((candidate) => candidate.id === next) : undefined;
            if (nextModel) {
              console.warn("pi_model_refusal_fallback", { from: current.id, to: nextModel.id });
              current = nextModel;
              refused = true;
              break;
            }
          }
          buffered.push(event);
          if (event.type !== "start") {
            for (const pending of buffered.splice(0)) out.push(pending);
          }
        }
        if (!refused) {
          for (const pending of buffered.splice(0)) out.push(pending);
          out.end();
          return;
        }
      }
    })().catch((error: unknown) => {
      console.error("pi_refusal_fallback_failed", { err: error instanceof Error ? error.message : String(error) });
      out.end();
    });
    return out;
  };
  return { ...provider, getModels: () => provider.getModels(), streamSimple: streamWithFallback };
}

const SETTINGS_MODEL_TO_PI: Readonly<Record<string, string>> = {
  "@cf/moonshotai/kimi-k3": "@cf/zai-org/glm-5.3",
  "@cf/moonshotai/kimi-k2.7-code": "@cf/zai-org/glm-5.3",
};

export function isGatewayProvider(provider: string | undefined): boolean {
  return (
    provider === PI_GATEWAY_PROVIDER_ID
    || provider === PI_OPENAI_GATEWAY_PROVIDER_ID
    || provider === PI_GOOGLE_GATEWAY_PROVIDER_ID
  );
}

export function resolvePiModelChoice(
  settingsModelId: string,
  options?: { gatewayAvailable?: boolean; fallbackProvider?: string; fallbackId?: string },
): PiModelChoice | undefined {
  const id = SETTINGS_MODEL_TO_PI[settingsModelId] ?? settingsModelId;
  const choice = PI_ENGINE_MODEL_CHOICES.find((candidate) => candidate.id === id);
  if (!choice) return undefined;
  if (options?.gatewayAvailable === false && isGatewayProvider(choice.provider)) {
    return {
      ...choice,
      provider: options.fallbackProvider ?? "cloudflare-workers-ai",
      id: options.fallbackId ?? "@cf/zai-org/glm-5.3",
    };
  }
  return choice;
}
