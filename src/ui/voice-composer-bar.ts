import type { VoiceStatus } from "../fsm/voice-status";
import { findVoiceTtsModel } from "../voice-tts";

export type VoiceBarTone =
  | "listening"
  | "speaking"
  | "thinking"
  | "working"
  | "connecting"
  | "reconnecting";

export type VoiceBarStateInput = {
  status: VoiceStatus;
  starting: boolean;
  reconnecting: boolean;
  reconnectAttempt?: number;
  maxReconnectAttempts?: number;
  voiceReady?: boolean;
  piBusy: boolean;
  outputLevel: number;
  interim?: string | null;
  mirrorDraftActive?: boolean;
};

export type VoiceBarPresentation = {
  tone: VoiceBarTone;
  statusLabel: string;
  caption: string;
  isLiveInterim: boolean;
};

const SHORT_MODEL_LABELS: Record<string, string> = {
  "@cf/deepgram/aura-2-en": "Aura-2 EN",
  "@cf/deepgram/aura-2-es": "Aura-2 ES",
  "@cf/deepgram/aura-1": "Aura-1",
  "@cf/myshell-ai/melotts": "MeloTTS",
  "openai/gpt-live-1.2": "Live 1.2",
  "openai/gpt-realtime-2.1": "Realtime 2.1",
  "openai/gpt-realtime-2.1-mini": "RT 2.1 Mini",
  "openai/gpt-4o-mini-tts": "GPT-4o TTS",
  "openai/tts-1": "TTS-1",
  "gemini-4-live": "Gemini 4",
  "gemini-4-live-translate": "Translate",
  "s0-voice/local": "s0-voice",
  "sanotts/en-hfc-26k": "sanoTTS",
};

export function shortVoiceModelLabel(modelId: string | undefined): string {
  if (!modelId) return "Voice";
  const mapped = SHORT_MODEL_LABELS[modelId];
  if (mapped) return mapped;
  const known = findVoiceTtsModel(modelId);
  const raw = (known?.label ?? modelId.split("/").pop() ?? "Voice")
    .replace(/\s*\([^)]*\)\s*/g, " ")
    .replace(/^(OpenAI|GPT|Google)\s+/i, "")
    .trim();
  if (!raw) return "Voice";
  return raw.length > 14 ? `${raw.slice(0, 13).trimEnd()}…` : raw;
}

export function deriveVoiceBarPresentation(input: VoiceBarStateInput): VoiceBarPresentation {
  const cleanInterim =
    !input.mirrorDraftActive && typeof input.interim === "string" ? input.interim.trim() : "";

  if (input.reconnecting) {
    const attempt = Math.max(1, input.reconnectAttempt ?? 1);
    const max = Math.max(attempt, input.maxReconnectAttempts ?? 4);
    return {
      tone: "reconnecting",
      statusLabel: "Reconnecting",
      caption: `Attempt ${attempt} of ${max}`,
      isLiveInterim: false,
    };
  }

  if (input.starting) {
    return {
      tone: "connecting",
      statusLabel: "Connecting",
      caption: input.voiceReady ? "Opening microphone…" : "Preparing audio…",
      isLiveInterim: false,
    };
  }

  if (input.status === "speaking" || input.outputLevel > 0.008) {
    return {
      tone: "speaking",
      statusLabel: "Speaking",
      caption: cleanInterim || "Speak anytime to interrupt",
      isLiveInterim: Boolean(cleanInterim),
    };
  }

  if (input.piBusy) {
    return {
      tone: "working",
      statusLabel: "Working",
      caption: cleanInterim || (input.status === "listening" ? "Listening while working" : "Running tools in session"),
      isLiveInterim: Boolean(cleanInterim),
    };
  }

  if (input.status === "thinking") {
    return {
      tone: "thinking",
      statusLabel: "Thinking",
      caption: cleanInterim || "Preparing reply",
      isLiveInterim: Boolean(cleanInterim),
    };
  }

  return {
    tone: "listening",
    statusLabel: "Listening",
    caption: cleanInterim || "Speak naturally",
    isLiveInterim: Boolean(cleanInterim),
  };
}
