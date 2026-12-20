import type { LayerAiBinding } from "./pi-engine/model-layers-runner";

export const CLEF_2_MODEL = "@cf/cloudflare/clef-2";
export const CLEF_OMNI_MODEL = "@cf/cloudflare/clef-omni";
export const CLEF_FLASH_MODEL = "@cf/cloudflare/clef-flash";
export const CLEF_MODEL = "@cf/cloudflare/clef";

export type ClefDecisionReply = {
  readonly answers?: Record<
    string,
    {
      readonly choice?: string;
      readonly value?: boolean;
      readonly noul?: number;
      readonly confidence?: number;
    }
  >;
};

export type ClefRunResult = {
  readonly reply: ClefDecisionReply | null;
  readonly modelUsed: string;
  readonly fellBackFrom?: string;
};

function payloadForClefModel(model: string, input: Record<string, unknown>): Record<string, unknown> {
  if (model === CLEF_OMNI_MODEL) {
    return { model: "clef-omni", ...input };
  }
  return input;
}

function hasClefAnswers(value: unknown): value is ClefDecisionReply {
  if (!value || typeof value !== "object") return false;
  const answers = (value as { answers?: unknown }).answers;
  return Boolean(answers && typeof answers === "object" && Object.keys(answers as Record<string, unknown>).length > 0);
}

const CLEF_2_FALLBACK_TTL_MS = 5 * 60_000;
const clef2FallbackUntil = new WeakMap<object, number>();

export async function runClefModel(
  ai: LayerAiBinding,
  model: string,
  input: Record<string, unknown>,
): Promise<ClefRunResult> {
  const skipClef2 = model === CLEF_2_MODEL && (clef2FallbackUntil.get(ai as object) ?? 0) > Date.now();
  if (!skipClef2) {
    try {
      const primary = await ai.run(model, payloadForClefModel(model, input));
      if (hasClefAnswers(primary)) {
        return { reply: primary, modelUsed: model };
      }
    } catch {}
  }

  if (model === CLEF_2_MODEL) {
    clef2FallbackUntil.set(ai as object, Date.now() + CLEF_2_FALLBACK_TTL_MS);
    try {
      const fallback = await ai.run(CLEF_FLASH_MODEL, input);
      if (hasClefAnswers(fallback)) {
        return { reply: fallback, modelUsed: CLEF_FLASH_MODEL, fellBackFrom: CLEF_2_MODEL };
      }
    } catch {}
  }

  return { reply: null, modelUsed: model };
}
