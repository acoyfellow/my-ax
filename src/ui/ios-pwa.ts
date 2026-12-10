export type SharePayload = {
  readonly title?: string;
  readonly text?: string;
  readonly url?: string;
  readonly files?: File[];
};

type DocumentWithTransition = Document & {
  startViewTransition?: (callback: () => void | Promise<void>) => { finished?: Promise<void> };
};

let hapticLabelEl: HTMLLabelElement | null = null;
let hapticInputEl: HTMLInputElement | null = null;

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

export function isIosDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export function supportsIosHaptics(): boolean {
  if (typeof document === "undefined") return false;
  return isIosDevice() || typeof navigator !== "undefined" && typeof navigator.vibrate === "function";
}

export function supportsViewTransitions(): boolean {
  return typeof document !== "undefined" && typeof (document as DocumentWithTransition).startViewTransition === "function";
}

function ensureHapticSwitch(): HTMLLabelElement | null {
  if (typeof document === "undefined" || !document.body) return null;
  if (hapticLabelEl && hapticLabelEl.isConnected && hapticInputEl && hapticInputEl.isConnected) {
    return hapticLabelEl;
  }
  const id = "my-ax-ios-haptic-switch";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.id = id;
  input.setAttribute("switch", "");
  input.setAttribute("aria-hidden", "true");
  input.tabIndex = -1;
  input.style.cssText = "position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:-9999px;top:-9999px;";
  const label = document.createElement("label");
  label.htmlFor = id;
  label.setAttribute("aria-hidden", "true");
  label.style.cssText = "position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:-9999px;top:-9999px;";
  document.body.appendChild(input);
  document.body.appendChild(label);
  hapticInputEl = input;
  hapticLabelEl = label;
  return label;
}

export function triggerIosHaptic(enabled = true): boolean {
  if (!enabled || prefersReducedMotion() || typeof document === "undefined") return false;
  if (isIosDevice()) {
    const label = ensureHapticSwitch();
    if (!label) return false;
    try {
      label.click();
      return true;
    } catch {
      return false;
    }
  }
  if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
    try {
      return navigator.vibrate(10);
    } catch {
      return false;
    }
  }
  return false;
}

export function runViewTransition(callback: () => void | Promise<void>, enabled = true): void {
  if (!enabled || prefersReducedMotion() || !supportsViewTransitions()) {
    void callback();
    return;
  }
  try {
    (document as DocumentWithTransition).startViewTransition?.(callback);
  } catch {
    void callback();
  }
}

export function installIosEdgeSwipeBack(
  targetWindow: Window,
  onSwipeBack: () => void,
  options: { edgePx?: number; minDeltaX?: number; maxDeltaY?: number } = {},
): () => void {
  const edgePx = options.edgePx ?? 26;
  const minDeltaX = options.minDeltaX ?? 68;
  const maxDeltaY = options.maxDeltaY ?? 56;
  let tracking = false;
  let startX = 0;
  let startY = 0;

  const onTouchStart = (event: TouchEvent) => {
    if (event.touches.length !== 1) {
      tracking = false;
      return;
    }
    const touch = event.touches[0];
    if (!touch || touch.clientX > edgePx) {
      tracking = false;
      return;
    }
    tracking = true;
    startX = touch.clientX;
    startY = touch.clientY;
  };

  const onTouchEnd = (event: TouchEvent) => {
    if (!tracking) return;
    tracking = false;
    const touch = event.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - startX;
    const dy = Math.abs(touch.clientY - startY);
    if (dx >= minDeltaX && dy <= maxDeltaY && dx > dy * 1.5) {
      onSwipeBack();
    }
  };

  const onTouchCancel = () => {
    tracking = false;
  };

  targetWindow.addEventListener("touchstart", onTouchStart, { passive: true });
  targetWindow.addEventListener("touchend", onTouchEnd, { passive: true });
  targetWindow.addEventListener("touchcancel", onTouchCancel, { passive: true });

  return () => {
    targetWindow.removeEventListener("touchstart", onTouchStart);
    targetWindow.removeEventListener("touchend", onTouchEnd);
    targetWindow.removeEventListener("touchcancel", onTouchCancel);
  };
}

export async function shareNativeArtifact(payload: SharePayload): Promise<"shared" | "copied" | "unsupported"> {
  if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      if (payload.files && payload.files.length > 0 && typeof navigator.canShare === "function" && navigator.canShare({ files: payload.files })) {
        await navigator.share({ title: payload.title, text: payload.text, files: payload.files });
        return "shared";
      }
      await navigator.share({ title: payload.title, text: payload.text, url: payload.url });
      return "shared";
    } catch {
      return "unsupported";
    }
  }
  const fallback = [payload.title, payload.text, payload.url].filter(Boolean).join("\n");
  if (fallback && typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(fallback);
      return "copied";
    } catch {}
  }
  return "unsupported";
}
