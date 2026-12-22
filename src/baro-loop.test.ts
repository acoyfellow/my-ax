import assert from "node:assert/strict";
import test from "node:test";
import { baroForward, detectBaroLoop, extractBaroToolSamples } from "./baro-loop";

test("baroForward runs deterministic 6->6->4 circuit and raises throttle under high retry+pressure", () => {
  const calm = baroForward([0.1, 0.1, 0.1, 0.0, 0, 0.0]);
  assert.equal(calm.throttle, "allow");
  const hot = baroForward([0.4, 0.5, 0.8, 1.0, 1, 1.0]);
  assert.ok(hot.throttle !== "allow");
  assert.ok(hot.throttleProb > calm.throttleProb);
});

test("detectBaroLoop ignores healthy runs and triggers Cosmic loop brake on repeated failing tool calls", () => {
  assert.equal(
    detectBaroLoop([
      { name: "exec", sig: "ok", isError: false },
      { name: "exec", sig: "err", isError: true },
    ]),
    null,
  );
  const alert = detectBaroLoop([
    { name: "exec", sig: "ENOENT", isError: true },
    { name: "exec", sig: "ENOENT", isError: true },
    { name: "exec", sig: "ENOENT", isError: true },
    { name: "exec", sig: "ENOENT", isError: true },
  ]);
  assert.ok(alert);
  assert.equal(alert?.tool, "exec");
  assert.equal(alert?.retries, 4);
  assert.deepEqual(
    alert?.spec.options?.map((o) => o.label),
    ["Stop turn", "Try different"],
  );
});

test("extractBaroToolSamples stops at the last pi.user entry", () => {
  const samples = extractBaroToolSamples([
    { id: 1, kind: "pi.tool-result", model: [{ role: "toolResult", toolName: "old", isError: true }] },
    { id: 2, kind: "pi.user", model: [{ role: "user", content: "retry" }] },
    { id: 3, kind: "pi.tool-result", model: [{ role: "toolResult", toolName: "exec", isError: true, content: [{ type: "text", text: "exit 1" }] }] },
  ]);
  assert.equal(samples.length, 1);
  assert.equal(samples[0]?.name, "exec");
  assert.equal(samples[0]?.isError, true);
});
