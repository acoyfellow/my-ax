import test from "node:test";
import assert from "node:assert/strict";
import { findVoiceTtsModel, isS0VoiceModel, S0_VOICE_LOCAL_TTS_MODEL, SwappableWorkersAITTS } from "../voice-tts";
import { resetS0VoiceForTest, speakS0Voice, stopS0Voice } from "./s0-voice-client";

test("s0-voice/local is registered in VOICE_TTS_MODELS and skips cloud TTS", async () => {
  const opt = findVoiceTtsModel(S0_VOICE_LOCAL_TTS_MODEL);
  assert.ok(opt);
  assert.equal(opt.provider, "s0-voice-local");
  assert.equal(isS0VoiceModel(S0_VOICE_LOCAL_TTS_MODEL), true);
  assert.equal(isS0VoiceModel("@cf/deepgram/aura-2-en"), false);

  let aiCalled = false;
  const tts = new SwappableWorkersAITTS(
    { run: async () => { aiCalled = true; return new ArrayBuffer(100); } } as never,
    () => ({ model: S0_VOICE_LOCAL_TTS_MODEL, speaker: "s0" }),
  );
  const res = await tts.synthesize("hello world");
  assert.equal(res, null);
  assert.equal(aiCalled, false);
});

test("s0-voice client lazy-loads once and supports instant stop() barge-in", async () => {
  resetS0VoiceForTest();
  let loads = 0;
  let stops = 0;
  const spoken: string[] = [];
  const importer = async () => {
    loads += 1;
    return {
      speak: async (text: string) => { spoken.push(text); },
      stop: () => { stops += 1; },
    };
  };

  assert.equal(await speakS0Voice("Hello from local S0", { importer }), true);
  assert.equal(await speakS0Voice("Second line", { importer }), true);
  assert.equal(loads, 1);
  assert.deepEqual(spoken, ["Hello from local S0", "Second line"]);
  stopS0Voice();
  assert.ok(stops >= 3);
  resetS0VoiceForTest();
});
