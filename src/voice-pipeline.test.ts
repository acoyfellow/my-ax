import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Transcriber, TranscriberSession, TranscriberSessionOptions } from "@cloudflare/voice";
import {
  ackedReply,
  createVoicePipelineTranscriber,
  SpokenRecord,
  startFastOpener,
  streamVoiceTurn,
  VOICE_FIRST_AUDIO_BUDGET_MS,
  VOICE_PIPELINE,
  type FastOpenerAi,
  type VoiceLatencyWaterfall,
} from "./voice-pipeline";
import { WORK_ACK } from "./voice-narration";

const FAST = { ackThresholdMs: 40, checkinPollMs: 10, checkinIdleMs: 1_000 };

function delay<T>(ms: number, value: T): Promise<T> {
  return new Promise((resolve) => {
    setTimeout(() => resolve(value), ms);
  });
}

function fakeAi(reply: string, ms: number): FastOpenerAi & { calls: Array<{ model: string; input: Record<string, unknown> }> } {
  const calls: Array<{ model: string; input: Record<string, unknown> }> = [];
  return {
    calls,
    run: async (model, input) => {
      calls.push({ model, input });
      return delay(ms, { response: reply });
    },
  };
}

async function collect(source: AsyncIterable<string>, onYield?: (text: string, at: number) => void): Promise<string[]> {
  const out: string[] = [];
  for await (const text of source) {
    out.push(text);
    onYield?.(text, Date.now());
  }
  return out;
}

function fakeFlux() {
  const sessions: Array<{ options?: TranscriberSessionOptions; fed: number; closed: boolean }> = [];
  const transcriber: Transcriber = {
    createSession(options?: TranscriberSessionOptions): TranscriberSession {
      const rec = { options, fed: 0, closed: false };
      sessions.push(rec);
      return {
        waitUntilReady: () => Promise.resolve(),
        feed: () => { rec.fed += 1; },
        close: () => { rec.closed = true; },
      };
    },
  };
  return { transcriber, sessions };
}

describe("voice pipeline (end-to-end, sub-1s)", () => {
  it("exposes one unified config within the <1s budget", () => {
    assert.ok(VOICE_PIPELINE.stt.eotTimeoutMs < VOICE_FIRST_AUDIO_BUDGET_MS);
    assert.ok(VOICE_PIPELINE.ackThresholdMs < VOICE_FIRST_AUDIO_BUDGET_MS);
    assert.ok(VOICE_PIPELINE.stt.keyterms.length > 0);
    assert.ok(VOICE_PIPELINE.resilience.maxReconnects >= 1);
    assert.ok(Object.isFrozen(VOICE_PIPELINE));
  });

  it("(a) fires the zero-thinking opener under the threshold when the primary reply is slow", async () => {
    const controller = new AbortController();
    const ai = fakeAi("Sure, checking that now.", 5);
    const t0 = Date.now();
    const yields: Array<{ text: string; at: number }> = [];
    const out = await collect(
      ackedReply({
        reply: delay(120, "Here is the answer."),
        opener: startFastOpener(ai, "what's on my calendar", controller.signal),
        signal: controller.signal,
        config: FAST,
      }),
      (text, at) => yields.push({ text, at: at - t0 }),
    );
    assert.equal(ai.calls.length, 1);
    assert.equal(ai.calls[0].model, VOICE_PIPELINE.fastOpener.model);
    assert.equal(ai.calls[0].input.max_tokens, 24, "zero-thinking opener keeps a tiny token budget");
    assert.deepEqual(out, ["Sure, checking that now.", "Here is the answer."]);
    assert.ok(yields[0].at < VOICE_FIRST_AUDIO_BUDGET_MS, `opener spoke at ${yields[0].at}ms`);
    assert.ok(yields[0].at < 120, "opener must precede the slow reply");
  });

  it("(a) stays terse when the reply beats the threshold, and falls back to WORK_ACK if the opener fails", async () => {
    const controller = new AbortController();
    const terse = await collect(ackedReply({ reply: delay(1, "Hi."), opener: delay(1, "Opener."), signal: controller.signal, config: FAST }));
    assert.deepEqual(terse, ["Hi."]);

    const failing = await collect(ackedReply({ reply: delay(80, "Done."), opener: Promise.reject(new Error("ai down")), signal: controller.signal, config: FAST }));
    assert.deepEqual(failing, [WORK_ACK, "Done."]);
  });

  it("(a) a slow opener never holds the reply hostage", async () => {
    const controller = new AbortController();
    const t0 = Date.now();
    const out = await collect(ackedReply({ reply: delay(60, "Answer."), opener: delay(400, "Late opener."), signal: controller.signal, config: FAST }));
    assert.deepEqual(out, ["Answer."]);
    assert.ok(Date.now() - t0 < 300, "reply must not wait for the opener timeout");
  });

  it("(a) reply errors are spoken, not thrown", async () => {
    const controller = new AbortController();
    const errors: string[] = [];
    const out = await collect(ackedReply({ reply: Promise.reject(new Error("boom")), opener: Promise.resolve(null), signal: controller.signal, config: FAST, onError: (m) => errors.push(m) }));
    assert.deepEqual(out, ["Voice turn error: boom"]);
    assert.deepEqual(errors, ["boom"]);
  });

  it("(b) streams TTS clause-by-clause so synthesis starts on the first phrase", async () => {
    const reply =
      "Okay, I looked through your calendar for tomorrow and found three meetings, starting with standup at nine. Then design review at eleven. Lunch is free!";
    const out = await collect(streamVoiceTurn({ turn: async function* () { yield reply; } }));
    assert.ok(out.length >= 3, `expected multiple clauses, got ${JSON.stringify(out)}`);
    assert.ok(out[0].length < 90, "first clause must be short so TTS starts fast");
    assert.equal(out.join(" ").replace(/\s+/g, " "), reply);
  });

  it("(c) mid-call Flux WS disconnect auto-reconnects without dropping the call", async () => {
    const flux = fakeFlux();
    const record = new SpokenRecord();
    const logs: Array<{ event: string; detail: Record<string, unknown> }> = [];
    const transcriber = createVoicePipelineTranscriber(flux.transcriber, record, (event, detail) => logs.push({ event, detail }), {
      resilience: { keepaliveIntervalMs: 0, maxReconnects: 2 },
    });
    const utterances: string[] = [];
    const fatal: unknown[] = [];
    const session = transcriber.createSession({ onUtterance: (t) => utterances.push(t), onFatalError: (e) => fatal.push(e) });
    await session.waitUntilReady?.();

    flux.sessions[0].options?.onUtterance?.("before the drop");
    flux.sessions[0].options?.onFatalError?.(new Error("Workers AI Flux STT WebSocket closed unexpectedly"));
    await Promise.resolve();

    assert.equal(fatal.length, 0, "the call must survive the STT drop");
    assert.equal(flux.sessions.length, 2, "a fresh Flux session must be opened");
    assert.equal(flux.sessions[0].closed, true);
    session.feed(new ArrayBuffer(320));
    assert.equal(flux.sessions[1].fed, 1, "audio flows to the new session");
    flux.sessions[1].options?.onUtterance?.("after the drop");
    assert.deepEqual(utterances, ["before the drop", "after the drop"], "echo gate + reconnect still deliver utterances");
    const events = logs.filter((l) => l.event === "voice_stt_resilient").map((l) => l.detail.event);
    assert.ok(events.includes("reconnecting"));
    session.close();
    assert.equal(flux.sessions[1].closed, true);
  });

  it("(c) surfaces fatal only after exhausting reconnects", async () => {
    const flux = fakeFlux();
    const transcriber = createVoicePipelineTranscriber(flux.transcriber, new SpokenRecord(), undefined, { resilience: { keepaliveIntervalMs: 0, maxReconnects: 1 } });
    const fatal: unknown[] = [];
    const session = transcriber.createSession({ onFatalError: (e) => fatal.push(e) });
    await session.waitUntilReady?.();
    flux.sessions[0].options?.onFatalError?.(new Error("drop 1"));
    await Promise.resolve();
    await Promise.resolve();
    flux.sessions[1].options?.onFatalError?.(new Error("drop 2"));
    assert.equal(fatal.length, 1);
    session.close();
  });

  it("(d) records the full latency waterfall once per turn, end to end", async () => {
    const controller = new AbortController();
    let clock = 10_000;
    const now = () => clock;
    const record = new SpokenRecord();
    const waterfalls: VoiceLatencyWaterfall[] = [];
    const ai = fakeAi("One sec, looking.", 1);
    const out = await collect(
      streamVoiceTurn({
        now,
        record,
        onWaterfall: (w) => waterfalls.push(w),
        turn: async function* (latency) {
          const safetyStart = clock;
          clock += 60;
          latency.markSafety(safetyStart);
          const doStart = clock;
          clock += 30;
          latency.markDoOpen(doStart);
          clock += 200;
          yield* ackedReply({
            reply: delay(80, "Your build passed. All tests are green."),
            opener: startFastOpener(ai, "did my build pass", controller.signal),
            signal: controller.signal,
            config: FAST,
          });
        },
      }),
      () => { assert.equal(record.agentAudible(), true, "turn marked running for the echo gate while speaking"); },
    );
    assert.deepEqual(out, ["One sec, looking.", "Your build passed.", "All tests are green."]);
    assert.equal(waterfalls.length, 1);
    const w = waterfalls[0];
    assert.equal(w.turnStartMs, 10_000);
    assert.equal(w.safetyMs, 60);
    assert.equal(w.doOpenMs, 30);
    assert.equal(w.llmFirstChunkMs, 290);
    assert.equal(w.ttsFirstSpeakMs, 290);
    assert.equal(w.totalToFirstAudioMs, 290);
    assert.ok(w.totalToFirstAudioMs! < VOICE_FIRST_AUDIO_BUDGET_MS);
    assert.equal(record.agentAudible(), false, "turn ended after stream completes");
  });

  it("(d) still records the waterfall when the turn is aborted mid-stream", async () => {
    const waterfalls: VoiceLatencyWaterfall[] = [];
    const gen = streamVoiceTurn({ onWaterfall: (w) => waterfalls.push(w), turn: async function* () { yield "First. Second."; yield "Third."; } });
    const first = await gen.next();
    assert.equal(first.value, "First.");
    await gen.return(undefined);
    assert.equal(waterfalls.length, 1);
    assert.notEqual(waterfalls[0].ttsFirstSpeakMs, null);
  });

  it("aborting the call stops speaking without leaking", async () => {
    const controller = new AbortController();
    const reply = delay(150, "never spoken");
    const gen = ackedReply({ reply, opener: Promise.resolve("Hold on."), signal: controller.signal, config: FAST });
    assert.equal((await gen.next()).value, "Hold on.");
    controller.abort();
    assert.equal((await gen.next()).done, true);
  });

  it("R4: every pipeline module that races setTimeout clears its timer", () => {
    for (const file of ["voice-pipeline.ts", "voice-fast-opener.ts", "voice-latency.ts", "voice-resilient-transcriber.ts", "voice-think-agent.ts"]) {
      const text = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      if (/Promise\.race\(/.test(text) && /setTimeout\(/.test(text)) assert.match(text, /clearTimeout\(/, `${file} leaks a setTimeout race`);
      if (/setInterval\(/.test(text)) assert.match(text, /clearInterval\(/, `${file} leaks a setInterval`);
    }
  });
});
