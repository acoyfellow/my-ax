import { compileCosmicProgram, DEFAULT_COSMIC_SIGNALS, hashCosmicProgram, sampleCosmicPerimeter, type CosmicDrawFn, type CosmicSignals } from "./cosmic-program-runner";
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

export function composerAuraAction(canvas: HTMLCanvasElement, initial: ComposerAuraActionParams) {
  let handle: LockAuraHandle | null = null;
  let currentTarget: HTMLElement | null = null;
  let latest = initial;
  let weirdTimer: ReturnType<typeof setTimeout> | null = null;
  let lastWeirdMood: LockAuraMood | undefined;
  let progRaf = 0;
  let activeProgramSrc: string | null = null;
  let activeProgramFn: CosmicDrawFn | null = null;
  let progSlowFrames = 0;
  let progStartAt = 0;
  let progLastAt = 0;

  const stopProgram = () => {
    if (progRaf) {
      cancelAnimationFrame(progRaf);
      progRaf = 0;
    }
    if (progTimer) {
      clearTimeout(progTimer);
      progTimer = null;
    }
    targetFps = 30;
    lastStyledKey = "";
  };

  const loadProgram = (src: string, sessionId?: string | null) => {
    activeProgramSrc = src;
    progSlowFrames = 0;
    progStartAt = typeof performance !== "undefined" ? performance.now() : Date.now();
    progLastAt = progStartAt;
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
          if (!progRaf) progRaf = requestAnimationFrame(runProgramFrame);
        })
        .catch(() => { /* leave normal lock-aura active */ });
    }
  };

  // Zero-reflow geometry cache (updated ONLY by ResizeObserver / mount — never inside rAF!)
  let cachedGeo: { width: number; height: number; bt: number; bl: number; br: number; bb: number; rOuter: number } | null = null;
  let lastStyledKey = "";
  let geoObserver: ResizeObserver | null = null;
  let observedTarget: HTMLElement | null = null;
  let scrollPausedUntil = 0;
  let progTimer: ReturnType<typeof setTimeout> | null = null;
  let targetFps = 30; // Default smooth 30fps cap so chat typing/scrolling stays 100% unblocked
  let lastDrawnAt = 0;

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
  };

  const attachGeoObserver = (target: HTMLElement | null) => {
    if (target === observedTarget) return;
    geoObserver?.disconnect();
    observedTarget = target;
    refreshCachedGeo(target);
    if (target && typeof ResizeObserver !== "undefined") {
      geoObserver = new ResizeObserver(() => refreshCachedGeo(target));
      geoObserver.observe(target);
    }
  };

  const onAnyScroll = () => {
    scrollPausedUntil = (typeof performance !== "undefined" ? performance.now() : Date.now()) + 140;
  };
  if (typeof window !== "undefined") {
    window.addEventListener("scroll", onAnyScroll, { passive: true, capture: true });
  }

  const scheduleNextProgramFrame = () => {
    if (progRaf || progTimer) return;
    const minIntervalMs = Math.max(16, Math.round(1000 / targetFps));
    const waitMs = Math.max(0, minIntervalMs - ((typeof performance !== "undefined" ? performance.now() : Date.now()) - lastDrawnAt));
    if (waitMs > 4) {
      progTimer = setTimeout(() => {
        progTimer = null;
        if (!progRaf && activeProgramFn) progRaf = requestAnimationFrame(runProgramFrame);
      }, waitMs);
    } else {
      progRaf = requestAnimationFrame(runProgramFrame);
    }
  };

  const runProgramFrame = (now: number) => {
    progRaf = 0;
    const cfg = readAuraSettings(latest.sessionId);
    const target = latest.target;
    if (!target || !activeProgramFn || cfg.mode === "off" || (latest.surface === "hitl" && !cfg.wrapHitl)) {
      return;
    }
    // Pause automatically when tab is hidden or user is actively scrolling
    if (typeof document !== "undefined" && document.hidden) {
      scheduleNextProgramFrame();
      return;
    }
    if (now < scrollPausedUntil) {
      scheduleNextProgramFrame();
      return;
    }
    attachGeoObserver(target);
    const geo = cachedGeo;
    if (!geo) {
      scheduleNextProgramFrame();
      return;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dt = Math.min(0.05, Math.max(0.001, (now - (progLastAt || now)) / 1000));
    const t = (now - (progStartAt || now)) / 1000;
    progLastAt = now;
    lastDrawnAt = now;

    const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
    const pad = vw < 480 ? Math.max(14, Math.min(20, cfg.bleed)) : Math.max(20, cfg.bleed);
    const w = geo.width + pad * 2;
    const h = geo.height + pad * 2;
    // Cap DPR at 2x (56% fewer pixels than 3x on high-DPI phones with virtually identical sharpness)
    const dpr = Math.min(2, typeof devicePixelRatio === "number" ? devicePixelRatio : 1);
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const styleKey = `${w}x${h}@${pad},${geo.bt},${geo.bl}`;
    if (styleKey !== lastStyledKey) {
      lastStyledKey = styleKey;
      canvas.style.width = w + "px";
      canvas.style.height = h + "px";
      canvas.style.top = `-${pad + geo.bt}px`;
      canvas.style.left = `-${pad + geo.bl}px`;
      canvas.style.opacity = "1";
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const rx = pad + geo.bl * 0.5;
    const ry = pad + geo.bt * 0.5;
    const rw = Math.max(1, geo.width - (geo.bl + geo.br) * 0.5);
    const rh = Math.max(1, geo.height - (geo.bt + geo.bb) * 0.5);
    const r = Math.max(0, geo.rOuter - geo.bt * 0.5);
    const cornerK = cfg.cornerK ?? 1;
    const g = {
      rx, ry, rw, rh, r, cornerK, dpr,
      sample: (u: number) => sampleCosmicPerimeter(rx, ry, rw, rh, r, cornerK, u),
    };
    const startMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    try {
      const roomRead = latest.sessionId ? (cfg.lastReadBySession[latest.sessionId] ?? null) : cfg.lastRead;
      const mergedSignals: CosmicSignals = {
        ...DEFAULT_COSMIC_SIGNALS,
        mood: latest.mood,
        clefMood: roomRead?.mood ?? null,
        ...(latest.signals ?? {}),
      };
      activeProgramFn(ctx, g, t, dt, {
        intensity: latest.intensity ?? cfg.intensity,
        bleed: pad,
        cornerK,
        theme: detectTheme(),
        signals: mergedSignals,
      });
    } catch {
      activeProgramFn = null;
      return;
    }
    // Adaptive FPS governor: protect the main thread at all costs
    const elapsedMs = (typeof performance !== "undefined" ? performance.now() : Date.now()) - startMs;
    if (elapsedMs > 14) {
      progSlowFrames++;
      if (progSlowFrames >= 3) { activeProgramFn = null; return; }
    } else if (elapsedMs > 7) {
      progSlowFrames++;
      if (progSlowFrames >= 3) { targetFps = 12; progSlowFrames = 0; }
    } else if (elapsedMs > 3.5 && targetFps > 20) {
      progSlowFrames++;
      if (progSlowFrames >= 3) { targetFps = 20; progSlowFrames = 0; }
    } else {
      progSlowFrames = 0;
    }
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
    applyBleedInsets(canvas, bleed, latest.target);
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
    applyBleedInsets(canvas, bleed, latest.target);

    const hiddenForHitl = isHitl && !cfg.wrapHitl;
    canvas.style.opacity = hiddenForHitl || cfg.mode === "off" ? (cfg.mode === "off" && !isHitl ? "0.45" : "0") : "1";

    const resolved = hiddenForHitl
      ? { mood: "idle" as LockAuraMood, reducedMotion: true, intensity: 0 }
      : isHitl && cfg.mode === "auto"
        ? { mood: latest.mood, reducedMotion: false, intensity: Math.max(0.55, cfg.intensity) }
        : resolveAuraState(cfg, latest.mood, latest.sessionId);

    const progSrc = !hiddenForHitl && cfg.mode !== "off" && latest.surface !== "hitl" ? (cfg.program ?? null) : null;
    if (progSrc) {
      stopWeird();
      if (progSrc !== activeProgramSrc) {
        loadProgram(progSrc, latest.sessionId);
      }
      if (activeProgramFn) {
        handle?.setState({ mood: "idle", intensity: 0, reducedMotion: true, theme: detectTheme(), bleed });
        if (!progRaf) progRaf = requestAnimationFrame(runProgramFrame);
        return;
      }
    } else {
      activeProgramSrc = null;
      activeProgramFn = null;
      stopProgram();
    }
    if (cfg.mode === "weird" && !hiddenForHitl) {
      if (weirdTimer === null) stepWeird();
      return;
    }
    stopWeird();
    if (handle) {
      handle.setState({
        mood: resolved.mood,
        accent: undefined,
        intensity: latest.intensity ?? resolved.intensity,
        reducedMotion: resolved.reducedMotion,
        theme: detectTheme(),
        bleed,
      });
    }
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
    if (!handle || currentTarget !== params.target) {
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
        { target: params.target },
      );
    }
    pushState(cfg);
  };

  ensureMounted(initial);

  const unsub = subscribeAuraSettings(() => pushState(readAuraSettings(latest.sessionId)));
  let themeObserver: MutationObserver | null = null;
  if (typeof MutationObserver === "function" && typeof document !== "undefined") {
    themeObserver = new MutationObserver(() => pushState(readAuraSettings(latest.sessionId)));
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
  }
  const onResize = () => pushState(readAuraSettings(latest.sessionId));
  if (typeof window !== "undefined") {
    window.addEventListener("resize", onResize, { passive: true });
  }

  return {
    update(next: ComposerAuraActionParams) {
      ensureMounted(next);
    },
    destroy() {
      stopProgram();
      geoObserver?.disconnect();
      if (typeof window !== "undefined") window.removeEventListener("scroll", onAnyScroll, true);
      stopWeird();
      unsub();
      themeObserver?.disconnect();
      if (typeof window !== "undefined") window.removeEventListener("resize", onResize);
      handle?.destroy();
      handle = null;
      currentTarget = null;
    },
  };
}
