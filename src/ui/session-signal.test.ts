import assert from "node:assert/strict";
import test from "node:test";
import { runningAncestors, sessionSignalLabel, sessionSignalOf } from "./session-signal";

test("nested work lights only its ancestors and clears after the last stop", () => {
  const rows = [{id:'parent'}, {id:'child',parent_session_id:'parent'}, {id:'leaf',parent_session_id:'child'}, {id:'unrelated'}];
  assert.deepEqual(runningAncestors(rows,r=>r.id==='leaf'),new Set(['parent','child']));
  assert.deepEqual(runningAncestors(rows,()=>false),new Set());
  assert.deepEqual(runningAncestors([{id:'a',parent_session_id:'b'},{id:'b',parent_session_id:'a'}],r=>r.id==='a'),new Set(['b']));
  assert.equal(sessionSignalLabel('delegated'),'Child thread running');
});

test("a running or thinking turn shows the running signal", () => {
  assert.equal(sessionSignalOf("running"), "running");
  assert.equal(sessionSignalOf("Thinking"), "running");
});

test("a failed turn shows the error signal and anything else is idle", () => {
  assert.equal(sessionSignalOf("failed"), "error");
  assert.equal(sessionSignalOf("error"), "error");
  assert.equal(sessionSignalOf("done"), "idle");
  assert.equal(sessionSignalOf(null), "idle");
  assert.equal(sessionSignalLabel("error"), "Last turn failed");
});
