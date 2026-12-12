// Zero-collapse composer auto-grow.
//
// The previous implementation measured the live <textarea> by writing
// `style.height = "auto"` and reading `scrollHeight` on every keystroke. On iOS
// WebKit that collapses the *focused* element for one layout pass, which makes
// the visual viewport re-anchor and the chat log visibly bounce while typing.
//
// This module never resets the live textarea's height. It measures on a hidden,
// off-screen mirror textarea that copies the live element's text metrics and
// width, then writes the clamped height to the live element only when it
// actually changes. Everything here is DOM-light and unit-testable with fakes.

export const COMPOSER_MAX_HEIGHT_PX = 168;
export const DEFAULT_LINE_HEIGHT_PX = 24;

/** Style properties that affect how text wraps / how tall a textarea's content is. */
export const MIRRORED_STYLE_PROPS = [
  "box-sizing",
  "width",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "font-variant",
  "font-stretch",
  "font-feature-settings",
  "line-height",
  "letter-spacing",
  "word-spacing",
  "text-transform",
  "text-indent",
  "text-rendering",
  "tab-size",
  "white-space",
  "word-break",
  "overflow-wrap",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
  "border-top-style",
  "border-right-style",
  "border-bottom-style",
  "border-left-style",
] as const;

export type StyleReader = {
  readonly lineHeight: string;
  readonly paddingTop: string;
  readonly paddingBottom: string;
  readonly fontWeight?: string;
  readonly fontSize?: string;
  readonly fontFamily?: string;
  getPropertyValue(prop: string): string;
};

export type LineMetrics = {
  readonly lineHeight: number;
  readonly padY: number;
  readonly singleLineHeight: number;
};

export function readLineMetrics(cs: Pick<StyleReader, "lineHeight" | "paddingTop" | "paddingBottom">): LineMetrics {
  const lh = parseFloat(cs.lineHeight);
  const lineHeight = Number.isFinite(lh) && lh > 0 ? lh : DEFAULT_LINE_HEIGHT_PX;
  const pt = parseFloat(cs.paddingTop);
  const pb = parseFloat(cs.paddingBottom);
  const padY = (Number.isFinite(pt) ? pt : 0) + (Number.isFinite(pb) ? pb : 0);
  return { lineHeight, padY, singleLineHeight: lineHeight + padY };
}

/** Clamp a measured content height into [singleLineHeight, max]. */
export function clampComposerHeight(measured: number, singleLineHeight: number, max = COMPOSER_MAX_HEIGHT_PX): number {
  const m = Number.isFinite(measured) ? measured : 0;
  const floor = Math.min(singleLineHeight, max);
  return Math.min(Math.max(m, floor), max);
}

/**
 * Pure fallback when no DOM measurement is possible: estimate the height from
 * explicit newlines and an optional measured single-line text width.
 */
export function estimateComposerHeight(input: {
  readonly text: string;
  readonly metrics: LineMetrics;
  readonly textWidthPx?: number | null;
  readonly slotWidthPx?: number | null;
  readonly max?: number;
}): number {
  const { text, metrics } = input;
  let lines: number;
  if (text.includes("\n")) {
    lines = text.split("\n").length;
  } else if (input.textWidthPx != null && input.slotWidthPx && input.slotWidthPx > 0) {
    lines = Math.max(1, Math.ceil(input.textWidthPx / input.slotWidthPx));
  } else {
    lines = 1;
  }
  return clampComposerHeight(lines * metrics.lineHeight + metrics.padY, metrics.singleLineHeight, input.max);
}

type HeightTarget = { style: { height: string } };

/**
 * Write a px height only when it differs from the current inline value. Never
 * writes "auto" or an empty string, so the live element never collapses.
 * Returns true when a write happened.
 */
export function applyComposerHeight(el: HeightTarget, px: number): boolean {
  const next = `${Math.round(px * 100) / 100}px`;
  if (el.style.height === next) return false;
  el.style.height = next;
  return true;
}

// ---------------------------------------------------------------------------
// Mirror measurer
// ---------------------------------------------------------------------------

export type MirrorElement = {
  value: string;
  scrollHeight: number;
  style: { cssText: string; height: string; setProperty(prop: string, value: string): void };
  setAttribute(name: string, value: string): void;
  remove(): void;
  tabIndex: number;
};

export type MirrorDocument = {
  createElement(tag: "textarea"): MirrorElement;
  body: { appendChild(el: MirrorElement): unknown } | null;
};

const MIRROR_BASE_CSS = [
  "position:fixed",
  "top:0",
  "left:-10000px",
  "visibility:hidden",
  "pointer-events:none",
  "overflow:hidden",
  "resize:none",
  "min-height:0",
  "max-height:none",
  "height:0",
  "margin:0",
  "z-index:-1",
].join(";");

export type MirrorMeasurer = {
  /** Content height (scrollHeight) that `text` needs at the live element's width and style. */
  measure(cs: StyleReader, text: string): number | null;
  destroy(): void;
};

export function createMirrorMeasurer(getDoc: () => MirrorDocument | null | undefined): MirrorMeasurer {
  let mirror: MirrorElement | null = null;
  const ensure = (): MirrorElement | null => {
    if (mirror) return mirror;
    const doc = getDoc();
    if (!doc || !doc.body) return null;
    const el = doc.createElement("textarea");
    el.setAttribute("aria-hidden", "true");
    el.setAttribute("data-composer-mirror", "1");
    el.tabIndex = -1;
    el.style.cssText = MIRROR_BASE_CSS;
    doc.body.appendChild(el);
    mirror = el;
    return el;
  };
  return {
    measure(cs, text) {
      const el = ensure();
      if (!el) return null;
      for (const prop of MIRRORED_STYLE_PROPS) {
        const v = cs.getPropertyValue(prop);
        if (v) el.style.setProperty(prop, v);
      }
      // Height belongs to the off-screen mirror only; the live textarea is untouched.
      el.style.height = "0px";
      el.value = text;
      const h = el.scrollHeight;
      return Number.isFinite(h) ? h : null;
    },
    destroy() {
      mirror?.remove();
      mirror = null;
    },
  };
}

// ---------------------------------------------------------------------------
// Canvas text-width measurer (used for the multiline collapse hysteresis)
// ---------------------------------------------------------------------------

type Canvas2D = { font: string; measureText(text: string): { width: number } };

export function createTextWidthMeasurer(makeContext: () => Canvas2D | null) {
  let ctx: Canvas2D | null = null;
  let tried = false;
  return (cs: Pick<StyleReader, "fontWeight" | "fontSize" | "fontFamily">, text: string): number | null => {
    if (!ctx && !tried) {
      tried = true;
      ctx = makeContext();
    }
    if (!ctx) return null;
    ctx.font = `${cs.fontWeight ?? ""} ${cs.fontSize ?? ""} ${cs.fontFamily ?? ""}`.trim();
    return ctx.measureText(text).width;
  };
}

export function browserCanvasContext(): Canvas2D | null {
  if (typeof document === "undefined") return null;
  try {
    return document.createElement("canvas").getContext("2d");
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Composer sizer: one measurement pass for Chat.svelte's autoGrow()
// ---------------------------------------------------------------------------

export type ComposerMeasurement = {
  readonly metrics: LineMetrics;
  /** Content height the text needs (mirror scrollHeight, or a pure estimate). */
  readonly contentHeight: number;
  /** Single-line rendered text width, or null when multi-line / unmeasurable. */
  readonly textWidthPx: number | null;
  /** Final clamped px height to apply to the live textarea. */
  readonly height: number;
};

export type ComposerSizerDeps<E> = {
  readonly getStyle: (el: E) => StyleReader;
  readonly getDoc: () => MirrorDocument | null | undefined;
  readonly makeCanvas: () => Canvas2D | null;
  readonly max?: number;
};

export function createComposerSizer<E>(deps: ComposerSizerDeps<E>) {
  const mirror = createMirrorMeasurer(deps.getDoc);
  const textWidth = createTextWidthMeasurer(deps.makeCanvas);
  return {
    measure(el: E, text: string, slotWidthPx: number | null): ComposerMeasurement {
      const cs = deps.getStyle(el);
      const metrics = readLineMetrics(cs);
      const textWidthPx = text && !text.includes("\n") ? textWidth(cs, text) : null;
      const contentHeight =
        mirror.measure(cs, text) ??
        estimateComposerHeight({ text, metrics, textWidthPx, slotWidthPx, max: deps.max });
      return { metrics, contentHeight, textWidthPx, height: clampComposerHeight(contentHeight, metrics.singleLineHeight, deps.max) };
    },
    destroy() {
      mirror.destroy();
    },
  };
}

/** Browser wiring for createComposerSizer. Safe to call during SSR (measures fall back to estimates). */
export function createBrowserComposerSizer() {
  return createComposerSizer<HTMLTextAreaElement>({
    getStyle: (el) => getComputedStyle(el),
    getDoc: () => (typeof document === "undefined" ? null : (document as unknown as MirrorDocument)),
    makeCanvas: browserCanvasContext,
  });
}
