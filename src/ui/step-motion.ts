export const STEP_FLIP_DURATION_MS = 150;
export const STEP_FLIP_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
export const STEP_FLIP_MAX_DELTA_PX = 360;

export function computeFlipDelta(previousTop: number | undefined, currentTop: number): number {
  if (typeof previousTop !== "number" || !Number.isFinite(previousTop) || !Number.isFinite(currentTop)) {
    return 0;
  }
  const dy = previousTop - currentTop;
  if (Math.abs(dy) < 1 || Math.abs(dy) > STEP_FLIP_MAX_DELTA_PX) return 0;
  return dy;
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

export function stepFlip(node: HTMLElement): { destroy(): void } {
  if (typeof MutationObserver === "undefined") return { destroy() {} };

  let lastTops = new Map<HTMLElement, number>();
  let rafId: number | null = null;

  const collectRows = (): HTMLElement[] =>
    Array.from(node.querySelectorAll<HTMLElement>(".step-group > .step-row, .step-group > .msg-tools > .step-row"));

  const contentTop = (row: HTMLElement): number =>
    row.getBoundingClientRect().top + node.scrollTop;

  const snapshot = () => {
    const next = new Map<HTMLElement, number>();
    for (const row of collectRows()) {
      next.set(row, contentTop(row));
    }
    lastTops = next;
  };

  const playFlip = () => {
    rafId = null;
    const rows = collectRows();
    const reduced = prefersReducedMotion();
    const nextTops = new Map<HTMLElement, number>();
    for (const row of rows) {
      const currentTop = contentTop(row);
      nextTops.set(row, currentTop);
      if (reduced || row.matches(":hover")) continue;
      const dy = computeFlipDelta(lastTops.get(row), currentTop);
      if (dy !== 0 && typeof row.animate === "function") {
        row.animate(
          [{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }],
          { duration: STEP_FLIP_DURATION_MS, easing: STEP_FLIP_EASING },
        );
      }
    }
    lastTops = nextTops;
  };

  const scheduleFlip = () => {
    if (rafId !== null) return;
    rafId = requestAnimationFrame(playFlip);
  };

  snapshot();

  const observer = new MutationObserver(scheduleFlip);
  observer.observe(node, { childList: true, subtree: true });

  return {
    destroy() {
      observer.disconnect();
      if (rafId !== null) cancelAnimationFrame(rafId);
    },
  };
}
