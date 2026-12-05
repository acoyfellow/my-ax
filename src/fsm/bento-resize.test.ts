import test from "node:test";
import assert from "node:assert/strict";
import { INITIAL_BENTO_RESIZE_STATE, stepBentoResize } from "./bento-resize";

test("bento resize FSM commits only when snapped size changes and suppresses trailing clicks", () => {
  let step = stepBentoResize(INITIAL_BENTO_RESIZE_STATE, {
    type: "start",
    sessionId: "s1",
    pointerId: 7,
    axis: "both",
    clientX: 100,
    clientY: 100,
    startSize: { cols: 1, rows: 1 },
    colWidth: 120,
    maxCols: 2,
  });
  assert.equal(step.state.phase, "dragging");
  assert.deepEqual(step.effects, []);

  const wrongPointer = stepBentoResize(step.state, { type: "move", pointerId: 99, clientX: 300, clientY: 300 });
  assert.equal(wrongPointer.state, step.state);

  step = stepBentoResize(step.state, { type: "move", pointerId: 7, clientX: 240, clientY: 255 });
  assert.equal(step.state.phase, "dragging");
  assert.deepEqual(step.state.preview, { cols: 2, rows: 3, full: true });
  assert.equal(step.state.moved, true);

  const done = stepBentoResize(step.state, { type: "end", pointerId: 7 });
  assert.equal(done.state.phase, "idle");
  assert.deepEqual(done.effects, [
    { type: "suppress_click" },
    { type: "commit", sessionId: "s1", size: { cols: 2, rows: 3, full: true } },
  ]);
});

test("bento resize FSM cancels cleanly on Escape/blur without committing", () => {
  let step = stepBentoResize(INITIAL_BENTO_RESIZE_STATE, {
    type: "start",
    sessionId: "s1",
    pointerId: 3,
    axis: "right",
    clientX: 50,
    clientY: 50,
    startSize: { cols: 1, rows: 2 },
    colWidth: 120,
    maxCols: 3,
  });
  step = stepBentoResize(step.state, { type: "move", pointerId: 3, clientX: 200, clientY: 50 });
  const cancelled = stepBentoResize(step.state, { type: "cancel" });
  assert.equal(cancelled.state.phase, "idle");
  assert.deepEqual(cancelled.effects, [{ type: "suppress_click" }]);
});

test("bento resize FSM does not commit on a tiny tap without size change", () => {
  let step = stepBentoResize(INITIAL_BENTO_RESIZE_STATE, {
    type: "start",
    sessionId: "s1",
    pointerId: 1,
    axis: "both",
    clientX: 100,
    clientY: 100,
    startSize: { cols: 2, rows: 2 },
    colWidth: 120,
    maxCols: 2,
  });
  step = stepBentoResize(step.state, { type: "move", pointerId: 1, clientX: 101, clientY: 101 });
  const ended = stepBentoResize(step.state, { type: "end", pointerId: 1 });
  assert.equal(ended.state.phase, "idle");
  assert.deepEqual(ended.effects, []);
});
