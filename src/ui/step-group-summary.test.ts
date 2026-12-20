import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeStepRun, type StepGroupBlock, type StepGroupTool } from "./step-group-summary";

function tool(overrides: Partial<StepGroupTool> & { id: string; name: string }): StepGroupTool {
  return {
    arguments: {},
    state: "done",
    elapsedText: "1s",
    ...overrides,
  };
}

test("collapses from the first running tool call with spinner state and live count", () => {
  const blocks: StepGroupBlock[] = [
    {
      kind: "tools",
      tools: [tool({ id: "t1", name: "machinectl_call", arguments: { machine: "air" }, state: "pending", elapsedText: "1s" })],
    },
  ];
  const summary = summarizeStepRun(blocks);
  assert.equal(summary.shouldCollapse, true);
  assert.equal(summary.state, "running");
  assert.equal(summary.label, "1 tool call");
  assert.match(summary.summary, /^machinectl_call/);
  assert.equal(summary.elapsed, "1s");
  assert.equal(summary.autoOpen, false);
});

test("counts mixed tool calls and reasoning steps cleanly while running and once done", () => {
  const runningBlocks: StepGroupBlock[] = [
    { kind: "tools", tools: [tool({ id: "t1", name: "machinectl_call", elapsedText: "0s" }), tool({ id: "t2", name: "machinectl_call", elapsedText: "1s" })] },
    { kind: "thinking", text: "Only one space. So the window is not on another Space." },
    { kind: "tools", tools: [tool({ id: "t3", name: "machinectl_call", elapsedText: "3s" })] },
    { kind: "thinking", text: "Zoom did not change anything." },
    { kind: "tools", tools: [tool({ id: "t4", name: "machinectl_call", elapsedText: "4s" }), tool({ id: "t5", name: "machinectl_call", state: "pending", elapsedText: "1s" })] },
  ];
  const running = summarizeStepRun(runningBlocks);
  assert.equal(running.shouldCollapse, true);
  assert.equal(running.state, "running");
  assert.equal(running.label, "5 tool calls");
  assert.equal(running.toolCount, 5);
  assert.equal(running.thinkingCount, 2);
  assert.equal(running.autoOpen, false);

  const doneBlocks: StepGroupBlock[] = [
    ...runningBlocks.slice(0, -1),
    { kind: "tools", tools: [tool({ id: "t4", name: "machinectl_call", elapsedText: "4s" }), tool({ id: "t5", name: "read_file", elapsedText: "2s" })] },
  ];
  const done = summarizeStepRun(doneBlocks);
  assert.equal(done.state, "ok");
  assert.equal(done.label, "5 tool calls");
  assert.equal(done.summary, "2 thoughts · machinectl_call, read_file");
  assert.equal(done.elapsed, "10s");
});

test("keeps a single thinking block unnested and collapses multiple thoughts", () => {
  const single = summarizeStepRun([{ kind: "thinking", text: "Checking layout." }]);
  assert.equal(single.shouldCollapse, false);

  const multi = summarizeStepRun([
    { kind: "thinking", text: "First thought." },
    { kind: "thinking", text: "Second thought." },
  ]);
  assert.equal(multi.shouldCollapse, true);
  assert.equal(multi.label, "2 thoughts");
  assert.equal(multi.state, "ok");
});

test("surfaces error state and auto-opens only when a tool needs user attention", () => {
  const errored = summarizeStepRun([
    { kind: "tools", tools: [tool({ id: "t1", name: "exec", state: "error", elapsedText: "2s" })] },
  ]);
  assert.equal(errored.state, "error");
  assert.equal(errored.autoOpen, false);

  const approval = summarizeStepRun(
    [{ kind: "tools", tools: [tool({ id: "t2", name: "ask_user", state: "done", elapsedText: "0s" })] }],
    (t) => t.name === "ask_user",
  );
  assert.equal(approval.autoOpen, true);
});
