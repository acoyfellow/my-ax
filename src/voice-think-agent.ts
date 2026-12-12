import { Agent, type Connection } from "agents";
import { withVoice, WorkersAIFluxSTT, WorkersAITTS, type Transcriber, type VoiceTurnContext } from "@cloudflare/voice";
import { EchoGatedTranscriber, SpokenRecord } from "./voice-echo-gate";
import { speakable } from "./voice-speakable";
import * as rpc from "./rpc/contract";
import { openPiChat } from "./pi-engine/routes";
import type { Env } from "./types";
import { settledWithin } from "./rpc/deadline-signal";
import type { AccessIdentity } from "./auth";
import {
  lockVoiceThinkConfig,
  resolveVoiceThinkConfig,
  VOICE_CALL_GREETING,
  VOICE_STT_KEYTERMS,
  type VoiceThinkConfig,
} from "./voice-think-config";
import { checkVoicePrompt } from "./voice-check-prompt";
import type { LayerAiBinding } from "./pi-engine/model-layers-runner";
import { runLayeredVoiceTurn } from "./voice-layers";
import { sanitizeLayerIds } from "./model-layers";
import { StillWorkingTimer, WORK_ACK, VOICE_ACK_THRESHOLD_MS } from "./voice-narration";
import { splitSpeakableClauses, VOICE_FLUX_GOLDEN_OPTIONS, VoiceLatencyTracker } from "./voice-latency";
import { ResilientTranscriber } from "./voice-resilient-transcriber";
import { generateFastVoiceOpener, type FastOpenerAi } from "./voice-fast-opener";

// If the turn resolves within this window, stay terse (just the reply). Only
// past it do we speak the up-front ack and periodic "still working" check-ins,
// so a quick "hi" is not prefaced with "I'll talk you through it."
// How often we poll for the reply while emitting check-ins.
const VOICE_CHECKIN_POLL_MS = 1000;
// Idle gap between spoken "still working" check-ins during a long turn.
const VOICE_CHECKIN_IDLE_MS = 20000;


const VoiceAgent = withVoice(Agent);

/**
 * Direct-routed voice agent. It exists ONLY to host the stock
 * @cloudflare/voice call lifecycle, which is proven to work over a direct
 * routeAgentRequest socket (see /voice-proof) but does NOT survive the
 * agents sub-agent WebSocket bridge that backs MyAgent facets. We verified
 * this empirically: a facet socket receives start_call but never emits
 * audio_config/listening, while the direct route does. (the agents sub-agent WS bridge drops start_call; a direct route does not).
 *
 * Each spoken turn is delegated by RPC to the canonical MyAgent facet
 * (runVoiceTurn), so the real Think transcript/tools/memory stay the single
 * source of truth and the reply broadcasts cf_agent_* frames to the open chat
 * socket (chat log updates live). We return the full assistant string so the
 * stock string TTS path synthesizes and speaks it.
 */
async function sessionEngine(env: Env, ownerEmail: string, sessionId: string): Promise<"pi" | "think"> {
  const row = await env.DB.prepare("SELECT engine FROM sessions WHERE id = ? AND owner_email = ?").bind(sessionId, ownerEmail.toLowerCase()).first<{ engine: string }>();
  return row?.engine === "pi" ? "pi" : "think";
}

export async function runEngineVoiceTurn(env: Env, identity: AccessIdentity, sessionId: string, transcript: string, signal?: AbortSignal): Promise<string> {
  if (await sessionEngine(env, identity.email, sessionId) === "pi") {
    const chat = await openPiChat(env, identity.email, sessionId);
    const receipt = await chat.submit(transcript);
    const stop = () => { void chat.abortAll().catch(() => undefined); };
    signal?.addEventListener("abort", stop, { once: true });
    try {
      const result = await chat.wait(receipt.operationId);
      return result.text ?? (result.reason ? `The turn ended: ${result.reason}` : "");
    } finally {
      signal?.removeEventListener("abort", stop);
    }
  }
  throw new Error("Voice needs a conversation on the pi engine.");
}

export class VoiceThinkAgent extends VoiceAgent<Env> {
  static options = { ...VoiceAgent.options, sendIdentityOnConnect: false };
  tts = new WorkersAITTS(this.env.AI, { speaker: "asteria" });
  private readonly spokenRecord = new SpokenRecord();

  override createTranscriber(): Transcriber {
    const flux = new WorkersAIFluxSTT(this.env.AI, { keyterms: [...VOICE_STT_KEYTERMS], ...VOICE_FLUX_GOLDEN_OPTIONS });
    const resilient = new ResilientTranscriber(flux, {
      keepaliveIntervalMs: 4_000,
      maxReconnects: 3,
      onEvent: (event, detail) => console.info("voice_stt_resilient", { event, ...detail }),
    });
    return new EchoGatedTranscriber(resilient, this.spokenRecord, (event, heard) => console.info("voice_echo_gate", { event, heard: heard.slice(0, 120) }));
  }

  override onInterrupt(): void {
    this.spokenRecord.silenced();
  }

  override beforeSynthesize(text: string): string | null {
    const spoken = speakable(text);
    if (spoken !== "") this.spokenRecord.spoke(spoken);
    return spoken === "" ? null : spoken;
  }

  /** Seeded by the route before the socket opens: which owner + Think session
   *  this voice call delegates into. */
  async seedSession(identity: AccessIdentity, sessionId: string, layers?: string[]) {
    const linked = lockVoiceThinkConfig(this.state as VoiceThinkConfig | undefined, { identity, sessionId, layers });
    this.setState({ ...(this.state as VoiceThinkConfig), ...linked } as VoiceThinkConfig);
  }

  async setLayers(layers: string[]) {
    this.setState({ ...(this.state as VoiceThinkConfig), layers: sanitizeLayerIds(layers) } as VoiceThinkConfig);
  }

  async onCallStart(connection: Connection): Promise<void> {
    try {
      await this.speak(connection, VOICE_CALL_GREETING);
    } catch (error) {
      console.error("voice_greeting_failed", { err: error instanceof Error ? error.message : String(error) });
    }
  }

  // Async generator: @cloudflare/voice's iterateText consumes an
  // AsyncIterable<string>, speaking each yielded segment as its own TTS
  // utterance. We use that to keep the owner informed during long, tool-heavy
  // turns: fast turns stay terse (just the reply); slow turns get an up-front
  // acknowledgement plus periodic "still working" check-ins so there is no
  // dead air. All yielded audio plays while the client half-duplex gate has
  // the mic suppressed, so it cannot feed back. Per-tool narration (C3b) is
  // deferred: it needs the facet->voice RPC to stream tool events, which is a
  // heavier change (see designs/1c-server-narration-checkins.md).
  // Returns an AsyncIterable<string> (a TextSource); @cloudflare/voice speaks
  // each yielded segment as its own utterance.
  async onTurn(transcript: string, context: VoiceTurnContext): Promise<AsyncGenerator<string>> {
    const cfg = resolveVoiceThinkConfig((this.state ?? {}) as VoiceThinkConfig, this.name);
    if (!(this.state as VoiceThinkConfig | undefined)?.identity || !(this.state as VoiceThinkConfig | undefined)?.sessionId) {
      if (cfg.identity && cfg.sessionId) this.setState({ ...(this.state as VoiceThinkConfig | undefined), ...cfg } as VoiceThinkConfig);
    }
    const env = this.env;
    const record = this.spokenRecord;
    const signal = context.signal;
    const latency = new VoiceLatencyTracker();
    async function* stream(): AsyncGenerator<string> {
      record.turnStarted();
      try {
        for await (const chunk of turn()) {
          latency.markLlmFirstChunk();
          for (const clause of splitSpeakableClauses(chunk)) {
            latency.markTtsFirstSpeak();
            yield clause;
          }
        }
      } finally {
        console.info("voice_latency_waterfall", { sessionId: cfg.sessionId ?? null, ...latency.snapshot() });
        record.turnEnded();
      }
    }
    async function* turn(): AsyncGenerator<string> {
      if (!cfg.identity || !cfg.sessionId) { yield "Voice session is not linked to a conversation yet."; return; }

      const safetyStart = Date.now();
      const enginePromise = sessionEngine(env, cfg.identity.email, cfg.sessionId).catch(() => null);
      try {
        const promptCheck = await checkVoicePrompt(env, transcript);
        latency.markSafety(safetyStart);
        if (!promptCheck.safe) {
          console.warn("voice_prompt_blocked", { categories: promptCheck.categories });
          yield "I can't help with that.";
          return;
        }
      } catch (error) {
        console.error("voice_prompt_check_failed", { err: error instanceof Error ? error.message : String(error) });
        yield "I can't help with that.";
        return;
      }

      const layers = sanitizeLayerIds(cfg.layers);
      if (layers.length > 0) {
        const doStart = Date.now();
        if (await enginePromise !== "pi") { yield "Voice needs a conversation on the pi engine."; return; }
        const chat = await openPiChat(env, cfg.identity.email, cfg.sessionId);
        latency.markDoOpen(doStart);
        try {
          yield* runLayeredVoiceTurn({ layers, transcript, chat, ai: env.AI as unknown as LayerAiBinding, signal });
        } catch (e) {
          console.error("voice_turn_failed", { err: e instanceof Error ? e.message : String(e) });
          yield "Voice turn error: " + (e instanceof Error ? e.message : String(e));
        }
        return;
      }

      let outcome: { reply: string } | { error: string } | null = null;
      const fastOpenerPromise = generateFastVoiceOpener(env.AI as unknown as FastOpenerAi, transcript, { signal });
      const runReply = (async () => {
        try {
          const reply = await runEngineVoiceTurn(env, cfg.identity!, cfg.sessionId!, transcript, signal);
          outcome = { reply: reply || "Sorry, I didn't catch a response." };
        } catch (e) {
          console.error("voice_turn_failed", { err: e instanceof Error ? e.message : String(e) });
          outcome = { error: "Voice turn error: " + (e instanceof Error ? e.message : String(e)) };
        }
      })();

      // Fast path: if the turn resolves quickly, stay terse.
      await settledWithin(runReply, VOICE_ACK_THRESHOLD_MS);
      if (!outcome) {
        // Slow turn: acknowledge, then emit bounded "still working" check-ins
        // until the reply lands.
        const now = Date.now();
        const checkins = new StillWorkingTimer(VOICE_CHECKIN_IDLE_MS, now);
        const fastOpener = await fastOpenerPromise;
        if (!outcome && !signal.aborted) {
          checkins.markSpoken(Date.now());
          yield fastOpener ?? WORK_ACK;
        }
        while (!outcome && !signal.aborted) {
          await settledWithin(runReply, VOICE_CHECKIN_POLL_MS);
          if (outcome) break;
          const line = checkins.tick(Date.now());
          if (line) yield line;
        }
      }

      if (signal.aborted || !outcome) return;
      const settled = outcome as { reply: string } | { error: string };
      yield "error" in settled ? settled.error : settled.reply;
    }
    return stream();
  }
}
