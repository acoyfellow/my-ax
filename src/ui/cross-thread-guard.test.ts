import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  canCommitSubmitForSession,
  canWriteSessionSnapshot,
  filterOptimisticMessagesForSession,
  isSocketEventCurrent,
} from "./cross-thread-guard";

test("filterOptimisticMessagesForSession drops optimistic user messages from other conversations", () => {
  const messages = [
    { id: "u-a", role: "user", pending: true, sessionId: "convo-a", content: "sent in A" },
    { id: "u-missing", role: "user", pending: true, content: "no session id" },
    { id: "a-b", role: "assistant", pending: true, sessionId: "convo-b", content: "assistant row" },
    { id: "u-b-done", role: "user", pending: false, sessionId: "convo-b", content: "settled in B" },
    { id: "u-b", role: "user", pending: true, sessionId: "convo-b", content: "sent in B" },
  ];

  assert.deepEqual(
    filterOptimisticMessagesForSession(messages, "convo-b").map((m) => m.id),
    ["u-b"],
  );
  assert.deepEqual(
    filterOptimisticMessagesForSession(messages, "convo-c"),
    [],
  );
  assert.deepEqual(
    filterOptimisticMessagesForSession(messages, null),
    [],
  );
});

test("canCommitSubmitForSession aborts async submit if session or generation switched during await", () => {
  assert.equal(
    canCommitSubmitForSession({
      submitSessionId: "convo-a",
      currentSessionId: "convo-a",
      generationCurrent: true,
    }),
    true,
  );
  assert.equal(
    canCommitSubmitForSession({
      submitSessionId: "convo-a",
      currentSessionId: "convo-b",
      generationCurrent: true,
    }),
    false,
  );
  assert.equal(
    canCommitSubmitForSession({
      submitSessionId: "convo-a",
      currentSessionId: "convo-a",
      generationCurrent: false,
    }),
    false,
  );
});

test("isSocketEventCurrent rejects frames from a retired or mismatched session socket", () => {
  assert.equal(
    isSocketEventCurrent({
      socketSessionId: "convo-b",
      currentSessionId: "convo-b",
      generationCurrent: true,
      isCurrentSocket: true,
    }),
    true,
  );
  assert.equal(
    isSocketEventCurrent({
      socketSessionId: "convo-a",
      currentSessionId: "convo-b",
      generationCurrent: true,
      isCurrentSocket: true,
    }),
    false,
  );
  assert.equal(
    isSocketEventCurrent({
      socketSessionId: "convo-a",
      currentSessionId: "convo-a",
      generationCurrent: true,
      isCurrentSocket: false,
    }),
    false,
  );
  assert.equal(
    isSocketEventCurrent({
      socketSessionId: "convo-a",
      currentSessionId: "convo-a",
      generationCurrent: false,
      isCurrentSocket: true,
    }),
    false,
  );
});

test("canWriteSessionSnapshot prevents writing one transcript under another session id", () => {
  assert.equal(
    canWriteSessionSnapshot({
      sessionId: "convo-b",
      currentSessionId: "convo-b",
      transcriptSessionId: "convo-b",
      savingSnapshots: true,
      sameTranscript: true,
    }),
    true,
  );
  assert.equal(
    canWriteSessionSnapshot({
      sessionId: "convo-b",
      currentSessionId: "convo-b",
      transcriptSessionId: "convo-a",
      savingSnapshots: true,
      sameTranscript: true,
    }),
    false,
  );
  assert.equal(
    canWriteSessionSnapshot({
      sessionId: "convo-a",
      currentSessionId: "convo-b",
      transcriptSessionId: "convo-a",
      savingSnapshots: true,
      sameTranscript: true,
    }),
    false,
  );
  assert.equal(
    canWriteSessionSnapshot({
      sessionId: "convo-a",
      currentSessionId: "convo-a",
      transcriptSessionId: "convo-a",
      savingSnapshots: true,
      sameTranscript: false,
    }),
    false,
  );
});

test("Chat.svelte and Sessions.svelte wire all cross-thread isolation guards", () => {
  const root = path.resolve(import.meta.dirname ?? ".");
  const chat = fs.readFileSync(path.join(root, "Chat.svelte"), "utf8");
  const sessions = fs.readFileSync(path.join(root, "Sessions.svelte"), "utf8");

  assert.match(chat, /const optimistic = filterOptimisticMessagesForSession\(messages,\s*sessionId\)/);
  assert.doesNotMatch(chat, /const optimistic = messages\.filter\(\(message\) => message\.pending && message\.role === "user"\)/);
  assert.match(chat, /if \(!sessionId \|\| piTranscriptSessionId !== sessionId\) return;/);
  assert.match(chat, /function makeReconnectingSocket\(url: string,\s*socketSessionId: string\)/);
  assert.match(chat, /isSocketEventCurrent\(\{/);
  assert.match(chat, /canCommitSubmitForSession\(\{/);
  assert.match(chat, /canWriteSessionSnapshot\(\{/);
  assert.match(chat, /if \(pendingSwitchSeq !== seq\) return;/);
  assert.match(sessions, /sessionStorage\.removeItem\("my-ax-pending-first-session"\)/);
  assert.match(sessions, /sessionStorage\.removeItem\("my-ax-pending-first-attachments"\)/);
});
