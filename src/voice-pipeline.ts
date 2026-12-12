/**
 * Unified sub-1s voice pipeline.
 *
 * Single entry point (barrel + config) for the Golden Path voice stack that
 * VoiceThinkAgent hosts:
 *
 *   Flux STT (tight EOT) -> ResilientTranscriber (keepalive + auto-reconnect)
 *     -> EchoGatedTranscriber (barge-in / echo filter)
 *   turn -> fast zero-thinking opener when the primary reply is slow
 *     -> clause-by-clause TTS streaming
 *     -> latency waterfall logged once per turn
 *
 * Everything here is runtime-free of `agents` / `@cloudflare/voice` (type-only
 * imports), so the full orchestration is exercised end-to-end in
 * src/voice-pipeline.test.ts without a Durable Object.
 */
import type { Transcriber } from "@cloudflare/voice";
import { settledWithin } from "./rpc/deadline-signal";
import { EchoGatedTranscriber, type GateEvent, type SpokenRecord } from "./voice-echo-gate";
import { generateFastVoiceOpener, VOICE_FAST_OPENER_MODEL, VOICE_FAST_OPENER_TIMEOUT_MS, type FastOpenerAi } from "./voice-fast-opener";
import { splitSpeakableClauses, VOICE_FLUX_GOLDEN_OPTIONS, VoiceLatencyTracker, type VoiceLatencyWaterfall } from "./voice-latency";
import { StillWorkingTimer, VOICE_ACK_THRESHOLD_MS, WORK_ACK } from "./voice-narration";
import { ResilientTranscriber, type ResilientTranscriberOptions } from "./voice-resilient-transcriber";
import { VOICE_STT_KEYTERMS } from "./voice-think-config";

export { generateFastVoiceOpener, sanitizeFastOpener, VOICE_FAST_OPENER_MODEL, VOICE_FAST_OPENER_TIMEOUT_MS, type FastOpenerAi } from "./voice-fast-opener";
export { splitSpeakableClauses, VOICE_FLUX_GOLDEN_OPTIONS, VoiceLatencyTracker, type VoiceLatencyWaterfall } from "./voice-latency";
export { ResilientTranscriber, type ResilientTranscriberOptions } from "./voice-resilient-transcriber";
export { EchoGatedTranscriber, SpokenRecord } from "./voice-echo-gate";

/** Target: end-of-speech to first synthesized audio. */
export const VOICE_FIRST_AUDIO_BUDGET_MS = 1_000;

export interface VoicePipelineConfig {
  /** Flux STT end-of-turn tuning plus keyterms. */
  stt: typeof VOICE_FLUX_GOLDEN_OPTIONS & { keyterms: readonly string[] };
  /** Keepalive + mid-call reconnect policy for the STT socket. */
  resilience: Required<Pick<ResilientTranscriberOptions, "keepaliveIntervalMs" | "maxReconnects">>;
  /** Zero-thinking opener model + hard timeout. */
  fastOpener: { model: string; timeoutMs: number };
  /** Reply within this window stays terse; past it we speak the opener. */
  ackThresholdMs: number;
  /** Poll interval while waiting for a slow reply. */
  checkinPollMs: number;
  /** Silence gap before a "still working" check-in. */
  checkinIdleMs: number;
}

export const VOICE_PIPELINE: VoicePipelineConfig = Object.freeze({
  stt: Object.freeze({ ...VOICE_FLUX_GOLDEN_OPTIONS, keyterms: VOICE_STT_KEYTERMS }),
  resilience: Object.freeze({ keepaliveIntervalMs: 4_000, maxReconnects: 3 }),
  fastOpener: Object.freeze({ model: VOICE_FAST_OPENER_MODEL, timeoutMs: VOICE_FAST_OPENER_TIMEOUT_MS }),
  ackThresholdMs: VOICE_ACK_THRESHOLD_MS,
  checkinPollMs: 1_000,
  checkinIdleMs: 20_000,
}) as VoicePipelineConfig;

export type VoicePipelineLog = (event: string, detail: Record<string, unknown>) => void;

/** Wrap a raw streaming STT (Flux) in keepalive/reconnect, then the echo gate. */
export function createVoicePipelineTranscriber(
  stt: Transcriber,
  record: SpokenRecord,
  log: VoicePipelineLog = () => undefined,
  config: Pick<VoicePipelineConfig, "resilience"> = VOICE_PIPELINE,
): Transcriber {
  const resilient = new ResilientTranscriber(stt, {
    ...config.resilience,
    onEvent: (event, detail) => log("voice_stt_resilient", { event, ...detail }),
  });
  return new EchoGatedTranscriber(resilient, record, (event: GateEvent, heard: string) =>
    log("voice_echo_gate", { event, heard: heard.slice(0, 120) }),
  );
}

export type VoiceReplyOutcome = { reply: string } | { error: string };

export interface AckedReplyOptions {
  /** The primary (thinking) reply. Must settle; errors become spoken errors. */
  reply: Promise<string>;
  /** Fast zero-thinking opener, started in parallel with the reply. */
  opener: Promise<string | null>;
  signal: AbortSignal;
  config?: Pick<VoicePipelineConfig, "ackThresholdMs" | "checkinPollMs" | "checkinIdleMs">;
  now?: () => number;
  onError?: (message: string) => void;
}

/**
 * Speak the reply; if it misses the ack threshold, speak the fast opener (or
 * the static WORK_ACK) first and emit bounded "still working" check-ins until
 * it lands. Every wait is a cleared timer (settledWithin), so nothing leaks.
 */
export async function* ackedReply(options: AckedReplyOptions): AsyncGenerator<string> {
  const { signal } = options;
  const config = options.config ?? VOICE_PIPELINE;
  const now = options.now ?? Date.now;
  let outcome: VoiceReplyOutcome | null = null;
  const settled = options.reply.then(
    (reply) => { outcome = { reply: reply || "Sorry, I didn't catch a response." }; },
    (e) => {
      const message = e instanceof Error ? e.message : String(e);
      options.onError?.(message);
      outcome = { error: "Voice turn error: " + message };
    },
  );
  // A failing opener must never break the turn.
  const opener = options.opener.catch(() => null);

  await settledWithin(settled, config.ackThresholdMs);
  if (!outcome) {
    const checkins = new StillWorkingTimer(config.checkinIdleMs, now());
    // Don't let a slow opener hold the reply hostage: whichever lands first wins.
    const fast = await Promise.race([opener, settled.then(() => null)]);
    if (!outcome && !signal.aborted) {
      checkins.markSpoken(now());
      yield fast ?? WORK_ACK;
    }
    while (!outcome && !signal.aborted) {
      await settledWithin(settled, config.checkinPollMs);
      if (outcome) break;
      const line = checkins.tick(now());
      if (line) yield line;
    }
  }
  if (signal.aborted || !outcome) return;
  const done = outcome as VoiceReplyOutcome;
  yield "error" in done ? done.error : done.reply;
}

export interface VoicePipelineTurnOptions {
  /** Produces raw text chunks (layered stream or acked reply). */
  turn: (latency: VoiceLatencyTracker) => AsyncIterable<string>;
  record?: Pick<SpokenRecord, "turnStarted" | "turnEnded">;
  now?: () => number;
  /** Receives the waterfall exactly once, even on abort/error. */
  onWaterfall?: (waterfall: VoiceLatencyWaterfall) => void;
}

/**
 * Clause-by-clause TTS stream: every raw chunk is split into short speakable
 * clauses so synthesis starts on the first phrase, and the latency waterfall
 * (safety, DO open, first LLM chunk, first TTS clause) is recorded per turn.
 */
export async function* streamVoiceTurn(options: VoicePipelineTurnOptions): AsyncGenerator<string> {
  const latency = new VoiceLatencyTracker(options.now);
  options.record?.turnStarted();
  try {
    for await (const chunk of options.turn(latency)) {
      latency.markLlmFirstChunk();
      for (const clause of splitSpeakableClauses(chunk)) {
        latency.markTtsFirstSpeak();
        yield clause;
      }
    }
  } finally {
    options.onWaterfall?.(latency.snapshot());
    options.record?.turnEnded();
  }
}

/** Convenience: start the fast opener for a transcript with pipeline config. */
export function startFastOpener(ai: FastOpenerAi | null | undefined, transcript: string, signal: AbortSignal, config: Pick<VoicePipelineConfig, "fastOpener"> = VOICE_PIPELINE) {
  return generateFastVoiceOpener(ai, transcript, { signal, timeoutMs: config.fastOpener.timeoutMs, model: config.fastOpener.model });
}
