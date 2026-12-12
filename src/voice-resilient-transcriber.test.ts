import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Transcriber, TranscriberSession, TranscriberSessionOptions } from "@cloudflare/voice";
import { ResilientTranscriber } from "./voice-resilient-transcriber";

function createFakeTranscriber() {
  const sessions: Array<{
    options?: TranscriberSessionOptions;
    fed: number;
    closed: boolean;
  }> = [];

  const transcriber: Transcriber = {
    createSession(options?: TranscriberSessionOptions): TranscriberSession {
      const rec = { options, fed: 0, closed: false };
      sessions.push(rec);
      return {
        waitUntilReady: () => Promise.resolve(),
        feed: () => {
          rec.fed += 1;
        },
        close: () => {
          rec.closed = true;
        },
      };
    },
  };
  return { transcriber, sessions };
}

describe("ResilientTranscriber", () => {
  it("transparently reconnects on unexpected mid-call fatal error instead of killing the call", async () => {
    const fake = createFakeTranscriber();
    const events: string[] = [];
    const fatalErrors: unknown[] = [];
    const utterances: string[] = [];

    const resilient = new ResilientTranscriber(fake.transcriber, {
      keepaliveIntervalMs: 0,
      maxReconnects: 2,
      onEvent: (ev) => events.push(ev),
    });

    const session = resilient.createSession({
      onUtterance: (t) => utterances.push(t),
      onFatalError: (e) => fatalErrors.push(e),
    });
    await session.waitUntilReady?.();
    assert.equal(fake.sessions.length, 1);

    // Simulate Flux WS dropping mid-call
    fake.sessions[0].options?.onFatalError?.(new Error("Workers AI Flux STT WebSocket closed unexpectedly"));
    await Promise.resolve();

    assert.equal(fatalErrors.length, 0, "mid-call drop must be swallowed and reconnected");
    assert.equal(fake.sessions.length, 2, "must open a fresh underlying session");
    assert.equal(fake.sessions[0].closed, true);
    assert.ok(events.includes("reconnecting"));

    // New session continues delivering utterances cleanly
    fake.sessions[1].options?.onUtterance?.("hello after reconnect");
    assert.deepEqual(utterances, ["hello after reconnect"]);

    // Subsequent audio feeds go to the new session
    session.feed(new ArrayBuffer(320));
    assert.equal(fake.sessions[1].fed, 1);

    session.close();
    assert.equal(fake.sessions[1].closed, true);
  });

  it("bubbles fatal error once consecutive reconnect limit is exceeded", async () => {
    const fake = createFakeTranscriber();
    const fatalErrors: unknown[] = [];

    const resilient = new ResilientTranscriber(fake.transcriber, {
      keepaliveIntervalMs: 0,
      maxReconnects: 1,
    });

    const session = resilient.createSession({
      onFatalError: (e) => fatalErrors.push(e),
    });
    await session.waitUntilReady?.();

    // Attempt 1: reconnects
    fake.sessions[0].options?.onFatalError?.(new Error("drop 1"));
    await Promise.resolve();
    assert.equal(fatalErrors.length, 0);
    assert.equal(fake.sessions.length, 2);

    // Attempt 2: exceeds maxReconnects=1 -> bubbles fatal
    fake.sessions[1].options?.onFatalError?.(new Error("drop 2"));
    await Promise.resolve();
    assert.equal(fatalErrors.length, 1);

    session.close();
  });

  it("feeds 10ms silence keepalive frames during idle gaps", async () => {
    const fake = createFakeTranscriber();
    const events: string[] = [];

    const resilient = new ResilientTranscriber(fake.transcriber, {
      keepaliveIntervalMs: 40,
      onEvent: (ev) => events.push(ev),
    });

    const session = resilient.createSession({});
    await new Promise((r) => setTimeout(r, 110));
    session.close();

    assert.ok(fake.sessions[0].fed >= 1, `expected >=1 keepalive silence frame, got ${fake.sessions[0].fed}`);
    assert.ok(events.includes("keepalive"));
  });
});
