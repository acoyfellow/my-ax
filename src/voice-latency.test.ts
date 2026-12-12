import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  splitSpeakableClauses,
  VOICE_FLUX_GOLDEN_OPTIONS,
  VoiceLatencyTracker,
} from "./voice-latency";

describe("voice-latency golden path", () => {
  it("uses tightened Flux EOT defaults well under 1s", () => {
    assert.ok(VOICE_FLUX_GOLDEN_OPTIONS.eotTimeoutMs <= 1000);
    assert.ok(VOICE_FLUX_GOLDEN_OPTIONS.eotThreshold <= 0.6);
  });

  it("tracks per-stage waterfall timings accurately", () => {
    let clock = 1000;
    const tracker = new VoiceLatencyTracker(() => clock);
    const s0 = clock;
    clock += 120;
    tracker.markSafety(s0);
    const d0 = clock;
    clock += 45;
    tracker.markDoOpen(d0);
    clock += 310;
    tracker.markLlmFirstChunk();
    clock += 90;
    tracker.markTtsFirstSpeak();
    // Second call must not overwrite first-chunk/first-speak
    clock += 500;
    tracker.markLlmFirstChunk();
    tracker.markTtsFirstSpeak();

    const snap = tracker.snapshot();
    assert.equal(snap.safetyMs, 120);
    assert.equal(snap.doOpenMs, 45);
    assert.equal(snap.llmFirstChunkMs, 475);
    assert.equal(snap.ttsFirstSpeakMs, 565);
    assert.equal(snap.totalToFirstAudioMs, 565);
  });

  it("splits replies into fast first-phrase clauses for streaming TTS", () => {
    assert.deepEqual(splitSpeakableClauses(""), []);
    assert.deepEqual(
      splitSpeakableClauses("Done! The worker is live now. Next I can run the smoke test."),
      ["Done!", "The worker is live now.", "Next I can run the smoke test."],
    );
    const longLead =
      "I checked the deployment logs and found three stale workers running in the staging environment, so I paused them all.";
    const clauses = splitSpeakableClauses(longLead);
    assert.ok(clauses.length >= 2, "long lead sentence should split on natural clause boundary");
    assert.ok(clauses[0].length < longLead.length);
  });
});
