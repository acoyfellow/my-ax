import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PiTranscript } from "./pi-transcript";
import { slimEntry } from "../pi-engine/slim-entries";

test("pi.stopped ledger entry survives slimEntry and projects to a system stopped note", () => {
  const stoppedAt = Date.UTC(2026, 11, 3, 20, 45, 12);
  const slim = slimEntry({ id: 9, kind: "pi.stopped", data: { stoppedAt } });
  assert.deepEqual(slim, { id: 9, kind: "pi.stopped", data: { stoppedAt } });
  const transcript = new PiTranscript();
  transcript.applySnapshot({
    busy: false,
    model: "claude-opus-5-5",
    entries: [
      { id: 1, kind: "pi.user", model: [{ role: "user", content: "Run check" }] },
      slim,
    ],
    partial: null,
    tools: [],
    queued: 0,
  });
  const msgs = transcript.messages();
  assert.equal(msgs.length, 2);
  assert.equal(msgs[1].role, "system");
  assert.equal(msgs[1].compaction?.kind, "stopped");
  assert.equal(msgs[1].timestamp, stoppedAt);
  assert.match(msgs[1].content, /^User Stopped # /);
});

test("AppShell header omits the short conversation ID under the name", () => {
  const shell = readFileSync(new URL("./AppShell.svelte", import.meta.url), "utf8");
  assert.doesNotMatch(shell, /appbar-session-id/);
  assert.doesNotMatch(shell, /sessionState\.id\.slice\(0, 8\)/);
});
