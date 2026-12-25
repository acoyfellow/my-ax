import assert from "node:assert/strict";
import test from "node:test";
import { createFramePacer, FRAME_RATES } from "./frame-pacer";

/** Plays drawing times on a 60Hz screen and returns the rate after each second. */
function play(pacer: ReturnType<typeof createFramePacer>, from: number, seconds: number, cost: (ms: number) => number): number[] {
  const seen: number[] = [];
  let drawn = -Infinity;
  for (let tick = 0; tick < seconds * 60; tick += 1) {
    const now = from + tick * (1_000 / 60);
    if (now - drawn >= 1_000 / pacer.target - 2) {
      drawn = now;
      pacer.note(cost(now), now);
    }
    if (tick % 60 === 59) seen.push(pacer.target);
  }
  return seen;
}

test("every rate divides a 60Hz screen evenly, so none shows as something lower", () => {
  for (const rate of FRAME_RATES) assert.equal(Number.isInteger(rate <= 60 ? 60 / rate : rate / 60), true);
});

test("short slow patches while typing keep the full rate", () => {
  const pacer = createFramePacer();
  assert.deepEqual([...new Set(play(pacer, 1_000, 20, (ms) => (ms % 1_000 < 150 ? 5 : 1)))], [60]);
});

test("one long frame does not lower the rate", () => {
  const pacer = createFramePacer();
  let first = true;
  assert.deepEqual([...new Set(play(pacer, 1_000, 5, () => { const cost = first ? 60 : 1; first = false; return cost; }))], [60]);
});

test("drawing that stays slow lowers the rate, and it returns within a few seconds", () => {
  const pacer = createFramePacer();
  assert.equal(play(pacer, 1_000, 4, () => 10).at(-1), 30);
  assert.equal(play(pacer, 5_000, 4, () => 1).at(-1), 60);
});

test("a device that cannot hold the faster rate tries it less and less often", () => {
  const pacer = createFramePacer();
  // Cheap at 30, too slow at 60: the case that would otherwise flip back and forth.
  let changes = 0;
  let last = pacer.target;
  const count = (from: number) => {
    changes = 0;
    for (let i = 0; i < 60; i += 1) {
      const [now] = play(pacer, from + i * 1_000, 1, () => (pacer.target > 30 ? 9 : 2));
      if (now !== last) changes += 1;
      last = now!;
    }
    return changes;
  };
  const firstMinute = count(1_000);
  const secondMinute = count(61_000);
  assert.ok(secondMinute < firstMinute, `${firstMinute} then ${secondMinute}`);
  assert.ok(secondMinute <= 6, String(secondMinute));
});

test("the rate never passes the limit it was given", () => {
  assert.deepEqual([...new Set(play(createFramePacer({ max: 60 }), 1_000, 10, () => 0.2))], [60]);
  assert.equal(play(createFramePacer({ max: 120 }), 1_000, 10, () => 0.2).at(-1), 120);
});
