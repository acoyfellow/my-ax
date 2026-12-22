import { readTabSession, writeTabSession } from "./tab-session";
export { readTabSession, writeTabSession } from "./tab-session";
import { clarifyOwnerError } from "./owner-error";
import { buildClientErrorReport } from "./client-error-report";
import {
  defaultModelLayersConfig,
  MODEL_LAYERS_STORAGE_KEY,
  sanitizeModelLayersConfig,
  type ModelLayersConfig,
} from "../model-layers";

// Shared Svelte 5 store for my-ax.
//
// .svelte.ts modules can use $state/$derived runes at module scope. Every
// component that imports from here sees the same underlying state, with
// Svelte's signal-style reactivity propagating across panel boundaries.
//
// Why module-level state and not contexts:
//   - panels mount independently (each in its own svelte-hono embed); they
//     don't share a single component tree to thread context through.
//   - browser-singleton state (active model, WS conn) maps cleanly to module
//     singletons. The store is loaded once into the shared runtime bundle
//     when the FIRST panel imports from it.

// ─── Identity & session ────────────────────────────────────────────────────
export const SESSION_KEY = "my-ax-session-id";
export const RESUME_SESSION_ONCE_KEY = "my-ax-resume-session-once";
export const FIRST_SEND_SESSION_ONCE_KEY = "my-ax-first-send-session-once";

function initialSessionId(): string | null {
  return readTabSession();
}
function storedSessionTitle(id: string | null): string | null {
  if (!id || typeof localStorage === "undefined") return null;
  return localStorage.getItem(`my-ax-session-title:${id}`);
}
const initialActiveSessionId = initialSessionId();
export const SESSION_ENGINE_KEY_PREFIX = "my-ax-session-engine:";
const SESSION_ENGINES_MAP_KEY = "my-ax-session-engines";
export type SessionEngine = "think" | "pi";
let sessionEngineCache: Record<string, SessionEngine> | null = null;
let sessionEngineFlushTimer: ReturnType<typeof setTimeout> | null = null;

function loadSessionEngineCache(): Record<string, SessionEngine> {
  if (sessionEngineCache) return sessionEngineCache;
  sessionEngineCache = {};
  if (typeof localStorage === "undefined") return sessionEngineCache;
  try {
    const raw = localStorage.getItem(SESSION_ENGINES_MAP_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed && typeof parsed === "object") {
        for (const [k, v] of Object.entries(parsed)) {
          if (v === "pi" || v === "think") sessionEngineCache[k] = v;
        }
      }
    }
  } catch {}
  return sessionEngineCache;
}

function scheduleSessionEngineFlush() {
  if (sessionEngineFlushTimer !== null || typeof localStorage === "undefined") return;
  sessionEngineFlushTimer = setTimeout(() => {
    sessionEngineFlushTimer = null;
    if (!sessionEngineCache) return;
    try {
      const entries = Object.entries(sessionEngineCache).slice(-120);
      const serialized = JSON.stringify(Object.fromEntries(entries));
      if (localStorage.getItem(SESSION_ENGINES_MAP_KEY) !== serialized) localStorage.setItem(SESSION_ENGINES_MAP_KEY, serialized);
    } catch {}
  }, 250);
}

export function storedSessionEngine(id: string | null): SessionEngine {
  if (!id || typeof localStorage === "undefined") return "think";
  const cached = loadSessionEngineCache()[id];
  if (cached) return cached;
  return localStorage.getItem(SESSION_ENGINE_KEY_PREFIX + id) === "pi" ? "pi" : "think";
}
export function knowsSessionEngine(id: string): boolean {
  if (typeof localStorage === "undefined") return false;
  if (id in loadSessionEngineCache()) return true;
  return localStorage.getItem(SESSION_ENGINE_KEY_PREFIX + id) !== null;
}
export function rememberSessionEngine(id: string, engine: SessionEngine) {
  const cache = loadSessionEngineCache();
  if (cache[id] !== engine) {
    cache[id] = engine;
    scheduleSessionEngineFlush();
  }
  if (sessionState.id === id) sessionState.engine = engine;
}
export async function createPiChat(): Promise<string> {
  const response = await fetch("/api/pi/chats", {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "New chat" }),
  });
  const body = (await response.json().catch(() => null)) as { result?: { chatId?: unknown } } | null;
  const chatId = body?.result?.chatId;
  if (!response.ok || typeof chatId !== "string") throw new Error(`Could not create chat (HTTP ${response.status})`);
  rememberSessionEngine(chatId, "pi");
  writeTabSession(chatId);
  setActiveSession(chatId, "New chat");
  return chatId;
}
export const sessionState = $state({
  engine: storedSessionEngine(initialActiveSessionId),
  id: initialActiveSessionId,
  title: storedSessionTitle(initialActiveSessionId) || (initialActiveSessionId ? `Session ${initialActiveSessionId.slice(0, 8)}` : "New conversation"),
  parentId: null as string | null,
  parentTitle: null as string | null,
});
// Monotonic epoch bumped on every title-affecting change (id change or a
// local title write). Async title refreshes capture the epoch before their
// fetch and drop their result if a newer local title landed meanwhile, so a
// slow server list cannot clobber a fresh rename/fork title.
let sessionTitleEpoch = 0;
export function captureTitleEpoch(): number { return sessionTitleEpoch; }
export function isTitleEpochCurrent(epoch: number): boolean { return epoch === sessionTitleEpoch; }
export function setActiveSession(id: string | null, title?: string | null) {
  const nextTitle = title?.trim();
  sessionTitleEpoch += 1;
  sessionState.id = id;
  sessionState.engine = storedSessionEngine(id);
  sessionState.title = nextTitle || storedSessionTitle(id) || (id ? `Session ${id.slice(0, 8)}` : "New conversation");
  sessionState.parentId = null;
  sessionState.parentTitle = null;
  if (id && nextTitle) try { const k = `my-ax-session-title:${id}`; if (localStorage.getItem(k) !== nextTitle) localStorage.setItem(k, nextTitle); } catch {}
}

export function setActiveSessionParent(parentId: string | null, parentTitle: string | null) {
  sessionState.parentId = parentId;
  sessionState.parentTitle = parentTitle;
}

// ─── Model + reasoning state ───────────────────────────────────────────────
export type Reasoning = "low" | "medium" | "high";

interface ModelEntry {
  id: string;
  label: string;
  reasoning: boolean;
}

// Initial values come from localStorage (set by the user previously) or the
// SSR-rendered initial select option. Each component's onMount syncs to
// these as needed.
//
// Fresh-browser first-turn default = the AI-gateway model (gpt-5.6-terra). The
// client always sends its current model in the request body, so this string is
// what a brand-new browser actually runs on its first turn. It matches the
// server's gateway default (models.ts DEFAULT_GATEWAY_MODEL_ID). On a
// gateway-less install the server heals it to the Workers-AI fallback
// (resolveAvailableModelId), so this stays functional there too. We moved off
// the raw Workers-AI default because that binding path had no transient 3021
// rate-limit retry and was failing ~half its turns.
const DEFAULT_MODEL = "claude-opus-5-6";
const PREVIOUS_DEFAULT_MODEL = "claude-opus-5-5";
const DEFAULT_MODEL_MIGRATION_KEY = "model-default-opus-5-6";
export function storedModelAfterDefaultChange(stored: string | null, migrated: boolean): string {
  if (!stored) return DEFAULT_MODEL;
  if (!migrated && stored === PREVIOUS_DEFAULT_MODEL) return DEFAULT_MODEL;
  return stored;
}
function initialModel(): string {
  if (typeof localStorage === "undefined") return DEFAULT_MODEL;
  const model = storedModelAfterDefaultChange(localStorage.getItem("model"), localStorage.getItem(DEFAULT_MODEL_MIGRATION_KEY) === "1");
  try {
    localStorage.setItem(DEFAULT_MODEL_MIGRATION_KEY, "1");
    localStorage.setItem("model", model);
  } catch {}
  return model;
}
function initialReasoning(): Reasoning {
  if (typeof localStorage === "undefined") return "medium";
  const v = localStorage.getItem("reasoning");
  if (v === "low" || v === "medium" || v === "high") return v;
  return "medium";
}

// Module-level $state. Imported by every panel that touches model/reasoning.
export const modelState = $state({
  current: initialModel(),
  reasoning: initialReasoning(),
  // Augmented when the model-catalog search returns hits. Maps id -> entry.
  // Used to (re)label dropdowns when a previously-unknown model is picked.
  catalog: new Map<string, ModelEntry>(),
});

export function setModel(id: string, label?: string, supportsReasoning?: boolean) {
  modelState.current = id;
  if (label || supportsReasoning !== undefined) {
    const entry: ModelEntry = {
      id,
      label: label ?? id,
      reasoning: supportsReasoning ?? false,
    };
    modelState.catalog.set(id, entry);
  }
  try {
    if (localStorage.getItem("model") !== id) localStorage.setItem("model", id);
  } catch {}
}
export function setReasoning(v: Reasoning) {
  modelState.reasoning = v;
  try {
    if (localStorage.getItem("reasoning") !== v) localStorage.setItem("reasoning", v);
  } catch {}
}

function initialModelLayers(): ModelLayersConfig {
  if (typeof localStorage === "undefined") return defaultModelLayersConfig();
  try {
    const raw = localStorage.getItem(MODEL_LAYERS_STORAGE_KEY);
    return raw ? sanitizeModelLayersConfig(JSON.parse(raw)) : defaultModelLayersConfig();
  } catch {
    return defaultModelLayersConfig();
  }
}

export const modelLayersState = $state<ModelLayersConfig>(initialModelLayers());

function persistModelLayers() {
  try {
    const serialized = JSON.stringify({
      count: modelLayersState.count,
      layers: [...modelLayersState.layers],
      showMetrics: modelLayersState.showMetrics,
    });
    if (localStorage.getItem(MODEL_LAYERS_STORAGE_KEY) !== serialized) {
      localStorage.setItem(MODEL_LAYERS_STORAGE_KEY, serialized);
    }
  } catch {}
}

export function setModelLayerCount(count: number) {
  const next = sanitizeModelLayersConfig({ ...modelLayersState, count });
  modelLayersState.count = next.count;
  modelLayersState.layers = next.layers;
  persistModelLayers();
}

export function setModelLayerModel(index: number, modelId: string) {
  const copy = [...modelLayersState.layers];
  copy[index] = modelId;
  const next = sanitizeModelLayersConfig({ ...modelLayersState, layers: copy });
  modelLayersState.layers = next.layers;
  persistModelLayers();
}

export function setShowLayerMetrics(show: boolean) {
  modelLayersState.showMetrics = show;
  persistModelLayers();
}

// ─── Connection + agent status ─────────────────────────────────────────────
export type ConnState = "offline" | "reconnecting" | "live";
export type AgentStatus = "idle" | "thinking" | "running" | "done";

export const wsState = $state({
  conn: "reconnecting" as ConnState,
  status: "idle" as AgentStatus,
});

export function setConn(state: ConnState) {
  wsState.conn = state;
}
export function setStatus(s: AgentStatus) {
  wsState.status = s;
}

// ─── WebSocket bridge ──────────────────────────────────────────────────────
// Chat.svelte owns the WebSocket lifetime. Other components that need to
// send something (eg. cancel a turn) call wsSend; if the socket isn't OPEN
// the message is queued and flushed on the next "open" event.
let socket: WebSocket | null = null;
let socketTarget = new EventTarget();
const sendQueue: string[] = [];

export function attachSocket(s: WebSocket) {
  socket = s;
}
export function detachSocket() {
  socket = null;
}
export function wsSend(payload: unknown) {
  const msg = typeof payload === "string" ? payload : JSON.stringify(payload);
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(msg);
  } else {
    sendQueue.push(msg);
  }
}
export function flushQueue() {
  while (sendQueue.length && socket && socket.readyState === WebSocket.OPEN) {
    socket.send(sendQueue.shift()!);
  }
}
export function onSocketMessage(handler: (data: string) => void) {
  const fn = (e: Event) => handler((e as MessageEvent).data);
  socketTarget.addEventListener("message", fn);
  return () => socketTarget.removeEventListener("message", fn);
}
export function emitSocketMessage(data: string) {
  socketTarget.dispatchEvent(new MessageEvent("message", { data }));
}

// ─── Toast / error / system message bus ───────────────────────────────────
// Chat.svelte renders these; other components publish into them.
export interface ChatToast {
  id: string;
  kind: "system" | "error";
  text: string;
}
export const toastBus = $state({
  pending: [] as ChatToast[],
});
let toastCounter = 0;
export function pushSystem(text: string) {
  toastBus.pending = [
    ...toastBus.pending,
    { id: `toast-${++toastCounter}`, kind: "system", text },
  ];
}
export function pushError(text: string, options?: { alreadyReported?: boolean; stack?: string }) {
  const next = clarifyOwnerError(text);
  if (toastBus.pending.some((toast) => toast.kind === "error" && toast.text === next)) return;
  toastBus.pending = [
    ...toastBus.pending,
    { id: `toast-${++toastCounter}`, kind: "error", text: next },
  ];
  if (options?.alreadyReported) return;
  void reportClientError(text, options?.stack);
}

function reportClientError(message: string, stack?: string) {
  if (typeof fetch !== "function") return;
  const sessionId = readTabSession() || "";
  return fetch("/api/errors", {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(buildClientErrorReport(message, stack, sessionId)),
  }).catch(() => undefined);
}
export function clearToast(id: string) {
  toastBus.pending = toastBus.pending.filter((t) => t.id !== id);
}

// ─── Theme (system/light/dark) ────────────────────────────────────────────
export type ThemePref = "system" | "light" | "dark";

export const themeState = $state({
  pref: "system" as ThemePref,
});

export function applyTheme(pref: ThemePref) {
  themeState.pref = pref;
  if (typeof document === "undefined") return;
  const html = document.documentElement;
  const concrete =
    pref === "system"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : pref;
  html.classList.toggle("dark", concrete === "dark");
  html.classList.toggle("light", concrete === "light");
  html.dataset.themePref = pref;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) (meta as HTMLMetaElement).content = concrete === "light" ? "#f3f1ed" : "#151413";
}

// ─── Connector reauth signaling ───────────────────────────────────────────
// chat stream emits {type:"my_ax_connector_reauth", server} when an upstream
// MCP server needs reauthorization. Connectors panel & in-chat banner both
// listen on this signal.
export const reauthState = $state({
  needs: new Set<string>(),
  active: null as { server: string } | null,
});
export function markReauth(server: string) {
  reauthState.needs.add(server);
  reauthState.active = { server };
}
export function clearReauth() {
  reauthState.active = null;
  reauthState.needs = new Set();
}
