import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeSmoothScrollStep,
  createScrollFollower,
  distanceFromBottom,
  FOLLOW_THRESHOLD_PX,
  isAtRepinBottom,
  isNearBottom,
  isTouchDraggingUp,
  MOMENTUM_COOLDOWN_MS,
  REPIN_THRESHOLD_PX,
} from "./scroll-follow";
import { bytesToBase64Chunked } from "../dropped-files";

type Listener = (event: any) => void;

function createFakeScrollElement(initial: { scrollHeight: number; clientHeight: number; scrollTop: number }) {
  const listeners = new Map<string, Set<Listener>>();
  const writes: number[] = [];
  let _scrollTop = initial.scrollTop;
  const element = {
    scrollHeight: initial.scrollHeight,
    clientHeight: initial.clientHeight,
    style: { scrollBehavior: "", overflowAnchor: "" },
    get scrollTop() {
      return _scrollTop;
    },
    set scrollTop(value: number) {
      _scrollTop = value;
      writes.push(value);
    },
    addEventListener(type: string, fn: Listener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: Listener) {
      listeners.get(type)?.delete(fn);
    },
    contains() {
      return false;
    },
    dispatch(type: string, event: any = {}) {
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
    userScrollTo(value: number) {
      _scrollTop = value;
      element.dispatch("scroll");
    },
    writes,
  };
  return element;
}

function installFakeRaf() {
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancel = globalThis.cancelAnimationFrame;
  let nextId = 1;
  const queue = new Map<number, (time: number) => void>();
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  }) as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = ((id: number) => {
    queue.delete(id);
  }) as typeof cancelAnimationFrame;
  return {
    flush(time: number) {
      const entries = [...queue.entries()];
      queue.clear();
      for (const [, cb] of entries) cb(time);
    },
    pending() {
      return queue.size;
    },
    restore() {
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCancel;
    },
  };
}

test("distance from bottom is what is left below the viewport", () => {
  assert.equal(distanceFromBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 600 }), 0);
  assert.equal(distanceFromBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 100 }), 500);
});

test("within the follow threshold counts as at the bottom and repin threshold is tighter", () => {
  assert.equal(isNearBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 600 - FOLLOW_THRESHOLD_PX + 1 }), true);
  assert.equal(isNearBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 600 - FOLLOW_THRESHOLD_PX - 1 }), false);
  assert.equal(isAtRepinBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 600 - REPIN_THRESHOLD_PX }), true);
  assert.equal(isAtRepinBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 600 - REPIN_THRESHOLD_PX - 1 }), false);
});

test("isTouchDraggingUp detects small downward finger movement that scrolls content upward", () => {
  assert.equal(isTouchDraggingUp(500, 500, 508), true);
  assert.equal(isTouchDraggingUp(500, 500, 502), false);
  assert.equal(isTouchDraggingUp(500, 500, 480), false);
});

test("smooth scroll chase damps normal step arrivals and snaps large jumps or reduced motion", () => {
  const step = computeSmoothScrollStep(400, 440, 16, false);
  assert.equal(step.done, false);
  assert.equal(step.nextTop > 400 && step.nextTop < 440, true);
  assert.deepEqual(computeSmoothScrollStep(400, 440, 16, true), { nextTop: 440, done: true });
  assert.deepEqual(computeSmoothScrollStep(0, 1200, 16, false), { nextTop: 1200, done: true });
  assert.deepEqual(computeSmoothScrollStep(439.5, 440, 16, false), { nextTop: 440, done: true });
});

test("touchstart cancels active chase and upward touchmove releases immediately even near bottom", () => {
  const raf = installFakeRaf();
  let now = 1000;
  try {
    const el = createFakeScrollElement({ scrollHeight: 1200, clientHeight: 400, scrollTop: 800 });
    const changes: Array<{ following: boolean; unread: number }> = [];
    const follower = createScrollFollower(el as unknown as HTMLElement, (s) => changes.push(s), { now: () => now });

    el.scrollHeight = 1280;
    follower.followIfPinned();
    assert.equal(raf.pending(), 1);

    el.dispatch("touchstart", { touches: [{ clientY: 400 }] });
    assert.equal(follower.touching(), true);
    assert.equal(raf.pending(), 0);

    el.scrollHeight = 1360;
    follower.followIfPinned();
    assert.equal(raf.pending(), 0);

    el.dispatch("touchmove", { touches: [{ clientY: 412 }] });
    assert.equal(follower.following(), false);
    assert.equal(changes.at(-1)?.following, false);

    const writesBefore = el.writes.length;
    el.scrollHeight = 1480;
    follower.followIfPinned();
    raf.flush(now + 16);
    assert.equal(el.writes.length, writesBefore);

    el.dispatch("touchend", {});
    assert.equal(follower.touching(), false);
    assert.equal(follower.following(), false);

    el.userScrollTo(1065);
    assert.equal(follower.following(), false);

    now += MOMENTUM_COOLDOWN_MS + 50;
    el.userScrollTo(1078);
    assert.equal(follower.following(), true);
    follower.dispose();
  } finally {
    raf.restore();
  }
});

test("upward user scroll during streaming programmatic window releases follow instead of fighting", () => {
  const raf = installFakeRaf();
  let now = 2000;
  try {
    const el = createFakeScrollElement({ scrollHeight: 1000, clientHeight: 400, scrollTop: 600 });
    const follower = createScrollFollower(el as unknown as HTMLElement, () => {}, { now: () => now });

    el.scrollHeight = 1120;
    follower.followIfPinned();
    raf.flush(now + 16);
    assert.ok(el.writes.length >= 1);
    const written = el.scrollTop;

    now += 8;
    el.userScrollTo(written - 20);
    assert.equal(follower.following(), false);

    const writesAfterRelease = el.writes.length;
    el.scrollHeight = 1300;
    follower.followIfPinned();
    raf.flush(now + 32);
    assert.equal(el.writes.length, writesAfterRelease);
    follower.dispose();
  } finally {
    raf.restore();
  }
});

test("wheel up releases immediately and adjustScrollTop respects touch and following flags", () => {
  const raf = installFakeRaf();
  let now = 3000;
  try {
    const el = createFakeScrollElement({ scrollHeight: 1000, clientHeight: 400, scrollTop: 600 });
    const follower = createScrollFollower(el as unknown as HTMLElement, () => {}, { now: () => now });

    el.dispatch("wheel", { deltaY: -12 });
    assert.equal(follower.following(), false);

    const writesBefore = el.writes.length;
    follower.adjustScrollTop(620, { onlyWhenFollowing: true });
    assert.equal(el.writes.length, writesBefore);

    el.scrollHeight = 1500;
    follower.preserveFromBottom(450);
    assert.equal(el.scrollTop, 1050);
    assert.equal(follower.following(), false);

    follower.pin();
    assert.equal(follower.following(), true);
    raf.flush(now + 16);
    assert.equal(el.scrollTop, 1100);
    assert.equal(el.style.overflowAnchor, "none");
    follower.dispose();
    assert.equal(el.style.overflowAnchor, "");
  } finally {
    raf.restore();
  }
});

test("bytesToBase64Chunked encodes multi-chunk binary buffers accurately", () => {
  const bytes = new Uint8Array(70_000);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
  const encoded = bytesToBase64Chunked(bytes);
  const decoded = Buffer.from(encoded, "base64");
  assert.equal(decoded.length, bytes.length);
  assert.equal(decoded[0], bytes[0]);
  assert.equal(decoded[32_768], bytes[32_768]);
  assert.equal(decoded[69_999], bytes[69_999]);
});
