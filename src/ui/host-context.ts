import { activeAppDocument } from "./portal";

export type HostContextPayload = {
  width: number;
  height: number;
  theme: "light" | "dark";
  reducedMotion: boolean;
  highContrast: boolean;
  [key: string]: unknown;
};

export function readHostTheme(): "light" | "dark" {
  if (typeof document === "undefined") return "dark";
  try {
    return activeAppDocument().documentElement.classList.contains("light") ? "light" : "dark";
  } catch {
    return document.documentElement.classList.contains("light") ? "light" : "dark";
  }
}

function readMediaFlag(query: string): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  try {
    return window.matchMedia(query).matches;
  } catch {
    return false;
  }
}

export function readHostContext(el: Element | null, extra?: Record<string, unknown>): HostContextPayload {
  let width = 0;
  let height = 0;
  if (el && typeof el.getBoundingClientRect === "function") {
    const rect = el.getBoundingClientRect();
    width = Math.max(0, Math.round(rect.width));
    height = Math.max(0, Math.round(rect.height));
  }
  return {
    width,
    height,
    theme: readHostTheme(),
    reducedMotion: readMediaFlag("(prefers-reduced-motion: reduce)"),
    highContrast: readMediaFlag("(prefers-contrast: more)"),
    ...(extra ?? {}),
  };
}

export function sendHostContextChanged(win: Window | null | undefined, params: HostContextPayload): void {
  if (!win) return;
  try {
    win.postMessage(
      {
        jsonrpc: "2.0",
        method: "ui/notifications/host-context-changed",
        params,
      },
      "*",
    );
  } catch {}
}

export type ObserveHostContextOptions = {
  getExtra?: () => Record<string, unknown>;
  onChange?: (ctx: HostContextPayload) => void;
};

export function observeHostContext(
  iframe: HTMLIFrameElement,
  options: ObserveHostContextOptions = {},
): { push: (force?: boolean) => void; destroy: () => void } {
  let lastJson = "";
  let lastWin: Window | null = null;

  const push = (force = false) => {
    const ctx = readHostContext(iframe, options.getExtra?.());
    const win = iframe.contentWindow;
    const serialized = JSON.stringify(ctx);
    if (!force && win === lastWin && serialized === lastJson) return;
    lastWin = win;
    lastJson = serialized;
    sendHostContextChanged(win, ctx);
    options.onChange?.(ctx);
  };

  let ro: ResizeObserver | null = null;
  if (typeof ResizeObserver === "function") {
    ro = new ResizeObserver(() => push());
    ro.observe(iframe);
  }

  let mo: MutationObserver | null = null;
  if (typeof MutationObserver === "function" && typeof document !== "undefined") {
    mo = new MutationObserver(() => push());
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  }

  const mqls: Array<{ mql: MediaQueryList; handler: () => void }> = [];
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    for (const q of ["(prefers-reduced-motion: reduce)", "(prefers-contrast: more)"]) {
      try {
        const mql = window.matchMedia(q);
        const handler = () => push();
        if (typeof mql.addEventListener === "function") mql.addEventListener("change", handler);
        mqls.push({ mql, handler });
      } catch {}
    }
  }

  const onLoad = () => push(true);
  iframe.addEventListener("load", onLoad);

  return {
    push,
    destroy: () => {
      iframe.removeEventListener("load", onLoad);
      ro?.disconnect();
      mo?.disconnect();
      for (const { mql, handler } of mqls) {
        try {
          if (typeof mql.removeEventListener === "function") mql.removeEventListener("change", handler);
        } catch {}
      }
    },
  };
}

export function hostContextAction(node: HTMLIFrameElement, options: ObserveHostContextOptions = {}) {
  const handle = observeHostContext(node, options);
  handle.push(true);
  return {
    update(next: ObserveHostContextOptions = {}) {
      options = next;
      handle.push();
    },
    destroy() {
      handle.destroy();
    },
  };
}
