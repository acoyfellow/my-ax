export const FOLLOW_THRESHOLD_PX = 220;
export const REPIN_THRESHOLD_PX = 48;
export const TOUCH_UPWARD_DRAG_PX = 6;
export const MOMENTUM_COOLDOWN_MS = 450;
export const PROGRAMMATIC_SETTLE_MS = 48;
export const PIN_SETTLE_MS = 450;
export const POINTER_HOLD_RESUME_MS = 380;
export const SMOOTH_SCROLL_INSTANT_GAP_PX = 240;
export const SMOOTH_SCROLL_SNAP_EPSILON_PX = 0.75;
export const SMOOTH_SCROLL_DECAY_PER_MS = 0.06;

export type ScrollGeometry = { scrollHeight: number; clientHeight: number; scrollTop: number };

export function distanceFromBottom(geometry: ScrollGeometry): number {
  return geometry.scrollHeight - geometry.clientHeight - geometry.scrollTop;
}

export function isNearBottom(geometry: ScrollGeometry): boolean {
  return distanceFromBottom(geometry) < FOLLOW_THRESHOLD_PX;
}

export function isAtRepinBottom(geometry: ScrollGeometry): boolean {
  return distanceFromBottom(geometry) <= REPIN_THRESHOLD_PX;
}

export function isTouchDraggingUp(startY: number, lastY: number, currentY: number): boolean {
  if (!Number.isFinite(startY) || !Number.isFinite(lastY) || !Number.isFinite(currentY)) return false;
  return currentY - startY >= TOUCH_UPWARD_DRAG_PX || currentY - lastY >= 4;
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
  touching(): boolean;
  unread(): number;
  pin(options?: { settleMs?: number }): void;
  followIfPinned(instant?: boolean): void;
  snapToBottom(options?: { settleMs?: number }): void;
  preserveFromBottom(fromBottom: number): void;
  adjustScrollTop(nextTop: number, options?: { onlyWhenFollowing?: boolean }): void;
  noteArrival(): void;
  dispose(): void;
};

export function createScrollFollower(
  element: HTMLElement,
  onChange: (state: { following: boolean; unread: number }) => void,
  options?: { now?: () => number },
): ScrollFollower {
  const clock = options?.now ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
  let following = true;
  let unread = 0;
  let jumpRaf: number | null = null;
  let lastChaseAt = 0;
  let pointerHoldTarget: HTMLElement | null = null;
  let pointerAnchorTop: number | null = null;
  let pointerResumeTimer: ReturnType<typeof setTimeout> | null = null;

  let touchActive = false;
  let touchStartY: number | null = null;
  let lastTouchY: number | null = null;
  let touchDraggedUp = false;
  let touchEndCooldownUntil = 0;

  let lastScrollTop = element.scrollTop;
  let lastProgrammaticTarget: number | null = null;
  let programmaticUntil = 0;
  let pinSettleUntil = 0;
  const previousOverflowAnchor = element.style?.overflowAnchor ?? "";
  if (element.style) element.style.overflowAnchor = "none";

  const publish = () => onChange({ following, unread });

  const maxScrollTop = () => Math.max(0, element.scrollHeight - element.clientHeight);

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
    lastChaseAt = 0;
  };

  const writeScrollTop = (nextTop: number, forceAuto = false): boolean => {
    const clamped = Math.max(0, Math.min(nextTop, maxScrollTop()));
    if (Math.abs(element.scrollTop - clamped) <= 0.5) return false;
    lastProgrammaticTarget = clamped;
    programmaticUntil = clock() + PROGRAMMATIC_SETTLE_MS;
    lastScrollTop = clamped;
    if (forceAuto && element.style) {
      const previousBehavior = element.style.scrollBehavior;
      element.style.scrollBehavior = "auto";
      element.scrollTop = clamped;
      element.style.scrollBehavior = previousBehavior;
    } else {
      element.scrollTop = clamped;
    }
    return true;
  };

  const stepChase = (now: number) => {
    jumpRaf = null;
    if (!following || pointerHoldTarget || touchActive) {
      lastChaseAt = 0;
      return;
    }
    const targetTop = maxScrollTop();
    if (targetTop - element.scrollTop <= SMOOTH_SCROLL_SNAP_EPSILON_PX) {
      writeScrollTop(targetTop);
      lastChaseAt = 0;
      return;
    }
    const dtMs = lastChaseAt > 0 ? now - lastChaseAt : 16;
    lastChaseAt = now;
    const { nextTop, done } = computeSmoothScrollStep(
      element.scrollTop,
      targetTop,
      dtMs,
      prefersReducedMotion(),
    );
    writeScrollTop(nextTop);
    if (!done && following && !touchActive && !pointerHoldTarget) {
      jumpRaf = requestAnimationFrame(stepChase);
      return;
    }
    lastChaseAt = 0;
  };

  const jump = (instant = false) => {
    if (!following || pointerHoldTarget || touchActive) return;
    if (instant) {
      cancelPendingJump();
      jumpRaf = requestAnimationFrame(() => {
        jumpRaf = null;
        if (following && !pointerHoldTarget && !touchActive) {
          writeScrollTop(maxScrollTop(), true);
        }
      });
      return;
    }
    if (maxScrollTop() - element.scrollTop <= 0.5) return;
    if (jumpRaf !== null) return;
    jumpRaf = requestAnimationFrame(stepChase);
  };

  const anchorHoveredStep = () => {
    if (!pointerHoldTarget || touchActive) return false;
    if (!pointerHoldTarget.isConnected) {
      clearPointerHold();
      return false;
    }
    const delta = computePointerAnchorDelta(pointerAnchorTop, pointerHoldTarget.getBoundingClientRect().top);
    if (delta !== 0) {
      writeScrollTop(element.scrollTop + delta, true);
      pointerAnchorTop = pointerHoldTarget.getBoundingClientRect().top;
    }
    return true;
  };

  const release = () => {
    cancelPendingJump();
    lastProgrammaticTarget = null;
    programmaticUntil = 0;
    pinSettleUntil = 0;
    if (!following) return;
    following = false;
    publish();
  };

  const onWheel = (event: WheelEvent) => {
    if (event.deltaY < 0) release();
  };

  let scrollbarDrag = false;
  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    // Detect clicking/dragging the vertical scrollbar track/thumb.
    const rect = typeof element.getBoundingClientRect === "function" ? element.getBoundingClientRect() : null;
    if (rect && element.clientWidth > 0 && event.clientX >= rect.left + element.clientWidth) {
      scrollbarDrag = true;
    }
  };
  const onPointerUp = () => {
    scrollbarDrag = false;
  };

  const onTouchStart = (event: TouchEvent) => {
    touchActive = true;
    touchDraggedUp = false;
    cancelPendingJump();
    const touch = event.touches?.[0];
    touchStartY = touch ? touch.clientY : null;
    lastTouchY = touchStartY;
    lastScrollTop = element.scrollTop;
  };

  const onTouchMove = (event: TouchEvent) => {
    touchActive = true;
    cancelPendingJump();
    const touch = event.touches?.[0];
    if (touch) {
      const y = touch.clientY;
      if (touchStartY === null) {
        touchStartY = y;
        lastTouchY = y;
      }
      // Unlock ONLY on a real upward drag (pulling content up >= 6px), NEVER just !isNearBottom.
      if (isTouchDraggingUp(touchStartY, lastTouchY ?? y, y)) {
        touchDraggedUp = true;
        release();
      } else if (lastTouchY !== null && y < lastTouchY - 4) {
        touchDraggedUp = false;
      }
      lastTouchY = y;
    }
  };

  const onTouchEnd = () => {
    touchActive = false;
    touchStartY = null;
    lastTouchY = null;
    if (touchDraggedUp) {
      touchEndCooldownUntil = clock() + MOMENTUM_COOLDOWN_MS;
      release();
      return;
    }
    if (following) jump();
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
      if (following && !touchActive) jump();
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
    const now = clock();
    const currentTop = element.scrollTop;
    const prevTop = lastScrollTop;
    lastScrollTop = currentTop;

    if (element.scrollHeight <= element.clientHeight + 2) {
      lastProgrammaticTarget = null;
      programmaticUntil = 0;
      return;
    }

    if (following && !touchActive && !pointerHoldTarget && now <= pinSettleUntil) {
      const target = maxScrollTop();
      if (target - currentTop > 1) writeScrollTop(target, true);
      return;
    }

    const inProgrammatic = now <= programmaticUntil && lastProgrammaticTarget !== null;
    if (inProgrammatic) {
      if (Math.abs(currentTop - lastProgrammaticTarget!) <= 2) {
        return;
      }
      lastProgrammaticTarget = null;
      programmaticUntil = 0;
    }

    if (pointerHoldTarget && pointerHoldTarget.isConnected) {
      pointerAnchorTop = pointerHoldTarget.getBoundingClientRect().top;
    }

    if (touchActive) {
      return;
    }

    if (following) {
      // Scrollbar thumb dragged upward explicitly unlocks.
      if (scrollbarDrag && currentTop < prevTop - 1) {
        release();
        return;
      }
      // Otherwise never unlock from layout shifts, collapses, or rubber-band bounce.
      if (jumpRaf === null && !isNearBottom(element) && !pointerHoldTarget) {
        jump();
      }
      return;
    }

    const movingDown = currentTop >= prevTop;
    const pastCooldown = now >= touchEndCooldownUntil;
    const dist = distanceFromBottom(element);
    if (
      movingDown &&
      isAtRepinBottom(element) &&
      (!touchDraggedUp || (pastCooldown && dist <= 4))
    ) {
      touchDraggedUp = false;
      following = true;
      unread = 0;
      publish();
    }
  };

  const follow = () => {
    if (touchActive) return;
    if (anchorHoveredStep()) return;
    if (following) jump(clock() <= pinSettleUntil);
  };

  const countArrivals = (records: MutationRecord[]) => {
    if (following) return;
    const arrived = records.reduce(
      (total, record) =>
        total +
        [...record.addedNodes].filter((node) => node.parentNode === element && node.nodeType === Node.ELEMENT_NODE).length,
      0,
    );
    if (arrived === 0) return;
    unread += arrived;
    publish();
  };

  const mutations =
    typeof MutationObserver !== "undefined"
      ? new MutationObserver((records) => {
          countArrivals(records);
          if (following && !touchActive) follow();
        })
      : null;
  const resizes = typeof ResizeObserver !== "undefined" ? new ResizeObserver(follow) : null;

  element.addEventListener("wheel", onWheel, { passive: true });
  element.addEventListener("touchstart", onTouchStart, { passive: true });
  element.addEventListener("touchmove", onTouchMove, { passive: true });
  element.addEventListener("touchend", onTouchEnd, { passive: true });
  element.addEventListener("touchcancel", onTouchEnd, { passive: true });
  element.addEventListener("keydown", onKey);
  element.addEventListener("scroll", onScroll, { passive: true });
  element.addEventListener("pointerdown", onPointerDown, { passive: true });
  if (typeof window !== "undefined") window.addEventListener("pointerup", onPointerUp, { passive: true });
  element.addEventListener("pointerover", onPointerOver, { passive: true });
  element.addEventListener("pointerleave", onPointerLeave, { passive: true });
  mutations?.observe(element, { childList: true, subtree: true, characterData: true });
  resizes?.observe(element);

  return {
    following: () => following,
    holdingPointer: () => Boolean(pointerHoldTarget),
    touching: () => touchActive,
    unread: () => unread,
    pin(pinOptions?: { settleMs?: number }) {
      clearPointerHold();
      scrollbarDrag = false;
      touchActive = false;
      touchDraggedUp = false;
      touchEndCooldownUntil = 0;
      lastProgrammaticTarget = null;
      programmaticUntil = 0;
      following = true;
      unread = 0;
      const settleMs = typeof pinOptions?.settleMs === "number" && pinOptions.settleMs > 0 ? pinOptions.settleMs : 0;
      pinSettleUntil = settleMs > 0 ? clock() + settleMs : 0;
      const target = maxScrollTop();
      if (target > 0) writeScrollTop(target, true);
      jump(true);
      publish();
    },
    followIfPinned(instant = false) {
      if (!following || touchActive || pointerHoldTarget) return;
      jump(instant || clock() <= pinSettleUntil);
    },
    snapToBottom(snapOptions?: { settleMs?: number }) {
      clearPointerHold();
      cancelPendingJump();
      touchActive = false;
      touchDraggedUp = false;
      touchEndCooldownUntil = 0;
      following = true;
      unread = 0;
      const settleMs = typeof snapOptions?.settleMs === "number" && snapOptions.settleMs > 0 ? snapOptions.settleMs : 0;
      pinSettleUntil = settleMs > 0 ? clock() + settleMs : 0;
      writeScrollTop(maxScrollTop(), true);
      if (settleMs > 0) jump(true);
      publish();
    },
    preserveFromBottom(fromBottom: number) {
      if (touchActive) return;
      cancelPendingJump();
      writeScrollTop(Math.max(0, element.scrollHeight - fromBottom), true);
    },
    adjustScrollTop(nextTop: number, opts?: { onlyWhenFollowing?: boolean }) {
      if (touchActive) return;
      if (opts?.onlyWhenFollowing && (!following || pointerHoldTarget)) return;
      cancelPendingJump();
      writeScrollTop(nextTop, true);
    },
    noteArrival() {
      if (following) return;
      publish();
    },
    dispose() {
      clearPointerHold();
      cancelPendingJump();
      if (element.style) element.style.overflowAnchor = previousOverflowAnchor;
      mutations?.disconnect();
      resizes?.disconnect();
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("touchstart", onTouchStart);
      element.removeEventListener("touchmove", onTouchMove);
      element.removeEventListener("touchend", onTouchEnd);
      element.removeEventListener("touchcancel", onTouchEnd);
      element.removeEventListener("keydown", onKey);
      element.removeEventListener("scroll", onScroll);
      element.removeEventListener("pointerdown", onPointerDown);
      if (typeof window !== "undefined") window.removeEventListener("pointerup", onPointerUp);
      element.removeEventListener("pointerover", onPointerOver);
      element.removeEventListener("pointerleave", onPointerLeave);
    },
  };
}
