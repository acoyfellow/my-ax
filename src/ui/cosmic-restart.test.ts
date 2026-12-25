import assert from "node:assert/strict";
import test from "node:test";
import { cosmicRestartDelay } from "./cosmic-restart";

test("a slow program always gets another try, a broken one stops after three", () => {
  assert.deepEqual([0, 1, 2, 3, 50].map((n) => cosmicRestartDelay("slow", n)), [2_000, 5_000, 15_000, 15_000, 15_000]);
  assert.deepEqual([0, 1, 2, 3].map((n) => cosmicRestartDelay("error", n)), [2_000, 5_000, 15_000, null]);
});
