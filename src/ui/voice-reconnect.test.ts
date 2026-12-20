import assert from "node:assert/strict";
import test from "node:test";
import {
  isRetryableVoiceError,
  MAX_VOICE_RECONNECT_ATTEMPTS,
  nextVoiceReconnectPlan,
} from "./voice-reconnect";

test("isRetryableVoiceError classifies STT disconnect and socket drops as retryable", () => {
  assert.equal(isRetryableVoiceError("Speech recognition connection was lost"), true);
  assert.equal(isRetryableVoiceError("Speech recognition failed to start"), true);
  assert.equal(isRetryableVoiceError("Voice socket disconnected"), true);
  assert.equal(isRetryableVoiceError("Microphone permission denied"), false);
  assert.equal(isRetryableVoiceError(null), false);
});

test("nextVoiceReconnectPlan uses bounded backoff and stops at max attempts", () => {
  let prevDelay = 0;
  for (let i = 0; i < MAX_VOICE_RECONNECT_ATTEMPTS; i += 1) {
    const plan = nextVoiceReconnectPlan(i);
    assert.equal(plan.shouldRetry, true);
    if (plan.shouldRetry) {
      assert.equal(plan.attempt, i + 1);
      assert.ok(plan.delayMs >= prevDelay);
      prevDelay = plan.delayMs;
    }
  }
  const exhausted = nextVoiceReconnectPlan(MAX_VOICE_RECONNECT_ATTEMPTS);
  assert.equal(exhausted.shouldRetry, false);
});
