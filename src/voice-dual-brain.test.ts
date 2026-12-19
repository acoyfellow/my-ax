import assert from "node:assert/strict";
import test from "node:test";
import {
  describeLiveWorkStatus,
  extractPendingVoiceQuestion,
  generateQuickVoiceReply,
  matchFastVoiceCommand,
  routeVoiceUtterance,
  summarizeVoiceOutcome,
} from "./voice-dual-brain";

test("matchFastVoiceCommand handles stop and in-flight status checks deterministically", () => {
  assert.equal(matchFastVoiceCommand("stop", false), "stop");
  assert.equal(matchFastVoiceCommand("please stop that", true), "stop");
  assert.equal(matchFastVoiceCommand("how's it going?", true), "status");
  assert.equal(matchFastVoiceCommand("how's it going?", false), null);
  assert.equal(matchFastVoiceCommand("refactor the auth middleware", true), null);
});

test("routeVoiceUtterance routes quick replies, background work, and steering via Clef-2", async () => {
  const quickAi = {
    async run() {
      return { answers: { topic: { choice: "other" }, needs_worker: { noul: 0.08 }, is_status_check: { noul: 0.02 } } };
    },
  };
  const quick = await routeVoiceUtterance(quickAi, "what is 12 times 8", false);
  assert.equal(quick.intent, "quick_reply");

  const workAi = {
    async run() {
      return { answers: { topic: { choice: "files" }, needs_worker: { noul: 0.94 }, is_status_check: { noul: 0.05 } } };
    },
  };
  const dispatch = await routeVoiceUtterance(workAi, "check src/index.tsx and fix the bug", false);
  assert.equal(dispatch.intent, "dispatch_work");
  assert.equal(dispatch.topic, "files");
  assert.equal(dispatch.opener, "Checking your files now.");

  const steer = await routeVoiceUtterance(workAi, "actually use Aura-2 instead", true);
  assert.equal(steer.intent, "steer");
});

test("generateQuickVoiceReply returns concise spoken text and summarizeVoiceOutcome strips markdown", async () => {
  const ai = {
    async run() {
      return { response: "Twelve times eight is ninety-six. Let me know if you want to check anything else!" };
    },
  };
  const reply = await generateQuickVoiceReply(ai, "what is 12 times 8");
  assert.equal(reply, "Twelve times eight is ninety-six. Let me know if you want to check anything else!");

  const summary = summarizeVoiceOutcome("## Done\n\nI updated `src/voice-tts.ts` and ran all tests. Everything passed cleanly.\n```ts\nconst x = 1;\n```");
  assert.ok(summary.includes("updated src/voice-tts.ts"));
  assert.ok(!summary.includes("```"));
});

test("describeLiveWorkStatus and extractPendingVoiceQuestion read active tool progress", () => {
  const status = describeLiveWorkStatus({
    busy: true,
    lastEntryId: 3,
    entries: [{ id: 3, model: [{ role: "assistant", content: [{ type: "toolCall", id: "t1", name: "work_code" }] }] }],
    partial: null,
  });
  assert.ok(status.startsWith("Still working"));

  const question = extractPendingVoiceQuestion({
    busy: true,
    lastEntryId: 4,
    entries: [{ id: 4, model: [{ role: "assistant", content: [{ type: "toolCall", id: "q1", name: "ask_user", arguments: { question: "Deploy to prod now?" } }] }] }],
    partial: null,
  });
  assert.equal(question?.id, "q1");
  assert.equal(question?.prompt, "I need your decision: Deploy to prod now?");
});
