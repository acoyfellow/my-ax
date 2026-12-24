import type { Hono } from "hono";
import type { AppEnv } from "../app-env";
import { accessMiddleware } from "../auth";
import { CLEF_2_MODEL, runClefModel } from "../clef-model";
import { COSMIC_FEELINGS, normalizeCosmicFeelings, type CosmicFeelings } from "../cosmic-feelings";
import type { LayerAiBinding } from "../pi-engine/model-layers-runner";

export const AURA_MOOD_PATH = "/api/aura-mood";
const CLEF_MOOD_TIMEOUT_MS = 1_500;

const FEELING_QUESTIONS = Object.fromEntries(
  Object.entries(COSMIC_FEELINGS).map(([key, [instructions, yes, no]]) => [key, { type: "noul", instructions, criteria: { true: yes, false: no } }]),
);

export type ClassifiedAuraLabel =
  | "calm"
  | "deep-think"
  | "streaming"
  | "tool"
  | "approval"
  | "error"
  | "synced"
  | "late-night"
  | "celebrate";

const LABEL_TO_MOOD: Record<ClassifiedAuraLabel, string> = {
  calm: "idle",
  "deep-think": "thinking",
  streaming: "streaming",
  tool: "tool",
  approval: "approval",
  error: "error",
  synced: "synced",
  "late-night": "sleep",
  celebrate: "fireworks",
};

export function mapClefChoiceToAura(choice: string | undefined): { label: ClassifiedAuraLabel; mood: string } {
  const clean = (choice ?? "").trim().toLowerCase() as ClassifiedAuraLabel;
  if (clean in LABEL_TO_MOOD) {
    return { label: clean, mood: LABEL_TO_MOOD[clean] };
  }
  return { label: "calm", mood: "idle" };
}

export async function classifyAuraMood(
  ai: LayerAiBinding | undefined,
  text: string,
  hints?: { hasPendingHitl?: boolean; hasError?: boolean; hourUtc?: number },
): Promise<{
  mood: string;
  label: ClassifiedAuraLabel;
  confidence: number;
  model: string;
  feelings?: CosmicFeelings;
  fellBackFrom?: string;
  ms: number;
}> {
  const started = Date.now();
  if (hints?.hasError) {
    return { mood: "error", label: "error", confidence: 1, model: "deterministic", ms: Date.now() - started };
  }
  if (hints?.hasPendingHitl) {
    return { mood: "approval", label: "approval", confidence: 1, model: "deterministic", ms: Date.now() - started };
  }
  const snippet = text.trim().slice(0, 1_600);
  if (!ai || !snippet) {
    return { mood: "idle", label: "calm", confidence: 0, model: "fallback", ms: Date.now() - started };
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const result = await Promise.race([
      runClefModel(ai, CLEF_2_MODEL, {
        state: snippet,
        questions: {
          ...FEELING_QUESTIONS,
          aura: {
            type: "choice",
            instructions: "Pick the single ambient mood-ring state that best matches this latest assistant update for a quiet UI border aura.",
            criteria: {
              calm: "Routine completed answer, quiet status, or low-urgency reply.",
              "deep-think": "Complex technical analysis, architecture planning, or multi-step reasoning.",
              streaming: "Active in-progress output or continuing explanation.",
              tool: "Command output, test run, build log, or tool execution report.",
              approval: "Asking the owner to approve, decide, confirm, or choose next steps.",
              error: "Failure, crash, loop warning, broken check, or blocker needing attention.",
              synced: "Deployed live, pushed to main, verified green, or synced cleanly.",
              "late-night": "Idle check-in, paused work, winding down, or quiet monitoring.",
              celebrate: "Major milestone cleared, queue zeroed out, or big win shipped.",
            },
          },
        },
      }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), CLEF_MOOD_TIMEOUT_MS);
      }),
    ]);
    const answers = result?.reply?.answers;
    const ans = answers?.aura;
    const feelings = answers
      ? normalizeCosmicFeelings(Object.fromEntries(Object.keys(COSMIC_FEELINGS).map((key) => [key, answers[key]?.noul])))
      : null;
    const mapped = mapClefChoiceToAura(ans?.choice);
    const conf = typeof ans?.confidence === "number" && Number.isFinite(ans.confidence)
      ? Math.max(0, Math.min(1, ans.confidence))
      : ans?.choice ? 0.75 : 0;
    return {
      mood: mapped.mood,
      label: mapped.label,
      confidence: Number(conf.toFixed(2)),
      model: result?.modelUsed ?? CLEF_2_MODEL,
      ...(feelings ? { feelings } : {}),
      ...(result?.fellBackFrom ? { fellBackFrom: result.fellBackFrom } : {}),
      ms: Date.now() - started,
    };
  } catch {
    return { mood: "idle", label: "calm", confidence: 0, model: "fallback", ms: Date.now() - started };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function registerAuraMoodRoutes(app: Hono<AppEnv>) {
  app.use(AURA_MOOD_PATH, accessMiddleware());
  app.post(AURA_MOOD_PATH, async (c) => {
    const identity = c.get("identity");
    if (!identity?.email) {
      return c.json({ ok: false, error: "unauthorized" }, 401);
    }
    const body = (await c.req.json().catch(() => ({}))) as {
      text?: unknown;
      hasPendingHitl?: unknown;
      hasError?: unknown;
    };
    const text = typeof body.text === "string" ? body.text : "";
    const out = await classifyAuraMood(c.env.AI as unknown as LayerAiBinding | undefined, text, {
      hasPendingHitl: body.hasPendingHitl === true,
      hasError: body.hasError === true,
    });
    return c.json({ ok: true, ...out }, 200, { "Cache-Control": "no-store" });
  });
}
