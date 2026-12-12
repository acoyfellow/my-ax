// surface-bridge.ts — the ONE canonical parent-side bridge for sandboxed
// surface iframes (chat widgets, canvas widget cards, desk apps).
//
// Before this module, Chat.svelte hand-rolled: (a) `my-ax:widget-*` →
// `my-ax:artifact-*` aliasing, (b) per-type shape checks for register /
// invoke-result / submit / resize, and (c) two byte-identical host adapters
// (artifactIdForWindow + postToArtifact) for ArtifactToolRegistry and
// ArtifactOutboundBridge. SurfaceBridge owns all of that.
//
// It also fixes the artifact_invoke ready race. Previously an agent invoke for
// an iframe that had not (re-)registered yet either failed instantly with
// artifact_gone (never registered) or was posted into a freshly reloaded
// window that had no listener yet, so it silently burned the full 6s inner
// timeout and surfaced artifact_invoke_timeout. Now invoke():
//   1. detects a stale registration (the bound window changed — iframe
//      reloaded/remounted) and drops it,
//   2. waits up to READY_TIMEOUT_MS for the iframe to (re-)register,
//   3. only then dispatches through ArtifactToolRegistry.
// Every readiness timer is cleared on every exit path (no Promise.race).
//
// G3 budget: READY_TIMEOUT_MS + INNER_INVOKE_TIMEOUT_MS must stay strictly
// below the outer 10s DO -> client timeout.

import { ArtifactToolRegistry, INNER_INVOKE_TIMEOUT_MS, type ArtifactToolDef } from "./artifact-tools";

export const SURFACE_FRAME_SELECTOR =
  'iframe[data-tool-widget-frame="svelte-artifact"], iframe.svelte-artifact-frame, iframe[data-surface-frame="widget"]';
export const READY_TIMEOUT_MS = 3000;
export const OUTER_INVOKE_TIMEOUT_MS = 10000;
export const MAX_SUBMIT_CHARS = 4000;
export const MIN_FRAME_HEIGHT = 48;
export const MAX_FRAME_HEIGHT = 8000;

// ── message parsing ─────────────────────────────────────────────────────

export type SurfaceMessage =
  | { type: "register"; tools: unknown[] }
  | { type: "invoke-result"; callId: string; ok: boolean; result?: unknown; error?: string }
  | { type: "submit"; value: string; send: boolean }
  | { type: "resize"; height: number }
  | { type: "host-invoke"; frame: Record<string, unknown> };

/**
 * Normalize + validate one inbound postMessage payload. Returns null for
 * anything that is not a well-formed surface frame. `my-ax:widget-*` is
 * accepted as an alias for `my-ax:artifact-*`.
 */
export function parseSurfaceMessage(data: unknown): SurfaceMessage | null {
  if (!data || typeof data !== "object") return null;
  const raw = data as Record<string, unknown>;
  if (typeof raw.type !== "string") return null;
  let type = raw.type;
  if (type.startsWith("my-ax:widget-")) type = "my-ax:artifact-" + type.slice("my-ax:widget-".length);
  switch (type) {
    case "my-ax:artifact-register":
      return Array.isArray(raw.tools) ? { type: "register", tools: raw.tools } : null;
    case "my-ax:artifact-invoke-result": {
      const callId = typeof raw.callId === "string" ? raw.callId : typeof raw.callId === "number" ? String(raw.callId) : "";
      if (!callId) return null;
      return {
        type: "invoke-result",
        callId,
        ok: raw.ok === true,
        result: raw.result,
        error: typeof raw.error === "string" ? raw.error : undefined,
      };
    }
    case "my-ax:artifact-submit": {
      const value = typeof raw.value === "string" ? raw.value.slice(0, MAX_SUBMIT_CHARS).trim() : "";
      if (!value) return null;
      return { type: "submit", value, send: raw.send === true };
    }
    case "my-ax:artifact-resize": {
      const height = Number(raw.height);
      if (!Number.isFinite(height)) return null;
      return { type: "resize", height: Math.min(MAX_FRAME_HEIGHT, Math.max(MIN_FRAME_HEIGHT, Math.ceil(height))) };
    }
    case "my-ax:host-invoke":
      return { type: "host-invoke", frame: raw };
    default:
      return null;
  }
}

// ── host adapter ────────────────────────────────────────────────────────

/** Minimal frame shape so the bridge is testable without a DOM. */
export interface SurfaceFrame {
  contentWindow: unknown;
  getAttribute(name: string): string | null;
}

export interface SurfaceHost {
  /** All live surface frames on this page (re-queried each call). */
  frames: () => readonly SurfaceFrame[];
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
}

/** One shared host adapter: source window <-> server-minted data-artifact-id. */
export function createFrameHost(frames: () => readonly SurfaceFrame[]) {
  const frameForWindow = (source: unknown): SurfaceFrame | null =>
    source == null ? null : frames().find((f) => f.contentWindow === source) ?? null;
  const frameForArtifact = (artifactId: string): SurfaceFrame | null =>
    frames().find((f) => f.getAttribute("data-artifact-id") === artifactId) ?? null;
  return {
    frameForWindow,
    frameForArtifact,
    isSurfaceWindow: (source: unknown) => frameForWindow(source) !== null,
    artifactIdForWindow: (source: unknown) => frameForWindow(source)?.getAttribute("data-artifact-id") || null,
    windowForArtifact: (artifactId: string) => frameForArtifact(artifactId)?.contentWindow ?? null,
    /** Every live window showing this artifact (the same widget can be inline in chat AND on the canvas). */
    windowsForArtifact: (artifactId: string): unknown[] =>
      frames().filter((f) => f.getAttribute("data-artifact-id") === artifactId).map((f): unknown => f.contentWindow).filter((w) => w != null),
    postToArtifact: (artifactId: string, frame: unknown) => postToWindow(frameForArtifact(artifactId)?.contentWindow, frame),
  };
}

export function postToWindow(win: unknown, frame: unknown): boolean {
  const target = win as { postMessage?: (m: unknown, o: string) => void } | null | undefined;
  if (!target || typeof target.postMessage !== "function") return false;
  try { target.postMessage(frame, "*"); return true; } catch { return false; }
}

// ── the bridge ──────────────────────────────────────────────────────────

export type SurfaceAction =
  | { kind: "ignored" }
  | { kind: "registered"; artifactId: string; tools: string[] }
  | { kind: "register-rejected"; error: string }
  | { kind: "resolved"; callId: string }
  | { kind: "submit"; value: string; send: boolean }
  | { kind: "resize"; frame: SurfaceFrame; height: number }
  | { kind: "host-invoke"; frame: Record<string, unknown> };

type ReadyWaiter = { resolve: () => void; reject: (e: Error) => void; timer: unknown };

export class SurfaceBridge {
  readonly registry: ArtifactToolRegistry;
  readonly frameHost: ReturnType<typeof createFrameHost>;
  private boundWindow = new Map<string, unknown>();
  private waiters = new Map<string, Set<ReadyWaiter>>();
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (h: unknown) => void;

  constructor(host: SurfaceHost) {
    this.setTimer = host.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = host.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    this.frameHost = createFrameHost(host.frames);
    this.registry = new ArtifactToolRegistry({
      artifactIdForWindow: this.frameHost.artifactIdForWindow,
      postToArtifact: (artifactId, frame) => this.post(artifactId, frame),
      setTimer: this.setTimer,
      clearTimer: this.clearTimer,
    });
  }

  /** Route one inbound message. Source must be a live surface frame on this page. */
  handleMessage(source: unknown, data: unknown): SurfaceAction {
    const msg = parseSurfaceMessage(data);
    if (!msg) return { kind: "ignored" };
    const frame = this.frameHost.frameForWindow(source);
    if (!frame) return { kind: "ignored" };
    switch (msg.type) {
      case "register": {
        const r = this.registry.register(source, msg.tools);
        if (!r.ok || !r.artifactId) return { kind: "register-rejected", error: r.error ?? "artifact_bad_register" };
        this.boundWindow.set(r.artifactId, source);
        this.flushWaiters(r.artifactId, null);
        return { kind: "registered", artifactId: r.artifactId, tools: r.registered ?? [] };
      }
      case "invoke-result":
        this.registry.resolveResult(msg.callId, msg.ok, msg.result, msg.error);
        return { kind: "resolved", callId: msg.callId };
      case "submit":
        return { kind: "submit", value: msg.value, send: msg.send };
      case "resize":
        return { kind: "resize", frame, height: msg.height };
      case "host-invoke":
        return { kind: "host-invoke", frame: msg.frame };
    }
  }

  /** True when the artifact is registered AND its registering window is still live. */
  isReady(artifactId: string): boolean {
    if (!this.boundWindow.has(artifactId)) return false;
    return this.frameHost.windowsForArtifact(artifactId).includes(this.boundWindow.get(artifactId));
  }

  /** Post to the window that registered `artifactId` (falls back to the first live frame). */
  post(artifactId: string, frame: unknown): boolean {
    if (this.isReady(artifactId)) return postToWindow(this.boundWindow.get(artifactId), frame);
    return this.frameHost.postToArtifact(artifactId, frame);
  }

  /**
   * Resolve once `artifactId` is registered on its current window, or reject
   * with artifact_not_ready after `timeoutMs`. The timer is always cleared.
   */
  whenReady(artifactId: string, timeoutMs = READY_TIMEOUT_MS): Promise<void> {
    this.dropIfStale(artifactId);
    if (this.isReady(artifactId)) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      let set = this.waiters.get(artifactId);
      if (!set) { set = new Set(); this.waiters.set(artifactId, set); }
      const waiter: ReadyWaiter = {
        resolve,
        reject,
        timer: this.setTimer(() => {
          this.removeWaiter(artifactId, waiter);
          reject(new Error("artifact_not_ready"));
        }, timeoutMs),
      };
      set.add(waiter);
    });
  }

  /** Ready-gated invoke: wait for (re-)registration, then dispatch. */
  async invoke(artifactId: string, name: string, args: Record<string, unknown>): Promise<unknown> {
    if (!artifactId) throw new Error("artifact_gone");
    await this.whenReady(artifactId);
    return this.registry.invoke(artifactId, name, args ?? {});
  }

  /** Tools of artifacts still bound to their live window (stale frames are hidden). */
  listTools(): Array<{ artifactId: string; name: string; description: string }> {
    return this.registry.listTools().filter((t) => this.isReady(t.artifactId));
  }

  pushState(artifactId: string, state: unknown): boolean {
    if (!this.isReady(artifactId)) return false;
    return this.registry.pushState(artifactId, state);
  }

  /** Drop an artifact: rejects pending invokes AND pending readiness waits. */
  unregister(artifactId: string): void {
    this.boundWindow.delete(artifactId);
    this.registry.unregister(artifactId);
    this.flushWaiters(artifactId, new Error("artifact_gone"));
  }

  /** Tear down everything (component unmount). */
  dispose(): void {
    for (const id of new Set([...this.boundWindow.keys(), ...this.waiters.keys()])) this.unregister(id);
  }

  /** Number of in-flight readiness waits (tests / diagnostics). */
  pendingReadyCount(): number {
    let n = 0;
    for (const s of this.waiters.values()) n += s.size;
    return n;
  }

  // If the iframe reloaded (new contentWindow) since it registered, the old
  // registration is stale: its tools may differ and its listener is gone.
  private dropIfStale(artifactId: string): void {
    if (!this.boundWindow.has(artifactId) || this.isReady(artifactId)) return;
    this.boundWindow.delete(artifactId);
    this.registry.unregister(artifactId);
  }

  private removeWaiter(artifactId: string, waiter: ReadyWaiter): void {
    const set = this.waiters.get(artifactId);
    if (!set) return;
    set.delete(waiter);
    if (set.size === 0) this.waiters.delete(artifactId);
  }

  private flushWaiters(artifactId: string, error: Error | null): void {
    const set = this.waiters.get(artifactId);
    if (!set) return;
    this.waiters.delete(artifactId);
    for (const w of set) {
      this.clearTimer(w.timer);
      if (error) w.reject(error); else w.resolve();
    }
  }
}

// Compile-time-ish guard for the G3 budget (also asserted in tests).
export const TOTAL_INVOKE_BUDGET_MS = READY_TIMEOUT_MS + INNER_INVOKE_TIMEOUT_MS;
export type { ArtifactToolDef };
