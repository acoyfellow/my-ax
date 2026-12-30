import type { TTSProvider } from "@cloudflare/voice";

export type VoiceTtsProvider =
  | "deepgram"
  | "melotts"
  | "openai-gateway"
  | "openai-realtime"
  | "google-live"
  | "sanotts-local"
  | "s0-voice-local";

export type VoiceTtsModelOption = {
  readonly id: string;
  readonly label: string;
  readonly provider: VoiceTtsProvider;
  readonly upstreamModel?: string;
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
  readonly method?: string;
  readonly defaultSpeaker: string;
  readonly speakers: readonly string[];
};

const GEMINI_LIVE_SPEAKERS = [
  "puck",
  "charon",
  "kore",
  "fenrir",
  "aoede",
  "leda",
  "orus",
  "zephyr",
] as const;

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
    id: "openai/gpt-live-1.2",
    label: "GPT Live 1.2 (Realtime WebRTC)",
    provider: "openai-realtime",
    upstreamModel: "gpt-live-1.2",
    defaultSpeaker: "coral",
    speakers: [
      "coral",
      "sage",
      "ash",
      "ballad",
      "verse",
      "marin",
      "cedar",
      "alloy",
      "echo",
      "shimmer",
    ],
  },
  {
    id: "openai/gpt-realtime-2.1",
    label: "GPT Realtime 2.1 (Realtime WebRTC)",
    provider: "openai-realtime",
    upstreamModel: "gpt-realtime-2.1",
    defaultSpeaker: "coral",
    speakers: [
      "coral",
      "sage",
      "ash",
      "ballad",
      "verse",
      "marin",
      "cedar",
      "alloy",
      "echo",
      "shimmer",
    ],
  },
  {
    id: "openai/gpt-realtime-2.1-mini",
    label: "GPT Realtime 2.1 Mini (Realtime WebRTC, fast)",
    provider: "openai-realtime",
    upstreamModel: "gpt-realtime-2.1-mini",
    defaultSpeaker: "coral",
    speakers: [
      "coral",
      "sage",
      "ash",
      "ballad",
      "verse",
      "marin",
      "cedar",
      "alloy",
      "echo",
      "shimmer",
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
    id: "gemini-4-live",
    label: "Gemini 4 Live (AI Gateway, audio/live)",
    provider: "google-live",
    upstreamModel: "gemini-4-live",
    contextWindow: 131_072,
    maxOutputTokens: 65_536,
    method: "bidiGenerateContent",
    defaultSpeaker: "puck",
    speakers: GEMINI_LIVE_SPEAKERS,
  },
  {
    id: "gemini-4-live-translate",
    label: "Gemini 4 Live Translate (AI Gateway, audio/live)",
    provider: "google-live",
    upstreamModel: "gemini-4-live-translate",
    contextWindow: 16_384,
    maxOutputTokens: 32_768,
    method: "bidiGenerateContent",
    defaultSpeaker: "puck",
    speakers: GEMINI_LIVE_SPEAKERS,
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
  {
    id: "s0-voice/local",
    label: "s0-voice (Local S0 · <50 ms · $0)",
    provider: "s0-voice-local",
    defaultSpeaker: "s0",
    speakers: ["s0"],
  },
  {
    id: "sanotts/en-hfc-26k",
    label: "sanoTTS Tiny English (53 KB offline fallback)",
    provider: "sanotts-local",
    defaultSpeaker: "hfc",
    speakers: ["hfc"],
  },
];

export const DEFAULT_VOICE_TTS_MODEL = VOICE_TTS_MODELS[0].id;
export const DEFAULT_VOICE_TTS_SPEAKER = VOICE_TTS_MODELS[0].defaultSpeaker;
export const FALLBACK_VOICE_TTS_MODEL = "@cf/deepgram/aura-1";
export const SANOTTS_LOCAL_TTS_MODEL = "sanotts/en-hfc-26k";
export const S0_VOICE_LOCAL_TTS_MODEL = "s0-voice/local";
export const VOICE_TTS_STORAGE_KEY = "my-ax-voice-tts";

export interface LocalTtsFallback {
  synthesize(text: string, signal?: AbortSignal): Promise<ArrayBuffer | null>;
}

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

export function isRealtimeVoiceModel(id: string | undefined): boolean {
  return findVoiceTtsModel(id)?.provider === "openai-realtime";
}

export function isLocalFallbackVoiceModel(id: string | undefined): boolean {
  return findVoiceTtsModel(id)?.provider === "sanotts-local";
}

export function isS0VoiceModel(id: string | undefined): boolean {
  return findVoiceTtsModel(id)?.provider === "s0-voice-local";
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

export function openaiSpeechGatewayUrl(baseURL: string): string {
  const clean = baseURL.replace(/\/+$/, "");
  const root = /\/openai$/.test(clean) ? clean : `${clean}/openai`;
  return `${root}/audio/speech`;
}

async function synthesizeWithOpenAiGateway(
  gateway: VoiceTtsGatewayConfig,
  upstreamModel: string,
  speaker: string,
  text: string,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<ArrayBuffer | null> {
  const speechUrl = openaiSpeechGatewayUrl(gateway.baseURL);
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
    headers: { ...googleLiveHeaders(gateway.headers), "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    console.warn("voice_tts_openai_gateway_failed", { model: upstreamModel, status: response.status });
    return null;
  }
  return await response.arrayBuffer();
}

export function googleLiveGatewayUrl(baseURL: string): string {
  const clean = baseURL.replace(/\/+$/, "");
  const root = /\/openai$/.test(clean) ? clean.replace(/\/openai$/, "") : clean;
  return `${root}/google-ai-studio/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent`;
}

export function pcm16ToWav(pcmBytes: Uint8Array, sampleRate = 24000): ArrayBuffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const buffer = new ArrayBuffer(44 + pcmBytes.byteLength);
  const view = new DataView(buffer);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + pcmBytes.byteLength, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, "data");
  view.setUint32(40, pcmBytes.byteLength, true);
  new Uint8Array(buffer, 44).set(pcmBytes);
  return buffer;
}

function capitalizeVoiceName(speaker: string): string {
  return speaker ? speaker[0].toUpperCase() + speaker.slice(1).toLowerCase() : "Puck";
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function googleLiveHeaders(headers: Record<string, string>): Record<string, string> {
  const accessToken = Object.entries(headers).find(([name]) => name.toLowerCase() === "cf-access-token")?.[1];
  const bearer = Object.entries(headers).find(([name]) => name.toLowerCase() === "authorization")?.[1]?.replace(/^Bearer\s+/i, "");
  const token = accessToken ?? bearer;
  const rest = Object.fromEntries(Object.entries(headers).filter(([name]) => !["authorization", "cf-access-token"].includes(name.toLowerCase())));
  return token ? { ...rest, "cf-access-token": token } : rest;
}

async function synthesizeWithGoogleLive(
  gateway: VoiceTtsGatewayConfig,
  upstreamModel: string,
  speaker: string,
  text: string,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<ArrayBuffer | null> {
  if (signal?.aborted) return null;
  const wsUrl = googleLiveGatewayUrl(gateway.baseURL);
  const headers = { ...googleLiveHeaders(gateway.headers), Upgrade: "websocket" };
  const response = await fetchFn(wsUrl, { headers, ...(signal ? { signal } : {}) });
  const ws = (response as Response & { webSocket?: WebSocket & { accept?: () => void } }).webSocket;
  if (!ws) {
    console.warn("voice_tts_google_live_no_ws", { model: upstreamModel, status: response.status });
    return null;
  }
  ws.accept?.();

  return await new Promise<ArrayBuffer | null>((resolve) => {
    const chunks: Uint8Array[] = [];
    let settled = false;
    let promptSent = false;
    let sampleRate = 24000;

    const finish = (audio: ArrayBuffer | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      try {
        ws.close(1000, "done");
      } catch {
      }
      resolve(audio);
    };

    const onAbort = () => finish(null);
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
      finish(chunks.length > 0 ? pcm16ToWav(concatBytes(chunks), sampleRate) : null);
    }, 15_000);

    const sendTurn = () => {
      if (promptSent || settled) return;
      promptSent = true;
      const instruction =
        upstreamModel === "gemini-4-live-translate"
          ? text
          : `Speak the following text aloud naturally and verbatim, without adding commentary:\n\n${text}`;
      ws.send(
        JSON.stringify({
          clientContent: {
            turns: [{ role: "user", parts: [{ text: instruction }] }],
            turnComplete: true,
          },
        }),
      );
    };

    ws.addEventListener("message", (event: MessageEvent) => {
      if (settled) return;
      try {
        const raw = typeof event.data === "string"
          ? event.data
          : event.data instanceof ArrayBuffer
            ? new TextDecoder().decode(event.data)
            : "";
        if (!raw) return;
        const msg = JSON.parse(raw) as {
          setupComplete?: unknown;
          serverContent?: {
            turnComplete?: boolean;
            modelTurn?: {
              parts?: Array<{
                inlineData?: { mimeType?: string; data?: string };
              }>;
            };
          };
        };
        if (msg.setupComplete !== undefined) {
          sendTurn();
        }
        const parts = msg.serverContent?.modelTurn?.parts ?? [];
        for (const part of parts) {
          const inline = part.inlineData;
          if (!inline?.data) continue;
          const rateMatch = inline.mimeType?.match(/rate=(\d+)/i);
          if (rateMatch) {
            const parsedRate = Number(rateMatch[1]);
            if (Number.isFinite(parsedRate) && parsedRate >= 8000 && parsedRate <= 96000) {
              sampleRate = parsedRate;
            }
          }
          const decoded = decodeBase64ToArrayBuffer(inline.data);
          if (decoded && decoded.byteLength > 0) chunks.push(new Uint8Array(decoded));
        }
        if (msg.serverContent?.turnComplete) {
          finish(chunks.length > 0 ? pcm16ToWav(concatBytes(chunks), sampleRate) : null);
        }
      } catch {
      }
    });

    ws.addEventListener("error", () => finish(null));
    ws.addEventListener("close", () => {
      finish(chunks.length > 0 ? pcm16ToWav(concatBytes(chunks), sampleRate) : null);
    });

    try {
      ws.send(
        JSON.stringify({
          setup: {
            model: `models/${upstreamModel}`,
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: {
                    voiceName: capitalizeVoiceName(speaker),
                  },
                },
              },
            },
          },
        }),
      );
    } catch {
      finish(null);
    }
  });
}

export class SwappableWorkersAITTS implements TTSProvider {
  constructor(
    private readonly ai: VoiceTtsAiBinding,
    private readonly readConfig: () => VoiceTtsConfig,
    private readonly readGateway?: () => VoiceTtsGatewayConfig | null,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly pinnedSpeaker = false,
    private readonly localFallback?: LocalTtsFallback,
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
      if (option.provider === "s0-voice-local") return null;
      if (option.provider === "openai-realtime") {
        primary = null;
      } else if (option.provider === "sanotts-local") {
        primary = this.localFallback ? await this.localFallback.synthesize(text, signal) : null;
      } else if (option.provider === "melotts") {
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
      } else if (option.provider === "google-live") {
        const gateway = this.readGateway?.() ?? null;
        if (gateway && option.upstreamModel) {
          primary = await synthesizeWithGoogleLive(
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
    if (config.model !== FALLBACK_VOICE_TTS_MODEL && !signal?.aborted) {
      try {
        const fallback = await synthesizeWithDeepgram(this.ai, FALLBACK_VOICE_TTS_MODEL, DEFAULT_VOICE_TTS_SPEAKER, text, signal);
        if (!signal?.aborted && fallback && fallback.byteLength > 0) return fallback;
      } catch {
        if (signal?.aborted) return null;
      }
    }
    if (signal?.aborted || option.provider === "sanotts-local" || option.provider === "s0-voice-local" || !this.localFallback) return null;
    try {
      const local = await this.localFallback.synthesize(text, signal);
      return signal?.aborted ? null : local;
    } catch {
      return null;
    }
  }
}
