import assert from "node:assert/strict";
import test from "node:test";
import type { Transcriber, TranscriberSession, TranscriberSessionOptions } from "agents/voice";
import { ReconnectingTranscriber, STT_SILENCE_FRAME_BYTES } from "./voice-reconnecting-transcriber";

type FakeInner = {
  session: TranscriberSession;
  options: TranscriberSessionOptions;
  fed: ArrayBuffer[];
  closed: boolean;
  failFatal: (error: Error) => void;
};

function createFakeTranscriber(): { transcriber: Transcriber; sessions: FakeInner[] } {
  const sessions: FakeInner[] = [];
  const transcriber: Transcriber = {
    createSession(options: TranscriberSessionOptions = {}): TranscriberSession {
      const fed: ArrayBuffer[] = [];
      const record: FakeInner = {
        options,
        fed,
        closed: false,
        failFatal(error: Error) {
          options.onFatalError?.(error);
        },
        session: {
          feed(chunk: ArrayBuffer) {
            fed.push(chunk);
          },
          waitUntilReady: () => Promise.resolve(),
          close() {
            record.closed = true;
          },
        },
      };
      sessions.push(record);
      return record.session;
    },
  };
  return { transcriber, sessions };
}

test("ReconnectingTranscriber recovers transparently on STT fatal drop and replays buffered audio", async () => {
  const { transcriber, sessions } = createFakeTranscriber();
  const scheduled: Array<() => void> = [];
  const reconnectAttempts: number[] = [];
  const reconnected: number[] = [];
  let fatalReceived: Error | null = null;
  const utterances: string[] = [];

  const wrapper = new ReconnectingTranscriber(transcriber, {
    keepaliveIntervalMs: 0,
    backoffMs: [10, 20, 30],
    setTimeoutFn: (fn) => {
      scheduled.push(fn);
      return scheduled.length as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: () => {},
    onReconnectAttempt: (attempt) => reconnectAttempts.push(attempt),
    onReconnected: (attempt) => reconnected.push(attempt),
  });

  const session = wrapper.createSession({
    onUtterance: (text) => utterances.push(text),
    onFatalError: (err) => { fatalReceived = err; },
  });
  await session.waitUntilReady?.();
  assert.equal(sessions.length, 1);

  sessions[0].failFatal(new Error("Speech recognition connection was lost"));
  assert.equal(fatalReceived, null);
  assert.deepEqual(reconnectAttempts, [1]);

  const buffered = new Uint8Array([7, 8, 9, 10]).buffer;
  session.feed(buffered);

  assert.equal(scheduled.length, 1);
  scheduled.shift()!();
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(sessions.length, 2);
  assert.equal(sessions[0].closed, true);
  assert.equal(sessions[1].fed.length, 1);
  assert.equal(sessions[1].fed[0].byteLength, 4);
  assert.deepEqual(reconnected, [1]);

  sessions[1].options.onUtterance?.("still here");
  assert.deepEqual(utterances, ["still here"]);
  session.close();
});

test("ReconnectingTranscriber sends silence keepalive frames when idle", async () => {
  const { transcriber, sessions } = createFakeTranscriber();
  const intervalCbs: Array<() => void> = [];
  let clock = 1_000;

  const wrapper = new ReconnectingTranscriber(transcriber, {
    keepaliveIntervalMs: 4_000,
    now: () => clock,
    setIntervalFn: (fn) => {
      intervalCbs.push(fn);
      return 1 as unknown as ReturnType<typeof setInterval>;
    },
    clearIntervalFn: () => { intervalCbs.length = 0; },
  });

  const session = wrapper.createSession({});
  await session.waitUntilReady?.();
  assert.equal(intervalCbs.length, 1);

  clock += 4_500;
  intervalCbs[0]();
  assert.equal(sessions[0].fed.length, 1);
  assert.equal(sessions[0].fed[0].byteLength, STT_SILENCE_FRAME_BYTES);
  session.close();
  assert.equal(intervalCbs.length, 0);
});

test("ReconnectingTranscriber propagates fatal error only after exhausting retries", async () => {
  const { transcriber, sessions } = createFakeTranscriber();
  const scheduled: Array<() => void> = [];
  let fatalCount = 0;

  const wrapper = new ReconnectingTranscriber(transcriber, {
    keepaliveIntervalMs: 0,
    backoffMs: [10, 20],
    setTimeoutFn: (fn) => {
      scheduled.push(fn);
      return scheduled.length as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: () => {},
  });

  const session = wrapper.createSession({
    onFatalError: () => { fatalCount += 1; },
  });
  await session.waitUntilReady?.();

  sessions[0].failFatal(new Error("drop 1"));
  assert.equal(fatalCount, 0);
  scheduled.shift()!();
  await Promise.resolve();

  sessions[1].failFatal(new Error("drop 2"));
  assert.equal(fatalCount, 0);
  scheduled.shift()!();
  await Promise.resolve();

  sessions[2].failFatal(new Error("drop 3"));
  assert.equal(fatalCount, 1);
  session.close();
});
