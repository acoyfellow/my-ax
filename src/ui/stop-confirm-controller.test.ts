import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createStopConfirmController,
  STOP_DOUBLE_CLICK_WINDOW_MS,
  STOP_IN_FLIGHT_GUARD_MS,
  type StopConfirmState,
} from "./stop-confirm-controller";

function createFakeClock(start = 1000) {
  let now = start;
  let nextId = 1;
  const timers = new Map<number, { due: number; fn: () => void }>();

  return {
    now: () => now,
    setTimer(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
      const id = nextId++;
      timers.set(id, { due: now + ms, fn });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer(id: ReturnType<typeof setTimeout>) {
      timers.delete(id as unknown as number);
    },
    advance(ms: number) {
      now += ms;
      while (true) {
        const ready = [...timers.entries()]
          .filter(([, entry]) => entry.due <= now)
          .sort((a, b) => a[1].due - b[1].due);
        if (ready.length === 0) break;
        const [id, entry] = ready[0];
        timers.delete(id);
        entry.fn();
      }
    },
    pendingCount() {
      return timers.size;
    },
  };
}

test("single click opens confirmation popup after window without stopping immediately, then confirm stops once", () => {
  const clock = createFakeClock();
  const states: StopConfirmState[] = [];
  let stopCalls = 0;

  const ctrl = createStopConfirmController({
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onStateChange: (s) => states.push(s),
    onExecuteStop: () => {
      stopCalls += 1;
    },
  });

  assert.equal(ctrl.handleStopClick(), "pending");
  assert.equal(stopCalls, 0);
  assert.equal(ctrl.state().pendingSingleClick, true);
  assert.equal(ctrl.state().confirmOpen, false);

  clock.advance(STOP_DOUBLE_CLICK_WINDOW_MS - 10);
  assert.equal(ctrl.state().confirmOpen, false);
  assert.equal(stopCalls, 0);

  clock.advance(10);
  assert.equal(ctrl.state().confirmOpen, true);
  assert.equal(ctrl.state().pendingSingleClick, false);
  assert.equal(stopCalls, 0);

  assert.equal(ctrl.confirm(), true);
  assert.equal(stopCalls, 1);
  assert.equal(ctrl.state().confirmOpen, false);
  assert.equal(ctrl.state().stopping, true);
  assert.equal(ctrl.confirm(), false);
  assert.equal(stopCalls, 1);

  ctrl.dispose();
});

test("single click followed by cancel dismisses popup and never executes stop", () => {
  const clock = createFakeClock();
  let stopCalls = 0;

  const ctrl = createStopConfirmController({
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onExecuteStop: () => {
      stopCalls += 1;
    },
  });

  ctrl.handleStopClick();
  clock.advance(STOP_DOUBLE_CLICK_WINDOW_MS);
  assert.equal(ctrl.state().confirmOpen, true);

  ctrl.cancel();
  assert.equal(ctrl.state().confirmOpen, false);
  assert.equal(ctrl.state().pendingSingleClick, false);
  assert.equal(stopCalls, 0);
  assert.equal(ctrl.confirm(), false);
  assert.equal(stopCalls, 0);

  ctrl.dispose();
});

test("double click within window cancels timer and stops immediately without opening popup", () => {
  const clock = createFakeClock();
  const states: StopConfirmState[] = [];
  let stopCalls = 0;

  const ctrl = createStopConfirmController({
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onStateChange: (s) => states.push(s),
    onExecuteStop: () => {
      stopCalls += 1;
    },
  });

  assert.equal(ctrl.handleStopClick(), "pending");
  clock.advance(120);
  assert.equal(ctrl.handleStopClick(), "stopped-immediate");
  assert.equal(stopCalls, 1);
  assert.equal(ctrl.state().confirmOpen, false);
  assert.equal(ctrl.state().pendingSingleClick, false);
  assert.equal(ctrl.state().stopping, true);

  clock.advance(STOP_DOUBLE_CLICK_WINDOW_MS);
  assert.equal(states.some((s) => s.confirmOpen), false);
  assert.equal(stopCalls, 1);

  ctrl.dispose();
});

test("clicking Stop again while confirmation popup is open closes popup and stops immediately", () => {
  const clock = createFakeClock();
  let stopCalls = 0;

  const ctrl = createStopConfirmController({
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onExecuteStop: () => {
      stopCalls += 1;
    },
  });

  ctrl.handleStopClick();
  clock.advance(STOP_DOUBLE_CLICK_WINDOW_MS);
  assert.equal(ctrl.state().confirmOpen, true);

  assert.equal(ctrl.handleStopClick(), "stopped-immediate");
  assert.equal(stopCalls, 1);
  assert.equal(ctrl.state().confirmOpen, false);
  assert.equal(ctrl.state().stopping, true);

  ctrl.dispose();
});

test("rapid rage clicks execute stop exactly once while in-flight guard is active", () => {
  const clock = createFakeClock();
  const states: StopConfirmState[] = [];
  let stopCalls = 0;

  const ctrl = createStopConfirmController({
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onStateChange: (s) => states.push(s),
    onExecuteStop: () => {
      stopCalls += 1;
    },
  });

  assert.equal(ctrl.handleStopClick(), "pending");
  clock.advance(40);
  assert.equal(ctrl.handleStopClick(), "stopped-immediate");
  clock.advance(40);
  assert.equal(ctrl.handleStopClick(), "ignored");
  clock.advance(50);
  assert.equal(ctrl.handleStopClick(), "ignored");
  clock.advance(50);
  assert.equal(ctrl.handleStopClick(), "ignored");

  assert.equal(stopCalls, 1);
  assert.equal(states.some((s) => s.confirmOpen), false);

  clock.advance(STOP_IN_FLIGHT_GUARD_MS);
  assert.equal(ctrl.state().stopping, false);
  ctrl.dispose();
});

test("onTurnEnded auto-dismisses pending click and open confirmation popup and resets guard for next turn", () => {
  const clock = createFakeClock();
  let stopCalls = 0;

  const ctrl = createStopConfirmController({
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onExecuteStop: () => {
      stopCalls += 1;
    },
  });

  ctrl.handleStopClick();
  ctrl.onTurnEnded();
  clock.advance(STOP_DOUBLE_CLICK_WINDOW_MS);
  assert.equal(ctrl.state().confirmOpen, false);
  assert.equal(ctrl.state().pendingSingleClick, false);

  ctrl.handleStopClick();
  clock.advance(STOP_DOUBLE_CLICK_WINDOW_MS);
  assert.equal(ctrl.state().confirmOpen, true);
  ctrl.onTurnEnded();
  assert.equal(ctrl.state().confirmOpen, false);

  assert.equal(ctrl.handleStopClick(), "pending");
  clock.advance(80);
  assert.equal(ctrl.handleStopClick(), "stopped-immediate");
  assert.equal(stopCalls, 1);
  ctrl.onTurnEnded();
  assert.equal(ctrl.state().stopping, false);

  assert.equal(ctrl.handleStopClick(), "pending");
  ctrl.dispose();
});

test("Chat.svelte and app.css wire stop confirmation popover, double-tap manipulation, and dismiss guards", () => {
  const chat = readFileSync(new URL("./Chat.svelte", import.meta.url), "utf8");
  const css = readFileSync(new URL("../styles/app.css", import.meta.url), "utf8");

  assert.match(chat, /createStopConfirmController/);
  assert.match(chat, /data-stop-confirm-popover="1"/);
  assert.match(chat, /data-stop-confirm="1"/);
  assert.match(chat, /data-stop-cancel="1"/);
  assert.match(chat, /stopConfirmController\.handleStopClick\(\)/);
  assert.match(chat, /stopConfirmController\.onTurnEnded\(\)/);
  assert.match(chat, /\.grok-composer__primary[\s\S]*?touch-action:\s*manipulation;/);
  assert.match(css, /\.msg-duration__stop[\s\S]*?touch-action:\s*manipulation;/);
});
