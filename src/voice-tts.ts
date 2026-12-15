import type { TTSProvider } from "@cloudflare/voice";

export type VoiceTtsProvider = "deepgram" | "melotts" | "openai-gateway";

export type VoiceTtsModelOption = {
  readonly id: string;
  readonly label: string;
  readonly provider: VoiceTtsProvider;
  readonly upstreamModel?: string;
  readonly defaultSpeaker: string;
  readonly speakers: readonly string[];
};

export const VOICE_TTS_MODELS: readonly VoiceTtsModelOption[] = [
  {
    id: "@cf/deepgram/aura-2-en",
    label: "Aura-2 English (Workers AI, fast)",
    provider: "deepgram",
    defaultSpeaker: "asteria",
    speakers: [
      "asteria",
      "thalia",
      "luna",
      "orion",
      "apollo",
      "athena",
      "arcas",
      "aurora",
      "iris",
      "jupiter",
      "neptune",
      "ophelia",
      "orpheus",
      "pandora",
    ],
  },
  {
    id: "openai/gpt-4o-mini-tts",
    label: "OpenAI GPT-4o Mini TTS (AI Gateway)",
    provider: "openai-gateway",
    upstreamModel: "gpt-4o-mini-tts",
    defaultSpeaker: "coral",
    speakers: [
      "coral",
      "sage",
      "ash",
      "ballad",
      "verse",
      "marin",
      "cedar",
      "nova",
      "alloy",
      "onyx",
      "shimmer",
      "echo",
      "fable",
    ],
  },
  {
    id: "openai/tts-1",
    label: "OpenAI TTS-1 (AI Gateway, low latency)",
    provider: "openai-gateway",
    upstreamModel: "tts-1",
    defaultSpeaker: "nova",
    speakers: [
      "nova",
      "alloy",
      "echo",
      "fable",
      "onyx",
      "shimmer",
    ],
  },
  {
    id: "@cf/myshell-ai/melotts",
    label: "MeloTTS Multilingual (Workers AI)",
    provider: "melotts",
    defaultSpeaker: "en",
    speakers: [
      "en",
      "es",
      "fr",
      "zh",
      "jp",
      "kr",
    ],
  },
  {
    id: "@cf/deepgram/aura-2-es",
    label: "Aura-2 Spanish (Workers AI)",
    provider: "deepgram",
    defaultSpeaker: "aquila",
    speakers: [
      "aquila",
      "celeste",
      "estrella",
      "nestor",
      "sirio",
      "diana",
      "carina",
      "alvaro",
      "selena",
      "javier",
    ],
  },
  {
    id: "@cf/deepgram/aura-1",
    label: "Aura-1 English (Workers AI, classic)",
    provider: "deepgram",
    defaultSpeaker: "asteria",
    speakers: [
      "asteria",
      "luna",
      "stella",
      "athena",
      "hera",
      "orion",
      "arcas",
      "perseus",
      "angus",
      "orpheus",
      "helios",
      "zeus",
    ],
  },
];

export const DEFAULT_VOICE_TTS_MODEL = VOICE_TTS_MODELS[0].id;
export const DEFAULT_VOICE_TTS_SPEAKER = VOICE_TTS_MODELS[0].defaultSpeaker;
export const FALLBACK_VOICE_TTS_MODEL = "@cf/deepgram/aura-1";
export const VOICE_TTS_STORAGE_KEY = "my-ax-voice-tts";

export type VoiceTtsConfig = {
  readonly model: string;
  readonly speaker: string;
};

export type VoiceTtsGatewayConfig = {
  readonly baseURL: string;
  readonly headers: Record<string, string>;
};

const TTS_BY_ID = new Map(VOICE_TTS_MODELS.map((option) => [option.id, option]));

export function findVoiceTtsModel(id: string | undefined): VoiceTtsModelOption | undefined {
  return id ? TTS_BY_ID.get(id) : undefined;
}

export function defaultVoiceTtsConfig(): VoiceTtsConfig {
  return { model: DEFAULT_VOICE_TTS_MODEL, speaker: DEFAULT_VOICE_TTS_SPEAKER };
}

export function sanitizeVoiceTtsConfig(raw: unknown): VoiceTtsConfig {
  if (!raw || typeof raw !== "object") return defaultVoiceTtsConfig();
  const record = raw as { model?: unknown; speaker?: unknown };
  const option = typeof record.model === "string" ? TTS_BY_ID.get(record.model.trim()) : undefined;
  const resolved = option ?? VOICE_TTS_MODELS[0];
  const candidateSpeaker = typeof record.speaker === "string" ? record.speaker.trim().toLowerCase() : "";
  const speaker = resolved.speakers.includes(candidateSpeaker) ? candidateSpeaker : resolved.defaultSpeaker;
  return { model: resolved.id, speaker };
}

export interface VoiceTtsAiBinding {
  run(
    model: string,
    input: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): Promise<unknown>;
}

function decodeBase64ToArrayBuffer(base64: string): ArrayBuffer | null {
  const cleaned = base64.replace(/^data:audio\/[^;]+;base64,/i, "").trim();
  if (!cleaned) return null;
  try {
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes.buffer;
  } catch {
    return null;
  }
}

async function synthesizeWithDeepgram(
  ai: VoiceTtsAiBinding,
  model: string,
  speaker: string,
  text: string,
  signal?: AbortSignal,
): Promise<ArrayBuffer | null> {
  const response = (await ai.run(
    model,
    { text, speaker },
    {
      returnRawResponse: true,
      ...(signal ? { signal } : {}),
    },
  )) as Response | null;
  if (!response || !response.ok) return null;
  return await response.arrayBuffer();
}

async function synthesizeWithMeloTts(
  ai: VoiceTtsAiBinding,
  model: string,
  lang: string,
  text: string,
  signal?: AbortSignal,
): Promise<ArrayBuffer | null> {
  const result = await ai.run(
    model,
    { prompt: text, lang },
    signal ? { signal } : undefined,
  );
  if (!result) return null;
  if (result instanceof ArrayBuffer) return result;
  if (result instanceof Uint8Array) {
    return result.buffer.slice(result.byteOffset, result.byteOffset + result.byteLength) as ArrayBuffer;
  }
  if (typeof Response !== "undefined" && result instanceof Response) {
    if (!result.ok) return null;
    const contentType = result.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const parsed = (await result.json()) as { audio?: unknown };
      return typeof parsed?.audio === "string" ? decodeBase64ToArrayBuffer(parsed.audio) : null;
    }
    return await result.arrayBuffer();
  }
  if (typeof result === "object" && "audio" in result && typeof (result as { audio?: unknown }).audio === "string") {
    return decodeBase64ToArrayBuffer((result as { audio: string }).audio);
  }
  return null;
}

async function synthesizeWithOpenAiGateway(
  gateway: VoiceTtsGatewayConfig,
  upstreamModel: string,
  speaker: string,
  text: string,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<ArrayBuffer | null> {
  const speechUrl = `${gateway.baseURL.replace(/\/$/, "")}/audio/speech`;
  const payload: Record<string, unknown> = {
    model: upstreamModel,
    voice: speaker,
    input: text,
    response_format: "mp3",
  };
  if (upstreamModel === "gpt-4o-mini-tts") {
    payload.instructions = "Speak naturally, clearly, and concisely like a sharp teammate on a voice call.";
  }
  const response = await fetchFn(speechUrl, {
    method: "POST",
    headers: { ...gateway.headers, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) return null;
  return await response.arrayBuffer();
}

export class SwappableWorkersAITTS implements TTSProvider {
  constructor(
    private readonly ai: VoiceTtsAiBinding,
    private readonly readConfig: () => VoiceTtsConfig,
    private readonly readGateway?: () => VoiceTtsGatewayConfig | null,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly pinnedSpeaker = false,
  ) {}

  private prepared=new Map<string,Promise<ArrayBuffer|null>>();
  private cacheKey(text:string) {
    const {model,speaker}=sanitizeVoiceTtsConfig(this.readConfig());
    return JSON.stringify([model,speaker,text]);
  }
  async prepare(lines:readonly string[]) {
    this.prepared.clear();
    await Promise.all(lines.map(async text=>{
      const key=this.cacheKey(text);
      const pending=this.render(text);
      this.prepared.set(key,pending);
      if(!(await pending)?.byteLength && this.prepared.get(key)===pending) this.prepared.delete(key);
    }));
  }
  async synthesize(text:string,signal?:AbortSignal):Promise<ArrayBuffer|null> {
    if(signal?.aborted)return null;
    const prepared=this.prepared.get(this.cacheKey(text));
    if(prepared){
      const audio=await prepared;
      if(signal?.aborted)return null;
      if(audio?.byteLength)return audio.slice(0);
    }
    return this.render(text,signal);
  }
  private async render(text: string, signal?: AbortSignal): Promise<ArrayBuffer | null> {
    if (signal?.aborted) return null;
    const config = sanitizeVoiceTtsConfig(this.readConfig());
    const option = findVoiceTtsModel(config.model) ?? VOICE_TTS_MODELS[0];
    try {
      let primary: ArrayBuffer | null = null;
      if (option.provider === "melotts") {
        primary = await synthesizeWithMeloTts(this.ai, option.id, config.speaker, text, signal);
      } else if (option.provider === "openai-gateway") {
        const gateway = this.readGateway?.() ?? null;
        if (gateway && option.upstreamModel) {
          primary = await synthesizeWithOpenAiGateway(
            gateway,
            option.upstreamModel,
            config.speaker,
            text,
            signal,
            this.fetchFn,
          );
        }
      } else {
        primary = await synthesizeWithDeepgram(this.ai, option.id, config.speaker, text, signal);
      }
      if (signal?.aborted) return null;
      if (primary && primary.byteLength > 0) return primary;
    } catch {
      if (signal?.aborted) return null;
    }
    if (signal?.aborted) return null;
    if (this.pinnedSpeaker) return null;
    if (config.model !== DEFAULT_VOICE_TTS_MODEL) {
      try {
        const aura2 = await synthesizeWithDeepgram(this.ai, DEFAULT_VOICE_TTS_MODEL, DEFAULT_VOICE_TTS_SPEAKER, text, signal);
        if (!signal?.aborted && aura2 && aura2.byteLength > 0) return aura2;
      } catch {
        if (signal?.aborted) return null;
      }
    }
    if (config.model === FALLBACK_VOICE_TTS_MODEL || signal?.aborted) return null;
    try {
      const fallback = await synthesizeWithDeepgram(this.ai, FALLBACK_VOICE_TTS_MODEL, DEFAULT_VOICE_TTS_SPEAKER, text, signal);
      return signal?.aborted ? null : fallback;
    } catch {
      return null;
    }
  }
}
