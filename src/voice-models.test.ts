import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_VOICE_SELECTION,
  resolveVoiceModelSelection,
  VOICE_SPEAKERS,
  VOICE_STT_MODELS,
  VOICE_TTS_MODELS,
} from "./voice-models";

describe("voice-models", () => {
  it("falls back to Flux + Aura-2 + asteria by default", () => {
    assert.deepEqual(resolveVoiceModelSelection(), DEFAULT_VOICE_SELECTION);
    assert.deepEqual(resolveVoiceModelSelection({ sttModel: "invalid", ttsModel: "nope", speaker: "bad" }), DEFAULT_VOICE_SELECTION);
  });

  it("accepts valid STT, TTS, and speaker selections", () => {
    const sel = resolveVoiceModelSelection({
      sttModel: "@cf/deepgram/nova-3",
      ttsModel: "@cf/deepgram/aura-1",
      speaker: "orion",
    });
    assert.equal(sel.sttModel, "@cf/deepgram/nova-3");
    assert.equal(sel.ttsModel, "@cf/deepgram/aura-1");
    assert.equal(sel.speaker, "orion");
    assert.ok(VOICE_STT_MODELS.length >= 2);
    assert.ok(VOICE_TTS_MODELS.length >= 2);
    assert.ok(VOICE_SPEAKERS.includes("orion"));
  });
});
