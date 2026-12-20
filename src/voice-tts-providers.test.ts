import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_VOICE_TTS_MODEL,
  SwappableWorkersAITTS,
  VOICE_TTS_MODELS,
  googleLiveGatewayUrl,
  pcm16ToWav,
  sanitizeVoiceTtsConfig,
} from "./voice-tts";

test("SwappableWorkersAITTS synthesizes via @cf/myshell-ai/melotts base64 audio payload", async () => {
  const calls: Array<{ model: string; input: Record<string, unknown> }> = [];
  const tts = new SwappableWorkersAITTS(
    {
      async run(model, input) {
        calls.push({ model, input });
        return { audio: btoa("abcde") };
      },
    },
    () => ({ model: "@cf/myshell-ai/melotts", speaker: "fr" }),
  );

  const audio = await tts.synthesize("bonjour");
  assert.equal(audio?.byteLength, 5);
  assert.deepEqual(calls, [{ model: "@cf/myshell-ai/melotts", input: { prompt: "bonjour", lang: "fr" } }]);
});

test("SwappableWorkersAITTS synthesizes via OpenAI gpt-4o-mini-tts through AI Gateway and falls back when unconfigured", async () => {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  const tts = new SwappableWorkersAITTS(
    {
      async run() {
        return new Response(new Uint8Array([4, 5]), { status: 200 });
      },
    },
    () => ({ model: "openai/gpt-4o-mini-tts", speaker: "coral" }),
    () => ({ baseURL: "https://gateway.example/openai", headers: { Authorization: "Bearer test" } }),
    (async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
      return new Response(new Uint8Array([1, 2, 3, 4, 5, 6]), { status: 200 });
    }) as typeof fetch,
  );

  const audio = await tts.synthesize("Hello from OpenAI");
  assert.equal(audio?.byteLength, 6);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://gateway.example/openai/audio/speech");
  assert.equal(requests[0].body.model, "gpt-4o-mini-tts");
  assert.equal(requests[0].body.voice, "coral");
  assert.equal(typeof requests[0].body.instructions, "string");

  const fallbackModels: string[] = [];
  const noGatewayTts = new SwappableWorkersAITTS(
    {
      async run(model) {
        fallbackModels.push(model);
        return new Response(new Uint8Array([7, 8, 9]), { status: 200 });
      },
    },
    () => ({ model: "openai/gpt-4o-mini-tts", speaker: "coral" }),
    () => null,
  );
  const fallbackAudio = await noGatewayTts.synthesize("Fallback to Aura-2");
  assert.equal(fallbackAudio?.byteLength, 3);
  assert.deepEqual(fallbackModels, [DEFAULT_VOICE_TTS_MODEL]);
});

test('interruption suppresses a late success even if provider ignores abort', async () => {
  const controller = new AbortController();
  const tts = new SwappableWorkersAITTS({ async run() {
    await Promise.resolve();
    controller.abort();
    return new Response(new Uint8Array([1,2]));
  }}, () => ({model: DEFAULT_VOICE_TTS_MODEL, speaker:'asteria'}), undefined, fetch, true);
  assert.equal(await tts.synthesize('interrupted',controller.signal), null);
});
test('pinned speaker does not switch voices on failure', async () => {
  const calls: string[]=[];
  const tts = new SwappableWorkersAITTS({ async run(model) {
    calls.push(model); throw Error('unavailable');
  }}, () => ({model: DEFAULT_VOICE_TTS_MODEL, speaker:'asteria'}), undefined, fetch, true);
  assert.equal(await tts.synthesize('test'),null);
  assert.deepEqual(calls,[DEFAULT_VOICE_TTS_MODEL]);
});

test("Gemini 4 Live & Live Translate are registered in voice chooser and synthesize WAV over bidiGenerateContent", async () => {
  const live = VOICE_TTS_MODELS.find((m) => m.id === "gemini-4-live");
  const translate = VOICE_TTS_MODELS.find((m) => m.id === "gemini-4-live-translate");
  assert.ok(live, "gemini-4-live missing from VOICE_TTS_MODELS");
  assert.ok(translate, "gemini-4-live-translate missing from VOICE_TTS_MODELS");
  assert.equal(live.contextWindow, 131_072);
  assert.equal(live.maxOutputTokens, 65_536);
  assert.equal(live.method, "bidiGenerateContent");
  assert.equal(translate.contextWindow, 16_384);
  assert.equal(translate.maxOutputTokens, 32_768);
  assert.equal(translate.method, "bidiGenerateContent");
  assert.deepEqual(sanitizeVoiceTtsConfig({ model: "gemini-4-live", speaker: "kore" }), {
    model: "gemini-4-live",
    speaker: "kore",
  });
  assert.equal(
    googleLiveGatewayUrl("https://gateway.example/openai"),
    "https://gateway.example/google-ai-studio/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
  );

  const wav = pcm16ToWav(new Uint8Array([1, 2, 3, 4]), 24000);
  assert.equal(wav.byteLength, 48);
  assert.equal(new TextDecoder().decode(new Uint8Array(wav, 0, 4)), "RIFF");
  assert.equal(new TextDecoder().decode(new Uint8Array(wav, 8, 4)), "WAVE");

  const sent: Record<string, unknown>[] = [];
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(
      String(url),
      "https://gateway.example/google-ai-studio/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
    );
    const headers = init?.headers as Record<string, string>;
    assert.equal(headers.Upgrade, "websocket");
    assert.equal(headers["cf-access-token"], "tok");
    const listeners = new Map<string, Array<(ev: unknown) => void>>();
    const emit = (type: string, ev: unknown) => {
      for (const fn of listeners.get(type) ?? []) fn(ev);
    };
    const ws = {
      accept() {},
      addEventListener(type: string, fn: (ev: unknown) => void) {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
      send(raw: string) {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        sent.push(parsed);
        if (parsed.setup) {
          queueMicrotask(() => emit("message", { data: JSON.stringify({ setupComplete: {} }) }));
        } else if (parsed.clientContent) {
          queueMicrotask(() =>
            emit("message", {
              data: JSON.stringify({
                serverContent: {
                  modelTurn: {
                    parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: btoa("abcd") } }],
                  },
                  turnComplete: true,
                },
              }),
            }),
          );
        }
      },
      close() {},
    };
    return { status: 101, webSocket: ws } as unknown as Response;
  }) as typeof fetch;

  const tts = new SwappableWorkersAITTS(
    { async run() { throw new Error("should not hit fallback"); } },
    () => ({ model: "gemini-4-live", speaker: "kore" }),
    () => ({ baseURL: "https://gateway.example/openai", headers: { Authorization: "Bearer tok" } }),
    fakeFetch,
    true,
  );
  const audio = await tts.synthesize("Hello live");
  assert.ok(audio);
  assert.equal(audio.byteLength, 48);
  assert.equal(new TextDecoder().decode(new Uint8Array(audio, 0, 4)), "RIFF");
  assert.equal(sent.length, 2);
  assert.equal((sent[0].setup as { model: string }).model, "models/gemini-4-live");
});

test("SwappableWorkersAITTS normalizes root gateway URL to /openai/audio/speech and sends cf-access-token", async () => {
  const seen: Array<{ url: string; headers: Record<string, string> }> = [];
  const tts = new SwappableWorkersAITTS(
    { async run() { return new Response(new Uint8Array([9]), { status: 200 }); } },
    () => ({ model: "openai/gpt-4o-mini-tts", speaker: "coral" }),
    () => ({ baseURL: "https://gateway.example", headers: { Authorization: "Bearer secret-tok", "X-Requested-With": "xmlhttprequest" } }),
    (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    }) as typeof fetch,
  );
  const audio = await tts.synthesize("check gateway auth");
  assert.equal(audio?.byteLength, 4);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, "https://gateway.example/openai/audio/speech");
  assert.equal(seen[0].headers["cf-access-token"], "secret-tok");
  assert.equal(seen[0].headers["Authorization"], undefined);
});
