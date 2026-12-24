import assert from "node:assert/strict";
import test from "node:test";
import { cosmicRestartDelay, fpsAfterStall } from "./cosmic-restart";

test("a stall slows a program down before it stops it", () => {
  assert.equal(fpsAfterStall(120, 90), 30);
  assert.equal(fpsAfterStall(30, 90), 12);
  assert.equal(fpsAfterStall(12, 20), 12);
  assert.equal(fpsAfterStall(12, 90), null);
});

test("a slow program always gets another try, a broken one stops after three", () => {
  assert.deepEqual([0, 1, 2, 3, 50].map((n) => cosmicRestartDelay("slow", n)), [2_000, 5_000, 15_000, 15_000, 15_000]);
  assert.deepEqual([0, 1, 2, 3].map((n) => cosmicRestartDelay("error", n)), [2_000, 5_000, 15_000, null]);
});
