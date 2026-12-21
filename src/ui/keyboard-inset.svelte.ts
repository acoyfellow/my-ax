import { keyboardInset } from "./web/keyboard-inset";
import { recordWebReceipt, webFeatures } from "./web-platform.svelte";

type VirtualKeyboardLike = EventTarget & { overlaysContent: boolean; boundingRect?: { height: number } };

function isEditableFocused(): boolean {
  if (typeof document === "undefined") return false;
  const el = document.activeElement as HTMLElement | null;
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
  const root = document.documentElement;
  let blurTimers: Array<ReturnType<typeof setTimeout>> = [];

  const clearBlurTimers = () => {
    for (const t of blurTimers) clearTimeout(t);
    blurTimers = [];
  };

  const apply = (virtualKeyboard: VirtualKeyboardLike | null) => {
    const viewport = window.visualViewport;
    let inset = keyboardInset({
      virtualKeyboardHeight: virtualKeyboard?.boundingRect?.height ?? null,
      layoutViewportHeight: window.innerHeight,
      visualViewportHeight: viewport ? viewport.height : null,
      visualViewportOffsetTop: viewport ? viewport.offsetTop : null,
    });
    if (inset > 0 && !isEditableFocused()) {
      inset = 0;
    }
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
        root.style.setProperty("--keyboard-inset", "0px");
        return;
      }
      const vk = "virtualKeyboard" in navigator ? (navigator as unknown as { virtualKeyboard: VirtualKeyboardLike }).virtualKeyboard : null;
      if (vk) vk.overlaysContent = true;

      const handler = () => apply(vk);
      const onFocusOut = () => {
        clearBlurTimers();
        blurTimers.push(setTimeout(handler, 120));
        blurTimers.push(setTimeout(handler, 320));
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
      document.addEventListener("focusout", onFocusOut, true);
      document.addEventListener("visibilitychange", onVisibility);

      return () => {
        clearBlurTimers();
        if (vk) vk.removeEventListener("geometrychange", handler);
        if (viewport) {
          viewport.removeEventListener("resize", handler);
          viewport.removeEventListener("scroll", handler);
        }
        window.removeEventListener("resize", handler);
        document.removeEventListener("focusout", onFocusOut, true);
        document.removeEventListener("visibilitychange", onVisibility);
      };
    });
  });
  return stop;
}
