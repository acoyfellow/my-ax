import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { ALL_MODEL_LAYER_OPTIONS } from "../model-layers";
import { handlePageCall, PAGE_VERBS, pageVerbCatalog } from "./page-registry";

// Minimal DOM/window/fetch shims so the pure verb logic is unit-testable in
// node without a browser. Each test installs exactly what its verb touches.
function installGlobals(opts: {
  fetchJson?: (url: string) => unknown;
  fetchResponse?: { status?: number; headers?: Record<string, string>; json?: unknown };
  events?: string[];
  msgNodes?: Array<{ user: boolean; text: string; ts?: string }>;
  viewport?: { innerWidth: number; innerHeight: number; visualHeight: number; dvh: number; appViewportBottom: number | null; safeAreaBottom?: number };
}) {
  const events: string[] = opts.events ?? [];
  const vp = opts.viewport;
  (globalThis as any).window = {
    dispatchEvent: (e: any) => { events.push(e.type); return true; },
    addEventListener: () => {},
    removeEventListener: () => {},
    ...(vp ? {
      innerWidth: vp.innerWidth,
      innerHeight: vp.innerHeight,
      devicePixelRatio: 3,
      visualViewport: { width: vp.innerWidth, height: vp.visualHeight, offsetTop: 0, scale: 1 },
    } : {}),
  };
  if (vp) (globalThis as any).getComputedStyle = () => ({ height: `${vp.safeAreaBottom ?? 0}px` });
  (globalThis as any).window.matchMedia = () => ({ matches: false });
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  (globalThis as any).CustomEvent = class { type: string; detail: unknown; constructor(t: string, i?: any) { this.type = t; this.detail = i?.detail; } };
  (globalThis as any).Event = class { type: string; constructor(t: string) { this.type = t; } };
  (globalThis as any).queueMicrotask = (fn: () => void) => fn();
  (globalThis as any).document = {
    documentElement: { clientHeight: vp?.dvh ?? 0 },
    body: { appendChild: () => {} },
    createElement: () => ({ style: {}, remove: () => {} }),
    querySelector: (sel: string) => (sel === ".app-viewport" && vp && vp.appViewportBottom !== null)
      ? { getBoundingClientRect: () => ({ top: 0, left: 0, width: vp.innerWidth, height: vp.appViewportBottom!, bottom: vp.appViewportBottom! }) }
      : null,
    querySelectorAll: () => (opts.msgNodes ?? []).map((n) => ({
      classList: { contains: (c: string) => (c === "msg-user" ? n.user : false) },
      querySelector: () => ({ textContent: n.text }),
      textContent: n.text,
      getAttribute: () => n.ts ?? null,
    })),
  };
  (globalThis as any).fetch = async (url: string) => {
    if (opts.fetchResponse) {
      const headers = opts.fetchResponse.headers ?? {};
      return {
        ok: (opts.fetchResponse.status ?? 200) < 400,
        status: opts.fetchResponse.status ?? 200,
        headers: { get: (name: string) => headers[name] ?? headers[name.toLowerCase()] ?? null },
        json: async () => opts.fetchResponse?.json ?? {},
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => (opts.fetchJson ? opts.fetchJson(url) : {}),
    };
  };
  return events;
}

beforeEach(() => {
  delete (globalThis as any).window;
  delete (globalThis as any).document;
  delete (globalThis as any).fetch;
  delete (globalThis as any).getComputedStyle;
  delete (globalThis as any).localStorage;
});

test("catalog exposes the v1 verb set with resolution metadata", () => {
  const names = pageVerbCatalog().map((v) => v.name).sort();
  assert.deepEqual(names, [
    "applyDeskBoard",
    "deskRead",
    "deskWrite",
    "getAccent",
    "getAgentSettings",
    "getAura",
    "getLocation",
    "getVoiceSettings",
    "invokeArtifactTool",
    "listArtifactTools",
    "listNotifications",
    "listSessions",
    "navigate",
    "notify",
    "openAgentSettings",
    "openAttention",
    "openDesk",
    "openSessions",
    "openSettings",
    "openTerminal",
    "readDiagnostics",
    "readHealth",
    "readTranscriptTail",
    "readVersion",
    "readViewport",
    "reload",
    "sendToSession",
    "setAccent",
    "setAura",
    "setViewportDebug",
    "setVoiceSettings",
    "switchSession",
    "updateAgentSettings",
  ]);
  assert.equal(pageVerbCatalog().find((v) => v.name === "switchSession")?.resolution, "ack");
  assert.equal(pageVerbCatalog().find((v) => v.name === "listSessions")?.resolution, "receipt");
});

test("listSessions unwraps the REST { result: { sessions } } envelope", async () => {
  installGlobals({ fetchJson: () => ({ ok: true, command: "GET /api/sessions", result: { sessions: [
    { id: "s1", title: "One", status: "active", updated_at: "t1" },
    { id: "s2", title: null, status: "idle", updatedAt: "t2" },
  ] } }) });
  const { frame } = await handlePageCall({ type: "page_call", requestId: "r1", verb: "listSessions", args: { limit: 5 } });
  assert.equal(frame.ok, true);
  assert.deepEqual(frame.result, [
    { id: "s1", title: "One", status: "active", updatedAt: "t1" },
    { id: "s2", title: null, status: "idle", updatedAt: "t2" },
  ]);
});

test("listNotifications reads owner-scoped attention and clamps the result", async () => {
  let requested = "";
  installGlobals({ fetchJson: (url) => {
    requested = url;
    return { ok: true, result: { unread: 3, items: [{ id: "n1" }, { id: "n2" }], filter: { kind: "review" }, summary: { byKind: [] } } };
  } });
  const { frame } = await handlePageCall({ type: "page_call", requestId: "notifications", verb: "listNotifications", args: { limit: 1, kind: "review" } });
  assert.equal(frame.ok, true);
  assert.equal(requested, "/api/attention?kind=review");
  assert.deepEqual(frame.result, { unread: 3, items: [{ id: "n1" }], filter: { kind: "review" }, summary: { byKind: [] } });
});

test("readVersion compares client boot id to /api/version without hitting /api/system", async () => {
  installGlobals({ fetchResponse: { status: 200, headers: { "X-My-Ax-Version": "new", "X-My-Ax-Version-Timestamp": "t1" } } });
  (globalThis as any).window.__MY_AX_DEPLOY__ = { id: "old", timestamp: "t0" };
  const { frame } = await handlePageCall({ type: "page_call", requestId: "rv", verb: "readVersion" });
  assert.equal(frame.ok, true);
  const r = frame.result as Record<string, unknown>;
  assert.equal(r.clientId, "old");
  assert.equal(r.deployedId, "new");
  assert.equal(r.fresh, false);
  assert.equal(r.stale, true);
});

test("reload dispatches my-ax:reload after the result", async () => {
  const events: string[] = [];
  installGlobals({ events });
  const { frame, after } = await handlePageCall({ type: "page_call", requestId: "rl", verb: "reload" });
  assert.equal(frame.ok, true);
  assert.deepEqual(events, []);
  after?.();
  assert.equal(events.at(-1), "my-ax:reload");
});

test("readHealth unwraps the REST { result } envelope", async () => {
  installGlobals({ fetchJson: () => ({ ok: true, result: { region: "TEST-COLO", container: { vcpus: 4 } } }) });
  const { frame } = await handlePageCall({ type: "page_call", requestId: "r2", verb: "readHealth" });
  assert.equal(frame.ok, true);
  assert.deepEqual(frame.result, { region: "TEST-COLO", container: { vcpus: 4 } });
});

test("readTranscriptTail reads rendered rows and clamps n", async () => {
  installGlobals({ msgNodes: [ { user: true, text: "hi" }, { user: false, text: "hello there", ts: "2026" } ] });
  const { frame } = await handlePageCall({ type: "page_call", requestId: "r3", verb: "readTranscriptTail", args: { n: 999 } });
  assert.equal(frame.ok, true);
  assert.deepEqual(frame.result, [ { role: "user", text: "hi", ts: null }, { role: "assistant", text: "hello there", ts: "2026" } ]);
});

test("readViewport returns live top-document metrics including a numeric gapBelow", async () => {
  installGlobals({ viewport: { innerWidth: 390, innerHeight: 844, visualHeight: 844, dvh: 810, appViewportBottom: 844, safeAreaBottom: 34 } });
  const { frame } = await handlePageCall({ type: "page_call", requestId: "rvp1", verb: "readViewport" });
  assert.equal(frame.ok, true);
  const r = frame.result as Record<string, unknown>;
  assert.equal(r.innerWidth, 390);
  assert.equal(r.innerHeight, 844);
  assert.equal(r.visualHeight, 844);
  assert.equal(r.dvh, 810);
  assert.equal(r.safeAreaBottom, 34);
  assert.equal(r.devicePixelRatio, 3);
  assert.deepEqual(r.appViewportRect, { top: 0, left: 0, width: 390, height: 844, bottom: 844 });
  assert.equal(r.gapBelow, 0);
});

test("readViewport reports a positive gapBelow when the frame stops short (the bug it diagnoses)", async () => {
  installGlobals({ viewport: { innerWidth: 390, innerHeight: 844, visualHeight: 844, dvh: 810, appViewportBottom: 810 } });
  const { frame } = await handlePageCall({ type: "page_call", requestId: "rvp2", verb: "readViewport" });
  assert.equal(frame.ok, true);
  assert.equal((frame.result as Record<string, unknown>).gapBelow, 34);
});

test("readViewport returns null appViewportRect/gapBelow when the frame is absent", async () => {
  installGlobals({ viewport: { innerWidth: 390, innerHeight: 844, visualHeight: 844, dvh: 810, appViewportBottom: null } });
  const { frame } = await handlePageCall({ type: "page_call", requestId: "rvp3", verb: "readViewport" });
  assert.equal(frame.ok, true);
  assert.equal((frame.result as Record<string, unknown>).appViewportRect, null);
  assert.equal((frame.result as Record<string, unknown>).gapBelow, null);
});

test("setViewportDebug toggles the overlay, persists the flag, and returns live metrics", async () => {
  const events = installGlobals({ viewport: { innerWidth: 390, innerHeight: 844, visualHeight: 844, dvh: 810, appViewportBottom: 810, safeAreaBottom: 34 } });
  const on = await handlePageCall({ type: "page_call", requestId: "vd1", verb: "setViewportDebug", args: { on: true } });
  assert.equal(on.frame.ok, true);
  assert.equal((on.frame.result as Record<string, unknown>).on, true);
  assert.equal((on.frame.result as Record<string, unknown>).gapBelow, 34);
  assert.equal((globalThis as any).localStorage.getItem("my-ax-vpdebug"), "1");
  assert.ok(events.includes("my-ax:vpdebug"));
  const off = await handlePageCall({ type: "page_call", requestId: "vd2", verb: "setViewportDebug", args: { on: false } });
  assert.equal((off.frame.result as Record<string, unknown>).on, false);
  assert.equal((globalThis as any).localStorage.getItem("my-ax-vpdebug"), null);
});

test("switchSession returns result immediately and defers the disruptive switch to after()", async () => {
  const events = installGlobals({});
  const { frame, after } = await handlePageCall({ type: "page_call", requestId: "r4", verb: "switchSession", args: { id: "target" } });
  // The reply is ready BEFORE the switch event fires — the whole point.
  assert.equal(frame.ok, true);
  assert.deepEqual(frame.result, { ok: true, id: "target" });
  assert.deepEqual(events, [], "no switch event should have been dispatched yet");
  assert.equal(typeof after, "function");
  after!();
  assert.deepEqual(events, ["my-ax:switch-session"], "after() dispatches the switch");
});

test("switchSession without id is a typed error, not a throw", async () => {
  installGlobals({});
  const { frame } = await handlePageCall({ type: "page_call", requestId: "r5", verb: "switchSession", args: {} });
  assert.equal(frame.ok, false);
  assert.match(String(frame.error), /requires \{id\} or \{sessionId\}/);
});

test("switchSession accepts sessionId, the key listSessions callers reach for", async () => {
  const events = installGlobals({});
  const { frame, after } = await handlePageCall({ type: "page_call", requestId: "r5b", verb: "switchSession", args: { sessionId: "from-desk" } });
  assert.equal(frame.ok, true, `switchSession({sessionId}) must not error: ${String(frame.error)}`);
  assert.deepEqual(frame.result, { ok: true, id: "from-desk" });
  after!();
  assert.deepEqual(events, ["my-ax:switch-session"]);
});

test("sendToSession accepts id as well as sessionId", async () => {
  installGlobals({ fetchJson: () => ({ ok: true, result: { injected: true } }) });
  const viaId = await handlePageCall({ type: "page_call", requestId: "r5c", verb: "sendToSession", args: { id: "target", content: "hello" } });
  assert.equal(viaId.frame.ok, true, `sendToSession({id}) must not error: ${String(viaId.frame.error)}`);
  const viaSessionId = await handlePageCall({ type: "page_call", requestId: "r5d", verb: "sendToSession", args: { sessionId: "target", content: "hello" } });
  assert.equal(viaSessionId.frame.ok, true, `sendToSession({sessionId}) must not error: ${String(viaSessionId.frame.error)}`);
});

test("a session id survives the round trip from listSessions into switchSession", async () => {
  installGlobals({ fetchJson: () => ({ ok: true, result: { sessions: [{ id: "s-round-trip", title: "Desk", status: "active" }] } }) });
  const listed = await handlePageCall({ type: "page_call", requestId: "r5e", verb: "listSessions", args: {} });
  const first = (listed.frame.result as Array<{ id: string }>)[0];
  for (const shape of [{ id: first.id }, { sessionId: first.id }]) {
    const switched = await handlePageCall({ type: "page_call", requestId: "r5f", verb: "switchSession", args: shape });
    assert.equal(switched.frame.ok, true, `switchSession(${JSON.stringify(shape)}) must accept what listSessions returned`);
  }
});

test("openSettings / openAttention / openSessions / openDesk dispatch their window events synchronously", async () => {
  const events = installGlobals({});
  await handlePageCall({ type: "page_call", requestId: "r6", verb: "openSettings", args: { section: "connections" } });
  await handlePageCall({ type: "page_call", requestId: "r7", verb: "openAttention" });
  await handlePageCall({ type: "page_call", requestId: "r8", verb: "openSessions" });
  await handlePageCall({ type: "page_call", requestId: "r9", verb: "openDesk" });
  assert.deepEqual(events, ["my-ax:settings-open", "my-ax:attention-open", "my-ax:sessions-open", "my-ax:desk-open"]);
});

test("applyDeskBoard dispatches my-ax:desk-board", async () => {
  const events = installGlobals({});
  const { frame } = await handlePageCall({
    type: "page_call",
    requestId: "rdb",
    verb: "applyDeskBoard",
    args: { board: { cards: [], updatedAt: "t-live" } },
  });
  assert.equal(frame.ok, true);
  assert.deepEqual(events, ["my-ax:desk-board"]);
});

test("notify dispatches my-ax:toast with text+kind and requires text", async () => {
  const events = installGlobals({});
  const { frame } = await handlePageCall({ type: "page_call", requestId: "rn1", verb: "notify", args: { text: "hello owner", kind: "system" } });
  assert.equal(frame.ok, true);
  assert.deepEqual(events, ["my-ax:toast"]);
  const err = await handlePageCall({ type: "page_call", requestId: "rn2", verb: "notify", args: {} });
  assert.equal(err.frame.ok, false);
  assert.match(String(err.frame.error), /requires \{text\}/);
});

test("navigate replies first then dispatches my-ax:navigate in after() (disruptive)", async () => {
  const events = installGlobals({});
  const { frame, after } = await handlePageCall({ type: "page_call", requestId: "rv1", verb: "navigate", args: { target: "/?action=attention" } });
  assert.equal(frame.ok, true);
  assert.deepEqual((frame.result as any), { ok: true, target: "/?action=attention" });
  assert.deepEqual(events, [], "no navigate event before the result is flushed");
  assert.equal(typeof after, "function");
  after!();
  assert.deepEqual(events, ["my-ax:navigate"]);
  const err = await handlePageCall({ type: "page_call", requestId: "rv2", verb: "navigate", args: {} });
  assert.equal(err.frame.ok, false);
  assert.match(String(err.frame.error), /requires \{target\}/);
});

test("unknown verb resolves to a typed error frame keyed by requestId", async () => {
  installGlobals({});
  const { frame, after } = await handlePageCall({ type: "page_call", requestId: "rX", verb: "definitely-not-a-verb" });
  assert.equal(frame.ok, false);
  assert.equal(frame.requestId, "rX");
  assert.match(String(frame.error), /unknown page verb/);
  assert.equal(after, undefined);
});

test("every catalog verb is wired to a runnable implementation", () => {
  for (const v of PAGE_VERBS) assert.equal(typeof v.run, "function", `${v.name} has a run()`);
});

test("listSessions returns a real title from the shape /api/sessions actually sends", async () => {
  installGlobals({ fetchJson: () => ({ ok: true, command: "GET /api/sessions", result: { sessions: [
    { id: "s1", name: "Desk work", status: "active", updated_at: "t1", created_at: "t0", pinned: 0, pin_rank: null },
  ] } }) });
  const { frame } = await handlePageCall({ type: "page_call", requestId: "rn", verb: "listSessions", args: {} });
  assert.equal(frame.ok, true);
  const rows = frame.result as Array<{ id: string; title: string | null }>;
  assert.equal(rows[0].title, "Desk work", "a desk app renders this; null becomes an em-dash");
});

test("listNotifications caps at 20, issues only one GET, and never mutates", async () => {
  installGlobals({ fetchJson: () => ({ ok: true, result: { unread: 25, items: Array.from({ length: 25 }, (_, i) => ({ id: `n${i}` })) } }) });
  const shimFetch = (globalThis as any).fetch;
  const calls: Array<{ url: string; method: string }> = [];
  (globalThis as any).fetch = async (url: string, init?: { method?: string }) => {
    calls.push({ url, method: init?.method ?? "GET" });
    return shimFetch(url, init);
  };
  const { frame } = await handlePageCall({ type: "page_call", requestId: "cap", verb: "listNotifications", args: { limit: 500, sessionId: "11111111-1111-4111-8111-111111111111" } });
  assert.equal(frame.ok, true);
  const result = frame.result as { unread: number; items: unknown[] };
  assert.equal(result.items.length, 20);
  assert.equal(result.unread, 25);
  assert.deepEqual(calls, [{ url: "/api/attention?sessionId=11111111-1111-4111-8111-111111111111", method: "GET" }]);
});

test("listNotifications fails instead of returning data when the attention read is rejected", async () => {
  installGlobals({ fetchResponse: { status: 401 } });
  const { frame } = await handlePageCall({ type: "page_call", requestId: "denied", verb: "listNotifications" });
  assert.equal(frame.ok, false);
});

test("Astra persistent mode can be toggled without changing the chat's saved effort", async () => {
  installGlobals({});
  const sessionId = "00000000-0000-4000-8000-000000000001";
  const base = { model: "gpt-6.3-astra", reasoning: "high" };
  let settings = { ...base, persistentReasoning: false };
  globalThis.fetch = async (url, init) => {
    assert.equal(url, `/api/sessions/${sessionId}/agent-settings`);
    if (init?.method === "PUT") settings = JSON.parse(String(init.body));
    return Response.json({ ok: true, result: { settings } });
  };
  for (const persistentReasoning of [true, false]) {
    const { frame } = await handlePageCall({ type: "page_call", requestId: "toggle", verb: "updateAgentSettings", args: { sessionId, persistentReasoning } });
    assert.equal(frame.ok, true);
    assert.deepEqual(settings, { ...base, persistentReasoning });
  }
});

test("getAgentSettings populates availableLayers from ALL_MODEL_LAYER_OPTIONS", async () => {
  installGlobals({});
  const sessionId = "00000000-0000-4000-8000-000000000002";
  globalThis.fetch = async () => Response.json({ ok: true, result: { settings: { model: "claude-opus-5-5", layers: ["clef-2-router"] } } });
  const { frame } = await handlePageCall({ type: "page_call", requestId: "layers", verb: "getAgentSettings", args: { sessionId } });
  assert.equal(frame.ok, true);
  const result = frame.result as { availableLayers: string[] };
  assert.deepEqual(result.availableLayers, ALL_MODEL_LAYER_OPTIONS.map((option) => option.id));
  assert.ok(result.availableLayers.includes("llama-3.1-8b"));
  assert.ok(!result.availableLayers.includes("llama-3.1-8b-fast"));
});
