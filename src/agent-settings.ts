import { isKnownReplyModel, type ReplyStyle, type ReplyTiming } from "./predictive-reply";
import { sanitizeLayerIds } from "./model-layers";
import { resolvePiModelChoice } from "./pi-engine/gateway-models";
import { isPersistentReasoningActive } from "./pi-engine/persistent-reasoning";
import { sanitizeThinkingLevel, type ThinkingLevel } from "./pi-engine/thinking-level";

import { defaultContextPolicy, hasContextOverrides, sanitizeContextPolicy, type ContextPolicySettings } from "./context-management";
import { defaultCustomClassifierConfig, hasClassifierOverrides, sanitizeCustomClassifierConfig, type CustomClassifierConfig } from "./custom-classifier";
import { MAX_AGENT_INSTRUCTIONS_LENGTH } from "./agent-settings-limits";

export { MAX_AGENT_INSTRUCTIONS_LENGTH };

export type AgentSettings = {
  model: string | null;
  reasoning: ThinkingLevel | null;
  persistentReasoning: boolean;
  layers: string[] | null;
  instructions: string | null;
  showMetrics: boolean;
  replyStyle?: ReplyStyle;
  replyModel?: string | null;
  replyTiming?: ReplyTiming;
  context: ContextPolicySettings;
  classifier: CustomClassifierConfig;
};

export type GlobalSettings = {
  model?: string;
  reasoning?: string;
  layers?: unknown;
};

export type EffectiveSettings = {
  model: string | undefined;
  reasoning: ThinkingLevel | undefined;
  persistentReasoning: boolean;
  layers: string[];
  hasOverrides: boolean;
};

export function defaultAgentSettings(): AgentSettings {
  return {
    model: null,
    reasoning: null,
    persistentReasoning: false,
    layers: null,
    instructions: null,
    showMetrics: false,
    context: defaultContextPolicy(),
    classifier: defaultCustomClassifierConfig(),
  };
}

function sanitizeModel(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw) return null;
  return resolvePiModelChoice(raw) ? raw : null;
}

function sanitizeReplyModel(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const trimmed = raw.trim();
  if (isKnownReplyModel(trimmed) || resolvePiModelChoice(trimmed)) return trimmed;
  return null;
}

function sanitizeInstructions(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_AGENT_INSTRUCTIONS_LENGTH) return null;
  return trimmed;
}

export function sanitizeAgentSettings(raw: unknown): AgentSettings {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    model: sanitizeModel(source.model),
    reasoning: sanitizeThinkingLevel(source.reasoning) ?? null,
    persistentReasoning: source.persistentReasoning === true,
    layers: Array.isArray(source.layers) ? sanitizeLayerIds(source.layers) : null,
    instructions: sanitizeInstructions(source.instructions),
    showMetrics: source.showMetrics === true,
    ...(source.replyStyle === "semantic" || source.replyStyle === "short" || source.replyStyle === "next-step" || source.replyStyle === "off"
      ? { replyStyle: source.replyStyle }
      : {}),
    ...(sanitizeReplyModel(source.replyModel) ? { replyModel: sanitizeReplyModel(source.replyModel) } : {}),
    ...(source.replyTiming === "streaming" || source.replyTiming === "after-turn" ? { replyTiming: source.replyTiming } : {}),
    context: sanitizeContextPolicy(source.context),
    classifier: sanitizeCustomClassifierConfig(source.classifier),
  };
}

export function hasAgentOverrides(settings: AgentSettings): boolean {
  return (
    settings.model !== null ||
    settings.reasoning !== null ||
    settings.persistentReasoning ||
    settings.layers !== null ||
    settings.instructions !== null ||
    settings.showMetrics ||
    settings.replyStyle !== undefined ||
    Boolean(settings.replyModel) ||
    settings.replyTiming !== undefined ||
    hasContextOverrides(settings.context) ||
    hasClassifierOverrides(settings.classifier)
  );
}

export function resolveEffectiveSettings(agent: AgentSettings, global: GlobalSettings): EffectiveSettings {
  const model = agent.model ?? (global.model || undefined);
  return {
    model,
    reasoning: agent.reasoning ?? sanitizeThinkingLevel(global.reasoning),
    persistentReasoning: isPersistentReasoningActive(agent.persistentReasoning, model),
    layers: agent.layers ?? sanitizeLayerIds(global.layers),
    hasOverrides: hasAgentOverrides(agent),
  };
}

export function combineInstructions(ownerInstructions: string, agent: AgentSettings): string {
  if (!agent.instructions) return ownerInstructions;
  return `${ownerInstructions}\n\nAgent-specific instructions:\n${agent.instructions}`;
}
