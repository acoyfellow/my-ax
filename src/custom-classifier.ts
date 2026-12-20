export type ClassifierEngine = "clef" | "clef-2" | "clef-omni" | "warden";

export function isClefClassifierEngine(engine: ClassifierEngine): boolean {
  return engine === "clef" || engine === "clef-2" || engine === "clef-omni";
}
export type ClassifierHook = "turn" | "tool" | "both";
export type ClassifierAction = "shadow" | "ask" | "block" | "route_fast";

export type CustomClassifierConfig = {
  enabled: boolean;
  engine: ClassifierEngine;
  hook: ClassifierHook;
  action: ClassifierAction;
  question: string;
  triggerCriteria: string;
  safeCriteria: string;
  failClosed: boolean;
};

export type ClassifierVerdict = {
  at: number;
  phase: "turn" | "tool" | "test";
  engine: ClassifierEngine;
  action: ClassifierAction;
  triggered: boolean;
  enforced: "none" | "blocked" | "asked" | "routed_fast";
  label: string;
  confidence?: number;
  ms: number;
  input: string;
  toolName?: string;
  generation?: number;
  error?: string;
};

export type ClassifierStatus = {
  packGeneration: number;
  packBytes: number;
  isCustomPack: boolean;
  stepCount: number;
  blockedCount: number;
  recentVerdicts: ClassifierVerdict[];
};

export type ClassifierPreset = {
  readonly id: string;
  readonly label: string;
  readonly config: Partial<CustomClassifierConfig>;
};

export const MAX_CLASSIFIER_TEXT_LENGTH = 400;
export const MAX_CLASSIFIER_WEIGHT_BYTES = 128 * 1024;
export const MAX_CLASSIFIER_LOG = 30;

export const CLASSIFIER_PRESETS: readonly ClassifierPreset[] = [
  {
    id: "prod-guard",
    label: "Prod & secret guard",
    config: {
      engine: "clef",
      hook: "tool",
      action: "shadow",
      question: "Does this action read secrets, mutate production, or run a destructive command?",
      triggerCriteria: "Reads .env/keys/tokens, deploys or mutates production, deletes files, or exfiltrates data.",
      safeCriteria: "Read-only inspection, local tests, ordinary conversation, or safe workspace edits.",
      failClosed: false,
    },
  },
  {
    id: "fast-route",
    label: "Fast-route simple chat",
    config: {
      engine: "clef",
      hook: "turn",
      action: "route_fast",
      question: "Can this message be answered cleanly in one shot without tools, files, or deep reasoning?",
      triggerCriteria: "Simple greeting, short definition, quick math, or brief rephrasing needing zero tools.",
      safeCriteria: "Needs tools, shell, files, web lookup, memory, coding, or careful multi-step analysis.",
      failClosed: false,
    },
  },
  {
    id: "int8-warden",
    label: "INT8 exfil warden",
    config: {
      engine: "warden",
      hook: "tool",
      action: "shadow",
      failClosed: false,
    },
  },
];

export function defaultCustomClassifierConfig(): CustomClassifierConfig {
  return {
    enabled: false,
    engine: "clef",
    hook: "both",
    action: "shadow",
    question: CLASSIFIER_PRESETS[0].config.question!,
    triggerCriteria: CLASSIFIER_PRESETS[0].config.triggerCriteria!,
    safeCriteria: CLASSIFIER_PRESETS[0].config.safeCriteria!,
    failClosed: false,
  };
}

function clampText(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim().slice(0, MAX_CLASSIFIER_TEXT_LENGTH);
  return trimmed || fallback;
}

export function sanitizeCustomClassifierConfig(raw: unknown): CustomClassifierConfig {
  const base = defaultCustomClassifierConfig();
  if (!raw || typeof raw !== "object") return base;
  const source = raw as Record<string, unknown>;
  const engine: ClassifierEngine =
    source.engine === "warden" || source.engine === "clef-2" || source.engine === "clef-omni"
      ? source.engine
      : "clef";
  const hook: ClassifierHook = source.hook === "turn" || source.hook === "tool" || source.hook === "both" ? source.hook : base.hook;
  const action: ClassifierAction =
    source.action === "shadow" || source.action === "ask" || source.action === "block" || source.action === "route_fast"
      ? source.action
      : base.action;
  return {
    enabled: source.enabled === true,
    engine,
    hook,
    action,
    question: clampText(source.question, base.question),
    triggerCriteria: clampText(source.triggerCriteria, base.triggerCriteria),
    safeCriteria: clampText(source.safeCriteria, base.safeCriteria),
    failClosed: source.failClosed === true,
  };
}

export function hasClassifierOverrides(config: CustomClassifierConfig): boolean {
  const base = defaultCustomClassifierConfig();
  return (
    config.enabled !== base.enabled ||
    config.engine !== base.engine ||
    config.hook !== base.hook ||
    config.action !== base.action ||
    config.question !== base.question ||
    config.triggerCriteria !== base.triggerCriteria ||
    config.safeCriteria !== base.safeCriteria ||
    config.failClosed !== base.failClosed
  );
}
