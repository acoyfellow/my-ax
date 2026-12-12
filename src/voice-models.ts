export interface VoiceModelOption {
  id: string;
  label: string;
  provider: "workers-ai" | "openai";
  kind: "stt" | "tts";
  streaming: boolean;
  description: string;
}

export const VOICE_STT_MODELS: readonly VoiceModelOption[] = [
  {
    id: "@cf/deepgram/flux",
    label: "Deepgram Flux (Realtime)",
    provider: "workers-ai",
    kind: "stt",
    streaming: true,
    description: "Lowest-latency streaming turn-taking STT on Workers AI.",
  },
  {
    id: "@cf/deepgram/nova-3",
    label: "Deepgram Nova-3",
    provider: "workers-ai",
    kind: "stt",
    streaming: true,
    description: "High-accuracy multilingual streaming STT on Workers AI.",
  },
] as const;

export const VOICE_TTS_MODELS: readonly VoiceModelOption[] = [
  {
    id: "@cf/deepgram/aura-2-en",
    label: "Deepgram Aura-2 (EN)",
    provider: "workers-ai",
    kind: "tts",
    streaming: true,
    description: "Natural low-latency conversational TTS on Workers AI.",
  },
  {
    id: "@cf/deepgram/aura-1",
    label: "Deepgram Aura-1",
    provider: "workers-ai",
    kind: "tts",
    streaming: true,
    description: "Classic fast Workers AI TTS.",
  },
] as const;

export const VOICE_SPEAKERS = [
  "asteria",
  "luna",
  "orion",
  "arcas",
  "perseus",
  "angus",
  "orpheus",
  "helios",
  "zeus",
] as const;

export type VoiceSpeaker = (typeof VOICE_SPEAKERS)[number];

export interface VoiceModelSelection {
  sttModel: string;
  ttsModel: string;
  speaker: VoiceSpeaker;
}

export const DEFAULT_VOICE_SELECTION: VoiceModelSelection = {
  sttModel: "@cf/deepgram/flux",
  ttsModel: "@cf/deepgram/aura-2-en",
  speaker: "asteria",
};

export function resolveVoiceModelSelection(
  input?: Partial<Record<keyof VoiceModelSelection, unknown>>,
): VoiceModelSelection {
  const sttModel =
    typeof input?.sttModel === "string" && VOICE_STT_MODELS.some((m) => m.id === input.sttModel)
      ? input.sttModel
      : DEFAULT_VOICE_SELECTION.sttModel;
  const ttsModel =
    typeof input?.ttsModel === "string" && VOICE_TTS_MODELS.some((m) => m.id === input.ttsModel)
      ? input.ttsModel
      : DEFAULT_VOICE_SELECTION.ttsModel;
  const speaker =
    typeof input?.speaker === "string" && (VOICE_SPEAKERS as readonly string[]).includes(input.speaker)
      ? (input.speaker as VoiceSpeaker)
      : DEFAULT_VOICE_SELECTION.speaker;
  return { sttModel, ttsModel, speaker };
}
