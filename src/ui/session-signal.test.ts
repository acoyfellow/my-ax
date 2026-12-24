import assert from "node:assert/strict";
import test from "node:test";
import { isSessionUnread, parseSessionTimestampMs, resolveRowSignal, runningAncestors, sessionSignalLabel, sessionSignalOf } from "./session-signal";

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

test("unread state compares SQLite UTC and ISO timestamps and clears when active", () => {
  assert.equal(isSessionUnread({ last_unread_at: null, last_read_at: null }, false), false);
  assert.equal(isSessionUnread({ last_unread_at: "2026-12-21 22:00:00", last_read_at: null }, false), true);
  assert.equal(isSessionUnread({ last_unread_at: "2026-12-21 22:00:05", last_read_at: "2026-12-21T22:00:00Z" }, false), true);
  assert.equal(isSessionUnread({ last_unread_at: "2026-12-21 22:00:00", last_read_at: "2026-12-21T22:00:05Z" }, false), false);
  assert.equal(isSessionUnread({ last_unread_at: "2026-12-21 22:00:05", last_read_at: "2026-12-21T22:00:00Z" }, true), false);
  assert.ok((parseSessionTimestampMs("2026-12-21 22:00:05") ?? 0) > (parseSessionTimestampMs("2026-12-21T22:00:00Z") ?? 0));
  assert.equal(resolveRowSignal("idle", false, true), "unread");
  assert.equal(resolveRowSignal("idle", true, true), "delegated");
  assert.equal(resolveRowSignal("running", false, true), "running");
  assert.equal(resolveRowSignal("error", false, true), "error");
  assert.equal(sessionSignalLabel("unread"), "Waiting for you");
});
