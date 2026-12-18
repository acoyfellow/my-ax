import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_VOICE_TTS_MODEL,
  DEFAULT_VOICE_TTS_SPEAKER,
  FALLBACK_VOICE_TTS_MODEL,
  SwappableWorkersAITTS,
  VOICE_TTS_MODELS,
  defaultVoiceTtsConfig,
  isRealtimeVoiceModel,
  sanitizeVoiceTtsConfig,
} from "./voice-tts";

test("voice TTS defaults to Aura-2 English and sanitizes model/speaker pairs", () => {
  assert.equal(DEFAULT_VOICE_TTS_MODEL, "@cf/deepgram/aura-2-en");
  assert.equal(DEFAULT_VOICE_TTS_SPEAKER, "asteria");
  assert.ok(VOICE_TTS_MODELS.length >= 3);
  assert.deepEqual(defaultVoiceTtsConfig(), { model: "@cf/deepgram/aura-2-en", speaker: "asteria" });
  assert.deepEqual(sanitizeVoiceTtsConfig({ model: "@cf/deepgram/aura-2-es", speaker: "celeste" }), {
    model: "@cf/deepgram/aura-2-es",
    speaker: "celeste",
  });
  assert.deepEqual(sanitizeVoiceTtsConfig({ model: "@cf/deepgram/aura-2-es", speaker: "invalid-speaker" }), {
    model: "@cf/deepgram/aura-2-es",
    speaker: "aquila",
  });
  assert.deepEqual(sanitizeVoiceTtsConfig({ model: "unknown-model", speaker: "luna" }), {
    model: "@cf/deepgram/aura-2-en",
    speaker: "luna",
  });
  assert.equal(isRealtimeVoiceModel("openai/gpt-live-1.2"), true);
  assert.equal(isRealtimeVoiceModel("openai/gpt-realtime-2.1"), true);
  assert.equal(isRealtimeVoiceModel("openai/gpt-realtime-2.1-mini"), true);
  assert.equal(isRealtimeVoiceModel("@cf/deepgram/aura-2-en"), false);
  assert.deepEqual(sanitizeVoiceTtsConfig({ model: "openai/gpt-live-1.2", speaker: "sage" }), {
    model: "openai/gpt-live-1.2",
    speaker: "sage",
  });
});

test("SwappableWorkersAITTS switches model and speaker live between calls", async () => {
  let current = { model: "@cf/deepgram/aura-2-en", speaker: "asteria" };
  const calls: Array<{ model: string; speaker: string }> = [];
  const tts = new SwappableWorkersAITTS(
    {
      async run(model, input) {
        calls.push({ model, speaker: String(input.speaker) });
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
      },
    },
    () => current,
  );

  const first = await tts.synthesize("hello");
  assert.equal(first?.byteLength, 4);

  current = { model: "@cf/deepgram/aura-2-es", speaker: "nestor" };
  const second = await tts.synthesize("hola");
  assert.equal(second?.byteLength, 4);

  assert.deepEqual(calls, [
    { model: "@cf/deepgram/aura-2-en", speaker: "asteria" },
    { model: "@cf/deepgram/aura-2-es", speaker: "nestor" },
  ]);
});

test("SwappableWorkersAITTS falls back to Aura-1 when selected model fails", async () => {
  const modelsTried: string[] = [];
  const tts = new SwappableWorkersAITTS(
    {
      async run(model) {
        modelsTried.push(model);
        if (model === "@cf/deepgram/aura-2-en") {
          return new Response("upstream error", { status: 503 });
        }
        return new Response(new Uint8Array([9, 8, 7]), { status: 200 });
      },
    },
    () => ({ model: "@cf/deepgram/aura-2-en", speaker: "orion" }),
  );

  const audio = await tts.synthesize("fallback check");
  assert.equal(audio?.byteLength, 3);
  assert.deepEqual(modelsTried, ["@cf/deepgram/aura-2-en", FALLBACK_VOICE_TTS_MODEL]);
});
