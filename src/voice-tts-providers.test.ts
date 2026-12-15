import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_VOICE_TTS_MODEL, SwappableWorkersAITTS } from "./voice-tts";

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
