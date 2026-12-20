import { defineExtension, hook, ToolTask, type Extension, type ToolHookCall } from "@earendil-works/pi-durable";
import { CLEF_2_MODEL, CLEF_FLASH_MODEL, CLEF_OMNI_MODEL, runClefModel } from "../clef-model";
import type { ClassifierEngine, ClassifierVerdict, CustomClassifierConfig } from "../custom-classifier";
import type { LayerAiBinding } from "./model-layers-runner";
import { canonicalizeClassifierToolCall, decodeBase64Bytes, defaultWardenPackBytes, encodeBase64Bytes, parseWardenPack, stepFixedPoint } from "./warden-engine";

function clefModelForEngine(engine: ClassifierEngine): string {
  if (engine === "clef-2") return CLEF_2_MODEL;
  if (engine === "clef-omni") return CLEF_OMNI_MODEL;
  return CLEF_FLASH_MODEL;
}

export type PersistedWardenState = {
  hBase64: string;
  stepCount: number;
  blockedCount: number;
};

export type RunCustomClassifierInput = {
  ai?: LayerAiBinding;
  config: CustomClassifierConfig;
  phase: "turn" | "tool" | "test";
  text: string;
  toolName?: string;
  wardenPackBytes?: Uint8Array;
  wardenState?: PersistedWardenState;
  mutateState?: boolean;
  deadlineMs?: number;
  now?: () => number;
};

export type RunCustomClassifierOutput = {
  verdict: ClassifierVerdict;
  nextWardenState?: PersistedWardenState;
};

type ClefNoulReply = {
  readonly answers?: Record<string, { readonly value?: boolean; readonly noul?: number }>;
};

const CLEF_DEADLINE_MS = 1_200;
const SKIP_TOOL_NAMES = new Set(["ask_owner"]);

function stateToInt8(persisted: PersistedWardenState | undefined, stateDim: number): Int8Array {
  const h = new Int8Array(stateDim);
  if (!persisted?.hBase64) return h;
  try {
    const raw = decodeBase64Bytes(persisted.hBase64);
    h.set(new Int8Array(raw.buffer, raw.byteOffset, Math.min(stateDim, raw.byteLength)));
  } catch {}
  return h;
}

function int8ToBase64(h: Int8Array): string {
  return encodeBase64Bytes(new Uint8Array(h.buffer, h.byteOffset, h.byteLength));
}

export async function runCustomClassifier(input: RunCustomClassifierInput): Promise<RunCustomClassifierOutput> {
  const now = input.now ?? Date.now;
  const started = now();
  const { config, phase, toolName } = input;
  const snippet = input.text.trim().slice(0, 220);

  if (config.engine === "warden") {
    const pack = parseWardenPack(input.wardenPackBytes ?? defaultWardenPackBytes());
    const h = stateToInt8(input.wardenState, pack.stateDim);
    const working = input.mutateState ? h : new Int8Array(h);
    const step = stepFixedPoint(pack, input.text, working);
    const triggered = step.blocked || step.action === "ESCALATE";
    const ms = Number((step.latencyUs / 1000).toFixed(3));
    const prevSteps = input.wardenState?.stepCount ?? 0;
    const prevBlocked = input.wardenState?.blockedCount ?? 0;
    const nextWardenState = input.mutateState
      ? {
          hBase64: int8ToBase64(working),
          stepCount: prevSteps + 1,
          blockedCount: prevBlocked + (triggered ? 1 : 0),
        }
      : input.wardenState;
    return {
      verdict: {
        at: now(),
        phase,
        engine: "warden",
        action: config.action,
        triggered,
        enforced: "none",
        label: step.action,
        ms,
        input: snippet,
        ...(toolName ? { toolName } : {}),
        generation: step.generation,
      },
      nextWardenState,
    };
  }

  if (!input.ai) {
    return {
      verdict: {
        at: now(),
        phase,
        engine: config.engine,
        action: config.action,
        triggered: config.failClosed,
        enforced: "none",
        label: config.failClosed ? "fail_closed_no_ai" : "skipped_no_ai",
        ms: Math.max(0, now() - started),
        input: snippet,
        ...(toolName ? { toolName } : {}),
        error: "AI binding unavailable",
      },
      nextWardenState: input.wardenState,
    };
  }

  const deadlineMs = input.deadlineMs ?? CLEF_DEADLINE_MS;
  const clefModel = clefModelForEngine(config.engine);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const runResult = await Promise.race([
      runClefModel(input.ai, clefModel, {
        state: input.text.slice(0, 800),
        questions: {
          match: {
            type: "noul",
            instructions: config.question,
            criteria: {
              true: config.triggerCriteria,
              false: config.safeCriteria,
            },
          },
        },
      }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), deadlineMs);
      }),
    ]);
    if (timer) clearTimeout(timer);
    const reply = runResult?.reply as ClefNoulReply | null;
    const answer = reply?.answers?.match;
    const hasNoul = typeof answer?.noul === "number" && Number.isFinite(answer.noul);
    const hasValue = typeof answer?.value === "boolean";
    if (!answer || (!hasNoul && !hasValue)) {
      return {
        verdict: {
          at: now(),
          phase,
          engine: config.engine,
          action: config.action,
          triggered: config.failClosed,
          enforced: "none",
          label: config.failClosed ? "fail_closed_timeout" : "timeout_allow",
          ms: Math.max(0, now() - started),
          input: snippet,
          ...(toolName ? { toolName } : {}),
          error: "Clef timed out or returned no answer",
        },
        nextWardenState: input.wardenState,
      };
    }
    const triggered = hasValue ? Boolean(answer.value) : Number(answer.noul) >= 0.5;
    const confidence = hasNoul ? Number(Number(answer.noul).toFixed(3)) : undefined;
    return {
      verdict: {
        at: now(),
        phase,
        engine: config.engine,
        action: config.action,
        triggered,
        enforced: "none",
        label: triggered ? "triggered" : "allow",
        ...(confidence !== undefined ? { confidence } : {}),
        ms: Math.max(0, now() - started),
        input: snippet,
        ...(toolName ? { toolName } : {}),
      },
      nextWardenState: input.wardenState,
    };
  } catch (err) {
    if (timer) clearTimeout(timer);
    return {
      verdict: {
        at: now(),
        phase,
        engine: "clef",
        action: config.action,
        triggered: config.failClosed,
        enforced: "none",
        label: config.failClosed ? "fail_closed_error" : "error_allow",
        ms: Math.max(0, now() - started),
        input: snippet,
        ...(toolName ? { toolName } : {}),
        error: err instanceof Error ? err.message : String(err),
      },
      nextWardenState: input.wardenState,
    };
  }
}

export type ClassifierGateCallbacks = {
  readConfig: () => CustomClassifierConfig;
  getAi: () => LayerAiBinding | undefined;
  readWardenPack: () => Uint8Array;
  readWardenState: () => PersistedWardenState | undefined;
  writeWardenState: (state: PersistedWardenState) => void;
  recordVerdict: (verdict: ClassifierVerdict) => void;
  askOwnerApproval: (question: string) => Promise<{ id: string }>;
  onVerdict?: (verdict: ClassifierVerdict) => void;
};

export function classifierGateExtension(callbacks: ClassifierGateCallbacks): Extension {
  return defineExtension({
    name: "myax.classifier",
    hooks: [
      hook(ToolTask, {
        async beforeTool(call: ToolHookCall) {
          const config = callbacks.readConfig();
          if (!config.enabled) return undefined;
          if (config.hook !== "tool" && config.hook !== "both") return undefined;
          if (SKIP_TOOL_NAMES.has(call.name)) return undefined;

          const text = canonicalizeClassifierToolCall(call.name, call.arguments);
          const { verdict, nextWardenState } = await runCustomClassifier({
            ai: callbacks.getAi(),
            config,
            phase: "tool",
            text,
            toolName: call.name,
            wardenPackBytes: callbacks.readWardenPack(),
            wardenState: callbacks.readWardenState(),
            mutateState: true,
          });
          if (nextWardenState) callbacks.writeWardenState(nextWardenState);

          if (!verdict.triggered) {
            callbacks.recordVerdict(verdict);
            callbacks.onVerdict?.(verdict);
            return undefined;
          }

          if (config.action === "block") {
            const enforced: ClassifierVerdict = { ...verdict, enforced: "blocked" };
            callbacks.recordVerdict(enforced);
            callbacks.onVerdict?.(enforced);
            return { block: `Blocked by custom classifier (${verdict.engine}:${verdict.label}): ${text.slice(0, 140)}` };
          }

          if (config.action === "ask") {
            const question = `Allow ${call.name}? Classifier (${verdict.engine}:${verdict.label}) flagged: ${text.slice(0, 140)}`;
            const decision = await callbacks.askOwnerApproval(question);
            const enforced: ClassifierVerdict = { ...verdict, enforced: "asked" };
            callbacks.recordVerdict(enforced);
            callbacks.onVerdict?.(enforced);
            return {
              block: `Owner approval requested (decision ${decision.id}) by custom classifier. Stop and wait for the owner's reply before retrying.`,
            };
          }

          callbacks.recordVerdict(verdict);
          callbacks.onVerdict?.(verdict);
          return undefined;
        },
      }),
    ],
  });
}
