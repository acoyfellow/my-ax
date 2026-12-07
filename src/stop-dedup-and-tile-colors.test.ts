import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { extractTileColors, mergeTileState, sanitizeTileColor, TILE_RUNTIME_JS } from "./tile-panel";
import { SET_TILE_PANEL_TOOL, UPDATE_TILE_STATE_TOOL } from "./tile-panel-tools";
import { PiTranscript } from "./ui/pi-transcript";

const piChatAgentSrc = readFileSync(new URL("./pi-engine/pi-chat-agent.ts", import.meta.url), "utf8");
const sessionsSrc = readFileSync(new URL("./ui/Sessions.svelte", import.meta.url), "utf8");

test("PiTranscript collapses consecutive duplicate pi.stopped entries into one User Stopped note", () => {
  const stoppedAt = Date.UTC(2026, 11, 7, 14, 50, 54);
  const transcript = new PiTranscript();
  transcript.applySnapshot({
    busy: false,
    model: "claude-opus-5-5",
    entries: [
      { id: 1, kind: "pi.user", model: [{ role: "user", content: "First run" }] },
      { id: 2, kind: "pi.stopped", data: { stoppedAt } },
      { id: 3, kind: "pi.stopped", data: { stoppedAt: stoppedAt + 40 } },
      { id: 4, kind: "pi.user", model: [{ role: "user", content: "Second run" }] },
      { id: 5, kind: "pi.stopped", data: { stoppedAt: stoppedAt + 20_000 } },
    ],
    partial: null,
    tools: [],
    queued: 0,
  });

  const msgs = transcript.messages();
  const stoppedMsgs = msgs.filter((m) => m.compaction?.kind === "stopped");
  assert.equal(stoppedMsgs.length, 2);
  assert.equal(msgs.length, 4);
  assert.equal(msgs[1]?.compaction?.kind, "stopped");
  assert.equal(msgs[2]?.role, "user");
  assert.equal(msgs[3]?.compaction?.kind, "stopped");
});

test("PiChatAgent.abortAll guards against concurrent WS + HTTP duplicate pi.stopped entries before awaiting", () => {
  const abortBlock = piChatAgentSrc.slice(
    piChatAgentSrc.indexOf("async abortAll()"),
    piChatAgentSrc.indexOf("private progressSample"),
  );
  const guardIdx = abortBlock.indexOf("this.lastStoppedEntryAt = stoppedAt");
  const awaitIdx = abortBlock.indexOf("await this.harness.abort()");
  assert.ok(guardIdx > 0, "abortAll must record lastStoppedEntryAt");
  assert.ok(awaitIdx > guardIdx, "lastStoppedEntryAt must be updated synchronously before awaiting abort()");
  assert.match(abortBlock, /kind === "pi\.stopped"/);
  assert.match(abortBlock, /if \(shouldAppendStopped\)/);
});

test("sanitizeTileColor and mergeTileState support safe full-panel bg/fg colors and block CSS injection", () => {
  assert.equal(sanitizeTileColor("#111827"), "#111827");
  assert.equal(sanitizeTileColor("#f6821f"), "#f6821f");
  assert.equal(sanitizeTileColor("linear-gradient(135deg, #111, #1e293b)"), "linear-gradient(135deg, #111, #1e293b)");
  assert.equal(sanitizeTileColor("oklch(0.62 0.19 42)"), "oklch(0.62 0.19 42)");
  assert.equal(sanitizeTileColor("rebeccapurple"), "rebeccapurple");

  assert.equal(sanitizeTileColor("#111; background: url(https://evil.example)"), null);
  assert.equal(sanitizeTileColor("url(javascript:alert(1))"), null);
  assert.equal(sanitizeTileColor("expression(alert(1))"), null);
  assert.equal(sanitizeTileColor("red } body { display:none"), null);

  const first = mergeTileState({}, { backgroundColor: "#064e3b", fontColor: "#ecfdf5", label: "Live" });
  assert.deepEqual(extractTileColors(first.state), { bg: "#064e3b", fg: "#ecfdf5" });
  assert.equal(first.state.bg, "#064e3b");
  assert.equal(first.state.fg, "#ecfdf5");
  assert.equal(first.state.label, "Live");

  const cleared = mergeTileState(first.state, { bg: null, fg: "" });
  assert.deepEqual(extractTileColors(cleared.state), { bg: null, fg: null });
  assert.equal(cleared.state.label, "Live");
});

test("tile panel tools, runtime, and Sessions.svelte wire full-panel bg and fg end-to-end", () => {
  const setProps = (SET_TILE_PANEL_TOOL.parameters as { properties: Record<string, unknown> }).properties;
  const updProps = (UPDATE_TILE_STATE_TOOL.parameters as { properties: Record<string, unknown> }).properties;
  assert.ok("bg" in setProps && "fg" in setProps);
  assert.ok("bg" in updProps && "fg" in updProps);

  assert.match(TILE_RUNTIME_JS, /applyStateColors/);
  assert.match(TILE_RUNTIME_JS, /setProperty\('--bg','transparent'\)/);
  assert.match(TILE_RUNTIME_JS, /setProperty\('--fg'/);

  assert.match(sessionsSrc, /data-custom-bg=\{tileColors\.bg \? "1" : "0"\}/);
  assert.match(sessionsSrc, /data-custom-fg=\{tileColors\.fg \? "1" : "0"\}/);
  assert.match(sessionsSrc, /--tile-bg:/);
  assert.match(sessionsSrc, /--tile-fg:/);
  assert.match(sessionsSrc, /Panel colors…/);
  assert.match(sessionsSrc, /data-tile-color-dialog="1"/);
});
