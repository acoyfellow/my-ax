import test from "node:test";
import assert from "node:assert/strict";
import { formatElapsed, formatLedgerTimestamp, formatMsgTime, historicalToolName, thinkingSummary } from "./chat-format";
import { createChimeController, voiceActiveLabel, voicePreparationLabel, type ChimeAudioContext } from "./chat-voice-status";

test("formatElapsed", () => {
  assert.equal(formatElapsed(-5), "0s");
  assert.equal(formatElapsed(42_900), "42s");
  assert.equal(formatElapsed(187_000), "3m07s");
});

test("formatLedgerTimestamp", () => {
  assert.equal(formatLedgerTimestamp(undefined), "");
  assert.equal(formatLedgerTimestamp(Number.NaN), "");
  const ts = new Date(2026, 0, 2, 3, 4, 5).getTime();
  assert.equal(formatLedgerTimestamp(ts), "2026-01-02 03:04:05");
});

test("formatMsgTime: same day shows time only, other days include month/day", () => {
  const now = new Date(2026, 11, 12, 18, 0, 0);
  assert.equal(formatMsgTime(new Date(2026, 11, 12, 0, 5), now), "12:05 am");
  assert.equal(formatMsgTime(new Date(2026, 11, 12, 15, 7), now), "3:07 pm");
  assert.match(formatMsgTime(new Date(2026, 11, 4, 12, 0), now), /4 · 12:00 pm$/);
  assert.equal(formatMsgTime(new Date("nope"), now), "");
});

test("thinkingSummary and historicalToolName", () => {
  assert.equal(thinkingSummary("\n  first line \nsecond"), "first line");
  const long = thinkingSummary("y".repeat(100));
  assert.equal(long.length, 72);
  assert.ok(long.endsWith("…"));
  assert.equal(historicalToolName("[functions.exec]: exec\nbody"), "exec");
  assert.equal(historicalToolName(""), "tool result");
});

test("voice labels", () => {
  assert.equal(voiceActiveLabel("listening", true), "Connecting audio…");
  assert.equal(voiceActiveLabel("listening", false), "Listening…");
  assert.equal(voiceActiveLabel("thinking", false), "Working…");
  assert.equal(voiceActiveLabel("speaking", false), "Speaking…");
  assert.equal(voiceActiveLabel("idle", false), "Audio active");
  assert.equal(voicePreparationLabel(true), "Audio ready · tap the microphone again");
  assert.equal(voicePreparationLabel(false), "Connecting audio…");
});

function fakeAudio() {
  const log = { oscillators: 0, closed: 0, resumed: 0 };
  const param = () => ({ value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} });
  const node = () => ({ connect: (d: unknown) => d ?? node() });
  const ctx: ChimeAudioContext = {
    currentTime: 0,
    destination: {},
    createOscillator: () => {
      log.oscillators++;
      return { ...node(), type: "", frequency: param(), start() {}, stop() {} };
    },
    createGain: () => ({ connect: () => ({ connect: () => undefined }), gain: param() }),
    resume: () => void log.resumed++,
    close: () => void log.closed++,
  };
  return { ctx, log };
}

test("chime controller plays only on turn edges, lazily creates and closes its context", async () => {
  const { ctx, log } = fakeAudio();
  let made = 0;
  const chime = createChimeController(() => {
    made++;
    return ctx;
  });
  assert.equal(chime.onStatus("listening"), null);
  assert.equal(made, 0, "no AudioContext until a cue actually plays");
  assert.equal(chime.onStatus("speaking"), "turn-start");
  assert.equal(chime.onStatus("speaking"), null, "repeated frames do not re-chime");
  assert.equal(chime.onStatus("listening"), "your-turn");
  assert.equal(made, 1);
  assert.ok(log.oscillators > 0);
  chime.reset();
  await chime.close();
  assert.equal(log.closed, 1);
  await chime.close();
  assert.equal(log.closed, 1, "close is idempotent");
});

test("chime controller swallows audio failures", () => {
  const chime = createChimeController(() => {
    throw new Error("no audio");
  });
  assert.doesNotThrow(() => chime.onStatus("speaking"));
});
