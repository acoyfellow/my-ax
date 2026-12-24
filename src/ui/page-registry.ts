import { COSMIC_PROGRAM_PRESETS, COSMIC_PROGRAM_PRESET_NAMES, validateCosmicProgram } from "./cosmic-program-runner";
import { readAuraSettings, saveAuraSettingsToServer, writeAuraSettings, type AuraMode } from "./aura-settings";
import { ACCENT_PRESETS, accentShades, looksLikeAwait } from "../accent";
import { currentAccent, saveAccent } from "./accent-client";
import { LOCK_AURA_MOODS, type LockAuraMood } from "./vendor/lock-aura.js";
// page-registry.ts — the client half of the `page.*` codemode connector.
//
// The server-side agent (my.ax Durable Object) drives the LIVE browser UI over
// the EXISTING chat WebSocket. The DO sends a `page_call` frame
// ({ requestId, verb, args }); this module executes the verb against the live
// page and replies with a `page_result` frame ({ requestId, ok, result|error }).
//
// SECURITY: this is a CURATED, capability-scoped verb registry. Each verb maps
// 1:1 onto an action the page already exposes today (a window event or a REST
// read the page already performs) — so this adds ZERO new capability surface.
// There is deliberately NO generic "run arbitrary DOM" verb here; arbitrary UI
// generation stays in the sandboxed artifact iframe. Every write verb is exactly
// the set already reachable via the window-event bus.
//
// Reuse-by-copy from echo: the requestId correlation + bounded-result shape.
// Unlike echo we do NOT need a Worker Loader sandbox on the client for these
// curated verbs — they are a fixed allowlist, not agent-authored code.

import { ALL_MODEL_LAYER_OPTIONS } from "../model-layers";

export type PageVerbResult = { ok: true; result: unknown } | { ok: false; error: string };

export interface PageCallFrame {
  type: "page_call";
  requestId: string;
  verb: string;
  args?: Record<string, unknown>;
}

export interface PageResultFrame {
  type: "page_result";
  requestId: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

// One verb: a bounded async fn. `resolution` documents (for the catalog/agent)
// whether the DO should resolve on ack (write verbs that fire a UI event and
// wait for its -ack) or on client receipt (pure reads / fire-and-forget).
// A verb returns its result plus, optionally, an `after` side-effect that the
// caller runs AFTER the page_result frame has been flushed. This matters for
// disruptive verbs (e.g. switchSession) whose side-effect tears down the very
// socket the result must travel on: reply first, then act.
export interface PageVerbOutcome {
  result: unknown;
  after?: () => void;
}

export interface PageVerb {
  name: string;
  description: string;
  resolution: "ack" | "receipt";
  run: (args: Record<string, unknown>) => Promise<PageVerbOutcome>;
}

// Artifact-tool bridge (page connector v2). Chat.svelte owns the real
// ArtifactToolRegistry (it lives where the iframes are); it injects these two
// hooks so the curated page verbs can discover + invoke artifact-proposed tools
// WITHOUT those tools polluting the base allowlist or work_search (G4).
export interface ArtifactBridge {
  listTools: () => Array<{ artifactId: string; name: string; description: string }>;
  invokeTool: (artifactId: string, name: string, args: Record<string, unknown>) => Promise<unknown>;
  pushState?: (artifactId: string, state: unknown) => boolean;
}
let artifactBridge: ArtifactBridge | null = null;
export function setArtifactBridge(bridge: ArtifactBridge | null): void { artifactBridge = bridge; }

export function sessionArgument(args: Record<string, unknown>): string {
  const candidate = args.id ?? args.sessionId;
  return typeof candidate === "string" || typeof candidate === "number" ? String(candidate).trim() : "";
}

const LAYER_COUNT_DEFAULTS: Record<number, readonly string[]> = {
  0: [],
  1: ["clef-2-router"],
  2: ["clef-2-router", "llama-3.1-8b"],
  3: ["clef-2-router", "llama-3.1-8b", "llama-3.3-70b"],
};

const AVAILABLE_LAYER_IDS: readonly string[] = ALL_MODEL_LAYER_OPTIONS.map((option) => option.id);

const VOICE_TTS_STORAGE = "my-ax-voice-tts";

type DiagnosticErrorEntry = { at: string; kind: string; message: string };
const recentPageErrors: DiagnosticErrorEntry[] = [];
let diagnosticsListenerInstalled = false;

export function recordPageDiagnosticError(kind: string, message: string): void {
  recentPageErrors.push({ at: new Date().toISOString(), kind, message: message.slice(0, 400) });
  if (recentPageErrors.length > 25) recentPageErrors.splice(0, recentPageErrors.length - 25);
}

export function installPageDiagnosticsListener(): void {
  if (diagnosticsListenerInstalled || typeof window === "undefined") return;
  diagnosticsListenerInstalled = true;
  window.addEventListener("error", (event) => {
    recordPageDiagnosticError("window.error", event.message || String(event.error ?? "Unknown error"));
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason instanceof Error ? event.reason.message : String(event.reason ?? "Unhandled rejection");
    recordPageDiagnosticError("unhandledrejection", reason);
  });
}

/** What the composer canvas is doing right now, so a stopped program can be told apart from a saved one. */
function readComposerDrawing(): { fps: string | null; stopped: string | null } | null {
  if (typeof document === "undefined" || typeof document.querySelector !== "function") return null;
  const canvas = document.querySelector("canvas[data-cosmic-fps], canvas[data-cosmic-stopped]") as HTMLCanvasElement | null;
  return canvas ? { fps: canvas.dataset.cosmicFps ?? null, stopped: canvas.dataset.cosmicStopped ?? null } : null;
}

function activeSessionId(args?: Record<string, unknown>): string {
  const fromArgs = args ? sessionArgument(args) : "";
  if (fromArgs) return fromArgs;
  try {
    const fromUrl = new URLSearchParams(window.location.search).get("session")?.trim();
    if (fromUrl) return fromUrl;
  } catch {}
  try {
    const fromStorage = sessionStorage.getItem("my-ax-tab-session")?.trim() || localStorage.getItem("my-ax-last-session")?.trim();
    if (fromStorage) return fromStorage;
  } catch {}
  return "";
}

function normalizeAgentSettingsSection(raw: unknown): "general" | "context" | "experiments" | "hooks" {
  const value = String(raw ?? "").trim().toLowerCase();
  if (value === "context") return "context";
  if (value === "experiments" || value === "experiment" || value === "layers" || value === "voice" || value === "classifier") return "experiments";
  if (value === "hooks" || value === "api") return "hooks";
  return "general";
}

function readStoredVoiceTts(): { model: string; speaker: string } {
  try {
    const raw = localStorage.getItem(VOICE_TTS_STORAGE);
    if (raw) {
      const parsed = JSON.parse(raw) as { model?: unknown; speaker?: unknown };
      if (typeof parsed.model === "string" && parsed.model) {
        return {
          model: parsed.model,
          speaker: typeof parsed.speaker === "string" && parsed.speaker ? parsed.speaker : "asteria",
        };
      }
    }
  } catch {}
  return { model: "@cf/deepgram/aura-2-en", speaker: "asteria" };
}

function extractLiveToolErrors(livePayload: unknown): Array<{ entryId: number; toolName: string; error: string }> {
  const result = (livePayload as { result?: { entries?: unknown[] }; entries?: unknown[] })?.result ?? (livePayload as { entries?: unknown[] });
  const entries = Array.isArray(result?.entries) ? result.entries : [];
  const errors: Array<{ entryId: number; toolName: string; error: string }> = [];
  for (const rawEntry of entries) {
    const entry = rawEntry as { id?: number; model?: unknown[] };
    const entryId = typeof entry.id === "number" ? entry.id : 0;
    const messages = Array.isArray(entry.model) ? entry.model : [];
    for (const msg of messages) {
      const m = msg as { role?: string; toolName?: string; isError?: boolean; content?: unknown };
      if (m.role !== "toolResult") continue;
      const text = typeof m.content === "string"
        ? m.content
        : Array.isArray(m.content)
          ? m.content.map((part) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : "")).join(" ")
          : "";
      const looksFailed = Boolean(m.isError) || /\[error\]|"ok"\s*:\s*false/i.test(text);
      if (looksFailed) {
        errors.push({
          entryId,
          toolName: typeof m.toolName === "string" ? m.toolName : "tool",
          error: text.trim().slice(0, 260),
        });
      }
    }
  }
  return errors.slice(-15);
}

async function getJSON(url: string): Promise<unknown> {
  const r = await fetch(url, { credentials: "include", headers: { accept: "application/json" } });
  if (!r.ok) throw new Error(`${url} -> ${r.status}`);
  return r.json();
}

// v1 curated verb catalog. Each maps onto an existing page capability.
export const PAGE_VERBS: PageVerb[] = [
  {
    name: "listSessions",
    description: "List the owner's recent conversations: [{id,title,status,updatedAt}].",
    resolution: "receipt",
    run: async (args) => {
      const limit = Math.min(Math.max(Number(args.limit) || 30, 1), 100);
      // The REST envelope wraps payloads in { ok, command, result }.
      const data = (await getJSON(`/api/sessions?limit=${limit}`)) as { result?: { sessions?: unknown[] }; sessions?: unknown[] };
      const rows = data?.result?.sessions ?? data?.sessions ?? [];
      const list = Array.isArray(rows) ? rows : [];
      return { result: list.map((s: any) => ({ id: s.id, title: s.title ?? s.name ?? null, status: s.status ?? null, updatedAt: s.updatedAt ?? s.updated_at ?? null })) };
    },
  },
  {
    name: "listNotifications",
    description: "Read up to 20 owner-scoped notification items and unread summaries. Optional {limit,kind,sessionId}. Read-only.",
    resolution: "receipt",
    run: async (args) => {
      const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 20);
      const params = new URLSearchParams();
      if (typeof args.kind === "string" && args.kind.trim()) params.set("kind", args.kind.trim());
      if (typeof args.sessionId === "string" && args.sessionId.trim()) params.set("sessionId", args.sessionId.trim());
      const suffix = params.toString();
      const data = (await getJSON(`/api/attention${suffix ? `?${suffix}` : ""}`)) as {
        result?: { unread?: unknown; items?: unknown[]; filter?: unknown; summary?: unknown };
      };
      const result = data?.result ?? {};
      const items = Array.isArray(result.items) ? result.items.slice(0, limit) : [];
      return { result: { unread: Number(result.unread ?? 0), items, filter: result.filter ?? null, summary: result.summary ?? null } };
    },
  },
  {
    name: "readHealth",
    description: "Read workspace container health: {diskPct,files,version,region,...}. Prefer readVersion for deploy freshness; this path waits on the sandbox.",
    resolution: "receipt",
    run: async () => {
      const data = (await getJSON(`/api/system`)) as { result?: unknown };
      return { result: data?.result ?? data };
    },
  },
  {
    name: "readVersion",
    description: "Read the live client build vs the Worker deploy: {clientId,clientTimestamp,deployedId,deployedTimestamp,fresh,stale}. Uses /api/version (no sandbox).",
    resolution: "receipt",
    run: async () => {
      const client = (window as any).__MY_AX_DEPLOY__ ?? { id: null, timestamp: null };
      const res = await fetch("/api/version", { cache: "no-store", credentials: "same-origin" });
      const deployedId = res.headers.get("X-My-Ax-Version");
      const deployedTimestamp = res.headers.get("X-My-Ax-Version-Timestamp");
      const clientId = typeof client.id === "string" && client.id ? client.id : null;
      const fresh = Boolean(clientId && deployedId && clientId === deployedId);
      return { result: {
        clientId,
        clientTimestamp: typeof client.timestamp === "string" ? client.timestamp : null,
        deployedId,
        deployedTimestamp,
        fresh,
        stale: Boolean(clientId && deployedId && clientId !== deployedId),
        httpStatus: res.status,
      } };
    },
  },
  {
    name: "readTranscriptTail",
    description: "Read the last N entries of the active conversation: [{role,text,ts}] (read-only).",
    resolution: "receipt",
    run: async (args) => {
      const n = Math.min(Math.max(Number(args.n) || 20, 1), 100);
      const nodes = [...document.querySelectorAll('main[aria-label="Conversation"] .msg')].slice(-n);
      return { result: nodes.map((el) => ({
        role: el.classList.contains("msg-user") ? "user" : "assistant",
        text: (el.querySelector(".msg-body")?.textContent ?? el.textContent ?? "").trim().slice(0, 4000),
        ts: el.getAttribute("data-ts") ?? null,
      })) };
    },
  },
  {
    name: "readViewport",
    description: "Read the live top-document viewport and the .app-viewport frame gap (read-only): {innerWidth,innerHeight,visualWidth,visualHeight,visualOffsetTop,visualScale,dvh,safeAreaTop,safeAreaBottom,appViewportRect,gapBelow,devicePixelRatio,userAgent,platform,uaMobile,maxTouchPoints,standalone}.",
    resolution: "receipt",
    run: async () => {
      const vv = window.visualViewport;
      const innerWidth = window.innerWidth;
      const innerHeight = window.innerHeight;
      const dvh = document.documentElement.clientHeight;
      const readInset = (name: string) => {
        const probe = document.createElement("div");
        probe.style.cssText = `position:fixed;height:env(${name});width:0;visibility:hidden;pointer-events:none`;
        document.body.appendChild(probe);
        const px = Number.parseFloat(getComputedStyle(probe).height) || 0;
        probe.remove();
        return px;
      };
      const el = document.querySelector(".app-viewport");
      const r = el ? el.getBoundingClientRect() : null;
      const appViewportRect = r ? { top: r.top, left: r.left, width: r.width, height: r.height, bottom: r.bottom } : null;
      return { result: {
        innerWidth,
        innerHeight,
        visualWidth: vv?.width ?? innerWidth,
        visualHeight: vv?.height ?? innerHeight,
        visualOffsetTop: vv?.offsetTop ?? 0,
        visualScale: vv?.scale ?? 1,
        dvh,
        safeAreaTop: readInset("safe-area-inset-top"),
        safeAreaBottom: readInset("safe-area-inset-bottom"),
        appViewportRect,
        gapBelow: appViewportRect ? Math.max(0, innerHeight - appViewportRect.bottom) : null,
        devicePixelRatio: window.devicePixelRatio,
        userAgent: navigator.userAgent,
        platform: (navigator as any).userAgentData?.platform ?? navigator.platform ?? "",
        uaMobile: (navigator as any).userAgentData?.mobile ?? null,
        maxTouchPoints: navigator.maxTouchPoints ?? 0,
        standalone: (window.matchMedia?.("(display-mode: standalone)")?.matches ?? false) || Boolean((navigator as any).standalone),
      } };
    },
  },
  {
    name: "setViewportDebug",
    description: "Toggle the on-screen viewport debug overlay in the owner's live UI (works in the installed PWA where a URL query cannot). Input: {on: boolean}. Draws the app-frame edges, the safe-area-inset-bottom band, the screen-bottom line, and live viewport numbers, then returns the current readViewport metrics so the overlay and the numbers agree.",
    resolution: "receipt",
    run: async (args) => {
      const on = args?.on === undefined ? true : Boolean(args.on);
      try {
        if (on) localStorage.setItem("my-ax-vpdebug", "1");
        else localStorage.removeItem("my-ax-vpdebug");
      } catch {}
      window.dispatchEvent(new CustomEvent("my-ax:vpdebug", { detail: { on } }));
      const vv = window.visualViewport;
      const innerHeight = window.innerHeight;
      const readInset = (name: string) => {
        const probe = document.createElement("div");
        probe.style.cssText = `position:fixed;height:env(${name});width:0;visibility:hidden;pointer-events:none`;
        document.body.appendChild(probe);
        const px = Number.parseFloat(getComputedStyle(probe).height) || 0;
        probe.remove();
        return px;
      };
      const el = document.querySelector(".app-viewport");
      const r = el ? el.getBoundingClientRect() : null;
      return { result: {
        on,
        innerHeight,
        visualHeight: vv?.height ?? innerHeight,
        dvh: document.documentElement.clientHeight,
        safeAreaBottom: readInset("safe-area-inset-bottom"),
        appViewportBottom: r ? r.bottom : null,
        gapBelow: r ? Math.max(0, innerHeight - r.bottom) : null,
        standalone: (window.matchMedia?.("(display-mode: standalone)")?.matches ?? false) || Boolean((navigator as any).standalone),
      } };
    },
  },
  {
    name: "switchSession",
    description: "Switch the active conversation. Input: {id} or {sessionId}, as returned by listSessions. Resolves on the client's switch ack.",
    resolution: "ack",
    run: async (args) => {
      const id = sessionArgument(args);
      if (!id) throw new Error("switchSession requires {id} or {sessionId}");
      // Disruptive: the switch tears down this very socket. Reply FIRST
      // (return the result), then perform the switch in `after` once the
      // page_result frame has been flushed to the awaiting DO.
      return {
        result: { ok: true, id },
        after: () => { window.dispatchEvent(new CustomEvent("my-ax:switch-session", { detail: { id } })); },
      };
    },
  },
  {
    name: "openSettings",
    description: "Open the global settings dialog, optionally to {section}.",
    resolution: "receipt",
    run: async (args) => {
      const section = args.section ? String(args.section) : undefined;
      window.dispatchEvent(new CustomEvent("my-ax:settings-open", section ? { detail: { section } } : undefined));
      return { result: { ok: true, section: section ?? null } };
    },
  },
  {
    name: "openAgentSettings",
    description: "Open the per-chat Agent Settings drawer for this conversation to {section?: 'general'|'context'|'experiments'|'hooks', sessionId?}.",
    resolution: "receipt",
    run: async (args) => {
      const sessionId = activeSessionId(args);
      if (!sessionId) throw new Error("No active session found for Agent Settings");
      const section = normalizeAgentSettingsSection(args.section ?? args.tab);
      window.dispatchEvent(new CustomEvent("my-ax:agent-settings-open", { detail: { sessionId, section } }));
      return { result: { ok: true, sessionId, section } };
    },
  },
  {
    name: "getAgentSettings",
    description: "Read the active conversation's Agent Settings (model, reasoning, persistentReasoning (Astra boolean), layers, showMetrics, classifier, context, instructions) plus valid options.",
    resolution: "receipt",
    run: async (args) => {
      const sessionId = activeSessionId(args);
      if (!sessionId) throw new Error("No active session found");
      const data = (await getJSON(`/api/sessions/${encodeURIComponent(sessionId)}/agent-settings`)) as { result?: { settings?: unknown } };
      return {
        result: {
          sessionId,
          settings: data?.result?.settings ?? null,
          availableLayers: AVAILABLE_LAYER_IDS,
          availableClassifierEngines: ["clef-2", "clef-omni", "clef", "warden"],
        },
      };
    },
  },
  {
    name: "updateAgentSettings",
    description: "Update the active conversation's Agent Settings (model, reasoning, persistentReasoning (Astra boolean), layers or layerCount 0..3, showMetrics, classifier, context, instructions) and sync live UI + voice layers.",
    resolution: "receipt",
    run: async (args) => {
      const sessionId = activeSessionId(args);
      if (!sessionId) throw new Error("No active session found");
      const existingResp = (await getJSON(`/api/sessions/${encodeURIComponent(sessionId)}/agent-settings`)) as { result?: { settings?: Record<string, unknown> } };
      const current = existingResp?.result?.settings ?? {};
      const next: Record<string, unknown> = { ...current };
      if ("model" in args) next.model = args.model === "" || args.model === null ? null : String(args.model);
      if ("reasoning" in args) next.reasoning = args.reasoning === "" || args.reasoning === null ? null : String(args.reasoning);
      if ("persistentReasoning" in args) {
        if (typeof args.persistentReasoning !== "boolean") throw new Error("persistentReasoning must be a boolean");
        next.persistentReasoning = args.persistentReasoning;
      }
      if ("instructions" in args) next.instructions = args.instructions === "" || args.instructions === null ? null : String(args.instructions);
      if ("showMetrics" in args) next.showMetrics = Boolean(args.showMetrics);
      if (args.context && typeof args.context === "object") {
        next.context = { ...(current.context && typeof current.context === "object" ? (current.context as Record<string, unknown>) : {}), ...(args.context as Record<string, unknown>) };
      }
      if (args.classifier && typeof args.classifier === "object") {
        next.classifier = { ...(current.classifier && typeof current.classifier === "object" ? (current.classifier as Record<string, unknown>) : {}), ...(args.classifier as Record<string, unknown>) };
      }
      if (Array.isArray(args.layers)) {
        next.layers = args.layers.map((item) => String(item).trim()).filter(Boolean).slice(0, 3);
      } else if (args.layers === null) {
        next.layers = null;
      } else if (typeof args.layerCount === "number" && Number.isFinite(args.layerCount)) {
        const clamped = Math.max(0, Math.min(3, Math.trunc(args.layerCount)));
        next.layers = [...(LAYER_COUNT_DEFAULTS[clamped] ?? [])];
      }
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/agent-settings`, {
        method: "PUT",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(next),
      });
      const body = (await response.json()) as { ok?: boolean; result?: { settings?: Record<string, unknown> }; error?: { message?: string } };
      if (!response.ok || !body?.ok) throw new Error(body?.error?.message ?? `PUT agent-settings -> ${response.status}`);
      const saved = body.result?.settings ?? next;
      window.dispatchEvent(new CustomEvent("my-ax:agent-settings-saved", { detail: { sessionId, settings: saved } }));
      if (Array.isArray(saved.layers)) {
        void fetch("/api/voice/layers", {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sessionId, layers: saved.layers }),
        }).catch(() => undefined);
      }
      return { result: { ok: true, sessionId, settings: saved } };
    },
  },
  {
    name: "getVoiceSettings",
    description: "Read live voice call status, current TTS model/speaker, and available swappable TTS models.",
    resolution: "receipt",
    run: async () => {
      const catalog = (await getJSON("/api/voice/tts").catch(() => null)) as { result?: { models?: unknown[]; defaultModel?: string; defaultSpeaker?: string } } | null;
      const statusEl = typeof document !== "undefined" ? document.querySelector("[data-voice-status]") : null;
      const errEl = typeof document !== "undefined" ? document.querySelector("[data-voice-error-banner]") : null;
      const primaryEl = typeof document !== "undefined" ? document.querySelector("[data-primary-action]") : null;
      return {
        result: {
          current: readStoredVoiceTts(),
          voiceActive: Boolean(statusEl),
          voiceStatus: statusEl?.getAttribute("data-voice-status") ?? "idle",
          voiceError: errEl?.textContent?.trim() ?? null,
          primaryAction: primaryEl?.getAttribute("data-primary-action") ?? null,
          availableModels: catalog?.result?.models ?? [],
        },
      };
    },
  },
  {
    name: "setVoiceSettings",
    description: "Switch the live voice TTS model and/or speaker ({model?, speaker?, sessionId?}) and sync active voice call + UI.",
    resolution: "receipt",
    run: async (args) => {
      const current = readStoredVoiceTts();
      const next = {
        model: typeof args.model === "string" && args.model.trim() ? args.model.trim() : current.model,
        speaker: typeof args.speaker === "string" && args.speaker.trim() ? args.speaker.trim() : current.speaker,
      };
      try {
        localStorage.setItem(VOICE_TTS_STORAGE, JSON.stringify(next));
      } catch {}
      window.dispatchEvent(new CustomEvent("my-ax:voice-tts-changed", { detail: next }));
      const sessionId = activeSessionId(args);
      if (sessionId) {
        const response = await fetch("/api/voice/tts", {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sessionId, model: next.model, speaker: next.speaker }),
        });
        if (!response.ok) throw new Error(`POST /api/voice/tts -> ${response.status}`);
      }
      return { result: { ok: true, sessionId: sessionId || null, tts: next } };
    },
  },
  {
    name: "getAccent",
    description: "Read the owner's accent color and the available presets.",
    resolution: "receipt",
    run: async () => {
      const accent = currentAccent();
      return { result: { accent, shades: accentShades(accent), presets: Object.keys(ACCENT_PRESETS) } };
    },
  },
  {
    name: "setAccent",
    description: "Change the owner's accent color ({color: 'orange'|'blue'|'blood'|'olive'|'ochre'|'#rrggbb'}). Saved per user. The yellow waiting-for-you dot never changes.",
    resolution: "receipt",
    run: async (args) => {
      const previous = currentAccent();
      const accent = await saveAccent(args.color);
      return { result: { ok: true, accent, previous, shades: accentShades(accent), resemblesWaitingColor: looksLikeAwait(accent) } };
    },
  },
  {
    name: "getAura",
    description: "Read the current Cosmic Lock Layer border aura settings and the active conversation's Clef-2 mood reading.",
    resolution: "receipt",
    run: async (args) => {
      const sessionId = activeSessionId(args);
      const settings = readAuraSettings(sessionId);
      const sessionRead = sessionId ? settings.lastReadBySession[sessionId] ?? null : settings.lastRead;
      return {
        result: {
          sessionId: sessionId || null,
          mode: settings.mode,
          pinnedMood: settings.pinnedMood,
          clefEnabled: settings.clefEnabled,
          wrapHitl: settings.wrapHitl,
          intensity: settings.intensity,
          bleed: settings.bleed,
          hasProgram: Boolean(settings.program),
          programLabel: settings.programLabel ?? null,
          hasPageProgram: Boolean(settings.pageProgram),
          pageProgramLabel: settings.pageProgramLabel ?? null,
          sessionRead,
          drawing: readComposerDrawing(),
          availableMoods: [...LOCK_AURA_MOODS],
        },
      };
    },
  },
  {
    name: "setAura",
    description: "Change the Cosmic Lock Layer ({surface?: 'composer'|'page', mode?: 'auto'|'pin'|'weird'|'off', mood?: LockAuraMood, preset?: 'swarm'|'robot'|'disco'|'weird'|'clear', program?: string|null, programLabel?: string|null, pageProgram?: string|null, pageProgramLabel?: string|null, cornerK?: 1|2, worldSlug?: string|null, clefEnabled?, wrapHitl?, intensity?, bleed?}). In 'auto' mode a chat without a program shows the built-in layers: fills and borders picked from the chat's feelings. Composer surface stays locked to the input box; page surface mounts a separate full-viewport overlay exposing state.stage, state.classifiers, state.events, and state.setHitZones. Both programs share one state.shared object, and state.signals.feelings holds 0..1 scores. Programs may be up to 32000 characters. A page program can store plain JSON (up to 8000 characters) in state.kernel.scratch.keep; it is saved per chat on this device.",
    resolution: "receipt",
    run: async (args) => {
      const patch: Record<string, unknown> = {};
      if (args.mode === "auto" || args.mode === "pin" || args.mode === "weird" || args.mode === "off") {
        patch.mode = args.mode as AuraMode;
      }
      if (typeof args.mood === "string" && (LOCK_AURA_MOODS as readonly string[]).includes(args.mood.trim().toLowerCase())) {
        patch.pinnedMood = args.mood.trim().toLowerCase() as LockAuraMood;
        if (!patch.mode) patch.mode = "pin";
      }
      if (typeof args.clefEnabled === "boolean") patch.clefEnabled = args.clefEnabled;
      if (typeof args.wrapHitl === "boolean") patch.wrapHitl = args.wrapHitl;
      if (typeof args.intensity === "number" && Number.isFinite(args.intensity)) patch.intensity = args.intensity;
      if (typeof args.bleed === "number" && Number.isFinite(args.bleed)) patch.bleed = args.bleed;
      if (typeof args.cornerK === "number" && Number.isFinite(args.cornerK)) patch.cornerK = args.cornerK;
      if (args.worldSlug === null || args.worldSlug === "") {
        patch.worldSlug = null;
      } else if (typeof args.worldSlug === "string") {
        const ws = args.worldSlug.trim().toLowerCase();
        if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(ws)) return { result: { ok: false, error: "invalid worldSlug" } };
        patch.worldSlug = ws;
      }
      const isPageSurface = args.surface === "page";
      if (typeof args.preset === "string") {
        const key = args.preset.trim().toLowerCase();
        if (key === "clear" || key === "none") {
          if (isPageSurface) {
            patch.pageProgram = null;
            patch.pageProgramLabel = null;
          } else {
            patch.program = null;
            patch.programLabel = null;
          }
        } else if (COSMIC_PROGRAM_PRESETS[key]) {
          if (isPageSurface) {
            patch.pageProgram = COSMIC_PROGRAM_PRESETS[key];
            patch.pageProgramLabel = key;
          } else {
            patch.program = COSMIC_PROGRAM_PRESETS[key];
            patch.programLabel = key;
          }
          if (!patch.mode) patch.mode = "auto";
        }
      }
      if (args.program === null || args.program === "") {
        if (isPageSurface) {
          patch.pageProgram = null;
          patch.pageProgramLabel = null;
        } else {
          patch.program = null;
          patch.programLabel = null;
        }
      } else if (typeof args.program === "string") {
        const check = validateCosmicProgram(args.program);
        if (!check.ok) return { result: { ok: false, error: check.error } };
        const lbl = typeof args.programLabel === "string" && args.programLabel.trim() ? args.programLabel.trim().slice(0, 48) : "custom";
        if (isPageSurface) {
          patch.pageProgram = args.program;
          patch.pageProgramLabel = lbl;
        } else {
          patch.program = args.program;
          patch.programLabel = lbl;
        }
      }
      if (args.pageProgram === null || args.pageProgram === "") {
        patch.pageProgram = null;
        patch.pageProgramLabel = null;
      } else if (typeof args.pageProgram === "string") {
        const check = validateCosmicProgram(args.pageProgram);
        if (!check.ok) return { result: { ok: false, error: check.error } };
        patch.pageProgram = args.pageProgram;
        patch.pageProgramLabel = typeof args.pageProgramLabel === "string" && args.pageProgramLabel.trim() ? args.pageProgramLabel.trim().slice(0, 48) : "custom-page";
      }
      const sessionId = activeSessionId(args);
      const local = writeAuraSettings(patch, sessionId, { skipRemote: Boolean(sessionId) });
      const saved = sessionId ? await saveAuraSettingsToServer(sessionId, patch) : null;
      const next = saved ? { ...local, ...saved } : local;
      return {
        result: {
          ok: true,
          sessionId: sessionId || null,
          persisted: Boolean(saved),
          mode: next.mode,
          pinnedMood: next.pinnedMood,
          clefEnabled: next.clefEnabled,
          wrapHitl: next.wrapHitl,
          intensity: next.intensity,
          bleed: next.bleed,
          cornerK: next.cornerK ?? 1,
          programLabel: next.programLabel ?? null,
          worldSlug: next.worldSlug ?? null,
          hasProgram: Boolean(next.program),
          pageProgramLabel: next.pageProgramLabel ?? null,
          hasPageProgram: Boolean(next.pageProgram),
        },
      };
    },
  },
  {
    name: "readDiagnostics",
    description: "Read live self-diagnostics: voice status/errors/TTS, agent settings, recent client errors, and recent tool failures in this session.",
    resolution: "receipt",
    run: async (args) => {
      const sessionId = activeSessionId(args);
      const [settingsResp, liveResp] = await Promise.all([
        sessionId ? getJSON(`/api/sessions/${encodeURIComponent(sessionId)}/agent-settings`).catch(() => null) : Promise.resolve(null),
        sessionId ? getJSON(`/api/pi/chats/${encodeURIComponent(sessionId)}/live`).catch(() => null) : Promise.resolve(null),
      ]);
      const statusEl = typeof document !== "undefined" ? document.querySelector("[data-voice-status]") : null;
      const errEl = typeof document !== "undefined" ? document.querySelector("[data-voice-error-banner]") : null;
      const primaryEl = typeof document !== "undefined" ? document.querySelector("[data-primary-action]") : null;
      return {
        result: {
          sessionId: sessionId || null,
          url: typeof window !== "undefined" ? window.location.href : null,
          voice: {
            active: Boolean(statusEl),
            status: statusEl?.getAttribute("data-voice-status") ?? "idle",
            primaryAction: primaryEl?.getAttribute("data-primary-action") ?? null,
            errorBanner: errEl?.textContent?.trim() ?? null,
            tts: readStoredVoiceTts(),
          },
          agentSettings: (settingsResp as { result?: { settings?: unknown } } | null)?.result?.settings ?? null,
          recentClientErrors: [...recentPageErrors],
          recentToolErrors: extractLiveToolErrors(liveResp),
        },
      };
    },
  },
  {
    name: "openAttention",
    description: "Open the notifications/attention panel.",
    resolution: "receipt",
    run: async () => {
      window.dispatchEvent(new Event("my-ax:attention-open"));
      return { result: { ok: true } };
    },
  },
  {
    name: "openSessions",
    description: "Open the conversations sidebar.",
    resolution: "receipt",
    run: async () => {
      window.dispatchEvent(new Event("my-ax:sessions-open"));
      return { result: { ok: true } };
    },
  },
  {
    name: "openTerminal",
    description: "Show a compact on-demand terminal card in this conversation. The pty stays in the background until this is called.",
    resolution: "receipt",
    run: async () => {
      window.dispatchEvent(new Event("my-ax:terminal-open"));
      return { result: { ok: true, shown: true } };
    },
  },
  {
    name: "notify",
    description: "Show a transient in-app notice (toast) to the owner in the live UI. Input: {text, kind?: 'system'|'error'}.",
    resolution: "receipt",
    run: async (args) => {
      const text = String(args.text ?? "").slice(0, 500);
      if (!text) throw new Error("notify requires {text}");
      const kind = args.kind === "error" ? "error" : "system";
      window.dispatchEvent(new CustomEvent("my-ax:toast", { detail: { text, kind } }));
      return { result: { ok: true } };
    },
  },
  {
    name: "reload",
    description: "Hard-reload the owner's live UI (installed iOS PWA included): skipWaiting + cache-bust replace. Resolves after the reload event is dispatched.",
    resolution: "ack",
    run: async () => {
      return {
        result: { ok: true, reloading: true },
        after: () => { window.dispatchEvent(new Event("my-ax:reload")); },
      };
    },
  },
  {
    name: "navigate",
    description: "Navigate the owner's UI to an in-app deep link (e.g. /?session=<id>, /?action=attention, /?action=settings, /?action=desk, /runs/<id>). Input: {target}. Resolves on the client's navigate ack.",
    resolution: "ack",
    run: async (args) => {
      const target = String(args.target ?? "").trim();
      if (!target) throw new Error("navigate requires {target}");
      // Disruptive: a session/full navigation can tear down this socket. Reply
      // FIRST, then dispatch the deep-link in `after` (same pattern as switchSession).
      return {
        result: { ok: true, target },
        after: () => { window.dispatchEvent(new CustomEvent("my-ax:navigate", { detail: { href: target } })); },
      };
    },
  },
  {
    name: "getLocation",
    description: "Read the owner's rough location from this browser, rounded to about 1 km. Off unless the owner turned on Share location in Settings; the browser asks first; every read shows a toast. Input: {}. Returns {ok, position:{latitude, longitude, accuracyMeters}} or {ok:false, reason}.",
    resolution: "receipt",
    run: async () => {
      const { handleLocationRequest } = await import("./location-request");
      const { webFeatures, recordWebReceipt } = await import("./web-platform.svelte");
      const pushSystem = (text: string) => window.dispatchEvent(new CustomEvent("my-ax:toast", { detail: { text, kind: "system" } }));
      const result = await handleLocationRequest({ enabled: () => webFeatures.location, pushSystem, receipt: (text) => recordWebReceipt("location", text) });
      return { result };
    },
  },
  {
    name: "listArtifactTools",
    description: "List tools that live artifact widgets have self-registered: [{artifactId,name,description}]. These are NOT in work_search; discover them here, then call invokeArtifactTool.",
    resolution: "receipt",
    run: async () => {
      return { result: artifactBridge ? artifactBridge.listTools() : [] };
    },
  },
  {
    name: "invokeArtifactTool",
    description: "Invoke a tool a live artifact widget self-registered. Input: {artifactId, name, args?}. Parent-mediated + arg-validated; errors artifact_gone/artifact_unknown_tool/artifact_bad_args/artifact_invoke_timeout.",
    resolution: "receipt",
    run: async (args) => {
      if (!artifactBridge) throw new Error("artifact_bridge_unavailable");
      const artifactId = String(args.artifactId ?? "");
      const name = String(args.name ?? "");
      if (!artifactId || !name) throw new Error("invokeArtifactTool requires {artifactId, name}");
      const toolArgs = (args.args && typeof args.args === "object") ? args.args as Record<string, unknown> : {};
      const result = await artifactBridge.invokeTool(artifactId, name, toolArgs);
      return { result };
    },
  },
  {
    name: "deskRead",
    description: "Read the owner's desk state: the agent-authored app payload plus its artifactId. Input: {}.",
    resolution: "receipt",
    run: async () => {
      const data = (await getJSON("/api/desk/app")) as { result?: unknown };
      return { result: data?.result ?? null };
    },
  },
  {
    name: "deskWrite",
    description: "Write the owner's desk state. Input: {state} as a JSON string, or {artifactId} to point the desk at an agent-authored app. Concurrent writers are merged server-side.",
    resolution: "receipt",
    run: async (args) => {
      const payload: Record<string, unknown> = {};
      if (typeof args.artifactId === "string" && args.artifactId) payload.artifactId = args.artifactId;
      if (typeof args.state === "string" && args.state) {
        try { payload.state = JSON.parse(args.state); } catch { throw new Error("deskWrite state must be a JSON string"); }
      }
      if (!Object.keys(payload).length) throw new Error("deskWrite requires {state} or {artifactId}");
      const response = await fetch("/api/desk/app", {
        method: "PUT",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new Error(`/api/desk -> ${response.status}`);
      const body = (await response.json()) as { result?: unknown };
      return { result: body?.result ?? null };
    },
  },
  {
    name: "sendToSession",
    description: "Send a message to one of the owner's conversations without switching to it. Input: {sessionId} or {id}, plus {content}.",
    resolution: "receipt",
    run: async (args) => {
      const sessionId = sessionArgument(args);
      const content = String(args.content ?? "").slice(0, 4000).trim();
      if (!sessionId || !content) throw new Error("sendToSession requires {sessionId} or {id}, plus {content}");
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/inject`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content }),
      });
      if (!response.ok) throw new Error(`inject -> ${response.status}`);
      const body = (await response.json()) as { result?: unknown };
      return { result: body?.result ?? { sent: true } };
    },
  },
  {
    name: "openDesk",
    description: "Open the owner's durable desk board (/?action=desk).",
    resolution: "receipt",
    run: async () => {
      window.dispatchEvent(new Event("my-ax:desk-open"));
      return { result: { ok: true } };
    },
  },
  {
    name: "applyDeskBoard",
    description: "Replace the live desk panel with one owner board payload.",
    resolution: "receipt",
    run: async (args) => {
      window.dispatchEvent(new CustomEvent("my-ax:desk-board", { detail: args.board ?? args }));
      return { result: { ok: true } };
    },
  },
];

export function pageVerbCatalog() {
  return PAGE_VERBS.map((v) => ({ name: v.name, description: v.description, resolution: v.resolution }));
}

/**
 * Handle one inbound `page_call` frame. Returns the `page_result` frame to send
 * back over the WS, plus an optional `after` side-effect the caller MUST run
 * only after that frame is flushed (for disruptive verbs like switchSession).
 * Never throws — errors become { ok:false }.
 */
export async function handlePageCall(frame: PageCallFrame): Promise<{ frame: PageResultFrame; after?: () => void }> {
  const verb = PAGE_VERBS.find((v) => v.name === frame.verb);
  if (!verb) {
    return { frame: { type: "page_result", requestId: frame.requestId, ok: false, error: `unknown page verb: ${frame.verb}` } };
  }
  try {
    const outcome = await verb.run(frame.args ?? {});
    return { frame: { type: "page_result", requestId: frame.requestId, ok: true, result: outcome.result }, after: outcome.after };
  } catch (e) {
    return { frame: { type: "page_result", requestId: frame.requestId, ok: false, error: String(e instanceof Error ? e.message : e) } };
  }
}
