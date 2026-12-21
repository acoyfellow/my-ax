import { keyboardInset, resolveAppliedKeyboardInset } from "./web/keyboard-inset";
import { recordWebReceipt, webFeatures } from "./web-platform.svelte";

type VirtualKeyboardLike = EventTarget & { overlaysContent: boolean; boundingRect?: { height: number } };

function deepActiveElement(): Element | null {
  if (typeof document === "undefined") return null;
  let el: Element | null = document.activeElement;
  while (el && (el as HTMLElement).shadowRoot?.activeElement) {
    el = (el as HTMLElement).shadowRoot!.activeElement;
  }
  return el;
}

function isEditableFocused(): boolean {
  const el = deepActiveElement() as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (el as HTMLInputElement).type?.toLowerCase() ?? "text";
    return !["button", "submit", "reset", "checkbox", "radio", "file", "range", "color"].includes(type);
  }
  return el.isContentEditable === true;
}

export function startKeyboardInset(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") return () => {};
  let reported = false;
  let lastFocusInAt: number | null = null;
  const root = document.documentElement;
  let blurTimers: Array<ReturnType<typeof setTimeout>> = [];
  let focusTimers: Array<ReturnType<typeof setTimeout>> = [];

  const clearBlurTimers = () => {
    for (const t of blurTimers) clearTimeout(t);
    blurTimers = [];
  };

  const clearFocusTimers = () => {
    for (const t of focusTimers) clearTimeout(t);
    focusTimers = [];
  };

  const apply = (virtualKeyboard: VirtualKeyboardLike | null) => {
    const viewport = window.visualViewport;
    const rawInset = keyboardInset({
      virtualKeyboardHeight: virtualKeyboard?.boundingRect?.height ?? null,
      layoutViewportHeight: window.innerHeight,
      visualViewportHeight: viewport ? viewport.height : null,
      visualViewportOffsetTop: viewport ? viewport.offsetTop : null,
    });
    const inset = resolveAppliedKeyboardInset({
      rawInset,
      editableFocused: isEditableFocused(),
      msSinceFocusIn: lastFocusInAt === null ? null : Date.now() - lastFocusInAt,
    });
    root.style.setProperty("--keyboard-inset", `${inset}px`);
    if (inset > 0 && !reported) {
      reported = true;
      recordWebReceipt("virtualKeyboard", `Moved the input bar above the keyboard (${inset} px)`);
    }
  };

  const stop = $effect.root(() => {
    $effect(() => {
      if (!webFeatures.virtualKeyboard) {
        const vk = "virtualKeyboard" in navigator ? (navigator as unknown as { virtualKeyboard: VirtualKeyboardLike }).virtualKeyboard : null;
        if (vk) vk.overlaysContent = false;
        clearBlurTimers();
        clearFocusTimers();
        root.style.setProperty("--keyboard-inset", "0px");
        return;
      }
      const vk = "virtualKeyboard" in navigator ? (navigator as unknown as { virtualKeyboard: VirtualKeyboardLike }).virtualKeyboard : null;
      if (vk) vk.overlaysContent = true;

      const handler = () => apply(vk);
      const onFocusIn = () => {
        if (!isEditableFocused()) return;
        lastFocusInAt = Date.now();
        clearBlurTimers();
        clearFocusTimers();
        handler();
        for (const delay of [60, 180, 380]) {
          focusTimers.push(setTimeout(handler, delay));
        }
      };
      const onFocusOut = () => {
        clearFocusTimers();
        clearBlurTimers();
        for (const delay of [120, 320, 650]) {
          blurTimers.push(setTimeout(() => {
            if (!isEditableFocused()) {
              lastFocusInAt = null;
              handler();
            }
          }, delay));
        }
      };
      const onVisibility = () => {
        if (!document.hidden) handler();
      };

      if (vk) vk.addEventListener("geometrychange", handler);
      const viewport = window.visualViewport;
      if (viewport) {
        viewport.addEventListener("resize", handler);
        viewport.addEventListener("scroll", handler);
      }
      window.addEventListener("resize", handler);
      window.addEventListener("orientationchange", handler);
      document.addEventListener("focusin", onFocusIn, true);
      document.addEventListener("focusout", onFocusOut, true);
      document.addEventListener("visibilitychange", onVisibility);

      // Sync immediately in case an input is already focused on mount.
      handler();

      return () => {
        clearBlurTimers();
        clearFocusTimers();
        if (vk) vk.removeEventListener("geometrychange", handler);
        if (viewport) {
          viewport.removeEventListener("resize", handler);
          viewport.removeEventListener("scroll", handler);
        }
        window.removeEventListener("resize", handler);
        window.removeEventListener("orientationchange", handler);
        document.removeEventListener("focusin", onFocusIn, true);
        document.removeEventListener("focusout", onFocusOut, true);
        document.removeEventListener("visibilitychange", onVisibility);
      };
    });
  });
  return stop;
}
