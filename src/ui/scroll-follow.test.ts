import { test } from "node:test";
import assert from "node:assert/strict";
import { distanceFromBottom, isNearBottom, computeSmoothScrollStep, FOLLOW_THRESHOLD_PX } from "./scroll-follow";

test("distance from bottom is what is left below the viewport", () => {
  assert.equal(distanceFromBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 600 }), 0);
  assert.equal(distanceFromBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 100 }), 500);
});

test("within the follow threshold counts as at the bottom", () => {
  assert.equal(isNearBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 600 - FOLLOW_THRESHOLD_PX + 1 }), true);
  assert.equal(isNearBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 600 - FOLLOW_THRESHOLD_PX - 1 }), false);
});

test("smooth scroll chase damps normal step arrivals and snaps large jumps or reduced motion", () => {
  const step = computeSmoothScrollStep(400, 440, 16, false);
  assert.equal(step.done, false);
  assert.equal(step.nextTop > 400 && step.nextTop < 440, true);
  assert.deepEqual(computeSmoothScrollStep(400, 440, 16, true), { nextTop: 440, done: true });
  assert.deepEqual(computeSmoothScrollStep(0, 1200, 16, false), { nextTop: 1200, done: true });
  assert.deepEqual(computeSmoothScrollStep(439.5, 440, 16, false), { nextTop: 440, done: true });
});
