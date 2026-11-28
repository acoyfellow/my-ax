import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PiTranscript } from "./pi-transcript";

test("PiTranscript clears busy and compacting on run_end", () => {
  const t = new PiTranscript();
  t.applyEvents([{ type: "run_start" }, { type: "compaction_start" }]);
  assert.equal(t.busy, true);
  assert.equal(t.compacting, true);
  t.applyEvents([{ type: "run_end" }]);
  assert.equal(t.busy, false);
  assert.equal(t.compacting, false);
});

test("Chat.svelte clears remoteTurn and idle status whenever a Pi turn finishes or switches chats", () => {
  const chat = readFileSync(new URL("./Chat.svelte", import.meta.url), "utf8");
  assert.match(chat, /if \(!piTranscript\.busy\) \{\s*remoteTurn = null;/);
  assert.match(chat, /if \(piTranscript && !piTranscript\.busy && wsState\.conn === "live"\) \{\s*remoteTurn = null;/);
  assert.match(chat, /activeUserReaction = null;\s*remoteTurn = null;\s*turnState = idleStreamingTurnState;/);
});
