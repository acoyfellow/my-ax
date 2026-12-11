import { CLEF_2_MODEL, runClefModel } from "./clef-model";
import { FALLBACK_LAYER_OPENER, MYAX_OPENER_TOPICS } from "./model-layers";
import type { LayerAiBinding } from "./pi-engine/model-layers-runner";
import { extractCompleteSentences, type VoiceTurnProgress } from "./voice-layers";
import { toolNarrationPhrase } from "./voice-narration";

export type VoiceDualBrainIntent = "stop" | "status" | "steer" | "quick_reply" | "dispatch_work";

export type VoiceRouteDecision = {
  readonly intent: VoiceDualBrainIntent;
  readonly topic: string;
  readonly opener: string;
  readonly ms: number;
  readonly modelUsed: string;
};

export const VOICE_ROUTER_DEADLINE_MS = 650;
export const VOICE_QUICK_REPLY_MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";
export const VOICE_QUICK_REPLY_DEADLINE_MS = 2_400;

const STOP_COMMAND_RE = /^(?:please\s+)?(?:stop|cancel|abort|never\s*mind|hold\s+on\s+stop|stop\s+(?:that|it|now|working|please))\b[.!?]*$/iu;
const STATUS_COMMAND_RE = /^(?:how(?:'s|\s+is)\s+it\s+going|what\s+are\s+you\s+doing|status|any\s+update|are\s+you\s+done|still\s+working)\b[?.!]*$/iu;

const QUICK_VOICE_SYSTEM_PROMPT =
  "You are speaking on a live phone call as a personal engineering assistant. Reply naturally in 1 to 2 short spoken sentences (under 35 words). Never use markdown, bullet points, or code blocks. If the user asks about their private files, live systems, or coding tasks you cannot see, say you'll look into it.";

export function matchFastVoiceCommand(transcript: string, workActive: boolean): VoiceDualBrainIntent | null {
  const cleaned = transcript.trim();
  if (!cleaned) return null;
  if (STOP_COMMAND_RE.test(cleaned)) return "stop";
  if (workActive && STATUS_COMMAND_RE.test(cleaned)) return "status";
  return null;
}

export async function routeVoiceUtterance(
  ai: LayerAiBinding | undefined,
  transcript: string,
  workActive: boolean,
  options?: { deadlineMs?: number; now?: () => number },
): Promise<VoiceRouteDecision> {
  const now = options?.now ?? Date.now;
  const started = now();
  const fast = matchFastVoiceCommand(transcript, workActive);
  if (fast) {
    return {
      intent: fast,
      topic: "other",
      opener: fast === "stop" ? "Stopped." : "Checking progress now.",
      ms: Math.max(0, now() - started),
      modelUsed: "deterministic",
    };
  }

  const fallbackIntent: VoiceDualBrainIntent = workActive ? "steer" : "dispatch_work";
  const fallback: VoiceRouteDecision = {
    intent: fallbackIntent,
    topic: "other",
    opener: workActive ? "Got it, steering that now." : FALLBACK_LAYER_OPENER,
    ms: 0,
    modelUsed: "fallback",
  };
  if (!ai) return { ...fallback, ms: Math.max(0, now() - started) };

  const deadlineMs = options?.deadlineMs ?? VOICE_ROUTER_DEADLINE_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      runClefModel(ai, CLEF_2_MODEL, {
        state: workActive ? `[Background work running] User said: ${transcript.slice(0, 500)}` : transcript.slice(0, 500),
        questions: {
          topic: {
            type: "choice",
            instructions: "What is this spoken request mainly about?",
            criteria: Object.fromEntries(Object.keys(MYAX_OPENER_TOPICS).map((topic) => [topic, `The request is mainly about ${topic}`])),
          },
          needs_worker: {
            type: "noul",
            instructions: "Does this spoken request need tools, shell commands, reading files, checking computers, web lookup, memory, coding, or modifying state?",
            criteria: {
              true: "Needs tools, code, files, shell, web browsing, memory, scheduling, widgets, or steering an active background task.",
              false: "Pure greeting, small talk, quick general-knowledge question, simple math, or brief conversational remark answerable directly without tools.",
            },
          },
          is_status_check: {
            type: "noul",
            instructions: "Is the user simply asking for a progress update on work currently running in the background?",
            criteria: {
              true: "Asks how the current task is going, what step is running, or whether it finished.",
              false: "Gives a new instruction, asks a general question, or requests a new task.",
            },
          },
        },
      }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), deadlineMs);
      }),
    ]);
    const ms = Math.max(0, now() - started);
    if (!result?.reply?.answers) return { ...fallback, ms };
    const answers = result.reply.answers;
    const rawTopic = answers.topic?.choice ?? "other";
    const topic = rawTopic in MYAX_OPENER_TOPICS ? rawTopic : "other";
    const needsAnswer = answers.needs_worker;
    const needsWorker = typeof needsAnswer?.noul === "number" ? needsAnswer.noul >= 0.35 : needsAnswer?.value !== false;
    const statusAnswer = answers.is_status_check;
    const isStatus = typeof statusAnswer?.noul === "number" ? statusAnswer.noul >= 0.6 : statusAnswer?.value === true;

    if (workActive && isStatus) {
      return { intent: "status", topic, opener: "Checking progress now.", ms, modelUsed: result.modelUsed };
    }
    if (!needsWorker && topic === "other") {
      return { intent: "quick_reply", topic, opener: "", ms, modelUsed: result.modelUsed };
    }
    if (workActive) {
      return { intent: "steer", topic, opener: "Got it, steering that now.", ms, modelUsed: result.modelUsed };
    }
    return {
      intent: "dispatch_work",
      topic,
      opener: MYAX_OPENER_TOPICS[topic] ?? FALLBACK_LAYER_OPENER,
      ms,
      modelUsed: result.modelUsed,
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

type FastChatReply = {
  readonly response?: string;
  readonly choices?: ReadonlyArray<{ readonly message?: { readonly content?: string | null } }>;
};

export async function generateQuickVoiceReply(
  ai: LayerAiBinding | undefined,
  transcript: string,
  options?: { deadlineMs?: number },
): Promise<string | null> {
  if (!ai) return null;
  const deadlineMs = options?.deadlineMs ?? VOICE_QUICK_REPLY_DEADLINE_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const reply = (await Promise.race([
      ai
        .run(VOICE_QUICK_REPLY_MODEL, {
          messages: [
            { role: "system", content: QUICK_VOICE_SYSTEM_PROMPT },
            { role: "user", content: transcript.slice(0, 600) },
          ],
          max_tokens: 90,
        })
        .catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), deadlineMs);
      }),
    ])) as FastChatReply | null;
    const text = (reply?.response ?? reply?.choices?.[0]?.message?.content ?? "").trim();
    if (!text) return null;
    const spoken = extractCompleteSentences(text, true).join(" ").trim();
    return spoken || text.slice(0, 220);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

const SUMMARY_VOICE_SYSTEM_PROMPT =
  "You are speaking the final result of a completed background task over a live phone call. Give the actual answer and key takeaway in 2 to 3 short, natural spoken sentences under 55 words total. Plain English only, no markdown, no bullet points, no filler preamble.";

export async function summarizeVoiceOutcomeWithAi(
  ai: LayerAiBinding | undefined,
  text: string | undefined,
  reason?: string,
  options?: { deadlineMs?: number },
): Promise<string> {
  const raw = (text ?? "").trim();
  if (!raw || raw.length <= 200 || !ai) {
    return summarizeVoiceOutcome(text, reason);
  }
  const deadlineMs = options?.deadlineMs ?? 1_200;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const reply = (await Promise.race([
      ai
        .run(VOICE_QUICK_REPLY_MODEL, {
          messages: [
            { role: "system", content: SUMMARY_VOICE_SYSTEM_PROMPT },
            { role: "user", content: raw.slice(0, 3_200) },
          ],
          max_tokens: 110,
        })
        .catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), deadlineMs);
      }),
    ])) as FastChatReply | null;
    const distilled = (reply?.response ?? reply?.choices?.[0]?.message?.content ?? "").trim();
    if (!distilled) return summarizeVoiceOutcome(text, reason);
    return distilled.replace(/\s+/gu, " ").slice(0, 420);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function summarizeVoiceOutcome(text: string | undefined, reason?: string): string {
  const raw = (text ?? "").trim();
  if (!raw) {
    return reason ? `The task ended: ${reason}.` : "Done.";
  }
  const sentences = extractCompleteSentences(raw, true);
  const combined = sentences.join(" ").trim();
  if (!combined) return "Done. Check the thread for the details.";
  if (combined.length <= 260) return combined;
  return `${combined.slice(0, 257).trimEnd()}…`;
}

type Block = Record<string, unknown>;

function blocksOf(message: unknown): Block[] {
  if (!message || typeof message !== "object") return [];
  const content = (message as { content?: unknown }).content;
  return Array.isArray(content) ? (content as Block[]) : [];
}

function recentToolCalls(progress: VoiceTurnProgress): Array<{ id: string; name: string; args?: Record<string, unknown> }> {
  const messages = [
    ...progress.entries.flatMap((entry) => entry.model ?? []),
    ...(progress.partial ? [progress.partial] : []),
  ];
  const calls: Array<{ id: string; name: string; args?: Record<string, unknown> }> = [];
  for (const message of messages) {
    if ((message as { role?: string })?.role !== "assistant") continue;
    for (const block of blocksOf(message)) {
      if (block.type === "toolCall" && typeof block.name === "string" && block.name) {
        calls.push({
          id: String(block.id ?? `${block.name}:${calls.length}`),
          name: block.name,
          args: block.arguments && typeof block.arguments === "object" ? (block.arguments as Record<string, unknown>) : undefined,
        });
      }
    }
  }
  return calls;
}

export function extractRecentToolCalls(
  progress: VoiceTurnProgress,
): Array<{ id: string; name: string; args?: Record<string, unknown> }> {
  return recentToolCalls(progress);
}

export function describeLiveWorkStatus(progress: VoiceTurnProgress): string {
  if (!progress.busy) return "That task just finished.";
  const calls = recentToolCalls(progress);
  const latest = calls.at(-1);
  if (!latest) return "Still working on that now.";
  const phrase = toolNarrationPhrase(latest.name);
  return `Still working — ${phrase}.`;
}

export function extractPendingVoiceQuestion(progress: VoiceTurnProgress): { id: string; prompt: string } | null {
  const calls = recentToolCalls(progress);
  for (let i = calls.length - 1; i >= 0; i -= 1) {
    const call = calls[i];
    if (call.name !== "ask_user" && call.name !== "ask_owner") continue;
    const rawQuestion = typeof call.args?.question === "string"
      ? call.args.question
      : typeof call.args?.prompt === "string"
        ? call.args.prompt
        : typeof call.args?.title === "string"
          ? call.args.title
          : "";
    const compact = rawQuestion.trim().replace(/\s+/gu, " ").slice(0, 180);
    return {
      id: call.id,
      prompt: compact ? `I need your decision: ${compact}` : "I need your decision before continuing.",
    };
  }
  return null;
}
