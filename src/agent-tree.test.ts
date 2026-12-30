import assert from "node:assert/strict";
import { test } from "node:test";
import { childAgentSettingsPatch, childTaskMessage, doneLine, nextDoneDelivery, parentMessage, parseSpawnArgs, resolvePiSubmitModel, waitCutShort, waitOutcome, waitSeconds } from "./agent-tree";

test("spawn needs a task and names the child from it", () => {
  assert.throws(() => parseSpawnArgs({}), /task is required/);
  assert.throws(() => parseSpawnArgs({ task: "   " }), /task is required/);
  assert.deepEqual(parseSpawnArgs({ task: "  check the build  " }), { task: "check the build", name: "check the build" });
  assert.equal(parseSpawnArgs({ task: "x", name: "  Build   check " }).name, "Build check");
  assert.equal(parseSpawnArgs({ task: "a".repeat(200) }).name.length, 80);
  assert.throws(() => parseSpawnArgs({ task: "a".repeat(20_001) }), /longer than/);
});

test("wait is bounded to 600 seconds", () => {
  assert.equal(waitSeconds(undefined), 120);
  assert.equal(waitSeconds(-5), 120);
  assert.equal(waitSeconds(30), 30);
  assert.equal(waitSeconds(99999), 600);
});

test("the child is told to end with a DONE line", () => {
  const message = childTaskMessage("p1", "count the files");
  assert.match(message, /parent conversation p1/);
  assert.match(message, /count the files/);
  assert.match(message, /DONE:/);
});

test("doneLine takes the last DONE line", () => {
  assert.equal(doneLine("work\nDONE: first\nmore\nDONE: second"), "DONE: second");
  assert.equal(doneLine("  DONE: padded  "), "DONE: padded");
  assert.equal(doneLine("no marker here"), null);
  assert.equal(doneLine("not DONE: inline"), null);
});

test("a DONE line is delivered once", () => {
  const replies = [{ entryId: 4, text: "hi\nDONE: built" }];
  const first = nextDoneDelivery(replies, 0);
  assert.deepEqual(first, { entryId: 4, line: "DONE: built" });
  assert.equal(nextDoneDelivery(replies, 4), null);
});

test("a later reply without DONE delivers nothing new", () => {
  const replies = [{ entryId: 4, text: "DONE: built" }, { entryId: 7, text: "anything else?" }];
  assert.equal(nextDoneDelivery(replies, 4), null);
});

test("a new DONE after a delivered one is delivered", () => {
  const replies = [{ entryId: 4, text: "DONE: one" }, { entryId: 9, text: "DONE: two" }];
  assert.deepEqual(nextDoneDelivery(replies, 4), { entryId: 9, line: "DONE: two" });
});

test("the parent sees who the message is from", () => {
  assert.equal(parentMessage("c1", "Build check", "DONE: ok"), "[message from child conversation Build check (c1)]\nDONE: ok");
});

test("wait reports done, empty, or still working", () => {
  assert.deepEqual(waitOutcome("kid", false, "DONE: ok", 30), { done: true, answer: "DONE: ok" });
  assert.equal(waitOutcome("kid", false, "", 30).answer, "kid finished with no answer");
  assert.equal(waitOutcome("kid", false, "older answer", 30, "No model").answer, "kid stopped with an error: No model");
  const pending = waitOutcome("kid", true, "", 30);
  assert.equal(pending.done, false);
  assert.match(pending.answer, /still working after 30s/);
});

test("childAgentSettingsPatch persists model and reasoning overrides", () => {
  assert.deepEqual(childAgentSettingsPatch({ id: "claude-opus-5-6" }, "high"), {
    model: "claude-opus-5-6",
    reasoning: "high",
  });
  assert.deepEqual(childAgentSettingsPatch({ id: "claude-opus-5-6" }, null), {
    model: "claude-opus-5-6",
  });
  assert.deepEqual(childAgentSettingsPatch(undefined, "low"), { reasoning: "low" });
  assert.equal(childAgentSettingsPatch(null, null), null);
});

test("resolvePiSubmitModel preserves pinned and legacy unpinned child models", () => {
  assert.equal(
    resolvePiSubmitModel({
      isChild: true,
      pinnedModel: "claude-opus-5-6",
      liveModel: "claude-opus-5-6",
      globalModel: "gemini-4-neon",
    }),
    "claude-opus-5-6",
  );
  assert.equal(
    resolvePiSubmitModel({
      isChild: true,
      pinnedModel: null,
      liveModel: "claude-opus-5-6",
      globalModel: "gemini-4-neon",
    }),
    undefined,
  );
  assert.equal(
    resolvePiSubmitModel({
      isChild: false,
      pinnedModel: null,
      liveModel: "claude-opus-5-6",
      globalModel: "gemini-4-neon",
    }),
    "gemini-4-neon",
  );
});

test("a wait that ends for the owner's message does not claim the child finished", () => {
  const outcome = waitCutShort("Builder");
  assert.equal(outcome.done, false);
  assert.match(outcome.answer, /Builder is still working.*owner sent a message/);
});

test("parseSpawnArgs validates boardBox and runtime and childTaskMessage injects Spore board + lazy tier contract", () => {
  const parsed = parseSpawnArgs({ task: "run check", boardBox: "swarm-42", runtime: "spore" });
  assert.equal(parsed.boardBox, "swarm-42");
  assert.equal(parsed.runtime, "spore");
  assert.throws(() => parseSpawnArgs({ task: "x", boardBox: "../bad" }), /boardBox/);
  assert.throws(() => parseSpawnArgs({ task: "x", runtime: "docker" }), /runtime/);

  const msg = childTaskMessage("parent-1", "audit worker", { childId: "child-9", boardBox: "swarm-42", runtime: "spore" });
  assert.ok(msg.includes("stay zero-container in Spore DO"));
  assert.ok(msg.includes('Swarm board: Spore box "swarm-42"'));
  assert.ok(msg.includes('taskId="child-9", sessionId="child-9"'));
  assert.ok(msg.includes("DONE: <shortSha> <one-sentence verdict>"));

  const autoMsg = childTaskMessage("parent-1", "build app");
  assert.ok(autoMsg.includes("prefer zero-container Spore DO tools"));
  assert.ok(autoMsg.includes("exitCode 127"));
});
