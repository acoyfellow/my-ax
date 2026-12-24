import assert from "node:assert/strict";
import test from "node:test";
import { commandInput } from "./work-tools";
import { clipOrSaveToolOutput } from "./pi-engine/workspace-tools";
import { headWithin, limitModelToolOutputWithSpill, TOOL_OUTPUT_SPILL_DIR } from "./tool-output-limit";

test("short output passes through untouched and writes nothing", async () => {
  const writes: string[] = [];
  const result = await limitModelToolOutputWithSpill("small", "read", async (path) => { writes.push(path); }, 1024);
  assert.equal(result, "small");
  assert.deepEqual(writes, []);
});

test("cut-off output saves the full text and says where, within the limit", async () => {
  const full = "row\n".repeat(5_000);
  const saved = new Map<string, string>();
  const result = await limitModelToolOutputWithSpill(full, "manage_jobs", async (path, content) => { saved.set(path, content); }, 4096);
  const [path, content] = [...saved.entries()][0];
  assert.equal(content, full);
  assert.ok(path.startsWith(`${TOOL_OUTPUT_SPILL_DIR}/`) && path.includes("manage_jobs"));
  assert.match(result, /INCOMPLETE RESULT/);
  assert.ok(result.includes(path));
  assert.ok(new TextEncoder().encode(result).byteLength <= 4096 + 200);
});

test("when saving fails the result still says it is incomplete", async () => {
  const result = await limitModelToolOutputWithSpill("x".repeat(10_000), "read", async () => { throw new Error("disk"); }, 2048);
  assert.match(result, /INCOMPLETE RESULT.*Saving the full output failed/s);
});

test("without a writer the result still says it is incomplete", async () => {
  const result = await limitModelToolOutputWithSpill("x".repeat(10_000), "read", undefined, 2048);
  assert.match(result, /INCOMPLETE RESULT.*not saved/s);
});

test("workspace exec accepts a plain command string as well as an object", () => {
  assert.deepEqual(commandInput("ls -la"), { command: "ls -la" });
  assert.deepEqual(commandInput({ command: "ls", cwd: "/home/user" }), { command: "ls", cwd: "/home/user" });
});

test("the work_code argument layer turns a plain exec string into a command", async () => {
  const { normalizeWorkArguments } = await import("./work-tools");
  assert.deepEqual(normalizeWorkArguments("exec", "ls -ld /workspace"), { command: "ls -ld /workspace" });
  assert.deepEqual(normalizeWorkArguments("process_start", "npm ci"), { command: "npm ci" });
  assert.deepEqual(normalizeWorkArguments("exec", '{"command":"ls"}'), { command: "ls" });
  assert.throws(() => normalizeWorkArguments("read", "/home/user/a.txt"), /JSON object/);
});

test("exec, machine and MCP output over the limit is saved whole", async () => {
  const full = "line\n".repeat(10_000);
  const saved = new Map<string, string>();
  const shown = await clipOrSaveToolOutput(full, "exec", async (path, content) => { saved.set(path, content); });
  const [path, content] = [...saved.entries()][0];
  assert.equal(content, full);
  assert.ok(shown.includes(path));
  assert.match(shown, /INCOMPLETE RESULT: 40500 more characters/);
  assert.equal(await clipOrSaveToolOutput("short", "exec", async () => { throw new Error("must not save"); }), "short");
  assert.match(await clipOrSaveToolOutput(full, "exec", async () => { throw new Error("disk"); }), /Saving the full output failed/);
});

test("many short lines are saved too, before the engine's 2,000-line limit drops them", async () => {
  const full = Array.from({ length: 5_000 }, (_, index) => String(index + 1)).join("\n");
  assert.ok(full.length < 30_000);
  for (const deliver of [clipOrSaveToolOutput, limitModelToolOutputWithSpill]) {
    const saved = new Map<string, string>();
    const shown = await deliver(full, "exec", async (path, content) => { saved.set(path, content); });
    const [path, content] = [...saved.entries()][0];
    assert.equal(content, full);
    assert.ok(shown.includes(path));
    assert.ok(shown.split("\n").length < 2_000, String(shown.split("\n").length));
  }
});

test("wide characters stay under the engine's 50 KB limit and are never split", async () => {
  const full = "\u{1D11E}\u6F22".repeat(9_000);
  let saved = "";
  const shown = await clipOrSaveToolOutput(full, "exec", async (_path, content) => { saved = content; });
  assert.equal(saved, full);
  assert.ok(new TextEncoder().encode(shown).byteLength < 50 * 1024);
  assert.ok(full.startsWith(shown.slice(0, shown.indexOf("\n[INCOMPLETE"))));
  assert.doesNotMatch(shown, /\uFFFD/);
});

test("exactly the allowed number of lines passes untouched", () => {
  const fits = "a\n".repeat(1_900);
  assert.equal(headWithin(fits), fits);
  assert.equal(headWithin(`${fits}b`), fits);
});
