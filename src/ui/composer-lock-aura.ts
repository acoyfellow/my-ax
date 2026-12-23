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
