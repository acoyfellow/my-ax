/**
 * Optional Whole-Page Cosmic Stage overlay host.
 *
 * Keeps the composer's DOM-nested Option A border canvas completely untouched
 * (so iOS Safari visualViewport keyboard framing never regresses) and mounts
 * a separate `position: fixed; inset: 0; pointer-events: none` Canvas2D layer
 * ONLY when a room sets `pageProgram`.
 *
 * Exposes generic spatial rects (`state.stage`), normalized multi-layer signals
 * (`state.classifiers`), and selective hit-zone pointer events (`state.hitZones`
 * / `state.events`) so all non-zone clicks and scrolls pass straight through.
 */

import { COSMIC_HEALTHY_MS, cosmicRestartDelay, HOPELESS_DRAW_MS, type CosmicStopReason } from "./cosmic-restart";
import { createFramePacer, FRAME_RATES } from "./frame-pacer";
import {
  compileCosmicProgram,
  deriveCosmicClassifiers,
  hashCosmicProgram,
  sanitizeCosmicHitZones,
  type CosmicDrawFn,
  type CosmicHitZone,
  type CosmicPointerEvent,
  type CosmicRect,
  type CosmicSignals,
  type CosmicStage,
} from "./cosmic-program-runner";
import { loadCosmicKeep, saveCosmicKeep } from "./cosmic-memory";
import type { CosmReflexAlert } from "./cosm-live-feed";
import type { CosmicHook, CosmicHookReader } from "./cosmic-hooks";

export interface CosmicPageLayerUpdate {
  program: string | null;
  composerEl: HTMLElement | null;
  signals: CosmicSignals;
  intensity: number;
  bleed: number;
  cornerK: number;
  theme: "dark" | "light";
  warden?: {
    action: string;
    guardLabel: string;
    routeLabel: string;
    generation: number;
    latencyUs: number;
    vec: number[];
    energy: number;
    steps: number;
  };
  world?: Record<string, unknown> | null;
  cosm?: { rev: number; values: Record<string, string | number | boolean>; lastPatch?: string } | null;
  reflex?: CosmReflexAlert | null;
  /** Scratch space the composer and page programs both read and write. */
  shared?: Record<string, unknown>;
  /** What just happened in the chat, each once. */
  hooks?: CosmicHookReader;
  /** Chat this layer belongs to; `scratch.keep` is saved under it. */
  memoryKey?: string | null;
  disabled?: boolean;
}

export interface CosmicPageLayerHandle {
  update(next: CosmicPageLayerUpdate): void;
  /**
   * The owner went to another chat. A program that reads hooks gets a "close" and a moment to say goodbye over
   * the new chat, then the layer removes itself. Returns false when there is nothing to say and the layer is still usable.
   */
  leave(): boolean;
  destroy(): void;
}

function readElRect(el: Element | null): CosmicRect | null {
  if (!el || typeof el.getBoundingClientRect !== "function") return null;
  const rect = el.getBoundingClientRect();
  if (!(rect.width > 2 && rect.height > 2)) return null;
  let r = 12;
  if (typeof getComputedStyle === "function") {
    const raw = Number.parseFloat(getComputedStyle(el).borderTopLeftRadius || "0");
    if (Number.isFinite(raw)) r = raw;
  }
  return {
    x: rect.left,
    y: rect.top,
    w: rect.width,
    h: rect.height,
    r: Math.max(0, Math.min(r, rect.width * 0.5, rect.height * 0.5)),
  };
}

export interface CosmicPageFrame { x: number; y: number; w: number; h: number }

/**
 * Where the layer really is, in the same coordinates as every other element on the page.
 * With its keyboard open, iOS keeps a fixed layer at full height and slides it up, so neither
 * the visible height nor the top of the screen can be assumed.
 */
export function readPageFrame(el: Element | null, vw: number, vh: number): CosmicPageFrame {
  const rect = el && typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect() : null;
  if (!rect || !(rect.width > 2 && rect.height > 2)) return { x: 0, y: 0, w: vw, h: vh };
  return { x: rect.left, y: rect.top, w: rect.width, h: rect.height };
}

function sampleScrollState(prev: { y: number; at: number; vel: number }): { y: number; vel: number; at: number } {
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  let y = 0;
  if (typeof document !== "undefined") {
    const scroller = document.querySelector(".chat-log, .messages-scroll, [data-chat-scroll]");
    if (scroller instanceof HTMLElement) y = scroller.scrollTop;
    else if (typeof window !== "undefined") y = window.scrollY || 0;
  }
  const dt = Math.max(0.016, (now - prev.at) / 1000);
  const inst = prev.at > 0 ? (y - prev.y) / dt : 0;
  const vel = prev.vel * 0.72 + inst * 0.28;
  return { y, vel: Math.abs(vel) < 2 ? 0 : vel, at: now };
}

function collectStage(composerEl: HTMLElement | null, scroll: { y: number; vel: number }): CosmicStage {
  const vv = typeof window !== "undefined" ? window.visualViewport : null;
  const vw = vv ? Math.round(vv.width) : (typeof window !== "undefined" ? window.innerWidth : 1024);
  const vh = vv ? Math.round(vv.height) : (typeof window !== "undefined" ? window.innerHeight : 768);

  let activeMessage: CosmicRect | null = null;
  let drawer: CosmicRect | null = null;
  if (typeof document !== "undefined") {
    const msgs = document.querySelectorAll('.msg-assistant, [data-role="assistant"]');
    if (msgs.length > 0) {
      activeMessage = readElRect(msgs[msgs.length - 1]);
    }
    const dr = document.querySelector(".artifact-drawer");
    if (dr instanceof HTMLElement && dr.getAttribute("aria-hidden") !== "true") {
      const drRect = readElRect(dr);
      if (drRect && drRect.w > 12 && drRect.x < vw) drawer = drRect;
    }
  }

  return {
    viewport: { width: vw, height: vh },
    composer: readElRect(composerEl),
    activeMessage,
    drawer,
    scrollY: scroll.y,
    scrollVelocity: Number(scroll.vel.toFixed(1)),
  };
}

/** How long a chat you left may keep drawing over the next one. */
export const GOODBYE_MS = 500;

export function createCosmicPageLayer(): CosmicPageLayerHandle {
  let canvas: HTMLCanvasElement | null = null;
  let ctx: CanvasRenderingContext2D | null = null;
  let raf = 0;
  let activeSrc: string | null = null;
  let activeHash: string | null = null;
  let activeFn: CosmicDrawFn | null = null;
  let failedHash: string | null = null;
  let scratch: Record<string, unknown> = {};
  let keepKey: string | null = null;
  let keepSavedAt = 0;
  const saveKeep = () => {
    keepSavedAt = lastAt;
    if (keepKey) saveCosmicKeep(keepKey, scratch.keep);
  };
  const freshScratch = (key: string | null): Record<string, unknown> => {
    keepKey = key;
    const keep = key ? loadCosmicKeep(key) : undefined;
    return keep === undefined ? {} : { keep };
  };
  let frameStep = 0;
  let startAt = 0;
  let lastAt = 0;
  let measuredFps = 0;
  let lastFrameMs = 0;
  let latest: CosmicPageLayerUpdate | null = null;
  let hitZones: CosmicHitZone[] = [];
  let pendingEvents: CosmicPointerEvent[] = [];
  let scrollState = { y: 0, vel: 0, at: 0 };
  let stageCache: CosmicStage | null = null;
  let stageSampledAt = 0;
  let frame: CosmicPageFrame | null = null;
  let leavingAt = 0;
  let goodbye: CosmicHook | null = null;

  let activeDrag: {
    id: string;
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    lastAt: number;
    vx: number;
    vy: number;
    moved: boolean;
  } | null = null;

  const targetFps = 60;

  const findHitZone = (x: number, y: number): CosmicHitZone | null => {
    for (let i = hitZones.length - 1; i >= 0; i--) {
      const z = hitZones[i];
      const dx = x - z.x;
      const dy = y - z.y;
      if (dx * dx + dy * dy <= z.r * z.r) return z;
    }
    return null;
  };

  const pushEvent = (ev: CosmicPointerEvent) => {
    if (pendingEvents.length >= 24) pendingEvents.shift();
    pendingEvents.push(ev);
  };

  const onPointerDown = (e: PointerEvent) => {
    if (!activeFn || hitZones.length === 0) return;
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const hit = findHitZone(e.clientX, e.clientY);
    if (!hit) return; // 100% pass-through outside registered hit zones!
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    activeDrag = {
      id: hit.id,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      lastAt: now,
      vx: 0,
      vy: 0,
      moved: false,
    };
    e.preventDefault();
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    const dt = Math.max(0.008, (now - activeDrag.lastAt) / 1000);
    activeDrag.vx = (e.clientX - activeDrag.lastX) / dt;
    activeDrag.vy = (e.clientY - activeDrag.lastY) / dt;
    activeDrag.lastX = e.clientX;
    activeDrag.lastY = e.clientY;
    activeDrag.lastAt = now;
    if (Math.hypot(e.clientX - activeDrag.startX, e.clientY - activeDrag.startY) > 6) {
      activeDrag.moved = true;
      pushEvent({
        type: "drag",
        id: activeDrag.id,
        x: e.clientX,
        y: e.clientY,
        vx: activeDrag.vx,
        vy: activeDrag.vy,
      });
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
    const d = activeDrag;
    activeDrag = null;
    pushEvent({
      type: d.moved ? "flick" : "tap",
      id: d.id,
      x: e.clientX,
      y: e.clientY,
      vx: d.moved ? Math.max(-900, Math.min(900, d.vx)) : 0,
      vy: d.moved ? Math.max(-900, Math.min(900, d.vy)) : 0,
    });
  };

  const ensureCanvas = () => {
    if (canvas || typeof document === "undefined" || !document.body) return;
    const el = document.createElement("canvas");
    el.className = "cosmic-page-layer";
    el.setAttribute("aria-hidden", "true");
    el.style.position = "fixed";
    el.style.inset = "0";
    el.style.width = "100%";
    el.style.height = "100%";
    el.style.pointerEvents = "none";
    el.style.zIndex = "35";
    el.style.contain = "strict";
    document.body.appendChild(el);
    canvas = el;
    ctx = el.getContext("2d");
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("pointerup", onPointerUp, { passive: true });
    document.addEventListener("pointercancel", onPointerUp, { passive: true });
  };

  const dropPointer = () => {
    if (typeof document === "undefined") return;
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("pointermove", onPointerMove);
    document.removeEventListener("pointerup", onPointerUp);
    document.removeEventListener("pointercancel", onPointerUp);
  };

  const teardownCanvas = () => {
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
    dropPointer();
    activeDrag = null;
    hitZones = [];
    pendingEvents = [];
    stageCache = null;
    frame = null;
    if (canvas) {
      canvas.remove();
      canvas = null;
    }
    ctx = null;
  };

  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let restarts = 0;
  let resumedAt = 0;
  const pacer = createFramePacer({ max: 120, start: 120 });
  let paused = false;
  const resetRestarts = () => {
    if (restartTimer !== null) { clearTimeout(restartTimer); restartTimer = null; }
    restarts = 0;
    resumedAt = 0;
    pacer.reset();
    paused = false;
  };

  /** Clears the page for now and brings the same program back shortly, with its world intact. */
  const pause = (reason: CosmicStopReason) => {
    const delay = cosmicRestartDelay(reason, restarts);
    if (delay === null) { shutoff(); return; }
    paused = true;
    teardownCanvas();
    if (restartTimer !== null) clearTimeout(restartTimer);
    restartTimer = setTimeout(() => {
      restartTimer = null;
      paused = false;
      if (!activeFn || !latest || latest.disabled) return;
      restarts++;
      resumedAt = 0;
      lastAt = 0;
      pacer.reset(30);
      ensureCanvas();
      if (!raf) raf = requestAnimationFrame(tick);
    }, delay);
  };

  const shutoff = () => {
    resetRestarts();
    if (activeHash) failedHash = activeHash;
    activeFn = null;
    activeSrc = null;
    teardownCanvas();
  };

  const tick = (now: number) => {
    raf = 0;
    if (!activeFn || !canvas || !ctx || !latest || latest.disabled) return;
    if (typeof document !== "undefined" && document.hidden) return;
    if (lastAt > 0 && now - lastAt < 1000 / pacer.target - 2) {
      raf = requestAnimationFrame(tick);
      return;
    }

    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    const vw = vv ? Math.max(1, Math.round(vv.width)) : (typeof window !== "undefined" ? window.innerWidth : 1024);
    const vh = vv ? Math.max(1, Math.round(vv.height)) : (typeof window !== "undefined" ? window.innerHeight : 768);
    const dprCap = vw < 480 ? 1.5 : 2;
    const dpr = Math.min(dprCap, typeof devicePixelRatio === "number" ? devicePixelRatio : 1);
    if (!startAt) startAt = now;
    const dt = lastAt > 0 ? Math.min(0.05, Math.max(0.004, (now - lastAt) / 1000)) : 1 / 60;
    if (lastAt > 0) {
      const inst = Math.min(120, 1000 / Math.max(1, now - lastAt));
      measuredFps = measuredFps > 0 ? measuredFps * 0.85 + inst * 0.15 : inst;
    }
    lastAt = now;
    const t = (now - startAt) / 1000;

    // Throttle stage DOM reads to ~20Hz so scroll/streaming stays jank-free
    // A layer saying goodbye keeps the page it knew: the messages under it belong to another chat now.
    if (!stageCache || !frame || (!leavingAt && now - stageSampledAt >= 48)) {
      stageSampledAt = now;
      frame = readPageFrame(canvas, vw, vh);
      scrollState = sampleScrollState(scrollState);
      stageCache = collectStage(latest.composerEl, scrollState);
    }

    const pw = Math.round(frame.w * dpr);
    const ph = Math.round(frame.h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pw, ph);
    ctx.setTransform(dpr, 0, 0, dpr, -frame.x * dpr, -frame.y * dpr);

    const events = pendingEvents.length > 0 ? pendingEvents.splice(0, pendingEvents.length) : [];
    const hooks = leavingAt ? (goodbye ? [goodbye] : []) : latest.hooks?.() ?? [];
    goodbye = null;
    if (leavingAt) canvas.style.opacity = String(Math.max(0, Math.min(1, 2 - (2 * (now - leavingAt)) / GOODBYE_MS)));
    const comp = stageCache.composer;
    const g = {
      rx: comp ? comp.x : 0,
      ry: comp ? comp.y : 0,
      rw: comp ? comp.w : vw,
      rh: comp ? comp.h : vh,
      r: comp ? comp.r : 0,
      cornerK: latest.cornerK,
      dpr,
      viewport: { width: vw, height: vh },
      sample: () => ({ x: 0, y: 0, nx: 0, ny: -1, tx: 1, ty: 0 }),
    };

    const classifiers = deriveCosmicClassifiers(latest.signals, latest.warden);
    const frameStart = typeof performance !== "undefined" ? performance.now() : Date.now();
    try {
      activeFn(ctx, g, t, dt, {
        intensity: latest.intensity,
        bleed: latest.bleed,
        cornerK: latest.cornerK,
        theme: latest.theme,
        fps: Math.round(measuredFps || targetFps),
        targetFps,
        frameMs: Number(lastFrameMs.toFixed(1)),
        signals: latest.signals,
        stage: stageCache,
        classifiers,
        events,
        hooks,
        setHitZones: (zones: CosmicHitZone[]) => {
          hitZones = sanitizeCosmicHitZones(zones, vw, vh);
        },
        kernel: latest.warden
          ? { warden: latest.warden, step: frameStep++, scratch }
          : {
              warden: {
                action: "ALLOW",
                guardLabel: "ok",
                routeLabel: "default",
                generation: 0,
                latencyUs: 0,
                vec: [],
                energy: 0,
                steps: 0,
              },
              step: frameStep++,
              scratch,
            },
        world: latest.world ?? null,
        cosm: latest.cosm ?? null,
        reflex: latest.reflex ?? null,
        shared: latest.shared ?? {},
      });
    } catch {
      pause("error");
      return;
    }

    const elapsed = (typeof performance !== "undefined" ? performance.now() : Date.now()) - frameStart;
    lastFrameMs = lastFrameMs > 0 ? lastFrameMs * 0.8 + elapsed * 0.2 : elapsed;
    pacer.note(elapsed, now);
    if (pacer.drawMs > HOPELESS_DRAW_MS && pacer.target <= FRAME_RATES[0]) { pause("slow"); return; }
    if (elapsed > 16) resumedAt = 0;
    else if (restarts > 0) {
      if (!resumedAt) resumedAt = now;
      else if (now - resumedAt > COSMIC_HEALTHY_MS) { restarts = 0; resumedAt = 0; }
    }

    if (!leavingAt && now - keepSavedAt > 5_000) saveKeep();
    raf = requestAnimationFrame(tick);
  };

  const onVisibility = () => {
    if (typeof document === "undefined") return;
    if (document.hidden) {
      if (activeFn) saveKeep();
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
    } else if (activeFn && !raf && !paused) {
      lastAt = 0;
      raf = requestAnimationFrame(tick);
    }
  };
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibility);
  }

  const destroy = () => {
    resetRestarts();
    if (activeFn && !leavingAt) saveKeep();
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
    activeFn = null;
    activeSrc = null;
    teardownCanvas();
  };

  return {
    leave() {
      const hidden = typeof document !== "undefined" && document.hidden;
      if (leavingAt || !activeFn || !activeSrc || !canvas || !stageCache || paused || hidden || !/\bhooks\b/.test(activeSrc)) return false;
      saveKeep();
      dropPointer();
      hitZones = [];
      pendingEvents = [];
      leavingAt = lastAt || 1;
      goodbye = { name: "close", id: "close", ms: GOODBYE_MS, rect: stageCache.composer };
      setTimeout(destroy, GOODBYE_MS);
      return true;
    },
    update(next: CosmicPageLayerUpdate) {
      latest = next;
      const src = next.disabled || !next.program ? null : next.program;
      const key = next.memoryKey ?? null;
      if (!src) {
        if (activeFn) saveKeep();
        resetRestarts();
        activeSrc = null;
        activeHash = null;
        activeFn = null;
        failedHash = null;
        scratch = {};
        frameStep = 0;
        teardownCanvas();
        return;
      }
      // Another chat can show the same program, but must not inherit or overwrite this one's memory.
      if (src === activeSrc && key !== keepKey) {
        saveKeep();
        scratch = freshScratch(key);
      }
      if (src !== activeSrc) {
        if (activeFn) saveKeep();
        const h = hashCosmicProgram(src);
        if (h === failedHash) return;
        resetRestarts();
        const compiled = compileCosmicProgram(src);
        if (!compiled.ok) {
          failedHash = h;
          activeSrc = null;
          activeFn = null;
          teardownCanvas();
          return;
        }
        activeSrc = src;
        activeHash = h;
        activeFn = compiled.fn;
        scratch = freshScratch(key);
        frameStep = 0;
        startAt = 0;
        lastAt = 0;
      }
      if (paused) return;
      ensureCanvas();
      if (activeFn && !raf) {
        raf = requestAnimationFrame(tick);
      }
    },
    destroy,
  };
}
