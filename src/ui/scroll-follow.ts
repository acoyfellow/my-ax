export const FOLLOW_THRESHOLD_PX = 80;
export const POINTER_HOLD_RESUME_MS = 380;
export const SMOOTH_SCROLL_INSTANT_GAP_PX = 640;
export const SMOOTH_SCROLL_SNAP_EPSILON_PX = 0.75;
export const SMOOTH_SCROLL_DECAY_PER_MS = 0.018;

export type ScrollGeometry = { scrollHeight: number; clientHeight: number; scrollTop: number };

export function distanceFromBottom(geometry: ScrollGeometry): number {
  return geometry.scrollHeight - geometry.clientHeight - geometry.scrollTop;
}

export function isNearBottom(geometry: ScrollGeometry): boolean {
  return distanceFromBottom(geometry) < FOLLOW_THRESHOLD_PX;
}

export function computePointerAnchorDelta(anchorTop: number | null, currentTop: number | null): number {
  if (anchorTop === null || currentTop === null || !Number.isFinite(anchorTop) || !Number.isFinite(currentTop)) {
    return 0;
  }
  const delta = currentTop - anchorTop;
  return Math.abs(delta) >= 0.5 ? delta : 0;
}

export function computeSmoothScrollStep(
  currentTop: number,
  targetTop: number,
  dtMs: number,
  reducedMotion = false,
): { nextTop: number; done: boolean } {
  if (!Number.isFinite(currentTop) || !Number.isFinite(targetTop)) {
    return { nextTop: Math.max(0, Number.isFinite(targetTop) ? targetTop : 0), done: true };
  }
  const gap = targetTop - currentTop;
  if (reducedMotion || gap <= SMOOTH_SCROLL_SNAP_EPSILON_PX || gap > SMOOTH_SCROLL_INSTANT_GAP_PX) {
    return { nextTop: targetTop, done: true };
  }
  const clampedDt = Math.max(4, Math.min(50, Number.isFinite(dtMs) ? dtMs : 16));
  const factor = 1 - Math.exp(-clampedDt * SMOOTH_SCROLL_DECAY_PER_MS);
  const advance = Math.max(0.5, gap * factor);
  const nextTop = currentTop + advance;
  if (targetTop - nextTop <= SMOOTH_SCROLL_SNAP_EPSILON_PX) {
    return { nextTop: targetTop, done: true };
  }
  return { nextTop, done: false };
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

export type ScrollFollower = {
  following(): boolean;
  holdingPointer(): boolean;
  unread(): number;
  pin(): void;
  noteArrival(): void;
  dispose(): void;
};

export function createScrollFollower(element: HTMLElement, onChange: (state: { following: boolean; unread: number }) => void): ScrollFollower {
  let following = true;
  let unread = 0;
  let programmatic = false;
  let jumpRaf: number | null = null;
  let settleRaf: number | null = null;
  let lastChaseAt = 0;
  let pointerHoldTarget: HTMLElement | null = null;
  let pointerAnchorTop: number | null = null;
  let pointerResumeTimer: ReturnType<typeof setTimeout> | null = null;

  const publish = () => onChange({ following, unread });

  const clearPointerResume = () => {
    if (pointerResumeTimer !== null) {
      clearTimeout(pointerResumeTimer);
      pointerResumeTimer = null;
    }
  };

  const clearPointerHold = () => {
    clearPointerResume();
    pointerHoldTarget = null;
    pointerAnchorTop = null;
  };

  const cancelPendingJump = () => {
    if (jumpRaf !== null) {
      cancelAnimationFrame(jumpRaf);
      jumpRaf = null;
    }
    if (settleRaf !== null) {
      cancelAnimationFrame(settleRaf);
      settleRaf = null;
    }
    lastChaseAt = 0;
  };

  const finishProgrammatic = () => {
    if (settleRaf !== null) cancelAnimationFrame(settleRaf);
    settleRaf = requestAnimationFrame(() => {
      settleRaf = null;
      programmatic = false;
    });
  };

  const stepChase = (now: number) => {
    jumpRaf = null;
    if (!following || pointerHoldTarget) {
      lastChaseAt = 0;
      finishProgrammatic();
      return;
    }
    const targetTop = Math.max(0, element.scrollHeight - element.clientHeight);
    const dtMs = lastChaseAt > 0 ? now - lastChaseAt : 16;
    lastChaseAt = now;
    const { nextTop, done } = computeSmoothScrollStep(
      element.scrollTop,
      targetTop,
      dtMs,
      prefersReducedMotion(),
    );
    programmatic = true;
    element.scrollTop = nextTop;
    if (!done) {
      jumpRaf = requestAnimationFrame(stepChase);
      return;
    }
    lastChaseAt = 0;
    finishProgrammatic();
  };

  const jump = (instant = false) => {
    if (pointerHoldTarget) return;
    if (instant) {
      cancelPendingJump();
      programmatic = true;
      jumpRaf = requestAnimationFrame(() => {
        jumpRaf = null;
        if (following && !pointerHoldTarget) element.scrollTop = element.scrollHeight;
        finishProgrammatic();
      });
      return;
    }
    if (jumpRaf !== null) return;
    programmatic = true;
    jumpRaf = requestAnimationFrame(stepChase);
  };

  const anchorHoveredStep = () => {
    if (!pointerHoldTarget) return false;
    if (!pointerHoldTarget.isConnected) {
      clearPointerHold();
      return false;
    }
    const delta = computePointerAnchorDelta(pointerAnchorTop, pointerHoldTarget.getBoundingClientRect().top);
    if (delta !== 0) {
      programmatic = true;
      element.scrollTop += delta;
      pointerAnchorTop = pointerHoldTarget.getBoundingClientRect().top;
      finishProgrammatic();
    }
    return true;
  };

  const release = () => {
    cancelPendingJump();
    programmatic = false;
    if (!following) return;
    following = false;
    publish();
  };

  const onWheel = (event: WheelEvent) => {
    if (event.deltaY < 0) release();
  };

  const onTouchMove = () => {
    if (!isNearBottom(element)) release();
  };

  const onKey = (event: KeyboardEvent) => {
    if (["PageUp", "ArrowUp", "Home"].includes(event.key)) release();
  };

  const schedulePointerRelease = () => {
    if (!pointerHoldTarget || pointerResumeTimer !== null) return;
    pointerResumeTimer = setTimeout(() => {
      pointerResumeTimer = null;
      pointerHoldTarget = null;
      pointerAnchorTop = null;
      if (following) jump();
    }, POINTER_HOLD_RESUME_MS);
  };

  const onPointerOver = (event: PointerEvent) => {
    if (event.pointerType && event.pointerType !== "mouse" && event.pointerType !== "pen") return;
    const target = event.target as Element | null;
    const step = target?.closest?.(".step-row, .step-group") as HTMLElement | null;
    if (step && element.contains(step)) {
      clearPointerResume();
      cancelPendingJump();
      pointerHoldTarget = step;
      pointerAnchorTop = step.getBoundingClientRect().top;
    } else if (pointerHoldTarget) {
      schedulePointerRelease();
    }
  };

  const onPointerLeave = () => {
    schedulePointerRelease();
  };

  const onScroll = () => {
    if (programmatic) return;
    if (pointerHoldTarget && pointerHoldTarget.isConnected) {
      pointerAnchorTop = pointerHoldTarget.getBoundingClientRect().top;
    }
    const near = isNearBottom(element);
    if (near && !following) {
      following = true;
      unread = 0;
      publish();
    } else if (!near && following && !pointerHoldTarget) {
      release();
    }
  };

  const follow = () => {
    if (anchorHoveredStep()) return;
    if (following) jump();
  };

  const countArrivals = (records: MutationRecord[]) => {
    if (following) return;
    const arrived = records.reduce((total, record) => total + [...record.addedNodes].filter((node) => node.parentNode === element && node.nodeType === Node.ELEMENT_NODE).length, 0);
    if (arrived === 0) return;
    unread += arrived;
    publish();
  };

  const mutations = new MutationObserver((records) => {
    countArrivals(records);
    follow();
  });
  const resizes = new ResizeObserver(follow);

  element.addEventListener("wheel", onWheel, { passive: true });
  element.addEventListener("touchmove", onTouchMove, { passive: true });
  element.addEventListener("keydown", onKey);
  element.addEventListener("scroll", onScroll, { passive: true });
  element.addEventListener("pointerover", onPointerOver, { passive: true });
  element.addEventListener("pointerleave", onPointerLeave, { passive: true });
  mutations.observe(element, { childList: true, subtree: true, characterData: true });
  resizes.observe(element);

  return {
    following: () => following,
    holdingPointer: () => Boolean(pointerHoldTarget),
    unread: () => unread,
    pin() {
      clearPointerHold();
      following = true;
      unread = 0;
      jump(true);
      publish();
    },
    noteArrival() {
      if (following) return;
      publish();
    },
    dispose() {
      clearPointerHold();
      cancelPendingJump();
      mutations.disconnect();
      resizes.disconnect();
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("touchmove", onTouchMove);
      element.removeEventListener("keydown", onKey);
      element.removeEventListener("scroll", onScroll);
      element.removeEventListener("pointerover", onPointerOver);
      element.removeEventListener("pointerleave", onPointerLeave);
    },
  };
}
