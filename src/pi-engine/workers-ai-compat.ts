import type { Api, Model, Provider, SimpleStreamOptions, StreamOptions } from "@earendil-works/pi-ai";

export const DEEPSEEK_V41_FLASH_ID = "@cf/deepseek-ai/deepseek-v4.1-flash-1214";
export const INKLING_2_SMALL_ID = "@cf/thinkingmachines/inkling-2-small";

export type DeepSeekV41ReasoningEffort = "none" | "low" | "high" | "max";

export const DEEPSEEK_V41_THINKING_LEVEL_MAP: Readonly<Record<string, DeepSeekV41ReasoningEffort>> = {
  off: "none",
  none: "none",
  minimal: "low",
  low: "low",
  medium: "high",
  high: "max",
  xhigh: "max",
  max: "max",
};

export function isDeepSeekV41Flash(modelId: string | null | undefined): boolean {
  return modelId === DEEPSEEK_V41_FLASH_ID || (typeof modelId === "string" && modelId.startsWith("@cf/deepseek-ai/deepseek-v4.1-flash"));
}

export function normalizeDeepSeekReasoningEffort(effort: unknown): DeepSeekV41ReasoningEffort | undefined {
  if (effort === null) return "none";
  if (typeof effort !== "string") return undefined;
  switch (effort.trim().toLowerCase()) {
    case "none":
    case "off":
      return "none";
    case "minimal":
    case "low":
      return "low";
    case "medium":
    case "high":
      return "high";
    case "xhigh":
    case "max":
      return "max";
    default:
      return undefined;
  }
}

export function mapPiReasoningToDeepSeekEffort(level: unknown): DeepSeekV41ReasoningEffort | undefined {
  if (level === null) return "none";
  if (typeof level !== "string") return undefined;
  return DEEPSEEK_V41_THINKING_LEVEL_MAP[level.trim().toLowerCase()];
}

export function workersAiNoReasoningInput(modelId: string): Record<string, unknown> {
  if (isDeepSeekV41Flash(modelId) || modelId === INKLING_2_SMALL_ID) {
    return { reasoning_effort: "none" };
  }
  return {};
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function normalizeWorkersAiPayload(
  modelId: string,
  payload: unknown,
  piReasoningLevel?: unknown,
): unknown {
  if (!isDeepSeekV41Flash(modelId) || !isPlainRecord(payload)) return payload;

  let nextEffort: DeepSeekV41ReasoningEffort | undefined;
  if (piReasoningLevel !== undefined) {
    nextEffort = mapPiReasoningToDeepSeekEffort(piReasoningLevel);
  }
  if (nextEffort === undefined && "reasoning_effort" in payload) {
    nextEffort = normalizeDeepSeekReasoningEffort(payload.reasoning_effort);
  }

  const kwargs = isPlainRecord(payload.chat_template_kwargs) ? payload.chat_template_kwargs : null;
  if (nextEffort === undefined && kwargs?.enable_thinking === false) {
    nextEffort = "none";
  }

  if (nextEffort === undefined && !("reasoning_effort" in payload)) {
    return payload;
  }

  const out: Record<string, unknown> = { ...payload };
  if (nextEffort !== undefined) {
    out.reasoning_effort = nextEffort;
  } else if ("reasoning_effort" in out) {
    delete out.reasoning_effort;
  }

  if (nextEffort === "none" && kwargs && kwargs.enable_thinking === false) {
    const restKwargs = { ...kwargs };
    delete restKwargs.enable_thinking;
    if (Object.keys(restKwargs).length === 0) {
      delete out.chat_template_kwargs;
    } else {
      out.chat_template_kwargs = restKwargs;
    }
  }

  return out;
}

type StreamOptionsWithReasoning = (StreamOptions | SimpleStreamOptions) & {
  reasoning?: unknown;
  reasoningEffort?: unknown;
};

function wrapOptionsForWorkersAi<T extends StreamOptionsWithReasoning | undefined>(
  model: Model<Api>,
  options: T,
): T {
  if (!isDeepSeekV41Flash(model.id)) return options;
  const base = (options ?? {}) as StreamOptionsWithReasoning;
  const requestedLevel = base.reasoning !== undefined ? base.reasoning : base.reasoningEffort;
  const prevOnPayload = base.onPayload;
  return {
    ...base,
    onPayload: async (payload: unknown, targetModel: Model<Api>) => {
      const normalized = normalizeWorkersAiPayload(targetModel.id, payload, requestedLevel);
      if (!prevOnPayload) return normalized;
      const custom = await prevOnPayload(normalized, targetModel);
      return custom === undefined ? normalized : normalizeWorkersAiPayload(targetModel.id, custom);
    },
  } as T;
}

export function wrapCloudflareProvider(
  provider: Provider,
  getModels: () => Model<Api>[],
): Provider {
  return {
    ...provider,
    getModels,
    stream: (model: Model<Api>, context: Parameters<Provider["stream"]>[1], options?: StreamOptions) =>
      provider.stream(model, context, wrapOptionsForWorkersAi(model, options)),
    streamSimple: (model: Model<Api>, context: Parameters<Provider["streamSimple"]>[1], options?: SimpleStreamOptions) =>
      provider.streamSimple(model, context, wrapOptionsForWorkersAi(model, options)),
  };
}

export function wrapWorkersAiBinding<T extends { run: (...args: any[]) => any }>(binding: T): T {
  return new Proxy(binding, {
    get(target, prop, receiver) {
      if (prop === "run") {
        return (model: string, input: unknown, ...rest: unknown[]) => {
          const normalized = normalizeWorkersAiPayload(model, input);
          return target.run(model, normalized, ...rest);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
