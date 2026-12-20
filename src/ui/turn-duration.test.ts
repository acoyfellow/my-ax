import assert from "node:assert/strict";
import test from "node:test";
import { annotateTurnDurations, formatTurnDuration, formatWaitDuration, waitingSinceMs, type TimedMessage } from "./turn-duration";

test("durations format as seconds, minutes, hours and days", () => {
  assert.equal(formatTurnDuration(4_200), "4s");
  assert.equal(formatTurnDuration(105_000), "1m 45s");
  assert.equal(formatTurnDuration(3_725_000), "1h 2m");
  assert.equal(formatTurnDuration(93_600_000), "1d 2h");
});

test("wait durations format live seconds, minutes, hours and days without negatives", () => {
  assert.equal(formatWaitDuration(-5_000), "0s");
  assert.equal(formatWaitDuration(9_900), "9s");
  assert.equal(formatWaitDuration(105_000), "1m 45s");
  assert.equal(formatWaitDuration(3_725_000), "1h 2m 5s");
  assert.equal(formatWaitDuration(90_061_000), "1d 1h 1m 1s");
});

test("waitingSinceMs prefers endedAt and skips user or streaming messages", () => {
  assert.equal(waitingSinceMs({ role: "assistant", timestamp: 1_000, endedAt: 5_000 }), 5_000);
  assert.equal(waitingSinceMs({ role: "assistant", timestamp: 1_000 }), 1_000);
  assert.equal(waitingSinceMs({ role: "assistant", timestamp: 1_000, streaming: true }), null);
  assert.equal(waitingSinceMs({ role: "user", timestamp: 1_000 }), null);
  assert.equal(waitingSinceMs({ role: "assistant" }), null);
});

test("each finished turn gets a duration on its last agent message", () => {
  const messages = annotateTurnDurations<TimedMessage>([
    { role: "user", timestamp: 1_000 },
    { role: "assistant", timestamp: 2_000 },
    { role: "assistant", timestamp: 3_000, endedAt: 106_000 },
    { role: "user", timestamp: 200_000 },
    { role: "assistant", timestamp: 204_000 },
  ]);
  assert.equal(messages[1]!.durationMs, undefined);
  assert.equal(messages[2]!.durationMs, 105_000);
  assert.equal(messages[4]!.durationMs, 4_000);
});

test("a turn still streaming has no duration yet", () => {
  const messages = annotateTurnDurations<TimedMessage>([
    { role: "user", timestamp: 1_000 },
    { role: "assistant", timestamp: 2_000, streaming: true },
  ]);
  assert.equal(messages[1]!.durationMs, undefined);
});

test("a turn without timestamps gets no duration", () => {
  const messages = annotateTurnDurations<TimedMessage>([{ role: "user" }, { role: "assistant" }]);
  assert.equal(messages[1]!.durationMs, undefined);
});

test("a turn whose end equals its start has an unknown duration, not 0s", () => {
  const messages = annotateTurnDurations<TimedMessage>([
    { role: "user", timestamp: 1_000 },
    { role: "assistant", timestamp: 1_000 },
  ]);
  assert.equal(messages[1]!.durationMs, undefined);
});
