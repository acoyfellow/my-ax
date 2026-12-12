import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { INNER_INVOKE_TIMEOUT_MS } from "./artifact-tools";
import {
  MAX_FRAME_HEIGHT,
  MAX_SUBMIT_CHARS,
  MIN_FRAME_HEIGHT,
  OUTER_INVOKE_TIMEOUT_MS,
  READY_TIMEOUT_MS,
  SURFACE_FRAME_SELECTOR,
  SurfaceBridge,
  TOTAL_INVOKE_BUDGET_MS,
  createFrameHost,
  parseSurfaceMessage,
  type SurfaceFrame,
} from "./surface-bridge";

// ── fakes ──────────────────────────────────────────────────────────────
type FakeWin = { id: number; inbox: any[]; postMessage: (m: unknown, o: string) => void };
let winSeq = 0;
function makeWin(): FakeWin {
  const w: FakeWin = { id: ++winSeq, inbox: [], postMessage: (m) => { w.inbox.push(m); } };
  return w;
}
function makeFrame(artifactId: string, win: FakeWin | null = makeWin()) {
  const frame = { contentWindow: win as unknown, getAttribute: (n: string) => (n === "data-artifact-id" ? artifactId : null) };
  return frame as SurfaceFrame & { contentWindow: unknown };
}
// Manual timers so tests are deterministic and can verify clearing.
function makeTimers() {
  let seq = 0;
  const live = new Map<number, { fn: () => void; ms: number }>();
  return {
    live,
    setTimer: (fn: () => void, ms: number) => { const id = ++seq; live.set(id, { fn, ms }); return id; },
    clearTimer: (h: unknown) => { live.delete(h as number); },
    fire(ms: number) { for (const [id, t] of [...live]) if (t.ms === ms) { live.delete(id); t.fn(); } },
  };
}
function setup() {
  const frames: Array<SurfaceFrame & { contentWindow: unknown }> = [];
  const timers = makeTimers();
  const bridge = new SurfaceBridge({ frames: () => frames, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  return { frames, timers, bridge };
}
const TOOLS = [{ name: "setFilter", description: "f", inputSchema: { status: "string" } }];
const flush = () => new Promise((r) => setImmediate(r));

// ── parsing ────────────────────────────────────────────────────────────
test("parse: register requires a tools array", () => {
  assert.deepEqual(parseSurfaceMessage({ type: "my-ax:artifact-register", tools: [] }), { type: "register", tools: [] });
  assert.equal(parseSurfaceMessage({ type: "my-ax:artifact-register", tools: "x" }), null);
});

test("parse: my-ax:widget-* is an alias for my-ax:artifact-*", () => {
  assert.deepEqual(parseSurfaceMessage({ type: "my-ax:widget-submit", value: " hi " }), { type: "submit", value: "hi", send: false });
  assert.equal(parseSurfaceMessage({ type: "my-ax:widget-register", tools: [] })?.type, "register");
});

test("parse: invoke-result needs a callId and coerces ok strictly", () => {
  assert.equal(parseSurfaceMessage({ type: "my-ax:artifact-invoke-result", ok: true }), null);
  const r = parseSurfaceMessage({ type: "my-ax:artifact-invoke-result", callId: "c1", ok: "yes", error: 5 });
  assert.deepEqual(r, { type: "invoke-result", callId: "c1", ok: false, result: undefined, error: undefined });
});

test("parse: submit is trimmed, bounded, and send only on explicit true", () => {
  assert.equal(parseSurfaceMessage({ type: "my-ax:artifact-submit", value: "   " }), null);
  assert.equal(parseSurfaceMessage({ type: "my-ax:artifact-submit", value: 3 }), null);
  const long = parseSurfaceMessage({ type: "my-ax:artifact-submit", value: "a".repeat(MAX_SUBMIT_CHARS + 50), send: "true" });
  assert.equal(long?.type === "submit" && long.value.length, MAX_SUBMIT_CHARS);
  assert.equal(long?.type === "submit" && long.send, false);
});

test("parse: resize is finite and clamped", () => {
  assert.equal(parseSurfaceMessage({ type: "my-ax:artifact-resize", height: "nope" }), null);
  assert.deepEqual(parseSurfaceMessage({ type: "my-ax:artifact-resize", height: 1 }), { type: "resize", height: MIN_FRAME_HEIGHT });
  assert.deepEqual(parseSurfaceMessage({ type: "my-ax:artifact-resize", height: 1e9 }), { type: "resize", height: MAX_FRAME_HEIGHT });
  assert.deepEqual(parseSurfaceMessage({ type: "my-ax:artifact-resize", height: 100.2 }), { type: "resize", height: 101 });
});

test("parse: junk is ignored", () => {
  for (const v of [null, undefined, 1, "x", {}, { type: 3 }, { type: "my-ax:artifact-invoke" }, { type: "other" }]) {
    assert.equal(parseSurfaceMessage(v), null);
  }
});

// ── host adapter ───────────────────────────────────────────────────────
test("frame host: id comes from the source window's data-artifact-id (G1)", () => {
  const a = makeFrame("art-A");
  const host = createFrameHost(() => [a]);
  assert.equal(host.artifactIdForWindow(a.contentWindow), "art-A");
  assert.equal(host.artifactIdForWindow({}), null);
  assert.equal(host.artifactIdForWindow(null), null);
  assert.equal(host.postToArtifact("art-A", { x: 1 }), true);
  assert.deepEqual((a.contentWindow as FakeWin).inbox, [{ x: 1 }]);
  assert.equal(host.postToArtifact("art-missing", {}), false);
});

// ── bridge routing ─────────────────────────────────────────────────────
test("bridge: messages from non-surface windows are ignored (spoof)", () => {
  const { bridge } = setup();
  assert.deepEqual(bridge.handleMessage({}, { type: "my-ax:artifact-register", tools: TOOLS }), { kind: "ignored" });
  assert.deepEqual(bridge.handleMessage({}, { type: "my-ax:artifact-submit", value: "x" }), { kind: "ignored" });
  assert.equal(bridge.listTools().length, 0);
});

test("bridge: register, submit, resize and host-invoke route to typed actions", () => {
  const { frames, bridge } = setup();
  const a = makeFrame("art-A"); frames.push(a);
  assert.deepEqual(bridge.handleMessage(a.contentWindow, { type: "my-ax:artifact-register", tools: TOOLS }), { kind: "registered", artifactId: "art-A", tools: ["setFilter"] });
  assert.deepEqual(bridge.handleMessage(a.contentWindow, { type: "my-ax:artifact-submit", value: "go", send: true }), { kind: "submit", value: "go", send: true });
  const resize = bridge.handleMessage(a.contentWindow, { type: "my-ax:artifact-resize", height: 200 });
  assert.equal(resize.kind, "resize");
  assert.equal(resize.kind === "resize" && resize.frame, a);
  assert.equal(bridge.handleMessage(a.contentWindow, { type: "my-ax:host-invoke", callId: "h1" }).kind, "host-invoke");
  assert.equal(bridge.handleMessage(a.contentWindow, { type: "my-ax:artifact-register", tools: [{ name: "1bad" }] }).kind, "register-rejected");
});

test("bridge: invoke on a ready artifact dispatches immediately and resolves", async () => {
  const { frames, bridge } = setup();
  const a = makeFrame("art-A"); frames.push(a);
  bridge.handleMessage(a.contentWindow, { type: "my-ax:artifact-register", tools: TOOLS });
  const p = bridge.invoke("art-A", "setFilter", { status: "open" });
  await flush();
  const sent = (a.contentWindow as FakeWin).inbox.at(-1);
  assert.equal(sent.type, "my-ax:artifact-invoke");
  assert.deepEqual(sent.args, { status: "open" });
  bridge.handleMessage(a.contentWindow, { type: "my-ax:artifact-invoke-result", callId: sent.callId, ok: true, result: { n: 2 } });
  assert.deepEqual(await p, { n: 2 });
});

// ── the ready race ─────────────────────────────────────────────────────
test("race fix: invoke before registration queues, then dispatches once the iframe registers", async () => {
  const { frames, bridge, timers } = setup();
  const a = makeFrame("art-A"); frames.push(a);
  const p = bridge.invoke("art-A", "setFilter", { status: "x" });
  await flush();
  assert.equal((a.contentWindow as FakeWin).inbox.length, 0, "nothing posted before ready");
  assert.equal(bridge.pendingReadyCount(), 1);
  bridge.handleMessage(a.contentWindow, { type: "my-ax:artifact-register", tools: TOOLS });
  await flush();
  assert.equal(bridge.pendingReadyCount(), 0);
  assert.equal([...timers.live.values()].some((t) => t.ms === READY_TIMEOUT_MS), false, "ready timer cleared");
  const sent = (a.contentWindow as FakeWin).inbox.at(-1);
  assert.equal(sent.type, "my-ax:artifact-invoke");
  bridge.handleMessage(a.contentWindow, { type: "my-ax:artifact-invoke-result", callId: sent.callId, ok: true, result: "ok" });
  assert.equal(await p, "ok");
});

test("race fix: an iframe reload invalidates the stale registration and waits for re-register", async () => {
  const { frames, bridge } = setup();
  const a = makeFrame("art-A"); frames.push(a);
  const oldWin = a.contentWindow as FakeWin;
  bridge.handleMessage(oldWin, { type: "my-ax:artifact-register", tools: TOOLS });
  assert.equal(bridge.isReady("art-A"), true);
  const newWin = makeWin();
  a.contentWindow = newWin; // iframe reloaded/remounted; new window has no listener yet
  assert.equal(bridge.isReady("art-A"), false);
  const p = bridge.invoke("art-A", "setFilter", { status: "y" });
  await flush();
  assert.equal(newWin.inbox.length, 0, "must not post into the not-yet-listening window");
  assert.equal(oldWin.inbox.length, 0);
  assert.equal(bridge.listTools().length, 0, "stale tools dropped");
  bridge.handleMessage(newWin, { type: "my-ax:artifact-register", tools: TOOLS });
  await flush();
  const sent = newWin.inbox.at(-1);
  bridge.handleMessage(newWin, { type: "my-ax:artifact-invoke-result", callId: sent.callId, ok: true, result: 7 });
  assert.equal(await p, 7);
});

test("race fix: readiness wait times out cleanly with artifact_not_ready", async () => {
  const { frames, bridge, timers } = setup();
  frames.push(makeFrame("art-A"));
  const p = bridge.invoke("art-A", "setFilter", { status: "z" });
  await flush();
  timers.fire(READY_TIMEOUT_MS);
  await assert.rejects(p, /artifact_not_ready/);
  assert.equal(bridge.pendingReadyCount(), 0);
  assert.equal(timers.live.size, 0, "no dangling timers");
});

test("race fix: concurrent waiters all release on one register; unregister rejects waiters", async () => {
  const { frames, bridge, timers } = setup();
  const a = makeFrame("art-A"); frames.push(a);
  const w1 = bridge.whenReady("art-A");
  const w2 = bridge.whenReady("art-A");
  assert.equal(bridge.pendingReadyCount(), 2);
  bridge.handleMessage(a.contentWindow, { type: "my-ax:artifact-register", tools: TOOLS });
  await Promise.all([w1, w2]);
  assert.equal(timers.live.size, 0);
  const b = makeFrame("art-B"); frames.push(b);
  const w3 = bridge.whenReady("art-B");
  bridge.unregister("art-B");
  await assert.rejects(w3, /artifact_gone/);
  assert.equal(timers.live.size, 0);
});

test("dispose rejects in-flight invokes and readiness waits and clears every timer", async () => {
  const { frames, bridge, timers } = setup();
  const a = makeFrame("art-A"); frames.push(a);
  frames.push(makeFrame("art-B"));
  bridge.handleMessage(a.contentWindow, { type: "my-ax:artifact-register", tools: TOOLS });
  const inflight = bridge.invoke("art-A", "setFilter", { status: "q" });
  const waiting = bridge.whenReady("art-B");
  await flush();
  bridge.dispose();
  await assert.rejects(inflight, /artifact_gone/);
  await assert.rejects(waiting, /artifact_gone/);
  assert.equal(timers.live.size, 0);
});

test("same widget inline in chat AND on the canvas: invokes go to the window that registered", async () => {
  const { frames, bridge } = setup();
  const chat = makeFrame("art-A"); const canvas = makeFrame("art-A");
  frames.push(chat, canvas);
  bridge.handleMessage(chat.contentWindow, { type: "my-ax:artifact-register", tools: TOOLS });
  bridge.handleMessage(canvas.contentWindow, { type: "my-ax:artifact-register", tools: TOOLS });
  assert.equal(bridge.isReady("art-A"), true, "second frame is not mistaken for a stale reload");
  const p = bridge.invoke("art-A", "setFilter", { status: "c" });
  await flush();
  const sent = (canvas.contentWindow as FakeWin).inbox.at(-1);
  assert.equal(sent.type, "my-ax:artifact-invoke");
  assert.equal((chat.contentWindow as FakeWin).inbox.length, 0);
  bridge.handleMessage(canvas.contentWindow, { type: "my-ax:artifact-invoke-result", callId: sent.callId, ok: true, result: "canvas" });
  assert.equal(await p, "canvas");
});

test("listTools hides artifacts whose iframe is gone", () => {
  const { frames, bridge } = setup();
  const a = makeFrame("art-A"); frames.push(a);
  bridge.handleMessage(a.contentWindow, { type: "my-ax:artifact-register", tools: TOOLS });
  assert.deepEqual(bridge.listTools().map((t) => t.name), ["setFilter"]);
  frames.length = 0;
  assert.deepEqual(bridge.listTools(), []);
});

test("pushState only targets a ready artifact", () => {
  const { frames, bridge } = setup();
  const a = makeFrame("art-A"); frames.push(a);
  assert.equal(bridge.pushState("art-A", { x: 1 }), false);
  bridge.handleMessage(a.contentWindow, { type: "my-ax:artifact-register", tools: TOOLS });
  assert.equal(bridge.pushState("art-A", { x: 1 }), true);
  assert.equal((a.contentWindow as FakeWin).inbox.at(-1).type, "my-ax:artifact-state");
});

test("G3: ready wait + inner invoke timeout stays strictly below the outer DO timeout", () => {
  assert.equal(TOTAL_INVOKE_BUDGET_MS, READY_TIMEOUT_MS + INNER_INVOKE_TIMEOUT_MS);
  assert.ok(TOTAL_INVOKE_BUDGET_MS < OUTER_INVOKE_TIMEOUT_MS);
});

// ── wiring + lint guards ───────────────────────────────────────────────
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

test("R4: surface-bridge never races setTimeout and always clears its timers", () => {
  const src = read("./surface-bridge.ts");
  assert.equal(/Promise\.race\(/.test(src), false);
  assert.ok(/clearTimeout\(/.test(src));
});

test("wiring: Chat.svelte routes surface frames through SurfaceBridge (no duplicated adapters)", () => {
  const chat = read("./Chat.svelte");
  assert.ok(chat.includes("new SurfaceBridge("));
  assert.ok(chat.includes("SURFACE_FRAME_SELECTOR"));
  assert.equal(chat.includes("new ArtifactToolRegistry("), false, "registry is owned by SurfaceBridge");
  assert.equal(chat.includes('"my-ax:artifact-invoke-result"'), false, "no hand-rolled invoke-result parsing");
});

test("wiring: ArtifactDrawer widget cards are discoverable surface frames", () => {
  const drawer = read("./ArtifactDrawer.svelte");
  assert.ok(drawer.includes('data-surface-frame="widget"'));
  assert.ok(drawer.includes("data-artifact-id={card.artifactId}"));
  assert.ok(SURFACE_FRAME_SELECTOR.includes('data-surface-frame="widget"'));
});
