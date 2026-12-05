export const STEP_FLIP_DURATION_MS = 180;
export const STEP_ENTER_DURATION_MS = 190;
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

export function stepRowFingerprint(row: {
  toolId?: string | null;
  beatId?: string | null;
  stepKind?: string | null;
  summaryText?: string | null;
}): string {
  if (row.toolId) return `tool:${row.toolId}`;
  if (row.beatId) return `beat:${row.beatId}`;
  const kind = (row.stepKind || "step").trim();
  const text = (row.summaryText || "").replace(/\s+/g, " ").trim().slice(0, 48);
  return `${kind}:${text}`;
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

function readRowFingerprint(row: HTMLElement): string {
  return stepRowFingerprint({
    toolId: row.getAttribute("data-tool-id"),
    beatId: row.getAttribute("data-beat-id"),
    stepKind: row.getAttribute("data-step") || (row.classList.contains("layer-beat") ? "layer" : "step"),
    summaryText: (row.querySelector(".step-row__summary") ?? row).textContent,
  });
}

export function stepFlip(node: HTMLElement): { destroy(): void } {
  if (typeof MutationObserver === "undefined") return { destroy() {} };

  let lastTops = new Map<HTMLElement, number>();
  let seenFingerprints = new Set<string>();
  let seeded = false;
  let lastSearch = typeof location !== "undefined" ? location.search : "";
  let rafId: number | null = null;

  const collectRows = (): HTMLElement[] =>
    Array.from(
      node.querySelectorAll<HTMLElement>(
        ".step-group > .step-row, .step-group > .msg-tools > .step-row, .layer-trace__list > .layer-beat",
      ),
    );

  const contentTop = (row: HTMLElement): number =>
    row.getBoundingClientRect().top + node.scrollTop;

  const snapshot = () => {
    const next = new Map<HTMLElement, number>();
    const rows = collectRows();
    for (const row of rows) {
      next.set(row, contentTop(row));
      seenFingerprints.add(readRowFingerprint(row));
    }
    lastTops = next;
    if (rows.length > 0) seeded = true;
  };

  const animateEntrance = (row: HTMLElement) => {
    if (typeof row.animate !== "function") return;
    const targetHeight = Math.round(row.getBoundingClientRect().height);
    if (targetHeight <= 0 || targetHeight > 220) {
      row.animate(
        [
          { opacity: 0, transform: "translateY(6px)" },
          { opacity: 1, transform: "translateY(0)" },
        ],
        { duration: STEP_ENTER_DURATION_MS, easing: STEP_FLIP_EASING },
      );
      return;
    }
    row.animate(
      [
        { height: "0px", opacity: 0, transform: "translateY(6px)", overflow: "hidden" },
        { height: `${targetHeight}px`, opacity: 1, transform: "translateY(0)", overflow: "hidden" },
      ],
      { duration: STEP_ENTER_DURATION_MS, easing: STEP_FLIP_EASING },
    );
  };

  const playFlip = () => {
    rafId = null;
    const currentSearch = typeof location !== "undefined" ? location.search : "";
    if (currentSearch !== lastSearch) {
      lastSearch = currentSearch;
      seenFingerprints = new Set();
      seeded = false;
      snapshot();
      return;
    }
    const rows = collectRows();
    if (!seeded) {
      snapshot();
      return;
    }
    const reduced = prefersReducedMotion();
    const nextTops = new Map<HTMLElement, number>();
    const newlyInserted: HTMLElement[] = [];
    for (const row of rows) {
      const fp = readRowFingerprint(row);
      const isNewElement = !lastTops.has(row);
      const isUnseen = !seenFingerprints.has(fp);
      seenFingerprints.add(fp);
      const currentTop = contentTop(row);
      nextTops.set(row, currentTop);
      if (reduced || row.matches(":hover")) continue;
      if (isNewElement && isUnseen) {
        newlyInserted.push(row);
        continue;
      }
      const dy = computeFlipDelta(lastTops.get(row), currentTop);
      if (dy !== 0 && typeof row.animate === "function") {
        row.animate(
          [{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }],
          { duration: STEP_FLIP_DURATION_MS, easing: STEP_FLIP_EASING },
        );
      }
    }
    if (!reduced && newlyInserted.length > 0 && newlyInserted.length <= 4) {
      for (const row of newlyInserted) animateEntrance(row);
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
