// Adapted from github.com/acoyfellow/baro (src/circuit.ts, MIT).
// Handwired 6->6->4 neural circuit + runaway tool retry-loop detector.

import { toCosmWire, type ReplyPromptSpec } from "./reply-prompt";

export type BaroModelTier = "fast" | "balanced" | "reasoning";
export type BaroThrottle = "allow" | "delay" | "shed";
export type BaroFeatureVector = readonly [number, number, number, number, number, number];

export type BaroWeights = {
  readonly w1: readonly (readonly number[])[];
  readonly b1: readonly number[];
  readonly w2: readonly (readonly number[])[];
  readonly b2: readonly number[];
  readonly delayThreshold: number;
  readonly shedThreshold: number;
};

export const BARO_DEFAULT_WEIGHTS: BaroWeights = {
  w1: [
    [-1.8, -1.2, -1.5, -0.4, 0.9, 0.8],
    [1.7, 2.1, 1.6, 0.8, -1.1, -1.4],
    [0.1, 0.0, 0.2, 0.5, 1.2, 2.6],
    [0.9, 0.8, 1.3, 0.3, -0.4, -0.5],
    [0.2, 0.1, 0.6, 2.1, 1.4, 1.9],
    [0.5, 0.6, 0.4, 0.2, -1.8, -0.3],
  ],
  b1: [0.9, -0.7, -0.4, -0.3, -1.2, 0.2],
  w2: [
    [1.9, -1.6, 1.8, -0.4, 0.9, -0.6],
    [-0.5, 0.7, 0.3, 1.6, -0.4, 0.7],
    [-1.7, 2.3, -2.1, 0.2, -1.2, 0.9],
    [-0.4, -0.3, 0.65, 0.1, 2.2, -1.1],
  ],
  b2: [0.2, 0.1, -0.5, -2.4],
  delayThreshold: 0.42,
  shedThreshold: 0.72,
};

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

export function baroForward(x: BaroFeatureVector, weights: BaroWeights = BARO_DEFAULT_WEIGHTS): {
  tier: BaroModelTier;
  throttle: BaroThrottle;
  throttleProb: number;
  probs: { fast: number; balanced: number; reasoning: number };
} {
  const h: number[] = [];
  for (let i = 0; i < weights.b1.length; i += 1) {
    const row = weights.w1[i]!;
    let s = weights.b1[i]!;
    for (let j = 0; j < x.length; j += 1) s += row[j]! * x[j]!;
    h.push(s > 0 ? s : 0);
  }
  const logits: number[] = [];
  for (let i = 0; i < weights.b2.length; i += 1) {
    const row = weights.w2[i]!;
    let s = weights.b2[i]!;
    for (let j = 0; j < h.length; j += 1) s += row[j]! * h[j]!;
    logits.push(s);
  }
  const [l0, l1, l2, l3] = [logits[0]!, logits[1]!, logits[2]!, logits[3]!];
  const m = Math.max(l0, l1, l2);
  const e0 = Math.exp(l0 - m);
  const e1 = Math.exp(l1 - m);
  const e2 = Math.exp(l2 - m);
  const sum = e0 + e1 + e2;
  const fast = e0 / sum;
  const balanced = e1 / sum;
  const reasoning = e2 / sum;
  const tier: BaroModelTier =
    reasoning >= balanced && reasoning >= fast ? "reasoning" : balanced >= fast ? "balanced" : "fast";
  const throttleProb = 1 / (1 + Math.exp(-l3));
  const throttle: BaroThrottle =
    throttleProb >= weights.shedThreshold ? "shed" : throttleProb >= weights.delayThreshold ? "delay" : "allow";
  return { tier, throttle, throttleProb, probs: { fast, balanced, reasoning } };
}

export type BaroToolSample = {
  name: string;
  sig?: string;
  isError: boolean;
};

export type BaroLoopAlert = {
  id: string;
  tool: string;
  retries: number;
  tier: BaroModelTier;
  throttle: BaroThrottle;
  throttleProb: number;
  spec: ReplyPromptSpec;
};

const LOOP_STEER_VALUE = "Stop repeating that failing tool call and try a different approach (or tell me the blocker).";

export function detectBaroLoop(samples: readonly BaroToolSample[], background = false): BaroLoopAlert | null {
  if (samples.length < 3) return null;
  const last = samples.at(-1)!;
  let consecutiveErrors = 0;
  let sameToolRepeats = 0;
  for (let i = samples.length - 1; i >= 0; i -= 1) {
    const s = samples[i]!;
    if (s.isError) consecutiveErrors += 1;
    else break;
  }
  for (let i = samples.length - 1; i >= 0; i -= 1) {
    const s = samples[i]!;
    if (s.name === last.name && (!last.sig || !s.sig || s.sig === last.sig)) sameToolRepeats += 1;
    else break;
  }
  const retries = Math.max(consecutiveErrors, last.isError ? sameToolRepeats : sameToolRepeats >= 4 ? sameToolRepeats : 0);
  if (retries < 3) return null;

  const recentErrors = samples.slice(-6).filter((s) => s.isError).length;
  const alertPressure = clamp01(recentErrors / 4);
  const features: BaroFeatureVector = [
    clamp01((last.sig?.length ?? 40) / 600),
    0.5,
    clamp01(samples.length / 8),
    clamp01(retries / 5),
    background ? 1 : 0,
    alertPressure,
  ];
  const out = baroForward(features);
  if (out.throttle === "allow" && retries < 4) return null;

  const label = retries >= 4 || out.throttle === "shed" ? "Loop brake" : "Retry loop";
  const prompt = `${label}: ${last.name} (${retries}×${last.isError ? " failed" : " repeated"})`;
  const rawSpec = {
    kind: "review" as const,
    prompt,
    options: [
      { label: "Stop turn", value: "__baro_stop__", tone: "danger" as const },
      { label: "Try different", value: LOOP_STEER_VALUE, tone: "primary" as const },
    ],
  };
  return {
    id: `${last.name}:${retries}:${samples.length}`,
    tool: last.name,
    retries,
    tier: out.tier,
    throttle: out.throttle,
    throttleProb: out.throttleProb,
    spec: { ...rawSpec, cosm: toCosmWire(rawSpec) },
  };
}

export function extractBaroToolSamples(entries: readonly Record<string, unknown>[]): BaroToolSample[] {
  const samples: BaroToolSample[] = [];
  for (let i = entries.length - 1; i >= 0 && samples.length < 10; i -= 1) {
    const entry = entries[i]!;
    if (entry.kind === "pi.user") break;
    if (entry.kind !== "pi.tool-result" || !Array.isArray(entry.model)) continue;
    for (let j = entry.model.length - 1; j >= 0 && samples.length < 10; j -= 1) {
      const m = entry.model[j] as { role?: unknown; toolName?: unknown; isError?: unknown; content?: unknown } | null;
      if (!m || m.role !== "toolResult") continue;
      const name = typeof m.toolName === "string" && m.toolName ? m.toolName : "tool";
      const isError = m.isError === true;
      let sig = "";
      if (Array.isArray(m.content)) {
        const txt = m.content.find((p) => p && typeof p === "object" && (p as { type?: unknown }).type === "text") as { text?: unknown } | undefined;
        if (typeof txt?.text === "string") sig = txt.text.slice(0, 120);
      }
      samples.unshift({ name, sig, isError });
    }
  }
  return samples;
}
