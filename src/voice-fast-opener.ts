/**
 * Fast zero-thinking voice front layer.
 *
 * When a user speaks and the primary thinking model (e.g. gemini-4-neon) takes
 * >450ms to respond, this front layer calls a tiny zero-thinking Workers AI
 * model (@cf/meta/llama-3.1-8b-instruct-fast) with zero tools and a 24-token
 * budget so the agent speaks a natural, tailored 1-sentence opener in ~250-450ms
 * instead of dead air or a robotic static "On it."
 */
export const VOICE_FAST_OPENER_MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";
export const VOICE_FAST_OPENER_TIMEOUT_MS = 900;

export interface FastOpenerAi {
  run: (model: string, input: Record<string, unknown>) => Promise<unknown>;
}

const SYSTEM_PROMPT =
  "You are the fast voice front-end of an AI assistant on a phone call. " +
  "Give ONE very short, natural spoken acknowledgement (4 to 9 words, plain speech, no markdown, no quotes) " +
  "showing you heard the user while the deeper reasoning model finishes. Never claim a task is already done.";

function extractText(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (raw && typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    if (typeof r.response === "string") return r.response;
    const choices = r.choices;
    if (Array.isArray(choices) && choices[0] && typeof choices[0] === "object") {
      const msg = (choices[0] as Record<string, unknown>).message as Record<string, unknown> | undefined;
      if (typeof msg?.content === "string") return msg.content;
    }
  }
  return "";
}

export function sanitizeFastOpener(text: string): string | null {
  const cleaned = text
    .replace(/[`*_#>\[\]()"]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || cleaned.length < 3 || cleaned.length > 110) return null;
  return cleaned;
}

export async function generateFastVoiceOpener(
  ai: FastOpenerAi | undefined | null,
  transcript: string,
  options: { timeoutMs?: number; signal?: AbortSignal; model?: string } = {},
): Promise<string | null> {
  if (!ai || typeof ai.run !== "function") return null;
  if (options.signal?.aborted) return null;
  const trimmed = transcript.trim();
  if (!trimmed) return null;

  const timeoutMs = options.timeoutMs ?? VOICE_FAST_OPENER_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const result = await Promise.race([
      ai.run(options.model ?? VOICE_FAST_OPENER_MODEL, {
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: trimmed.slice(0, 240) },
        ],
        max_tokens: 24,
        temperature: 0.3,
      }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
    if (options.signal?.aborted || !result) return null;
    return sanitizeFastOpener(extractText(result));
  } catch {
    return null;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
