import { compileCosmicProgram, createCosmicPerimeterSampler, DEFAULT_COSMIC_SIGNALS, deriveCosmicClassifiers, hashCosmicProgram, type CosmicDrawFn, type CosmicPerimPoint, type CosmicSignals } from "./cosmic-program-runner";
import { accentShades, DEFAULT_ACCENT } from "../accent";
import { currentAccent } from "./accent-client";
import { createDefaultLayer, DEFAULT_LAYER_FPS, DEFAULT_LAYER_SOURCE, type DefaultLayer } from "./cosmic-default-layer";
import { cosmicHooks, type CosmicHook } from "./cosmic-hooks";
import { createCosmicPageLayer, type CosmicPageLayerHandle } from "./cosmic-page-layer";
import { COSMIC_HEALTHY_MS, cosmicRestartDelay, HOPELESS_DRAW_MS, type CosmicStopReason } from "./cosmic-restart";
import { createFramePacer, FRAME_RATES } from "./frame-pacer";
import { defaultWardenPackBytes, parseWardenPack, stepFixedPoint, type WardenPack } from "../pi-engine/warden-engine";
import { cosmLiveFeed, type CosmReflexAlert } from "./cosm-live-feed";
import { mountLockAura, type LockAuraHandle, type LockAuraMood } from "./vendor/lock-aura.js";
import {
  effectiveAuraBleed,
  loadAuraSettingsFromServer,
  nextWeirdAuraFrame,
  readAuraSettings,
  resolveAuraState,
  subscribeAuraSettings,
  type AuraSettings,
} from "./aura-settings";

export interface ComposerAuraInputs {
  hasBaroLoop: boolean;
  hasError: boolean;
  hasApproval: boolean;
  voiceLive: boolean;
  toolActive: boolean;
  streaming: boolean;
  busy: boolean;
}

export function deriveComposerAuraMood(input: ComposerAuraInputs): LockAuraMood {
  if (input.hasBaroLoop || input.hasError) return "error";
  if (input.hasApproval) return "approval";
  if (input.voiceLive) return "voice";
  if (input.toolActive) return "tool";
  if (input.streaming) return "streaming";
  if (input.busy) return "thinking";
  return "idle";
}

export function stepMeasuredFps(prevFps: number, gapMs: number): number {
  if (!(gapMs > 1 && gapMs < 1500)) return prevFps;
  const inst = Math.min(120, 1000 / gapMs);
  return prevFps > 0 ? prevFps * 0.85 + inst * 0.15 : inst;
}

export interface FpsBadgeReading {
  value: number;
  at: number;
}

/** The badge shows a reading held for a second. Redrawing the live value every
 *  frame makes its digits shimmer. */
export function holdFpsBadge(prev: FpsBadgeReading | null, fps: number, now: number): FpsBadgeReading {
  if (prev && now - prev.at < 1000) return prev;
  return { value: Math.round(fps), at: now };
}

export function fpsBadgeTone(fps: number): string {
  if (fps >= 24) return "#6E7F47"; // Deployed Olive
  if (fps >= 12) return "#D49A29"; // Ochre Mustard
  return "#B3261E"; // Brake Crimson
}

function drawCosmicFpsBadge(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  shown: number,
  theme: "dark" | "light",
): void {
  // Always three characters wide so the pill never changes size.
  const label = String(shown).padStart(3) + " fps";
  const tone = fpsBadgeTone(shown);
  ctx.save();
  ctx.font = "600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  const textW = ctx.measureText(label).width;
  const padX = 5;
  const dotR = 2.2;
  const pillW = Math.ceil(padX + dotR * 2 + 4 + textW + padX);
  const pillH = 14;
  const top = Math.round(y - pillH * 0.5);
  const left = Math.round(x);
  const rad = 7;

  ctx.beginPath();
  ctx.moveTo(left + rad, top);
  ctx.lineTo(left + pillW - rad, top);
  ctx.arcTo(left + pillW, top, left + pillW, top + rad, rad);
  ctx.lineTo(left + pillW, top + pillH - rad);
  ctx.arcTo(left + pillW, top + pillH, left + pillW - rad, top + pillH, rad);
  ctx.lineTo(left + rad, top + pillH);
  ctx.arcTo(left, top + pillH, left, top + pillH - rad, rad);
  ctx.lineTo(left, top + rad);
  ctx.arcTo(left, top, left + rad, top, rad);
  ctx.closePath();

  ctx.fillStyle = theme === "dark" ? "rgba(21, 20, 19, 0.78)" : "rgba(243, 241, 237, 0.88)";
  ctx.fill();
  ctx.strokeStyle = theme === "dark" ? "rgba(226, 215, 195, 0.22)" : "rgba(74, 43, 24, 0.18)";
  ctx.lineWidth = 0.75;
  ctx.stroke();

  ctx.fillStyle = tone;
  ctx.beginPath();
  ctx.arc(left + padX + dotR, top + pillH * 0.5, dotR, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = theme === "dark" ? "#E2D7C3" : "#2A2724";
  ctx.fillText(label, left + padX + dotR * 2 + 4, top + pillH * 0.5 + 0.5);
  ctx.restore();
}

function detectTheme(): "dark" | "light" {
  if (typeof document === "undefined") return "dark";
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr === "light") return "light";
  if (attr === "dark") return "dark";
  if (document.documentElement.classList.contains("light")) return "light";
  if (document.documentElement.classList.contains("dark")) return "dark";
  if (typeof matchMedia === "function") {
    return matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  return "dark";
}

/** Built-in border colour: errors and success keep their meaning, everything
 *  else follows the user's accent. */
export function auraAccentFor(mood: LockAuraMood, theme: "dark" | "light", accent: string): string | undefined {
  if (mood === "error" || mood === "synced" || mood === "tool" || accent === DEFAULT_ACCENT) return undefined;
  return accentShades(accent)[theme];
}

/** The plain border during an alarm: its hue, speed and reach take over, and everything returns when it ends. */
export function withReflex<T extends { accent?: string; intensity: number; bleed: number }>(state: T, alert: CosmReflexAlert | null, viewportWidth: number): T & { hue?: number; tempo?: number } {
  if (!alert) return { ...state, hue: undefined, tempo: undefined };
  return {
    ...state,
    accent: undefined,
    hue: alert.hue,
    tempo: alert.tempo,
    intensity: alert.intensity ?? state.intensity,
    bleed: alert.bleed === undefined ? state.bleed : effectiveAuraBleed(alert.bleed, viewportWidth),
  };
}

export interface ComposerAuraActionParams {
  target: HTMLElement | null;
  mood: LockAuraMood;
  surface?: "composer" | "hitl";
  intensity?: number;
  sessionId?: string | null;
  signals?: Partial<CosmicSignals>;
}

export function applyBleedInsets(canvas: HTMLCanvasElement, bleed: number, target?: HTMLElement | null) {
  let bt = 1, bl = 1;
  if (target && typeof getComputedStyle === "function") {
    const cs = getComputedStyle(target);
    bt = Number.isFinite(parseFloat(cs.borderTopWidth)) ? parseFloat(cs.borderTopWidth) : 1;
    bl = Number.isFinite(parseFloat(cs.borderLeftWidth)) ? parseFloat(cs.borderLeftWidth) : 1;
  }
  canvas.style.top = `-${bleed + bt}px`;
  canvas.style.left = `-${bleed + bl}px`;
  canvas.style.right = "auto";
  canvas.style.bottom = "auto";
}

const MAX_PROGRAM_FPS = 120;

/** What draws the composer: the chat's own program, else the built-in layers in auto mode. Null means the plain border. */
export function composerProgramSource(cfg: AuraSettings, surface: "composer" | "hitl" | undefined): string | null {
  if (cfg.mode === "off" || surface === "hitl") return null;
  return cfg.program ?? (cfg.mode === "auto" ? DEFAULT_LAYER_SOURCE : null);
}

function prefersReducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function composerAuraAction(canvas: HTMLCanvasElement, initial: ComposerAuraActionParams) {
  let handle: LockAuraHandle | null = null;
  let currentTarget: HTMLElement | null = null;
  let latest = initial;
  let weirdTimer: ReturnType<typeof setTimeout> | null = null;
  let lastWeirdMood: LockAuraMood | undefined;
  let progRaf = 0;
  let activeProgramSrc: string | null = null;
  let activeProgramFn: CosmicDrawFn | null = null;
  let pacer = createFramePacer({ max: MAX_PROGRAM_FPS, start: MAX_PROGRAM_FPS });
  let progStartAt = 0;
  let progLastAt = 0;

  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let restarts = 0;
  let resumedAt = 0;
  const cancelRestart = () => {
    if (restartTimer !== null) { clearTimeout(restartTimer); restartTimer = null; }
  };

  const stopProgram = () => {
    if (progRaf) {
      cancelAnimationFrame(progRaf);
      progRaf = 0;
    }
    pacer.reset();
    lastStyledKey = "";
  };

  let defaultLayer: DefaultLayer | null = null;
  const dropDefaultLayer = () => {
    defaultLayer?.dispose();
    defaultLayer = null;
  };

  const loadProgram = (src: string, sessionId?: string | null) => {
    activeProgramSrc = src;
    cancelRestart();
    restarts = 0;
    resumedAt = 0;
    delete canvas.dataset.cosmicStopped;
    dropDefaultLayer();
    resetKernelForProgram();
    progStartAt = typeof performance !== "undefined" ? performance.now() : Date.now();
    progLastAt = progStartAt;
    if (src === DEFAULT_LAYER_SOURCE) {
      defaultLayer = createDefaultLayer({ sessionId: () => latest.sessionId ?? null, accent: currentAccent, reducedMotion: prefersReducedMotion });
      activeProgramFn = defaultLayer.draw;
      pacer = createFramePacer({ max: DEFAULT_LAYER_FPS, start: DEFAULT_LAYER_FPS });
      if (!progRaf) progRaf = requestAnimationFrame(runProgramFrame);
      return;
    }
    pacer = createFramePacer({ max: MAX_PROGRAM_FPS, start: MAX_PROGRAM_FPS });
    const compiled = compileCosmicProgram(src);
    if (compiled.ok) {
      activeProgramFn = compiled.fn;
      if (!progRaf) progRaf = requestAnimationFrame(runProgramFrame);
      return;
    }
    // Zero-eval CSP fallback: load same-origin ES module from DO KV route
    activeProgramFn = null;
    if (sessionId && typeof window !== "undefined") {
      const url = `/api/sessions/${encodeURIComponent(sessionId)}/aura/program.js?v=${hashCosmicProgram(src)}`;
      import(/* @vite-ignore */ url)
        .then((mod) => {
          if (activeProgramSrc !== src || typeof mod?.default !== "function") return;
          activeProgramFn = (ctx, g, t, dt, state) => mod.default(ctx, g, t, dt, state);
          pushState(readAuraSettings(latest.sessionId));
        })
        .catch(() => { if (activeProgramSrc === src) fallbackToDefaultAura(); });
    }
  };

  // Zero-reflow geometry cache (updated ONLY by ResizeObserver / mount — never inside rAF!)
  let cachedGeo: { width: number; height: number; bt: number; bl: number; br: number; bb: number; rOuter: number } | null = null;
  let lastStyledKey = "";
  let geoObserver: ResizeObserver | null = null;
  let observedTarget: HTMLElement | null = null;
  const onTargetTransitionEnd = (ev: TransitionEvent) => {
    if (ev.propertyName === "border-radius" || ev.propertyName === "padding") {
      refreshCachedGeo(observedTarget);
    }
  };
  let lastDrawnAt = 0;
  let measuredFps = 0;
  let fpsBadge: FpsBadgeReading | null = null;
  let lastFrameMs = 0;
  let lastFpsAttrAt = 0;
  let cachedSamplerKey = "";
  let cachedSamplerFn: ((u: number) => CosmicPerimPoint) | null = null;
  const homeParent = canvas.parentNode;
  const homeNext = canvas.nextSibling;
  let onViewportStage = false;
  let cachedAnchors: Record<string, { x: number; y: number; w: number; h: number; r: number }> = {};
  let lastAnchorsAt = 0;
  // Real INT8 Warden recurrent neural kernel + persistent per-program scratch state (no repo game logic!)
  let wardenPack: WardenPack | null = null;
  let wardenState: Int8Array | null = null;
  let wardenPrevVec: number[] = [];
  let wardenLastStepAt = 0;
  let wardenSteps = 0;
  let wardenLastText = "";
  let wardenSnapshot: { action: string; guardLabel: string; routeLabel: string; generation: number; latencyUs: number; vec: number[]; energy: number; steps: number } = {
    action: "ALLOW",
    guardLabel: "benign_dev",
    routeLabel: "base-general",
    generation: 0,
    latencyUs: 0,
    vec: [],
    energy: 0,
    steps: 0,
  };
  let kernelFrameStep = 0;
  let kernelScratch: Record<string, unknown> = {};
  // Generic read-only same-origin Personal App world snapshot (/p/<slug>/live/api/state)
  let activeWorldSlug: string | null = null;
  let cachedWorld: Record<string, unknown> | null = null;
  let pageLayer: CosmicPageLayerHandle | null = null;
  let pageLayerSession: string | null = null;
  const readPageHooks = cosmicHooks.reader();
  const readComposerHooks = cosmicHooks.reader();
  // One object both programs can write to, so characters can cross between the box and the page.
  // Starts empty again whenever either program or the chat changes.
  let cosmicShared: Record<string, unknown> = {};
  let sharedOwner = "";
  const claimShared = (cfg: AuraSettings) => {
    const owner = [latest.sessionId ?? "", hashCosmicProgram(cfg.program ?? ""), hashCosmicProgram(cfg.pageProgram ?? "")].join("|");
    if (owner !== sharedOwner) { sharedOwner = owner; cosmicShared = {}; }
  };
  const syncPageLayer = (cfg: AuraSettings, signals?: CosmicSignals, warden?: ReturnType<typeof stepWardenKernel>) => {
    if (latest.surface !== "composer") return;
    const pageSrc = cfg.mode !== "off" ? (cfg.pageProgram ?? null) : null;
    const session = latest.sessionId ?? null;
    if (session !== pageLayerSession) {
      // The old chat's page finishes on its own while the new chat's one starts.
      if (pageLayerSession && pageLayer?.leave()) pageLayer = null;
      pageLayerSession = session;
    }
    if (!pageSrc) {
      if (pageLayer) { pageLayer.destroy(); pageLayer = null; }
      return;
    }
    if (!pageLayer) pageLayer = createCosmicPageLayer();
    const roomRead = latest.sessionId ? (cfg.lastReadBySession[latest.sessionId] ?? null) : cfg.lastRead;
    const merged: CosmicSignals = signals ?? {
      ...DEFAULT_COSMIC_SIGNALS,
      mood: latest.mood,
      clefMood: roomRead?.mood ?? null,
      feelings: roomRead?.feelings ?? null,
      ...(latest.signals ?? {}),
      replySpeed: cosmicHooks.replySpeed(),
    };
    pageLayer.update({
      program: pageSrc,
      composerEl: latest.target,
      signals: merged,
      intensity: latest.intensity ?? cfg.intensity,
      bleed: cfg.bleed,
      cornerK: cfg.cornerK ?? 1,
      theme: detectTheme(),
      warden: warden ?? wardenSnapshot,
      world: cachedWorld,
      cosm: cosmLiveFeed.cosm(),
      reflex: cosmLiveFeed.alert(),
      shared: cosmicShared,
      hooks: readPageHooks,
      memoryKey: latest.sessionId ? `${latest.sessionId}:page` : null,
      disabled: cfg.mode === "off",
    });
  };
  /** Composer programs draw in their own canvas, so shift each place on the page to where it lands there. */
  const composerHooks = (target: HTMLElement, x: number, y: number): CosmicHook[] => {
    if (latest.surface === "hitl") return [];
    const hooks = readComposerHooks();
    if (!hooks.some((hook) => hook.rect)) return hooks;
    const box = target.getBoundingClientRect();
    return hooks.map((hook) => (hook.rect ? { ...hook, rect: { ...hook.rect, x: hook.rect.x - box.left + x, y: hook.rect.y - box.top + y } } : hook));
  };
  let worldTimer: ReturnType<typeof setInterval> | null = null;
  let worldAbort: AbortController | null = null;

  const stopWorldPoll = () => {
    if (worldTimer !== null) {
      clearInterval(worldTimer);
      worldTimer = null;
    }
    worldAbort?.abort();
    worldAbort = null;
    activeWorldSlug = null;
  };

  const fetchWorldNow = (slug: string) => {
    if (typeof fetch !== "function") return;
    if (typeof document !== "undefined" && document.hidden) return;
    worldAbort?.abort();
    const ac = new AbortController();
    worldAbort = ac;
    fetch(`/p/${encodeURIComponent(slug)}/live/api/state`, {
      credentials: "include",
      signal: ac.signal,
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (activeWorldSlug !== slug || !data || typeof data !== "object") return;
        cachedWorld = data as Record<string, unknown>;
      })
      .catch(() => {
        // silent fallback: keep last cachedWorld
      });
  };

  const syncWorldPoll = (slug: string | null) => {
    if (slug === activeWorldSlug) return;
    stopWorldPoll();
    if (!slug) {
      cachedWorld = null;
      return;
    }
    activeWorldSlug = slug;
    fetchWorldNow(slug);
    worldTimer = setInterval(() => {
      if (activeWorldSlug === slug) fetchWorldNow(slug);
    }, 10_000);
  };

  const resetKernelForProgram = () => {
    kernelScratch = {};
    kernelFrameStep = 0;
    wardenLastStepAt = 0;
    wardenLastText = "";
    if (wardenState) wardenState.fill(0);
    wardenPrevVec = [];
  };

  const stepWardenKernel = (signals: CosmicSignals, fps: number, frameMs: number, now: number) => {
    if (!wardenPack) {
      try {
        wardenPack = parseWardenPack(defaultWardenPackBytes());
        wardenState = new Int8Array(wardenPack.stateDim);
      } catch {
        return wardenSnapshot;
      }
    }
    if (!wardenState || (wardenSteps > 0 && now - wardenLastStepAt < 220)) {
      return wardenSnapshot;
    }
    wardenLastStepAt = now;
    const text =
      `mood=${signals.mood} clef=${signals.clefMood ?? "none"} safety=${signals.safetyLevel}:${signals.safetyAlerts} ` +
      `tools=${signals.activeTools} errs=${signals.errorCount} msgs=${signals.messageCount} ` +
      `ctx=${Math.round(signals.contextPct)} stream=${signals.streaming ? 1 : 0} ws=${signals.wsStatus}`;
    if (wardenSteps > 0 && text === wardenLastText) {
      return wardenSnapshot;
    }
    wardenLastText = text;
    const res = stepFixedPoint(wardenPack, text, wardenState);
    const vec: number[] = new Array(wardenState.length);
    let diffSq = 0;
    for (let i = 0; i < wardenState.length; i++) {
      const nv = Math.max(-1, Math.min(1, wardenState[i] / 127));
      vec[i] = Number(nv.toFixed(3));
      const pv = wardenPrevVec[i] ?? 0;
      const d = nv - pv;
      diffSq += d * d;
    }
    wardenPrevVec = vec;
    wardenSteps++;
    wardenSnapshot = {
      action: res.action,
      guardLabel: res.guardLabel,
      routeLabel: res.routeLabel,
      generation: res.generation,
      latencyUs: res.latencyUs,
      vec,
      energy: Number(Math.sqrt(diffSq / Math.max(1, vec.length)).toFixed(3)),
      steps: wardenSteps,
    };
    return wardenSnapshot;
  };

  const attachToViewportStage = () => {
    if (onViewportStage || typeof document === "undefined" || !document.body) return;
    document.body.appendChild(canvas);
    canvas.style.position = "fixed";
    canvas.style.inset = "0";
    canvas.style.top = "0";
    canvas.style.left = "0";
    canvas.style.right = "0";
    canvas.style.bottom = "0";
    canvas.style.margin = "0";
    canvas.style.pointerEvents = "none";
    canvas.style.zIndex = "35";
    canvas.style.opacity = "1";
    canvas.dataset.cosmicStage = "viewport";
    lastStyledKey = "";
    onViewportStage = true;
  };

  const restoreCanvasHome = () => {
    if (!onViewportStage) return;
    onViewportStage = false;
    delete canvas.dataset.cosmicStage;
    canvas.style.position = "";
    canvas.style.inset = "";
    canvas.style.right = "";
    canvas.style.bottom = "";
    canvas.style.margin = "";
    canvas.style.zIndex = "";
    canvas.style.width = "";
    canvas.style.height = "";
    canvas.style.top = "";
    canvas.style.left = "";
    lastStyledKey = "";
    if (homeParent && homeParent.isConnected) {
      if (homeNext && homeNext.parentNode === homeParent) homeParent.insertBefore(canvas, homeNext);
      else homeParent.appendChild(canvas);
    } else if (canvas.parentNode) {
      canvas.parentNode.removeChild(canvas);
    }
  };

  const collectCosmicAnchors = (target: HTMLElement, composerRect: { x: number; y: number; w: number; h: number; r: number }, now: number) => {
    if (now - lastAnchorsAt < 250 && cachedAnchors.composer) {
      cachedAnchors.composer = composerRect;
      return cachedAnchors;
    }
    lastAnchorsAt = now;
    const next: Record<string, { x: number; y: number; w: number; h: number; r: number }> = { composer: composerRect };
    if (typeof document !== "undefined") {
      const pick = (key: string, selector: string, fallbackR = 12) => {
        const el = document.querySelector(selector) as HTMLElement | null;
        if (!el) return;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return;
        next[key] = { x: r.left, y: r.top, w: r.width, h: r.height, r: fallbackR };
      };
      pick("header", "header", 0);
      pick("pulseBar", "[data-thread-pulse]", 0);
      pick("decision", ".decision-aura-card", 10);
      const msgs = document.querySelectorAll("main article.msg");
      if (msgs.length > 0) {
        const r = (msgs[msgs.length - 1] as HTMLElement).getBoundingClientRect();
        if (r.width > 0 && r.height > 0) next.lastMessage = { x: r.left, y: r.top, w: r.width, h: r.height, r: 12 };
      }
    }
    cachedAnchors = next;
    return next;
  };

  const fallbackToDefaultAura = (ctxToReset?: CanvasRenderingContext2D | null) => {
    if (ctxToReset) {
      try {
        ctxToReset.globalAlpha = 1;
        ctxToReset.globalCompositeOperation = "source-over";
        ctxToReset.shadowBlur = 0;
      } catch {}
    }
    activeProgramFn = null;
    stopProgram();
    restoreCanvasHome();
    const target = latest.target;
    if (!target || handle) return;
    const cfg = readAuraSettings(latest.sessionId);
    if (cfg.mode === "off") return;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
    const bleed = effectiveAuraBleed(cfg.bleed, vw);
    const resolved = resolveAuraState(cfg, latest.mood, latest.sessionId);
    currentTarget = target;
    applyBleedInsets(canvas, bleed, target);
    try {
      handle = mountLockAura(
        canvas,
        {
          mood: resolved.mood,
          accent: auraAccentFor(resolved.mood, detectTheme(), currentAccent()),
          intensity: latest.intensity ?? resolved.intensity,
          reducedMotion: resolved.reducedMotion,
          theme: detectTheme(),
          bleed,
        },
        { target, offscreen: false },
      );
    } catch {
      handle = null;
    }
  };

  /** Shows the plain border for now and brings the same program back shortly, with its world intact. */
  const pauseProgram = (reason: CosmicStopReason, ctx: CanvasRenderingContext2D) => {
    const fn = activeProgramFn;
    const src = activeProgramSrc;
    fallbackToDefaultAura(ctx);
    canvas.dataset.cosmicStopped = `${reason} x${restarts + 1}`;
    cancelRestart();
    const delay = cosmicRestartDelay(reason, restarts);
    if (!fn || delay === null) return;
    restartTimer = setTimeout(() => {
      restartTimer = null;
      if (activeProgramSrc !== src || activeProgramFn) return;
      restarts++;
      resumedAt = 0;
      progLastAt = 0;
      lastDrawnAt = 0;
      pacer.reset(30);
      activeProgramFn = fn;
      delete canvas.dataset.cosmicStopped;
      pushState(readAuraSettings(latest.sessionId));
    }, delay);
  };

  const paintProgramNow = (now: number) => {
    const cfg = readAuraSettings(latest.sessionId);
    const target = latest.target;
    const geo = cachedGeo;
    if (!target || !geo || !activeProgramFn || cfg.mode === "off" || (latest.surface === "hitl" && !cfg.wrapHitl)) {
      return;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const prevDrawnAt = lastDrawnAt;
    const dt = Math.min(0.05, Math.max(0.001, (now - (progLastAt || now)) / 1000));
    const t = (now - (progStartAt || now)) / 1000;
    if (prevDrawnAt > 0) {
      measuredFps = stepMeasuredFps(measuredFps, now - prevDrawnAt);
    }
    progLastAt = now;
    lastDrawnAt = now;

    const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
    const vh = typeof window !== "undefined" ? window.innerHeight : 768;
    // Option A (dom-nested): never hoist composer canvas to document.body/position:fixed — iOS Safari visualViewport detaches on keyboard open.
    const useViewportStage = false;
    const padX = vw < 480 ? (cfg.program ? Math.max(10, Math.min(16, cfg.bleed)) : 16) : Math.max(24, cfg.bleed);
    const padY = Math.max(54, cfg.bleed + 28);
    if (useViewportStage) attachToViewportStage();
    else restoreCanvasHome();

    const w = useViewportStage ? vw : geo.width + padX * 2;
    const h = useViewportStage ? vh : geo.height + padY * 2;
    const dprCap = vw < 480 ? 1.5 : 2;
    const dpr = Math.min(dprCap, typeof devicePixelRatio === "number" ? devicePixelRatio : 1);
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    const resized = canvas.width !== pw || canvas.height !== ph;
    if (resized) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const styleKey = useViewportStage ? `vp:${w}x${h}` : `${w}x${h}@${padX},${padY},${geo.bt},${geo.bl}`;
    if (styleKey !== lastStyledKey) {
      lastStyledKey = styleKey;
      canvas.style.width = w + "px";
      canvas.style.height = h + "px";
      canvas.style.top = useViewportStage ? "0px" : `-${padY + geo.bt}px`;
      canvas.style.left = useViewportStage ? "0px" : `-${padX + geo.bl}px`;
      canvas.style.opacity = "1";
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!resized) ctx.clearRect(0, 0, w, h);

    let rx: number;
    let ry: number;
    let rw: number;
    let rh: number;
    if (useViewportStage) {
      const rect = target.getBoundingClientRect();
      rx = rect.left + geo.bl * 0.5;
      ry = rect.top + geo.bt * 0.5;
      rw = Math.max(1, rect.width - (geo.bl + geo.br) * 0.5);
      rh = Math.max(1, rect.height - (geo.bt + geo.bb) * 0.5);
    } else {
      rx = padX + geo.bl * 0.5;
      ry = padY + geo.bt * 0.5;
      rw = Math.max(1, geo.width - (geo.bl + geo.br) * 0.5);
      rh = Math.max(1, geo.height - (geo.bt + geo.bb) * 0.5);
    }
    const r = Math.max(0, geo.rOuter - geo.bt * 0.5);
    const cornerK = cfg.cornerK ?? 1;
    const samplerKey = `${rx},${ry},${rw},${rh},${r},${cornerK}`;
    if (samplerKey !== cachedSamplerKey || !cachedSamplerFn) {
      cachedSamplerKey = samplerKey;
      cachedSamplerFn = createCosmicPerimeterSampler(rx, ry, rw, rh, r, cornerK);
    }
    const g = {
      rx, ry, rw, rh, r, cornerK, dpr,
      viewport: { width: vw, height: vh },
      sample: cachedSamplerFn,
    };
    const anchors = useViewportStage ? collectCosmicAnchors(target, { x: rx, y: ry, w: rw, h: rh, r }, now) : undefined;
    const startMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    try {
      const roomRead = latest.sessionId ? (cfg.lastReadBySession[latest.sessionId] ?? null) : cfg.lastRead;
      const mergedSignals: CosmicSignals = {
        ...DEFAULT_COSMIC_SIGNALS,
        mood: latest.mood,
        clefMood: roomRead?.mood ?? null,
        feelings: roomRead?.feelings ?? null,
        ...(latest.signals ?? {}),
        replySpeed: cosmicHooks.replySpeed(),
      };
      const theme = detectTheme();
      const roundedFps = measuredFps > 0 ? Math.round(measuredFps) : pacer.target;
      const frameMsVal = Number(lastFrameMs.toFixed(1));
      const warden = stepWardenKernel(mergedSignals, roundedFps, frameMsVal, now);
      activeProgramFn(ctx, g, t, dt, {
        intensity: latest.intensity ?? cfg.intensity,
        bleed: Math.max(padX, padY),
        cornerK,
        theme,
        fps: roundedFps,
        targetFps: pacer.target,
        frameMs: frameMsVal,
        signals: mergedSignals,
        anchors,
        kernel: {
          warden,
          step: kernelFrameStep++,
          scratch: kernelScratch,
        },
        classifiers: deriveCosmicClassifiers(mergedSignals, warden),
        world: cachedWorld,
        cosm: cosmLiveFeed.cosm(),
        reflex: cosmLiveFeed.alert(),
        shared: cosmicShared,
        hooks: composerHooks(target, rx - geo.bl * 0.5, ry - geo.bt * 0.5),
      });
      syncPageLayer(cfg, mergedSignals, warden);
      if (latest.surface === "composer" && cfg.program) {
        // Tuck live FPS readout directly beside the top-center disco mirror ball
        fpsBadge = holdFpsBadge(fpsBadge, roundedFps, now);
        drawCosmicFpsBadge(ctx, g.rx + g.rw * 0.5 + 11, g.ry - 4, fpsBadge.value, theme);
      }
    } catch {
      pauseProgram("error", ctx);
      return;
    }
    const finishedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
    const elapsedMs = finishedAt - startMs;
    lastFrameMs = lastFrameMs > 0 ? lastFrameMs * 0.8 + elapsedMs * 0.2 : elapsedMs;
    if (finishedAt - lastFpsAttrAt >= 1000) {
      lastFpsAttrAt = finishedAt;
      const shown = measuredFps > 0 ? Math.round(measuredFps) : pacer.target;
      canvas.dataset.cosmicFps = shown + "/" + pacer.target + " " + lastFrameMs.toFixed(1) + "ms";
    }
    pacer.note(elapsedMs, finishedAt);
    if (pacer.drawMs > HOPELESS_DRAW_MS && pacer.target <= FRAME_RATES[0]) { pauseProgram("slow", ctx); return; }
    if (elapsedMs > 16) resumedAt = 0;
    else if (restarts > 0) {
      if (!resumedAt) resumedAt = finishedAt;
      else if (finishedAt - resumedAt > COSMIC_HEALTHY_MS) restarts = 0;
    }
  };

  const refreshCachedGeo = (target: HTMLElement | null) => {
    if (!target) { cachedGeo = null; return; }
    const rect = target.getBoundingClientRect();
    const cs = typeof getComputedStyle === "function" ? getComputedStyle(target) : null;
    cachedGeo = {
      width: Math.max(1, rect.width),
      height: Math.max(1, rect.height),
      bt: cs ? (parseFloat(cs.borderTopWidth) || 1) : 1,
      bl: cs ? (parseFloat(cs.borderLeftWidth) || 1) : 1,
      br: cs ? (parseFloat(cs.borderRightWidth) || 1) : 1,
      bb: cs ? (parseFloat(cs.borderBottomWidth) || 1) : 1,
      rOuter: cs ? (parseFloat(cs.borderTopLeftRadius || cs.borderRadius || "24") || 24) : 24,
    };
    // Atomic synchronous redraw on resize prevents blank-frame flicker!
    if (activeProgramFn) {
      paintProgramNow(typeof performance !== "undefined" ? performance.now() : Date.now());
    }
  };

  const attachGeoObserver = (target: HTMLElement | null) => {
    if (target === observedTarget) return;
    geoObserver?.disconnect();
    if (observedTarget) observedTarget.removeEventListener("transitionend", onTargetTransitionEnd);
    observedTarget = target;
    refreshCachedGeo(target);
    if (target && typeof ResizeObserver !== "undefined") {
      geoObserver = new ResizeObserver(() => refreshCachedGeo(target));
      geoObserver.observe(target);
      target.addEventListener("transitionend", onTargetTransitionEnd);
    }
  };

  const scheduleNextProgramFrame = () => {
    if (progRaf || !activeProgramFn) return;
    progRaf = requestAnimationFrame(runProgramFrame);
  };

  const runProgramFrame = (now: number) => {
    progRaf = 0;
    const cfg = readAuraSettings(latest.sessionId);
    const target = latest.target;
    if (!target || !activeProgramFn || cfg.mode === "off" || (latest.surface === "hitl" && !cfg.wrapHitl)) {
      return;
    }
    if (typeof document !== "undefined" && document.hidden) {
      return;
    }
    attachGeoObserver(target);
    // Phase-locked vsync frame skip (zero setTimeout jitter!)
    const minIntervalMs = 1000 / pacer.target;
    if (lastDrawnAt > 0 && now - lastDrawnAt < minIntervalMs - 2) {
      scheduleNextProgramFrame();
      return;
    }
    paintProgramNow(now);
    scheduleNextProgramFrame();
  };

  const stopWeird = () => {
    if (weirdTimer !== null) {
      clearTimeout(weirdTimer);
      weirdTimer = null;
    }
  };

  const stepWeird = () => {
    const cfg = readAuraSettings(latest.sessionId);
    if (cfg.mode !== "weird" || !handle) {
      stopWeird();
      return;
    }
    const isHitl = latest.surface === "hitl";
    if (isHitl && !cfg.wrapHitl) {
      stopWeird();
      return;
    }
    const frame = nextWeirdAuraFrame(lastWeirdMood);
    lastWeirdMood = frame.mood;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
    const bleed = effectiveAuraBleed(frame.bleed, vw);
    if (!onViewportStage) applyBleedInsets(canvas, bleed, latest.target);
    canvas.style.opacity = "1";
    handle.setState({
      mood: frame.mood,
      accent: frame.accent,
      intensity: latest.intensity ?? frame.intensity,
      reducedMotion: false,
      theme: detectTheme(),
      bleed,
    });
    weirdTimer = setTimeout(stepWeird, frame.delayMs);
  };

  const pushState = (cfg: AuraSettings) => {
    const isHitl = latest.surface === "hitl";
    const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
    const bleed = effectiveAuraBleed(cfg.bleed, vw);

    const hiddenForHitl = isHitl && !cfg.wrapHitl;
    canvas.style.opacity = hiddenForHitl || cfg.mode === "off" ? (cfg.mode === "off" && !isHitl ? "0.45" : "0") : "1";

    const resolved = hiddenForHitl
      ? { mood: "idle" as LockAuraMood, reducedMotion: true, intensity: 0 }
      : isHitl && cfg.mode === "auto"
        ? { mood: latest.mood, reducedMotion: false, intensity: Math.max(0.55, cfg.intensity) }
        : resolveAuraState(cfg, latest.mood, latest.sessionId);

    claimShared(cfg);
    syncPageLayer(cfg);
    const progSrc = composerProgramSource(cfg, latest.surface);
    if (progSrc) {
      stopWeird();
      syncWorldPoll(cfg.worldSlug ?? null);
      if (progSrc !== activeProgramSrc) {
        loadProgram(progSrc, latest.sessionId);
      }
      if (activeProgramFn) {
        if (handle) {
          handle.destroy();
          handle = null;
        }
        // Single owner of <canvas>: sync geometry and paint immediately with zero competing ResizeObserver!
        lastStyledKey = "";
        refreshCachedGeo(latest.target);
        if (!progRaf) progRaf = requestAnimationFrame(runProgramFrame);
        return;
      }
      if (!handle) fallbackToDefaultAura();
    } else {
      activeProgramSrc = null;
      activeProgramFn = null;
      cancelRestart();
      delete canvas.dataset.cosmicStopped;
      dropDefaultLayer();
      stopWorldPoll();
      stopProgram();
      restoreCanvasHome();
      resetKernelForProgram();
      if (!handle && latest.target) {
        currentTarget = latest.target;
        handle = mountLockAura(
          canvas,
          {
            mood: resolved.mood,
            accent: auraAccentFor(resolved.mood, detectTheme(), currentAccent()),
            intensity: latest.intensity ?? resolved.intensity,
            reducedMotion: resolved.reducedMotion,
            theme: detectTheme(),
            bleed,
          },
          { target: latest.target, offscreen: false },
        );
      }
    }
    const border = withReflex({
      mood: resolved.mood,
      accent: auraAccentFor(resolved.mood, detectTheme(), currentAccent()),
      intensity: latest.intensity ?? resolved.intensity,
      reducedMotion: resolved.reducedMotion,
      theme: detectTheme(),
      bleed,
    }, isHitl || cfg.mode === "off" ? null : cosmLiveFeed.alert(), vw);
    applyBleedInsets(canvas, border.bleed, latest.target);
    if (cfg.mode === "weird" && !hiddenForHitl) {
      if (weirdTimer === null) stepWeird();
      return;
    }
    stopWeird();
    handle?.setState(border);
  };

  let syncedSessionId: string | null = null;
  const ensureMounted = (params: ComposerAuraActionParams) => {
    latest = params;
    if (!params.target) return;
    if (params.sessionId && params.sessionId !== syncedSessionId) {
      syncedSessionId = params.sessionId;
      void loadAuraSettingsFromServer(params.sessionId);
    }
    const cfg = readAuraSettings(params.sessionId);
    const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
    const bleed = effectiveAuraBleed(cfg.bleed, vw);
    const willRunProgram = composerProgramSource(cfg, params.surface) !== null;
    if (willRunProgram && activeProgramFn && currentTarget === params.target) {
      pushState(cfg);
      return;
    }
    if (!willRunProgram && (!handle || currentTarget !== params.target)) {
      handle?.destroy();
      currentTarget = params.target;
      applyBleedInsets(canvas, bleed, params.target);
      const resolved = resolveAuraState(cfg, params.mood, params.sessionId);
      handle = mountLockAura(
        canvas,
        {
          mood: resolved.mood,
          intensity: params.intensity ?? resolved.intensity,
          reducedMotion: resolved.reducedMotion,
          theme: detectTheme(),
          bleed,
        },
        { target: params.target, offscreen: false },
      );
    } else if (currentTarget !== params.target) {
      handle?.destroy();
      handle = null;
      currentTarget = params.target;
    }
    pushState(cfg);
  };

  ensureMounted(initial);

  const unsub = subscribeAuraSettings(() => pushState(readAuraSettings(latest.sessionId)));
  // Programs read the feed on every frame; only the plain border needs telling.
  const unsubFeed = initial.surface === "composer" ? cosmLiveFeed.subscribe(() => {
    const alert = cosmLiveFeed.alert();
    canvas.dataset.cosmFrames = String(cosmLiveFeed.frames());
    if (alert) canvas.dataset.cosmReflex = `${alert.kind} ${alert.reason}`;
    else delete canvas.dataset.cosmReflex;
    if (handle && latest.target) pushState(readAuraSettings(latest.sessionId));
  }) : () => {};
  let themeObserver: MutationObserver | null = null;
  if (typeof MutationObserver === "function" && typeof document !== "undefined") {
    themeObserver = new MutationObserver(() => pushState(readAuraSettings(latest.sessionId)));
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "data-accent"] });
  }
  const onResize = () => pushState(readAuraSettings(latest.sessionId));
  const onVisibility = () => {
    if (typeof document === "undefined") return;
    if (document.hidden) {
      if (progRaf) { cancelAnimationFrame(progRaf); progRaf = 0; }
    } else if (activeProgramFn && !progRaf) {
      progLastAt = 0;
      lastDrawnAt = 0;
      progRaf = requestAnimationFrame(runProgramFrame);
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("resize", onResize, { passive: true });
  }
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibility);
  }

  let lastUpdateKey = `${initial.mood}|${initial.surface ?? ""}|${initial.sessionId ?? ""}|${initial.intensity ?? ""}`;
  return {
    update(next: ComposerAuraActionParams) {
      // Keep latest.signals fresh in-place without firing pushState/getComputedStyle on every streaming token!
      const key = `${next.mood}|${next.surface ?? ""}|${next.sessionId ?? ""}|${next.intensity ?? ""}`;
      const targetChanged = next.target !== currentTarget;
      latest = next;
      if (key === lastUpdateKey && !targetChanged) return;
      lastUpdateKey = key;
      ensureMounted(next);
    },
    destroy() {
      if (pageLayer) { pageLayer.destroy(); pageLayer = null; }
      stopWorldPoll();
      cancelRestart();
      stopProgram();
      dropDefaultLayer();
      restoreCanvasHome();
      geoObserver?.disconnect();
      if (observedTarget) observedTarget.removeEventListener("transitionend", onTargetTransitionEnd);
      stopWeird();
      unsub();
      unsubFeed();
      themeObserver?.disconnect();
      if (typeof window !== "undefined") window.removeEventListener("resize", onResize);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
      handle?.destroy();
      handle = null;
      currentTarget = null;
    },
  };
}
