// Deterministic, handwired single-layer threshold circuit for thread-noise detection.
// Every weight, bias, threshold, active synapse, and inhibitory veto is exported and
// surfaced in the UI — zero hidden heuristics, zero silent message hiding.

import { isScheduledJobRunMessage } from "../jobs-prompt";

export const NOISE_CIRCUIT_ID = "noise-circuit-v1" as const;

export interface SynapseSpec {
  id: string;
  weight: number;
  polarity: "excite" | "veto";
  why: string;
}

export const NOISE_CIRCUIT_SPEC = {
  id: NOISE_CIRCUIT_ID,
  bias: -1.5,
  threshold: 1.0,
  synapses: [
    { id: "f_child_idle", weight: 3.5, polarity: "excite", why: "Child idle heartbeat envelope" },
    { id: "f_child_done", weight: 3.0, polarity: "excite", why: "Child completion DONE envelope" },
    { id: "f_ws_msg", weight: 3.0, polarity: "excite", why: "Cross-workspace message envelope" },
    { id: "f_job_run", weight: 2.0, polarity: "excite", why: "Scheduled job run envelope" },
    { id: "f_short_ack", weight: 1.6, polarity: "excite", why: "Concise reply immediately after machine envelope" },
    { id: "f_echo_overlap", weight: 2.2, polarity: "excite", why: "High token/ref overlap with preceding machine envelope" },
    { id: "f_human_turn", weight: -10.0, polarity: "veto", why: "Direct human user turn (never collapse)" },
    { id: "f_owner_question", weight: -4.0, polarity: "veto", why: "Contains decision or question for owner" },
    { id: "f_error_or_fail", weight: -3.5, polarity: "veto", why: "Contains failure, error, or blocker signal" },
    { id: "f_has_artifacts", weight: -3.0, polarity: "veto", why: "Contains tool steps, widgets, or media" },
  ] as readonly SynapseSpec[],
} as const;

export interface FiredSynapse {
  id: string;
  value: number;
  weight: number;
  contrib: number;
  polarity: "excite" | "veto";
  why: string;
}

export type NoiseMessageKind =
  | "human"
  | "workspace_msg"
  | "child_done"
  | "child_idle"
  | "job_run"
  | "echo_reply"
  | "assistant";

export interface NoiseCircuitInput {
  id: string;
  role: string;
  content: string;
  timestamp?: number;
  hasArtifacts?: boolean;
  streaming?: boolean;
  pending?: boolean;
}

export interface NoiseCircuitDecision {
  id: string;
  circuitId: typeof NOISE_CIRCUIT_ID;
  kind: NoiseMessageKind;
  label: string;
  summary: string;
  sourceId: string | null;
  bias: number;
  score: number;
  threshold: number;
  collapsed: boolean;
  hasExcitation: boolean;
  fired: FiredSynapse[];
  vetoedBy: FiredSynapse[];
  refs: string[];
}

export interface ThreadPulseItem {
  id: string;
  kind: NoiseMessageKind;
  label: string;
  summary: string;
  score: number;
  collapsed: boolean;
  timestamp?: number;
  vetoedReason: string | null;
  fired: FiredSynapse[];
  vetoedBy: FiredSynapse[];
}

export interface ThreadPulseSummary {
  circuitId: typeof NOISE_CIRCUIT_ID;
  totalMachineEvents: number;
  foldedCount: number;
  vetoedCount: number;
  alertCount: number;
  latestRefs: string[];
  latestQuestion: { id: string; text: string } | null;
  items: ThreadPulseItem[];
}

const RE_WS = /^\[message from workspace ([A-Za-z0-9-]+)\]\s*\n?([\s\S]*)$/;
const RE_CHILD_DONE = /^\[message from child conversation ([^\n(]+?)\s*\(([A-Za-z0-9-]+)\)\]\s*\n?([\s\S]*)$/;
const RE_CHILD_IDLE = /^\[Child idle:\s*([^\n(]+?)\s*\(([A-Za-z0-9-]+)\)\]\s*\n?([\s\S]*)$/;
const RE_COMMIT_SHA = /\b[0-9a-f]{7,10}\b/g;
const RE_BRANCH = /\b(?:feat|fix|chore|refactor|perf|docs|test)\/[A-Za-z0-9._-]+\b/g;
const RE_ERROR_SIGNAL = /\b(FAIL|FAILED|FAILURE|ERROR|REJECTED|ENOSPC|TIMEOUT|TIMED OUT|PANIC|EXCEPTION|REVERT|FREEZE|FROZE|BLOCKED)\b/i;
const RE_OWNER_QUESTION = /(\?\s*$|want me to\b|say the word\b|which option\b|ready to push\b|ready to deploy\b|go-ahead\b|please confirm\b)/im;
const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "has", "have",
  "had", "not", "but", "you", "your", "all", "done", "idle", "message", "child", "workspace",
  "conversation", "request", "work", "ready", "commit", "branch", "tests", "pass",
]);

function weightOf(id: string): SynapseSpec {
  const s = NOISE_CIRCUIT_SPEC.synapses.find((x) => x.id === id);
  if (!s) throw new Error(`unknown synapse ${id}`);
  return s;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function extractTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().match(/[a-z0-9_./-]{3,}/g) ?? []) {
    if (!STOP_WORDS.has(raw)) out.add(raw);
  }
  return out;
}

export function extractRefs(text: string): string[] {
  const seen = new Set<string>();
  for (const m of text.match(RE_BRANCH) ?? []) seen.add(m);
  for (const m of text.match(RE_COMMIT_SHA) ?? []) {
    if (/[a-f]/.test(m) && /[0-9]/.test(m)) seen.add(m.slice(0, 8));
  }
  return [...seen].slice(0, 4);
}

function oneLine(text: string, maxLen = 110): string {
  const flat = text.replace(/\s+/g, " ").replace(/`/g, "").trim();
  if (flat.length <= maxLen) return flat;
  return flat.slice(0, maxLen - 1).trimEnd() + "…";
}

function overlapRatio(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const tok of a) if (b.has(tok)) shared++;
  if (shared < 3) return 0;
  return shared / Math.min(a.size, b.size);
}

export function classifyNoiseMessage(
  msg: NoiseCircuitInput,
  prevEnvelope: { text: string; tokens: Set<string>; refs: Set<string>; kind: NoiseMessageKind; label: string } | null,
): NoiseCircuitDecision {
  const raw = msg.content ?? "";
  const fired: FiredSynapse[] = [];
  const fire = (id: string, value: number, whyOverride?: string) => {
    if (!value) return;
    const spec = weightOf(id);
    fired.push({
      id: spec.id,
      value: round2(value),
      weight: spec.weight,
      contrib: round2(value * spec.weight),
      polarity: spec.polarity,
      why: whyOverride ?? spec.why,
    });
  };

  let kind: NoiseMessageKind = msg.role === "user" ? "human" : "assistant";
  let label = msg.role === "user" ? "You" : "Agent";
  let sourceId: string | null = null;
  let body = raw;
  let isMachineEnvelope = false;

  if (msg.role === "user") {
    const mIdle = RE_CHILD_IDLE.exec(raw);
    const mDone = !mIdle ? RE_CHILD_DONE.exec(raw) : null;
    const mWs = !mIdle && !mDone ? RE_WS.exec(raw) : null;

    if (mIdle) {
      kind = "child_idle";
      sourceId = mIdle[2];
      label = `${mIdle[1].trim()} · idle`;
      body = mIdle[3] || "All child work done";
      isMachineEnvelope = true;
      fire("f_child_idle", 1, `Prefix [Child idle: ${mIdle[1].trim()}]`);
    } else if (mDone) {
      kind = "child_done";
      sourceId = mDone[2];
      label = `${mDone[1].trim()} · done`;
      body = mDone[3].replace(/^DONE:\s*/i, "");
      isMachineEnvelope = true;
      fire("f_child_done", 1, `Prefix [message from child ${mDone[1].trim()}]`);
    } else if (mWs) {
      kind = "workspace_msg";
      sourceId = mWs[1];
      label = `ws ${mWs[1].slice(0, 8)} · msg`;
      body = mWs[2];
      isMachineEnvelope = true;
      fire("f_ws_msg", 1, `Prefix [message from workspace ${mWs[1].slice(0, 8)}]`);
    } else if (isScheduledJobRunMessage(raw)) {
      kind = "job_run";
      label = "Job run";
      isMachineEnvelope = true;
      fire("f_job_run", 1);
    } else {
      fire("f_human_turn", 1);
    }
  } else if (msg.role === "assistant" && prevEnvelope && !msg.streaming && !msg.pending) {
    const trimmed = raw.trim();
    const hasFence = trimmed.includes("```");
    if (trimmed.length > 0 && trimmed.length <= 420 && !hasFence) {
      fire("f_short_ack", 1, `Concise ${trimmed.length}-char reply after ${prevEnvelope.label}`);
    }
    const curTokens = extractTokens(trimmed);
    const curRefs = extractRefs(trimmed);
    const ov = overlapRatio(curTokens, prevEnvelope.tokens);
    const sharedRef = curRefs.some((r) => prevEnvelope.refs.has(r));
    if (ov >= 0.4 || (sharedRef && trimmed.length <= 480)) {
      fire(
        "f_echo_overlap",
        1,
        sharedRef
          ? `Repeats ref from ${prevEnvelope.label}`
          : `Token overlap ${Math.round(ov * 100)}% with ${prevEnvelope.label}`,
      );
    }
  }

  // Inhibitory veto synapses apply to both machine envelopes and echo replies (never silent-hide errors/questions/artifacts).
  const checkText = isMachineEnvelope ? body : raw;
  if (RE_ERROR_SIGNAL.test(checkText) && !/\b0\s+fail(?:s|ed|ures?)?\b/i.test(checkText) && !/\bno\s+(?:new\s+)?failures?\b/i.test(checkText)) {
    const match = RE_ERROR_SIGNAL.exec(checkText)?.[1] ?? "error";
    fire("f_error_or_fail", 1, `Matched blocker/error signal "${match}"`);
  }
  if (!isMachineEnvelope && RE_OWNER_QUESTION.test(raw)) {
    fire("f_owner_question", 1, "Direct question or approval prompt");
  }
  if (msg.hasArtifacts) {
    fire("f_has_artifacts", 1);
  }

  const score = round2(NOISE_CIRCUIT_SPEC.bias + fired.reduce((sum, s) => sum + s.contrib, 0));
  const hasExcitation = fired.some((s) => s.polarity === "excite");
  const vetoedBy = fired.filter((s) => s.polarity === "veto");
  const collapsed = !msg.streaming && !msg.pending && msg.role !== "tool" && msg.role !== "error" && score >= NOISE_CIRCUIT_SPEC.threshold;
  if (msg.role === "assistant" && collapsed) {
    kind = "echo_reply";
    label = prevEnvelope ? `echo · ${prevEnvelope.label}` : "status echo";
  }

  return {
    id: msg.id,
    circuitId: NOISE_CIRCUIT_ID,
    kind,
    label,
    summary: oneLine(body),
    sourceId,
    bias: NOISE_CIRCUIT_SPEC.bias,
    score,
    threshold: NOISE_CIRCUIT_SPEC.threshold,
    collapsed,
    hasExcitation,
    fired,
    vetoedBy,
    refs: extractRefs(raw),
  };
}

export function classifyThreadNoise(messages: readonly NoiseCircuitInput[]): {
  byId: Record<string, NoiseCircuitDecision>;
  pulse: ThreadPulseSummary;
} {
  const byId: Record<string, NoiseCircuitDecision> = {};
  const items: ThreadPulseItem[] = [];
  const latestRefSet = new Set<string>();
  let latestQuestion: { id: string; text: string } | null = null;
  let foldedCount = 0;
  let vetoedCount = 0;
  let alertCount = 0;
  let totalMachineEvents = 0;

  let prevEnvelope: { text: string; tokens: Set<string>; refs: Set<string>; kind: NoiseMessageKind; label: string } | null = null;

  for (const m of messages) {
    const d = classifyNoiseMessage(m, prevEnvelope);
    byId[m.id] = d;

    if (d.kind === "child_idle" || d.kind === "child_done" || d.kind === "workspace_msg" || d.kind === "job_run") {
      totalMachineEvents++;
      prevEnvelope = {
        text: m.content,
        tokens: extractTokens(m.content),
        refs: new Set(d.refs),
        kind: d.kind,
        label: d.label,
      };
    } else if (m.role === "user") {
      prevEnvelope = null;
    } else if (m.role === "assistant" && d.collapsed) {
      totalMachineEvents++;
      prevEnvelope = null;
    } else if (m.role === "assistant") {
      prevEnvelope = null;
    }

    if (d.collapsed) foldedCount++;
    if (d.hasExcitation && !d.collapsed && d.vetoedBy.length > 0) vetoedCount++;
    if (d.vetoedBy.some((v) => v.id === "f_error_or_fail") && d.hasExcitation) alertCount++;

    if (d.hasExcitation || d.kind === "child_done" || d.kind === "workspace_msg") {
      items.push({
        id: d.id,
        kind: d.kind,
        label: d.label,
        summary: d.summary,
        score: d.score,
        collapsed: d.collapsed,
        timestamp: m.timestamp,
        vetoedReason: d.vetoedBy.length > 0 ? d.vetoedBy.map((v) => v.why).join("; ") : null,
        fired: d.fired,
        vetoedBy: d.vetoedBy,
      });
    }

    for (const ref of d.refs) latestRefSet.add(ref);
    if (m.role === "assistant" && !m.streaming && d.vetoedBy.some((v) => v.id === "f_owner_question")) {
      latestQuestion = { id: m.id, text: oneLine(m.content, 96) };
    }
  }

  return {
    byId,
    pulse: {
      circuitId: NOISE_CIRCUIT_ID,
      totalMachineEvents,
      foldedCount,
      vetoedCount,
      alertCount,
      latestRefs: [...latestRefSet].slice(-3).reverse(),
      latestQuestion,
      items: items.slice(-16).reverse(),
    },
  };
}
