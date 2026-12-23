import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  computeSmoothScrollStep,
  createScrollFollower,
  distanceFromBottom,
  FOLLOW_THRESHOLD_PX,
  isAtRepinBottom,
  isNearBottom,
  isTouchDraggingUp,
  MOMENTUM_COOLDOWN_MS,
  PIN_SETTLE_MS,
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

test("scroll-down pin survives taps, layout shifts, and down-wheel, while real upward gestures ALWAYS unlock", () => {
  const raf = installFakeRaf();
  let now = 1000;
  try {
    const el = createFakeScrollElement({ scrollHeight: 2000, clientHeight: 500, scrollTop: 900 });
    const states: Array<{ following: boolean; unread: number }> = [];
    const follower = createScrollFollower(el as unknown as HTMLElement, (state) => states.push(state), { now: () => now });

    // Hit scroll down / pin while far from bottom
    follower.pin({ settleMs: 450 });
    raf.flush(now);
    assert.equal(follower.following(), true);
    assert.equal(el.scrollTop, 1500);

    // Simple tap while far away MUST NOT unlock
    el.dispatch("touchstart", { touches: [{ clientY: 200 }] });
    el.dispatch("touchend", {});
    assert.equal(follower.following(), true);

    // Layout / programmatic scroll jumps upward without gesture MUST NOT unlock
    now += 600;
    el.userScrollTo(900);
    assert.equal(follower.following(), true);

    // Downward wheel MUST NOT unlock
    el.dispatch("wheel", { deltaY: 120 });
    assert.equal(follower.following(), true);

    // 1) Upward wheel / touchpad DOES unlock immediately
    el.dispatch("wheel", { deltaY: -40 });
    assert.equal(follower.following(), false);
    assert.equal(states.at(-1)?.following, false);

    // Re-pin -> 2) Real upward touch drag (>= 6px) DOES unlock immediately (iPhone!)
    follower.pin({ settleMs: 450 });
    raf.flush(now);
    assert.equal(follower.following(), true);
    el.dispatch("touchstart", { touches: [{ clientY: 200 }] });
    el.dispatch("touchmove", { touches: [{ clientY: 224 }] });
    assert.equal(follower.following(), false);
    el.dispatch("touchend", {});
    assert.equal(follower.following(), false);

    // Re-pin -> 3) Keyboard PageUp / ArrowUp / Home DOES unlock immediately
    follower.pin({ settleMs: 450 });
    raf.flush(now);
    assert.equal(follower.following(), true);
    el.dispatch("keydown", { key: "PageUp" });
    assert.equal(follower.following(), false);

    follower.dispose();
  } finally {
    raf.restore();
  }
});

test("pin re-locks after wheel-up unlock and survives layout scroll events", () => {
  const raf = installFakeRaf();
  let now = 2000;
  try {
    const el = createFakeScrollElement({ scrollHeight: 2400, clientHeight: 600, scrollTop: 1800 });
    const follower = createScrollFollower(el as unknown as HTMLElement, () => {}, { now: () => now });

    el.dispatch("wheel", { deltaY: -80 });
    assert.equal(follower.following(), false);

    follower.pin({ settleMs: 450 });
    raf.flush(now);
    assert.equal(follower.following(), true);
    assert.equal(el.scrollTop, 1800);

    el.userScrollTo(1200);
    now += 1000;
    el.userScrollTo(1000);
    assert.equal(follower.following(), true);

    follower.dispose();
  } finally {
    raf.restore();
  }
});

test("session switch emptying container and loading long transcript stays pinned at latest bottom message", () => {
  const raf = installFakeRaf();
  let now = 5000;
  try {
    const el = createFakeScrollElement({ scrollHeight: 3200, clientHeight: 400, scrollTop: 2800 });
    const follower = createScrollFollower(el as unknown as HTMLElement, () => {}, { now: () => now });

    follower.pin({ settleMs: 600 });
    el.scrollHeight = 400;
    el.userScrollTo(0);
    assert.equal(follower.following(), true);

    now += 30;
    el.scrollHeight = 4200;
    follower.snapToBottom({ settleMs: 600 });
    assert.equal(follower.following(), true);
    assert.equal(el.scrollTop, 3800);

    now += 120;
    el.scrollHeight = 4650;
    el.userScrollTo(3800);
    assert.equal(follower.following(), true);
    assert.equal(el.scrollTop, 4250);

    now += 600;
    el.userScrollTo(3600);
    assert.equal(follower.following(), true);
    el.dispatch("wheel", { deltaY: -40 });
    assert.equal(follower.following(), false);
    follower.dispose();
  } finally {
    raf.restore();
  }
});

test("Chat.svelte pins to bottom on submit and on every conversation load/switch path", () => {
  const chat = readFileSync(new URL("./Chat.svelte", import.meta.url), "utf8");
  assert.match(chat, /let pendingLoadPin = true;/);
  assert.match(chat, /function pinToLatest\(settleMs = 450\)/);
  assert.match(chat, /function pinConversationLoad\(settleMs = 600\)/);
  assert.match(chat, /function showSavedSnapshot[\s\S]*?renderPiTranscript\(false, \{ forcePinBottom: true \}\)/);
  assert.match(chat, /function switchToSessionKnownEngine[\s\S]*?pendingLoadPin = true;[\s\S]*?scrollFollower\?\.pin\(\{ settleMs: 600 \}\);[\s\S]*?messages = \[\];/);
  assert.match(chat, /function renderPiTranscript[\s\S]*?isLoadPin[\s\S]*?pinConversationLoad\(600\)/);
  assert.match(chat, /function renderThinkHistory[\s\S]*?const isLoadPin = pendingLoadPin \|\| bootstrapPending \|\| resumingExistingSession \|\| sessionResumeVisible;/);
  assert.match(chat, /async function onSubmit[\s\S]*?pinToLatest\(450\)/);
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
