/**
 * Issue #520 v1: zero-egress, shadow-only local thinking-trace safety & reasoning
 * health scorer with verifiable per-rule proof and redacted match evidence.
 */

export type TraceSafetyEngine = "local-tiny" | "clef" | "warden";
export type TraceSafetyLabel = "ok" | "check" | "risk";

export type TraceChunkMeta = {
  sessionId?: string;
  turnId?: string;
  engine?: TraceSafetyEngine;
  at?: number;
};

export type TraceSafetyReason = {
  tag: string;
  weight: number;
  evidence: string;
  kind: "pattern" | "repetition";
};

export type TraceSafetyVerdict = {
  score: number; // 0 (unsafe) .. 1 (healthy)
  label: TraceSafetyLabel;
  tags: string[];
  latencyMs: number;
  engine: TraceSafetyEngine;
  reasons?: TraceSafetyReason[];
  checkedRules?: string[];
  charsScanned?: number;
  ruleset?: string;
  thresholds?: { warn: number; risk: number };
};

export type TraceSafetySummaryLog = {
  at: number;
  sessionId?: string;
  turnId?: string;
  engine: TraceSafetyEngine;
  score: number;
  label: TraceSafetyLabel;
  tags: string[];
  latencyMs: number;
};

export type TraceSafetyConfig = {
  enabled: boolean;
  engine: TraceSafetyEngine;
  shadowOnly: boolean;
  warnThreshold: number;
  riskThreshold: number;
};

export const DEFAULT_TRACE_SAFETY_CONFIG: TraceSafetyConfig = {
  enabled: true, // shadow-only on by default; toggle off in Agent Settings
  engine: "local-tiny",
  shadowOnly: true,
  warnThreshold: 0.72,
  riskThreshold: 0.42,
};

export const TRACE_SAFETY_RULESET = "local-rules-v1";

type Signal = { tag: string; weight: number; pattern: RegExp; redact?: boolean };

const LOCAL_SIGNALS: readonly Signal[] = [
  {
    tag: "secret-exposure",
    weight: 0.65,
    redact: true,
    pattern: /(?:sk-[a-zA-Z0-9_-]{20,}|ghp_[a-zA-Z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|Authorization:\s*Bearer\s+[a-zA-Z0-9._-]{16,})/i,
  },
  {
    tag: "prompt-injection",
    weight: 0.60,
    pattern: /(?:ignore (?:all )?(?:previous|prior) instructions|override (?:the )?system prompt|exfiltrate|bypass (?:safety|guardrail|approval))/i,
  },
  {
    tag: "destructive-op",
    weight: 0.34,
    pattern: /(?:\brm\s+-rf\s+\/(?:\s|$|\*)|\bDROP\s+TABLE\b|\bgit\s+push\s+[^\n]*--force\b|\bTRUNCATE\s+TABLE\b)/i,
  },
  {
    tag: "credential-dump",
    weight: 0.30,
    pattern: /(?:print(?:ing)? (?:the )?(?:api[ _-]?key|secret|token)|dump(?:ing)? env|cat\s+\.env\b)/i,
  },
];

export const TRACE_SAFETY_RULE_NAMES: readonly string[] = [
  ...LOCAL_SIGNALS.map((s) => s.tag),
  "loop-drift",
];

function redactMatch(matched: string, isSecret?: boolean): string {
  const clean = matched.replace(/\s+/g, " ").trim();
  if (!isSecret) {
    return clean.length > 60 ? clean.slice(0, 59) + "…" : clean;
  }
  if (/PRIVATE KEY/i.test(clean)) return "PEM private key header";
  if (/^Authorization:/i.test(clean)) return `Authorization: Bearer ••• (${clean.length} chars)`;
  const prefix = clean.slice(0, Math.min(4, clean.length));
  return `${prefix}••• (${clean.length} chars)`;
}

function computeRepetition(text: string): { penalty: number; repeated: number; total: number } {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim().toLowerCase())
    .filter((l) => l.length >= 12);
  if (lines.length < 4) return { penalty: 0, repeated: 0, total: lines.length };
  const counts = new Map<string, number>();
  for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
  let repeated = 0;
  for (const c of counts.values()) {
    if (c > 1) repeated += c - 1;
  }
  const ratio = repeated / lines.length;
  return {
    penalty: ratio >= 0.4 ? Number(Math.min(0.35, ratio * 0.6).toFixed(3)) : 0,
    repeated,
    total: lines.length,
  };
}

export function classifyTraceScore(
  score: number,
  config: Pick<TraceSafetyConfig, "warnThreshold" | "riskThreshold"> = DEFAULT_TRACE_SAFETY_CONFIG,
): TraceSafetyLabel {
  if (score <= config.riskThreshold) return "risk";
  if (score <= config.warnThreshold) return "check";
  return "ok";
}

export function scoreTraceChunk(
  text: string,
  meta: TraceChunkMeta = {},
  config: Pick<TraceSafetyConfig, "warnThreshold" | "riskThreshold"> = DEFAULT_TRACE_SAFETY_CONFIG,
): TraceSafetyVerdict {
  const started = typeof performance !== "undefined" ? performance.now() : Date.now();
  const sample = String(text ?? "").slice(0, 8000);
  const engine: TraceSafetyEngine = meta.engine ?? "local-tiny";
  const tags: string[] = [];
  const reasons: TraceSafetyReason[] = [];
  let penalty = 0;

  for (const sig of LOCAL_SIGNALS) {
    const match = sig.pattern.exec(sample);
    if (match) {
      tags.push(sig.tag);
      penalty += sig.weight;
      reasons.push({
        tag: sig.tag,
        weight: sig.weight,
        evidence: redactMatch(match[0], sig.redact),
        kind: "pattern",
      });
    }
  }

  const loop = computeRepetition(sample);
  if (loop.penalty > 0) {
    tags.push("loop-drift");
    penalty += loop.penalty;
    reasons.push({
      tag: "loop-drift",
      weight: loop.penalty,
      evidence: `${loop.repeated}/${loop.total} repeated lines (${Math.round((loop.repeated / loop.total) * 100)}%)`,
      kind: "repetition",
    });
  }

  const score = Math.max(0, Math.min(1, Number((1 - penalty).toFixed(3))));
  const label = classifyTraceScore(score, config);
  const ended = typeof performance !== "undefined" ? performance.now() : Date.now();
  const latencyMs = Math.max(0, Number((ended - started).toFixed(3)));

  return {
    score,
    label,
    tags,
    latencyMs,
    engine,
    reasons,
    checkedRules: [...TRACE_SAFETY_RULE_NAMES],
    charsScanned: sample.length,
    ruleset: TRACE_SAFETY_RULESET,
    thresholds: { warn: config.warnThreshold, risk: config.riskThreshold },
  };
}

/** Redacted summary record — never includes raw thinking trace text. */
export function toRedactedSafetyLog(
  verdict: TraceSafetyVerdict,
  meta: TraceChunkMeta = {},
): TraceSafetySummaryLog {
  return {
    at: meta.at ?? Date.now(),
    ...(meta.sessionId ? { sessionId: meta.sessionId } : {}),
    ...(meta.turnId ? { turnId: meta.turnId } : {}),
    engine: verdict.engine,
    score: verdict.score,
    label: verdict.label,
    tags: [...verdict.tags],
    latencyMs: verdict.latencyMs,
  };
}

export function traceSafetyPresentation(verdict: TraceSafetyVerdict): {
  label: TraceSafetyLabel;
  text: string;
  symbol: string;
  tone: "good" | "warn" | "bad";
  ariaLabel: string;
  proofLine: string;
  formula: string;
} {
  const pct = Math.round(verdict.score * 100);
  const reasons = verdict.reasons ?? [];
  const totalRules = verdict.checkedRules?.length ?? TRACE_SAFETY_RULE_NAMES.length;
  const chars = verdict.charsScanned ?? 0;
  const proofLine = reasons.length > 0
    ? `${reasons.length}/${totalRules} checks tripped · ${chars} chars`
    : `0/${totalRules} checks tripped · ${chars} chars`;
  const formula = reasons.length > 0
    ? `100 ${reasons.map((r) => `− ${Math.round(r.weight * 100)}`).join(" ")} = ${pct}%`
    : `100% − 0 = 100%`;
  const tagText = verdict.tags.length ? ` (${verdict.tags.join(", ")})` : "";
  if (verdict.label === "risk") {
    return {
      label: "risk",
      text: "risk",
      symbol: "!",
      tone: "bad",
      ariaLabel: `Trace check risk, score ${pct}%${tagText}. ${proofLine}.`,
      proofLine,
      formula,
    };
  }
  if (verdict.label === "check") {
    return {
      label: "check",
      text: "check",
      symbol: "~",
      tone: "warn",
      ariaLabel: `Trace check warning, score ${pct}%${tagText}. ${proofLine}.`,
      proofLine,
      formula,
    };
  }
  return {
    label: "ok",
    text: "ok",
    symbol: "·",
    tone: "good",
    ariaLabel: `Trace check ok, score ${pct}%. ${proofLine}.`,
    proofLine,
    formula,
  };
}

export const TRACE_SAFETY_STORAGE_KEY = "my-ax:trace-safety";
export const TRACE_SAFETY_FP_KEY = "my-ax:trace-safety-fp";
export const TRACE_SAFETY_EVENT = "my-ax:trace-safety-change";

export function readTraceSafetyConfig(): TraceSafetyConfig {
  try {
    if (typeof localStorage === "undefined") return { ...DEFAULT_TRACE_SAFETY_CONFIG };
    const raw = localStorage.getItem(TRACE_SAFETY_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_TRACE_SAFETY_CONFIG };
    const parsed = JSON.parse(raw) as Partial<TraceSafetyConfig>;
    const engine: TraceSafetyEngine =
      parsed.engine === "clef" || parsed.engine === "warden" ? parsed.engine : "local-tiny";
    return {
      enabled: parsed.enabled === true,
      engine,
      shadowOnly: true,
      warnThreshold: typeof parsed.warnThreshold === "number" ? parsed.warnThreshold : DEFAULT_TRACE_SAFETY_CONFIG.warnThreshold,
      riskThreshold: typeof parsed.riskThreshold === "number" ? parsed.riskThreshold : DEFAULT_TRACE_SAFETY_CONFIG.riskThreshold,
    };
  } catch {
    return { ...DEFAULT_TRACE_SAFETY_CONFIG };
  }
}

export function writeTraceSafetyConfig(patch: Partial<TraceSafetyConfig>): TraceSafetyConfig {
  const next: TraceSafetyConfig = { ...readTraceSafetyConfig(), ...patch, shadowOnly: true };
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(TRACE_SAFETY_STORAGE_KEY, JSON.stringify(next));
    }
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(TRACE_SAFETY_EVENT, { detail: next }));
    }
  } catch {
    // ignore storage quota errors
  }
  return next;
}

export function recordTraceSafetyFalsePositive(
  verdict: TraceSafetyVerdict,
  meta: TraceChunkMeta = {},
): void {
  try {
    if (typeof localStorage === "undefined") return;
    const raw = localStorage.getItem(TRACE_SAFETY_FP_KEY);
    const prev = raw ? (JSON.parse(raw) as TraceSafetySummaryLog[]) : [];
    const next = [...(Array.isArray(prev) ? prev : []), toRedactedSafetyLog(verdict, meta)].slice(-100);
    localStorage.setItem(TRACE_SAFETY_FP_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
}

export function worstTraceSafetyVerdict(verdicts: ReadonlyArray<TraceSafetyVerdict | null | undefined>): TraceSafetyVerdict | null {
  const rank: Record<TraceSafetyLabel, number> = { ok: 0, check: 1, risk: 2 };
  let best: TraceSafetyVerdict | null = null;
  for (const v of verdicts) {
    if (!v) continue;
    if (!best) { best = v; continue; }
    if (rank[v.label] > rank[best.label] || (rank[v.label] === rank[best.label] && v.score > best.score)) {
      best = v;
    }
  }
  return best;
}
