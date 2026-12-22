import { mountLockAura, type LockAuraHandle, type LockAuraMood } from "./vendor/lock-aura.js";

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
  if (typeof matchMedia === "function") {
    return matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  return "dark";
}

export interface ComposerAuraActionParams {
  target: HTMLElement | null;
  mood: LockAuraMood;
  intensity?: number;
}

export function composerAuraAction(canvas: HTMLCanvasElement, initial: ComposerAuraActionParams) {
  let handle: LockAuraHandle | null = null;
  let currentTarget: HTMLElement | null = null;
  let latest = initial;

  const ensureMounted = (params: ComposerAuraActionParams) => {
    latest = params;
    if (!params.target) return;
    if (handle && currentTarget === params.target) {
      handle.setState({
        mood: params.mood,
        intensity: params.intensity ?? (params.mood === "idle" ? 0.35 : 0.72),
        theme: detectTheme(),
      });
      return;
    }
    handle?.destroy();
    currentTarget = params.target;
    handle = mountLockAura(
      canvas,
      {
        mood: params.mood,
        intensity: params.intensity ?? (params.mood === "idle" ? 0.35 : 0.72),
        theme: detectTheme(),
        bleed: 6,
      },
      { target: params.target },
    );
  };

  ensureMounted(initial);

  let themeObserver: MutationObserver | null = null;
  if (typeof MutationObserver === "function" && typeof document !== "undefined") {
    themeObserver = new MutationObserver(() => {
      handle?.setState({ theme: detectTheme() });
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
  }

  return {
    update(next: ComposerAuraActionParams) {
      ensureMounted(next);
    },
    destroy() {
      themeObserver?.disconnect();
      themeObserver = null;
      handle?.destroy();
      handle = null;
      currentTarget = null;
    },
  };
}
