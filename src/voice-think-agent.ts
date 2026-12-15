import {contactLines,contactReply} from './voice-contact';
import { VoicePrefix } from "./voice-prefix";
import { admitVoice } from "./voice-admission";
import { VoiceMirror } from "./voice-mirror";
import { Agent, type Connection } from "agents";
import { withVoice, WorkersAIFluxSTT, type Transcriber, type VoiceTurnContext } from "@cloudflare/voice";
import { EchoGatedTranscriber, SpokenRecord } from "./voice-echo-gate";
import { ReconnectingTranscriber } from "./voice-reconnecting-transcriber";
import { speakable } from "./voice-speakable";
import { openPiChat } from "./pi-engine/routes";
import type { Env } from "./types";
import type { AccessIdentity } from "./auth";
import {
  lockVoiceThinkConfig,
  resolveVoiceThinkConfig,
  VOICE_CALL_GREETING,
  VOICE_STT_KEYTERMS,
  type VoiceThinkConfig,
} from "./voice-think-config";
import { checkVoicePrompt } from "./voice-check-prompt";
import { runFrontLayerOpener, type LayerAiBinding } from "./pi-engine/model-layers-runner";
import { sanitizeLayerIds } from "./model-layers";
import { WORK_ACK } from "./voice-narration";
import {
  describeLiveWorkStatus,
  matchFastVoiceCommand,
  routeVoiceUtterance,
} from "./voice-dual-brain";
import { sanitizeVoiceTtsConfig, SwappableWorkersAITTS, type VoiceTtsConfig } from "./voice-tts";
import { gatewayConfig } from "./llm";

const VOICE_GUARD_FAST_TIMEOUT_MS = 550;
const VOICE_FRONT_LAYER_TIMEOUT_MS = 750;
const VOICE_BG_POLL_MS = 250;
const VOICE_FLUX_EOT_THRESHOLD = 0.7;
const VOICE_FLUX_EAGER_EOT_THRESHOLD = 0.45;
const VOICE_FLUX_EOT_TIMEOUT_MS = 1_200;

const VoiceAgent = withVoice(Agent);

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

async function boundedPromptSafetyCheck(env: Env, transcript: string): Promise<{ safe: boolean; categories?: string[] }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const outcome = await Promise.race([
      checkVoicePrompt(env, transcript).then((res) => (res.safe ? { safe: true } : { safe: false, categories: [...res.categories] })).catch(() => ({ safe: false })),
      new Promise<{ safe: boolean }>((resolve) => {
        timer = setTimeout(() => resolve({ safe: false }), VOICE_GUARD_FAST_TIMEOUT_MS);
      }),
    ]);
    return outcome;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export class VoiceThinkAgent extends VoiceAgent<Env> {
  static options = { ...VoiceAgent.options, sendIdentityOnConnect: false };
  tts = new SwappableWorkersAITTS(
    this.env.AI,
    () => sanitizeVoiceTtsConfig((this.state as VoiceThinkConfig | undefined)?.tts),
    () => {
      try {
        return gatewayConfig(this.env);
      } catch {
        return null;
      }
    },
    fetch,
    true,
  );
  private readonly spokenRecord = new SpokenRecord();
  private activeConnection: Connection | null = null;
  private backgroundWorkGeneration = 0;
  private backgroundWorkActive = false;
  private openerSpeaking = false;
  private nextProactiveSpeakAt = 0;

  private mirror: VoiceMirror | undefined;

  override createTranscriber(connection: Connection): Transcriber {
    const flux = new WorkersAIFluxSTT(this.env.AI, {
      keyterms: [...VOICE_STT_KEYTERMS],
      eotThreshold: VOICE_FLUX_EOT_THRESHOLD,
      eagerEotThreshold: VOICE_FLUX_EAGER_EOT_THRESHOLD,
      eotTimeoutMs: VOICE_FLUX_EOT_TIMEOUT_MS,
    });
    const resilient = new ReconnectingTranscriber(flux, {
      onReconnectAttempt: (attempt, error) => console.warn("voice_stt_reconnecting", { attempt, err: error.message }),
      onReconnected: (attempt) => console.info("voice_stt_reconnected", { attempt }),
    });
    const gated = new EchoGatedTranscriber(resilient, this.spokenRecord, (event, heard) => console.info("voice_echo_gate", { event, heard: heard.slice(0, 120) }));
    return {
      createSession: (options) => gated.createSession({
        ...options,
        onInterim: text => {
          if (this.activeConnection?.id === connection.id) this.mirror?.update({ draft: text });
          options?.onInterim?.(text);
        },
        onUtterance: text => {
          if (this.activeConnection?.id === connection.id) this.mirror?.update({ draft: "" });
          options?.onUtterance?.(text);
        },
      }),
    };
  }

  override onInterrupt(connection: Connection): void {
    if (this.activeConnection?.id !== connection.id) return;
    this.mirror?.update({ caption: "" });
    this.backgroundWorkGeneration += 1;
    this.backgroundWorkActive = false;
    this.spokenRecord.silenced();
  }

  override beforeSynthesize(text: string): string | null {
    const spoken = speakable(text);
    if (spoken !== "") this.spokenRecord.spoke(spoken);
    return spoken === "" ? null : spoken;
  }

  override afterSynthesize(audio: ArrayBuffer | null, text: string, connection: Connection): ArrayBuffer | null {
    if (this.activeConnection?.id !== connection.id) return null;
    if (audio?.byteLength) this.mirror?.update({ caption: text });
    this.openerSpeaking = false;
    this.spokenRecord.turnEnded();
    return audio;
  }

  async seedSession(identity: AccessIdentity, sessionId: string, layers?: string[], tts?: VoiceTtsConfig) {
    const linked = lockVoiceThinkConfig(this.state as VoiceThinkConfig | undefined, { identity, sessionId, layers, tts });
    this.setState({ ...(this.state as VoiceThinkConfig), ...linked } as VoiceThinkConfig);
  }

  async setLayers(layers: string[]) {
    this.setState({ ...(this.state as VoiceThinkConfig), layers: sanitizeLayerIds(layers) } as VoiceThinkConfig);
  }

  async setTts(tts: VoiceTtsConfig) {
    this.setState({ ...(this.state as VoiceThinkConfig), tts: sanitizeVoiceTtsConfig(tts) } as VoiceThinkConfig);
  }

  async onCallStart(connection: Connection): Promise<void> {
    this.activeConnection = connection;
    const cfg = resolveVoiceThinkConfig((this.state ?? {}) as VoiceThinkConfig, this.name);
    if (cfg.identity && cfg.sessionId) {
      const owner = cfg.identity.email, sessionId = cfg.sessionId;
      this.mirror ??= new VoiceMirror(sessionId, frame => {
        this.ctx.waitUntil(openPiChat(this.env, owner, sessionId)
          .then(chat => chat.publishVoiceSnapshot(JSON.stringify(frame)))
          .catch(() => console.warn("voice_mirror_publish_failed")));
      });
      this.mirror.update({ draft: "", caption: "" });
    }
    try {
      this.ctx.waitUntil(this.tts.prepare(contactLines.map(t=>speakable(t))));
      await this.speak(connection, VOICE_CALL_GREETING);
    } catch (error) {
      console.error("voice_greeting_failed", { err: error instanceof Error ? error.message : String(error) });
    }
  }

  override async onCallEnd(connection: Connection): Promise<void> {
    if (this.activeConnection?.id === connection.id) {
      this.activeConnection = null;
      this.mirror?.update({ draft: "", caption: "" });
      this.backgroundWorkGeneration += 1;
      this.backgroundWorkActive = false;
    }
  }

  private async speakProactively(generation: number, line: string): Promise<void> {
    if (generation !== this.backgroundWorkGeneration) return;
    let waitSteps = 0;
    while (this.openerSpeaking && waitSteps < 15 && generation === this.backgroundWorkGeneration) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 150);
        });
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      waitSteps += 1;
    }
    const paceWaitMs = this.nextProactiveSpeakAt - Date.now();
    if (paceWaitMs > 0 && generation === this.backgroundWorkGeneration) {
      let paceTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await new Promise<void>((resolve) => {
          paceTimer = setTimeout(resolve, Math.min(paceWaitMs, 4_000));
        });
      } finally {
        if (paceTimer !== undefined) clearTimeout(paceTimer);
      }
    }
    if (generation !== this.backgroundWorkGeneration) return;
    const connection = this.activeConnection;
    if (!connection) return;
    const cleaned = speakable(line);
    if (!cleaned) return;
    const estimatedMs = Math.max(1_000, Math.min(5_500, cleaned.split(/\s+/u).length * 320));
    this.nextProactiveSpeakAt = Date.now() + estimatedMs;
    try {
      await this.speak(connection, cleaned);
    } catch (error) {
      console.warn("voice_proactive_speak_failed", { err: error instanceof Error ? error.message : String(error) });
    }
  }

  private dispatchBackgroundWork(
    chat: Awaited<ReturnType<typeof openPiChat>>,
    transcript: string,
    reopen: () => ReturnType<typeof openPiChat>,
  ): void {
    const stream=this.relayVoice(chat,transcript,reopen);
    const generation=this.backgroundWorkGeneration+1;
    this.nextProactiveSpeakAt=Date.now();
    this.ctx.waitUntil((async()=>{
      for await(const part of stream) await this.speakProactively(generation,part);
    })());
  }

  private async *relayVoice(chat:Awaited<ReturnType<typeof openPiChat>>,transcript:string,reopen:()=>ReturnType<typeof openPiChat>) {
    const generation=++this.backgroundWorkGeneration;
    this.backgroundWorkActive=true;
      try {
        const receipt = await admitVoice(chat, reopen, transcript);
        chat = receipt.chat;
        const prefix = new VoicePrefix();
        if (generation !== this.backgroundWorkGeneration) return;

        let settled = false;
        const waitPromise = chat.wait(receipt.operationId).finally(() => {
          settled = true;
        });
        waitPromise.catch(() => undefined);
        while (!settled && generation === this.backgroundWorkGeneration && this.activeConnection) {
          let pollTimer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              waitPromise.then(() => undefined, () => undefined),
              new Promise<void>((resolve) => {
                pollTimer = setTimeout(resolve, VOICE_BG_POLL_MS);
              }),
            ]);
          } finally {
            if (pollTimer !== undefined) clearTimeout(pollTimer);
          }
          if (settled || generation !== this.backgroundWorkGeneration || !this.activeConnection) break;
          try {
            const text = await Promise.race([
              chat.voicePartial(receipt.operationId),
              waitPromise.then(() => ""),
            ]);
            if (settled || generation !== this.backgroundWorkGeneration) break;
            const segment = prefix.take(text);
            if (segment) yield segment+' ';
          } catch {}
        }

        if (generation !== this.backgroundWorkGeneration) return;
        const result = await waitPromise;
        if (generation !== this.backgroundWorkGeneration) return;
        const answer = prefix.take(result.text ?? "", true);
        if (!answer) return;
        for (const part of answer.match(/.{1,480}(?:\s+|$)|.{1,480}/gu) ?? []) {
          if (generation !== this.backgroundWorkGeneration || !this.activeConnection) return;
          yield part;
        }
      } catch (error) {
        if (generation !== this.backgroundWorkGeneration) return;
        console.warn("voice_relay_error");
        yield "I couldn't retrieve that reply.";
      } finally {
        if (generation === this.backgroundWorkGeneration) {
          this.backgroundWorkActive = false;
        }
      }
  }

  async onTurn(transcript: string, context: VoiceTurnContext): Promise<string | AsyncIterable<string>> {
    if (context.connection.id !== this.activeConnection?.id) return "";
    const startedAt = Date.now();
    const cfg = resolveVoiceThinkConfig((this.state ?? {}) as VoiceThinkConfig, this.name);
    if (!(this.state as VoiceThinkConfig | undefined)?.identity || !(this.state as VoiceThinkConfig | undefined)?.sessionId) {
      if (cfg.identity && cfg.sessionId) this.setState({ ...(this.state as VoiceThinkConfig | undefined), ...cfg } as VoiceThinkConfig);
    }
    const env = this.env;
    const signal = context.signal;
    this.spokenRecord.turnStarted();
    this.openerSpeaking = true;

    const finish = (line: string, meta: Record<string, unknown>): string => {
      console.info("voice_turn_latency", { firstSpokenMs: Date.now() - startedAt, ...meta });
      return line;
    };

    try {
      if (!cfg.identity || !cfg.sessionId) {
        return finish("Voice session is not linked to a conversation yet.", { mode: "unlinked" });
      }
      if (await sessionEngine(env, cfg.identity.email, cfg.sessionId) !== "pi") {
        return finish("Voice needs a conversation on the pi engine.", { mode: "wrong_engine" });
      }

      const ai = env.AI as unknown as LayerAiBinding | undefined;
      const chat = await openPiChat(env, cfg.identity.email, cfg.sessionId);
      const owner = cfg.identity.email, pinned = cfg.sessionId;
      const reopen = () => openPiChat(env, owner, pinned);
      const chatBusy = this.backgroundWorkActive;

      const fastCmd = matchFastVoiceCommand(transcript, chatBusy);
      if (fastCmd === "stop") {
        this.backgroundWorkGeneration += 1;
        this.backgroundWorkActive = false;
        await chat.abortAll().catch(() => undefined);
        return finish("Stopped.", { mode: "fast_stop", chatBusy });
      }
      if (fastCmd === "status") {
        let progress: { busy: boolean; lastEntryId: number; entries: Array<{ id: number; model?: unknown[] }>; partial: unknown | null } = {
          busy: chatBusy,
          lastEntryId: 0,
          entries: [],
          partial: null,
        };
        try {
          progress = (await chat.voiceTurnProgress(0)) as typeof progress;
        } catch {}
        return finish(describeLiveWorkStatus(progress), { mode: "fast_status", chatBusy });
      }

      if (!chatBusy && contactReply(transcript)) {
        const guard=await boundedPromptSafetyCheck(env,transcript);
        if(!guard.safe) return finish("I can't help with that.",{mode:'blocked'});
        if(signal.aborted || context.connection.id!==this.activeConnection?.id)return '';
        const line=await chat.voiceContact(transcript);
        if(line) return signal.aborted || context.connection.id!==this.activeConnection?.id ? '' : finish(line,{mode:'contact'});
      }
      const layers = sanitizeLayerIds(cfg.layers);
      if (layers.length > 0) {
        const frontLayer = layers[0];
        const isClefLayer = frontLayer === "clef-2-router" || frontLayer === "clef-router" || frontLayer === "clef-flash";
        const [safety, frontReply] = await Promise.all([
          boundedPromptSafetyCheck(env, transcript),
          isClefLayer
            ? routeVoiceUtterance(ai, transcript, chatBusy).then((d) => ({ intent: d.intent, opener: d.opener }))
            : runFrontLayerOpener(ai, frontLayer, transcript, { deadlineMs: VOICE_FRONT_LAYER_TIMEOUT_MS })
                .then((r) => ({ intent: "dispatch_work" as const, opener: r.text }))
                .catch(() => ({ intent: "dispatch_work" as const, opener: WORK_ACK })),
        ]);

        if (!safety.safe) {
          console.warn("voice_prompt_blocked", { categories: safety.categories });
          return finish("I can't help with that.", { mode: "blocked", layer: frontLayer });
        }
        if (signal.aborted) {
          this.openerSpeaking = false;
          this.spokenRecord.turnEnded();
          return "";
        }

        if (context.connection.id !== this.activeConnection?.id) return "";
        if (frontReply.intent === "quick_reply") return this.relayVoice(chat,transcript,reopen);
        this.dispatchBackgroundWork(chat, transcript, reopen);
        return finish(
          frontReply.opener || (chatBusy ? "Got it, steering that now." : WORK_ACK),
          { mode: "layered_dual_brain", layer: frontLayer, layersCount: layers.length, chatBusy },
        );
      }

      const [safety, decision] = await Promise.all([
        boundedPromptSafetyCheck(env, transcript),
        routeVoiceUtterance(ai, transcript, chatBusy),
      ]);

      if (!safety.safe) {
        console.warn("voice_prompt_blocked", { categories: safety.categories });
        return finish("I can't help with that.", { mode: "blocked" });
      }
      if (signal.aborted) {
        this.openerSpeaking = false;
        this.spokenRecord.turnEnded();
        return "";
      }

      if (decision.intent === "stop") {
        this.backgroundWorkGeneration += 1;
        this.backgroundWorkActive = false;
        await chat.abortAll().catch(() => undefined);
        return finish("Stopped.", { mode: "clef_stop" });
      }

      if (decision.intent === "status") {
        let progress: { busy: boolean; lastEntryId: number; entries: Array<{ id: number; model?: unknown[] }>; partial: unknown | null } = {
          busy: chatBusy,
          lastEntryId: 0,
          entries: [],
          partial: null,
        };
        try {
          progress = (await chat.voiceTurnProgress(0)) as typeof progress;
        } catch {}
        return finish(describeLiveWorkStatus(progress), { mode: "clef_status" });
      }

      if (context.connection.id !== this.activeConnection?.id) return "";
      if (decision.intent === "quick_reply") return this.relayVoice(chat,transcript,reopen);
        this.dispatchBackgroundWork(chat, transcript, reopen);
        return finish(
        decision.opener || (chatBusy ? "Got it, steering that now." : WORK_ACK),
        { mode: "dual_brain_async", intent: decision.intent, routerMs: decision.ms, chatBusy },
      );
    } catch (error) {
      this.openerSpeaking = false;
      this.spokenRecord.turnEnded();
      console.error("voice_turn_failed", { err: error instanceof Error ? error.message : String(error) });
      return "Voice turn error: " + (error instanceof Error ? error.message : String(error));
    }
  }
}
