import { MODELS } from "./models";
import { PI_ENGINE_MODEL_CHOICES } from "./pi-engine/pi-model-choices";

export const MAX_MODEL_LAYERS = 3;
export const LAYER_OPENER_DEADLINE_MS = 1_200;
export const LAYER_MODEL_DEADLINE_MS = 12_000;
export const LAYER_ROUTER_DEADLINE_MS = 600;
/** How long a layer waits to hear the one before it. */
export const LAYER_HANDOFF_MS = 1_200;
export const FALLBACK_LAYER_OPENER = "On it.";
export const MODEL_LAYERS_STORAGE_KEY = "my-ax-model-layers";
export const FAST_ROUTED_MODEL_ID = "gemini-4-hydrogen";
export const SLOW_FLAGSHIP_MODEL_IDS: ReadonlySet<string> = new Set([
  "claude-opus-5-6",
  "claude-opus-5-5",
  "claude-opus-5",
  "gemini-4-neon",
  "gemini-4-carbon",
]);

export function isSlowFlagshipModel(modelId: string | null | undefined): boolean {
  if (!modelId) return false;
  const trimmed = modelId.trim();
  if (!trimmed) return false;
  const bare = trimmed.includes("/") ? trimmed.slice(trimmed.lastIndexOf("/") + 1) : trimmed;
  if (SLOW_FLAGSHIP_MODEL_IDS.has(trimmed) || SLOW_FLAGSHIP_MODEL_IDS.has(bare)) return true;
  if (/(flash|hydrogen|mini|haiku|fast|lite|nano)/i.test(bare)) return false;
  return /^(claude-(opus|sonnet|fable)|gemini-[\d.]+-(pro|neon|carbon)|gpt-[56]|o[134])/i.test(bare);
}

export type ModelLayerKind = "fixed" | "clef" | "clef-router" | "clairic" | "chat" | "model";

export type ModelLayerOption = {
  readonly id: string;
  readonly label: string;
  readonly providerModel: string;
  readonly kind: ModelLayerKind;
  readonly p50Ms: number;
  readonly fast: boolean;
  readonly maxTokens?: number;
  readonly extra?: Readonly<Record<string, unknown>>;
};

export const MODEL_LAYER_OPTIONS: readonly ModelLayerOption[] = [
  { id: "fixed", label: "Fixed line + icon ack · 0.0s", providerModel: "none", kind: "fixed", p50Ms: 0, fast: true },
  { id: "clef-2", label: "Clef-2 (topic opener) · 0.13s p50", providerModel: "@cf/cloudflare/clef-2", kind: "clef", p50Ms: 125, fast: true },
  { id: "clef-2-router", label: "Clef-2 Router (opener + fast tier) · 0.14s", providerModel: "@cf/cloudflare/clef-2", kind: "clef-router", p50Ms: 140, fast: true },
  { id: "clef-omni", label: "Clef Omni (30B MoE) · 0.16s p50", providerModel: "@cf/cloudflare/clef-omni", kind: "clef", p50Ms: 160, fast: true },
  { id: "clef-flash", label: "Clef Flash (topic opener) · 0.15s p50", providerModel: "@cf/cloudflare/clef-flash", kind: "clef", p50Ms: 150, fast: true },
  { id: "clef-router", label: "Clef Flash Router (opener + fast tier) · 0.18s", providerModel: "@cf/cloudflare/clef-flash", kind: "clef-router", p50Ms: 180, fast: true },
  { id: "clef", label: "Clef (topic opener) · 0.20s p50", providerModel: "@cf/cloudflare/clef", kind: "clef", p50Ms: 200, fast: true },
  { id: "llama-3.1-8b", label: "Llama 3.1 8B Fast · 0.25s p50", providerModel: "@cf/meta/llama-3.1-8b-instruct-fast", kind: "chat", p50Ms: 250, fast: true, maxTokens: 32 },
  { id: "clairic-flash", label: "Clairic Flash (slot filler) · 0.30s p50", providerModel: "@cf/cloudflare/clairic-flash", kind: "clairic", p50Ms: 300, fast: true },
  { id: "clairic", label: "Clairic (slot filler) · 0.34s p50", providerModel: "@cf/cloudflare/clairic", kind: "clairic", p50Ms: 340, fast: true },
  { id: "phonellm-mini", label: "PhoneLLM Mini (guarded) · 0.37s p50", providerModel: "@cf/daily-co/phonellm-mini-alpha-2", kind: "chat", p50Ms: 370, fast: true, maxTokens: 32 },
  { id: "mistral-small-3.1", label: "Mistral Small 3.1 24B · 0.46s p50", providerModel: "@cf/mistralai/mistral-small-3.1-24b-instruct", kind: "chat", p50Ms: 460, fast: true, maxTokens: 32 },
  { id: "llama-3.3-70b", label: "Llama 3.3 70B Fast · 0.50s p50", providerModel: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", kind: "chat", p50Ms: 500, fast: true, maxTokens: 32 },
  { id: "gemma-4-26b", label: "Gemma 4 26B · timeout", providerModel: "@cf/google/gemma-4-26b-a4b-it", kind: "chat", p50Ms: 1200, fast: false, maxTokens: 32 },
  { id: "granite-4-micro", label: "Granite 4 Micro · timeout", providerModel: "@cf/ibm-granite/granite-4.0-h-micro", kind: "chat", p50Ms: 1200, fast: false, maxTokens: 32 },
  { id: "inkling-2-small", label: "Inkling 2 Small · timeout", providerModel: "@cf/thinkingmachines/inkling-2-small", kind: "chat", p50Ms: 1200, fast: false, maxTokens: 400, extra: { reasoning_effort: "none" } },
  { id: "deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash 1214 · opener", providerModel: "@cf/deepseek-ai/deepseek-v4.1-flash-1214", kind: "chat", p50Ms: 650, fast: false, maxTokens: 64, extra: { reasoning_effort: "none" } },
  { id: "gpt-oss-20b", label: "GPT-OSS 20B · timeout", providerModel: "@cf/openai/gpt-oss-20b", kind: "chat", p50Ms: 1200, fast: false, maxTokens: 300 },
];

export const VERIFIED_LAYER_OPTIONS: readonly ModelLayerOption[] = MODEL_LAYER_OPTIONS.filter((option) => option.fast);

const SEEN_CATALOG_MODEL_IDS = new Set<string>(MODEL_LAYER_OPTIONS.map((option) => option.id));
export const MODEL_LAYER_GATEWAY_OPTIONS: readonly ModelLayerOption[] = (() => {
  const out: ModelLayerOption[] = [];
  const pushModel = (id: string, label: string) => {
    if (!id || SEEN_CATALOG_MODEL_IDS.has(id)) return;
    SEEN_CATALOG_MODEL_IDS.add(id);
    out.push({ id, label, providerModel: id, kind: "model", p50Ms: 1200, fast: false, maxTokens: 48 });
  };
  for (const choice of PI_ENGINE_MODEL_CHOICES) pushModel(choice.id, choice.label);
  for (const model of MODELS) pushModel(model.id, model.label);
  return out;
})();

export const ALL_MODEL_LAYER_OPTIONS: readonly ModelLayerOption[] = [
  ...VERIFIED_LAYER_OPTIONS,
  ...MODEL_LAYER_GATEWAY_OPTIONS,
];

export const DEFAULT_LAYER_IDS: readonly string[] = ["clef-flash", "clairic-flash", "llama-3.1-8b"];

const OPTIONS_BY_ID = new Map(
  [...MODEL_LAYER_OPTIONS, ...MODEL_LAYER_GATEWAY_OPTIONS].map((option) => [option.id, option]),
);

export function findModelLayerOption(id: string | undefined): ModelLayerOption | undefined {
  return id ? OPTIONS_BY_ID.get(id) : undefined;
}

export type ModelLayersConfig = {
  count: number;
  layers: string[];
  showMetrics: boolean;
};

export function defaultModelLayersConfig(): ModelLayersConfig {
  return { count: 0, layers: [...DEFAULT_LAYER_IDS], showMetrics: false };
}

export function sanitizeModelLayersConfig(raw: unknown): ModelLayersConfig {
  const base = defaultModelLayersConfig();
  if (!raw || typeof raw !== "object") return base;
  const record = raw as { count?: unknown; layers?: unknown; showMetrics?: unknown };
  const rawCount = typeof record.count === "number" && Number.isFinite(record.count) ? Math.trunc(record.count) : 0;
  const count = Math.max(0, Math.min(MAX_MODEL_LAYERS, rawCount));
  const inputLayers = Array.isArray(record.layers) ? record.layers : [];
  const layers = DEFAULT_LAYER_IDS.map((fallback, index) => {
    const candidate = typeof inputLayers[index] === "string" ? inputLayers[index] : "";
    return OPTIONS_BY_ID.has(candidate) ? candidate : fallback;
  });
  return { count, layers, showMetrics: record.showMetrics === true };
}

const CLEF_ROUTER_IDS = new Set(["clef-router", "clef-2-router"]);
const CLEF_REDUNDANT_WITH_ROUTER_IDS = new Set(["clef", "clef-2"]);

export function dedupeLayerIds(layerIds: readonly string[]): string[] {
  const hasRouter = layerIds.some((id) => CLEF_ROUTER_IDS.has(id));
  const hasFlashRouter = layerIds.includes("clef-router");
  const seen = new Set<string>();
  let keptRouter = false;
  const out: string[] = [];
  for (const id of layerIds) {
    if (out.length >= MAX_MODEL_LAYERS) break;
    if (!OPTIONS_BY_ID.has(id) || seen.has(id)) continue;
    if (CLEF_ROUTER_IDS.has(id)) {
      if (keptRouter) continue;
      keptRouter = true;
    } else if (hasRouter && (CLEF_REDUNDANT_WITH_ROUTER_IDS.has(id) || (hasFlashRouter && id === "clef-flash"))) {
      continue;
    }
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function sanitizeLayerIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const valid: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && OPTIONS_BY_ID.has(item)) valid.push(item);
  }
  return dedupeLayerIds(valid);
}

export function activeLayerIds(config: ModelLayersConfig): string[] {
  return dedupeLayerIds(config.layers.slice(0, Math.max(0, Math.min(MAX_MODEL_LAYERS, config.count))));
}

export const MYAX_OPENER_TOPICS: Readonly<Record<string, string>> = {
  files: "Checking your files now.",
  computer: "Looking at your computer now.",
  web: "Checking the web now.",
  widgets: "Working on that view now.",
  schedule: "Checking your schedule now.",
  memory: "Checking my notes now.",
  other: "On it, looking now.",
};

export const MYAX_TOPIC_CRITERIA: Readonly<Record<string, string>> = {
  files: "Reading, changing or fixing code, files, a repo, an app feature or a bug",
  computer: "The user's own machine: its speed, apps, terminal, windows or processes",
  web: "Finding something online: news, papers, prices, a website or public facts",
  widgets: "Making or changing a visual: a widget, dashboard, chart, animation or page layout",
  schedule: "Calendar, meetings, reminders or recurring jobs",
  memory: "Something said, decided or saved in an earlier conversation",
  other: "Anything else, including a short reply such as yes, a greeting, or a general question",
};

export const MYAX_TOPIC_REACTIONS: Readonly<Record<string, string>> = {
  files: "📁",
  computer: "💻",
  web: "🌐",
  widgets: "🎨",
  schedule: "📅",
  memory: "🧠",
  other: "👀",
};

export function reactionForTool(toolName: string): string {
  const name = (toolName || "").toLowerCase();
  if (name === "ask_user") return "✋";
  if (name === "exec" || name.startsWith("machinectl") || name === "work_code") return "💻";
  if (name.startsWith("browser") || name === "web_search") return "🌐";
  if (name.includes("widget") || name.includes("artifact")) return "🎨";
  if (name.includes("job")) return "📅";
  if (name.includes("memory") || name.includes("conversation")) return "🧠";
  return "🔧";
}

export const REACTION_ACK_MIN_MS = 100;
export const REACTION_ACK_MAX_MS = 200;

export type ReactionIconName =
  | "eye"
  | "rocket"
  | "wrench"
  | "palette"
  | "flask"
  | "search"
  | "eraser"
  | "calendar"
  | "send"
  | "terminal"
  | "hammer"
  | "brain"
  | "hand"
  | "thumb"
  | "image"
  | "folder"
  | "globe"
  | "hand-stop"
  | "zap"
  | "check"
  | "alert"
  | "stop";

const REACTION_ICON_MAP: Readonly<Record<string, ReactionIconName>> = {
  "👀": "eye",
  "🚀": "rocket",
  "🔧": "wrench",
  "🎨": "palette",
  "🧪": "flask",
  "🔍": "search",
  "🧹": "eraser",
  "📅": "calendar",
  "📣": "send",
  "💻": "terminal",
  "🛠️": "hammer",
  "🧠": "brain",
  "👋": "hand",
  "👍": "thumb",
  "🖼️": "image",
  "📁": "folder",
  "🌐": "globe",
  "✋": "hand-stop",
  "⚡": "zap",
  "✅": "check",
  "⚠️": "alert",
  "⏹️": "stop",
};

export function reactionIconName(reaction: string): ReactionIconName {
  return REACTION_ICON_MAP[reaction] ?? "eye";
}

export function reactionAckDelayMs(random: () => number = Math.random): number {
  const unit = Math.max(0, Math.min(0.999999, Number.isFinite(random()) ? random() : 0.5));
  return REACTION_ACK_MIN_MS + Math.floor(unit * (REACTION_ACK_MAX_MS - REACTION_ACK_MIN_MS + 1));
}

const PROMPT_REACTIONS: ReadonlyArray<{ pattern: RegExp; emoji: string; label: string }> = [
  { pattern: /\b(ship|deploy|push|publish|release|rollout|prod)\b/i, emoji: "🚀", label: "shipping" },
  { pattern: /\b(fix|bug|error|broken|crash|fail|debug|overlap|clip|bleed|issue)\b/i, emoji: "🔧", label: "fixing" },
  { pattern: /\b(design|ui|css|layout|style|theme|color|icon|widget|tile|sidebar|modal|responsive|emoji)\b/i, emoji: "🎨", label: "designing" },
  { pattern: /\b(test|verify|benchmark|measure|eval|speed|latency|audit|proof)\b/i, emoji: "🧪", label: "testing" },
  { pattern: /\b(search|find|lookup|grep|inspect|check|dig|scan|where)\b/i, emoji: "🔍", label: "looking" },
  { pattern: /\b(delete|remove|clean|prune|clear|wipe|reset|teardown)\b/i, emoji: "🧹", label: "cleaning" },
  { pattern: /\b(schedule|cron|recurring|remind|daily|weekly|alarm|timer)\b/i, emoji: "📅", label: "scheduling" },
  { pattern: /\b(email|notify|send|call|voice|speak|audio|mic)\b/i, emoji: "📣", label: "sending" },
  { pattern: /\b(run|shell|terminal|command|restart|kill|stop|laptop|machine|cmux|dev)\b/i, emoji: "💻", label: "running" },
  { pattern: /\b(build|create|implement|add|write|refactor|code|script|branch|feature|upgrade)\b/i, emoji: "🛠️", label: "building" },
  { pattern: /\b(readme|docs?|explain|eli5|how|why|summar|compact|context|memory|think|plan)\b/i, emoji: "🧠", label: "thinking" },
  { pattern: /^(hi|hey|hello|yo|sup|good morning|morning)\b/i, emoji: "👋", label: "hey" },
  { pattern: /^(go|yup|yep|ye|yes|ok|okay|sure|nice|thanks|thx|cool|awesome|love|do it)\b/i, emoji: "👍", label: "on it" },
];

export function reactionForPrompt(prompt: string, hasAttachments = false): { emoji: string; label: string } {
  const trimmed = (prompt || "").trim();
  if (!trimmed) return hasAttachments ? { emoji: "🖼️", label: "looking" } : { emoji: "👀", label: "seen" };
  for (const rule of PROMPT_REACTIONS) {
    if (rule.pattern.test(trimmed)) return { emoji: rule.emoji, label: rule.label };
  }
  if (hasAttachments) return { emoji: "🖼️", label: "looking" };
  return { emoji: "👀", label: "seen" };
}

export const CLAIRIC_OPENER_ACTIONS = ["Checking", "Writing", "Building", "Fixing", "Running", "Searching"] as const;

const UNSAFE_OPENER_PATTERN =
  /\b(just\s+(ran|executed|finished|completed|updated|fixed|created|deleted|sent|checked)|already\s+(ran|executed|finished|completed|done|fixed|checked)|i['’]?ve\s+(ran|run|executed|finished|completed|updated|fixed|created|checked)|done[!.]?$|completed|executed|found\s+\d+)\b|\b\d+\b/i;

export function isSafeOpenerText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return !UNSAFE_OPENER_PATTERN.test(trimmed);
}

const FILLER_WORDS = new Set("a an and are at by detail for from how i if in into is it its me my now of on or our right that the this to up what when which why with you your".split(" "));

function subjectWords(line: string): string[] {
  const words = line.toLowerCase().replace(/’/g, "'").match(/[\p{L}\p{N}][\p{L}\p{N}.'-]*/gu) ?? [];
  return words
    .filter((word, index) => !(index === 0 && word.endsWith("ing")))
    .map((word) => word.replace(/[.'-]+$/, "").replace(/'s$/, "").replace(/([^s])s$/, "$1"))
    .filter((word) => word && !FILLER_WORDS.has(word) && word !== "looking");
}

/** True when a line names something the earlier lines did not. */
export function addsToEarlierLines(line: string, earlier: readonly string[]): boolean {
  if (!earlier.length) return true;
  const known = new Set(earlier.flatMap(subjectWords));
  return subjectWords(line).some((word) => !known.has(word));
}

export function sanitizeOpenerText(raw: string, maxWords = 8): string {
  const stripped = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, " ")
    .replace(/<\/?think>/gi, " ")
    .replace(/^["'`]+|["'`]+$/g, "");
  const line = stripped
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find((part) => part.length > 0) ?? "";
  if (!line) return "";
  const compact = line.replace(/\s+/g, " ").trim();
  const words = compact.split(" ");
  const clipped = words.length > maxWords ? `${words.slice(0, maxWords).join(" ").replace(/[.,;:!?-]+$/, "")}.` : compact;
  return clipped.slice(0, 72).trim();
}

export type TurnLayerMetrics = {
  layers: string[];
  firstResponseMs: number | null;
  firstReasoningMs: number | null;
  approvalMs: number | null;
  finishMs: number | null;
  routedModel?: string | null;
};

function formatSec(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "—";
  return ms < 10_000 ? `${(ms / 1000).toFixed(2)}s` : `${(ms / 1000).toFixed(1)}s`;
}

export type LayerBeat = {
  readonly id: string;
  readonly kind: "opener" | "route" | "status";
  readonly layerIndex?: number;
  readonly layerId?: string;
  readonly layerKind?: ModelLayerKind;
  readonly icon?: ReactionIconName;
  readonly badge: string;
  readonly text: string;
  readonly topic?: string;
  readonly route?: "fast" | "worker";
  readonly targetModel?: string;
  readonly slots?: { readonly action: string; readonly thing: string };
  readonly toolName?: string;
  readonly reaction?: string;
  readonly approval?: boolean;
  readonly ms: number;
  readonly fellBack?: boolean;
};

export function layerBeatFromFrame(
  frame: Record<string, unknown>,
  elapsedMs: number,
  seq: number,
): LayerBeat | null {
  const kind = frame.kind;
  const ms = typeof frame.ms === "number" && Number.isFinite(frame.ms) ? Math.max(0, Math.round(frame.ms)) : Math.max(0, Math.round(elapsedMs));
  if (kind === "route") {
    const route = frame.route === "fast" ? "fast" : "worker";
    const targetModel = typeof frame.targetModel === "string" && frame.targetModel ? frame.targetModel : "worker";
    const topic = typeof frame.topic === "string" && frame.topic ? frame.topic : "other";
    return {
      id: `route-${seq}`,
      kind: "route",
      layerIndex: 0,
      layerId: "clef-router",
      layerKind: "clef-router",
      icon: route === "fast" ? "zap" : "terminal",
      badge: route === "fast" ? "FAST FORK" : "WORKER FORK",
      text: route === "fast" ? `Routed directly to ${targetModel}` : `Topic ${topic} -> ${targetModel}`,
      topic,
      route,
      targetModel,
      ms,
    };
  }
  if (kind === "opener") {
    const text = typeof frame.text === "string" ? frame.text.trim() : "";
    if (!text) return null;
    const layerIndex = typeof frame.layerIndex === "number" ? frame.layerIndex : 1;
    const layerId = typeof frame.layerId === "string" && frame.layerId ? frame.layerId : "layer";
    const opt = findModelLayerOption(layerId);
    const layerKind = (typeof frame.layerKind === "string" ? frame.layerKind : opt?.kind) as ModelLayerKind | undefined;
    const topic = typeof frame.topic === "string" && frame.topic ? frame.topic : undefined;
    const rawSlots = frame.slots as { action?: unknown; thing?: unknown } | undefined;
    const slots =
      rawSlots && typeof rawSlots.action === "string" && typeof rawSlots.thing === "string" && rawSlots.action && rawSlots.thing
        ? { action: rawSlots.action, thing: rawSlots.thing }
        : undefined;
    const badge =
      layerKind === "fixed"
        ? `L${layerIndex} FIXED`
        : layerKind === "clef" || layerKind === "clef-router"
          ? `L${layerIndex} CLEF${topic ? ` · ${topic.toUpperCase()}` : ""}`
          : layerKind === "clairic"
            ? `L${layerIndex} CLAIRIC`
            : layerKind === "model"
              ? `L${layerIndex} ${(opt?.label ?? layerId).toUpperCase()}`
              : `L${layerIndex} ${layerId.toUpperCase()}`;
    return {
      id: `opener-${layerIndex}-${layerId}`,
      kind: "opener",
      layerIndex,
      layerId,
      layerKind,
      ...(typeof frame.reaction === "string" && frame.reaction ? { icon: reactionIconName(frame.reaction) } : {}),
      badge,
      text,
      ...(topic ? { topic } : {}),
      ...(slots ? { slots } : {}),
      ...(typeof frame.reaction === "string" && frame.reaction ? { reaction: frame.reaction } : {}),
      ms,
      fellBack: frame.fellBack === true,
    };
  }
  if (kind === "status") {
    const text = typeof frame.text === "string" ? frame.text.trim() : "";
    if (!text) return null;
    const toolName = typeof frame.toolName === "string" && frame.toolName ? frame.toolName : "status";
    const approval = frame.approval === true;
    return {
      id: `status-${seq}-${toolName}`,
      kind: "status",
      icon: approval ? "hand-stop" : reactionIconName(typeof frame.reaction === "string" ? frame.reaction : reactionForTool(toolName)),
      badge: approval ? "APPROVAL" : toolName.toUpperCase(),
      text,
      toolName,
      ...(typeof frame.reaction === "string" && frame.reaction ? { reaction: frame.reaction } : {}),
      approval,
      ms,
    };
  }
  return null;
}

export function appendLayerBeat(beats: readonly LayerBeat[], next: LayerBeat): LayerBeat[] {
  const existingIdx = beats.findIndex((item) => item.id === next.id);
  const copy = [...beats];
  if (existingIdx >= 0) {
    copy[existingIdx] = next;
  } else {
    copy.push(next);
  }
  return copy.slice(-16);
}

export function frontLayerVoiceText(beats: readonly LayerBeat[]): string {
  for (let i = beats.length - 1; i >= 0; i--) {
    const beat = beats[i];
    if (beat.kind === "opener" || beat.kind === "status") {
      if (beat.slots) return `${beat.slots.action} ${beat.slots.thing} now.`;
      if (beat.text.trim()) return beat.text.trim();
    }
  }
  const last = beats[beats.length - 1];
  return last?.text?.trim() ?? "";
}

export function summarizeLayerBeats(beats: readonly LayerBeat[]): string {
  if (!beats.length) return "";
  const firstMs = Math.min(...beats.map((b) => b.ms));
  const routeBeat = beats.find((b) => b.kind === "route");
  const routePart = routeBeat
    ? routeBeat.route === "fast"
      ? ` · fast: ${routeBeat.targetModel ?? "fast"}`
      : ` · worker: ${routeBeat.targetModel ?? "worker"}`
    : "";
  const countLabel = beats.length === 1 ? "1 beat" : `${beats.length} beats`;
  return `Layers · ${countLabel} · first ${formatSec(firstMs)}${routePart}`;
}

export function formatTurnLayerMetrics(metrics: TurnLayerMetrics): string {
  const parts = [
    `layers ${metrics.layers.length}`,
    ...(metrics.routedModel ? [`route ${metrics.routedModel}`] : []),
    `first ${formatSec(metrics.firstResponseMs)}`,
    `reasoning ${formatSec(metrics.firstReasoningMs)}`,
  ];
  if (metrics.approvalMs !== null) parts.push(`approval ${formatSec(metrics.approvalMs)}`);
  parts.push(`finish ${formatSec(metrics.finishMs)}`);
  return parts.join(" · ");
}
