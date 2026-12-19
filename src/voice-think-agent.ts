import { sanitizeLayerIds } from "./model-layers";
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
import {
  describeLiveWorkStatus,
  matchFastVoiceCommand,
} from "./voice-dual-brain";
import { sanitizeVoiceTtsConfig, SwappableWorkersAITTS, type VoiceTtsConfig } from "./voice-tts";
import { gatewayConfig } from "./llm";

const VOICE_GUARD_FAST_TIMEOUT_MS = 550;
const VOICE_BG_POLL_MS = 140;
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
          if (text.trim() && this.activeConnection?.id === connection.id) this.mirror?.update({ draft: text });
          options?.onInterim?.(text);
        },
        onUtterance: text => {
          if (text.trim() && this.activeConnection?.id === connection.id) this.mirror?.update({ draft: text });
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
    this.spokenRecord.turnEnded();
    this.spokenRecord.silenced();
  }

  override beforeSynthesize(text: string): string | null {
    const spoken = speakable(text);
    if (spoken !== "") { this.spokenRecord.turnStarted(); this.spokenRecord.spoke(spoken); }
    return spoken === "" ? null : spoken;
  }

  override afterSynthesize(audio: ArrayBuffer | null, text: string, connection: Connection): ArrayBuffer | null {
    if (this.activeConnection?.id !== connection.id) return null;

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
    connection.send(JSON.stringify({type:'blue_voice_ready',revision:'timeline-s1-1'}));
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

  private async *relayVoice(chat:Awaited<ReturnType<typeof openPiChat>>,admission:ReturnType<typeof admitVoice<typeof chat>>,signal:AbortSignal,operationId:string) {
    const generation=++this.backgroundWorkGeneration;
    this.backgroundWorkActive=true;
    const active=()=>!signal.aborted && generation===this.backgroundWorkGeneration && !!this.activeConnection;
    let emitted=false;
      try {
        let openerCount=0;
        let admitted=false;
        let settled=false;
        const prefix=new VoicePrefix();
        const waitPromise=admission.then(receipt=>{
          chat=receipt.chat;
          admitted=true;
          return chat.wait(operationId);
        }).finally(()=>{settled=true;});
        waitPromise.catch(() => undefined);
        while (!settled && active()) {
          if(!emitted && chat.voiceOpeners){
            const lines=await chat.voiceOpeners(operationId).catch(()=>[] as string[]);
            if(!active() || settled) break;
            for(const line of lines.slice(openerCount)){
              if(!active() || settled)break;
              openerCount++;
              const clean=speakable(line);
              if(clean) yield clean+' ';
            }
          }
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
          if (settled || !active()) break;
          if (!admitted) continue;
          try {
            const text = await Promise.race([
              chat.voicePartial(operationId),
              waitPromise.then(() => ""),
            ]);
            if (settled || !active()) break;
            const segment = prefix.take(text);
            if (segment) { emitted=true; yield segment+' '; }
          } catch {}
        }

        if (!active()) return;
        const result = await waitPromise;
        if (!active()) return;
        const answer = prefix.take(result.text ?? "", true);
        if (!answer) {
          if (!emitted) yield "That turn ended without a spoken answer.";
          return;
        }
        for (const part of answer.match(/.{1,480}(?:\s+|$)|.{1,480}/gu) ?? []) {
          if (!active()) return;
          yield part;
        }
      } catch (error) {
        if (!active()) return;
        console.warn("voice_relay_error");
        yield "I couldn't retrieve that reply.";
      } finally {
        this.mirror?.settle(operationId);
        if (generation === this.backgroundWorkGeneration) {
          this.backgroundWorkActive = false;
        }
      }
  }

  async onTurn(transcript: string, context: VoiceTurnContext): Promise<string | AsyncIterable<string>> {
    if (context.connection.id !== this.activeConnection?.id) return "";
    const operationId=this.mirror?.seal(transcript)??`voice-${crypto.randomUUID()}`;
    let handedOff=false;
    const startedAt = Date.now();
    const cfg = resolveVoiceThinkConfig((this.state ?? {}) as VoiceThinkConfig, this.name);
    if (!(this.state as VoiceThinkConfig | undefined)?.identity || !(this.state as VoiceThinkConfig | undefined)?.sessionId) {
      if (cfg.identity && cfg.sessionId) this.setState({ ...(this.state as VoiceThinkConfig | undefined), ...cfg } as VoiceThinkConfig);
    }
    const env = this.env;
    const signal = context.signal;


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

      const guard=await boundedPromptSafetyCheck(env,transcript);
      if (!guard.safe) return finish("I can't help with that.",{mode:'blocked'});
      if (signal.aborted || context.connection.id!==this.activeConnection?.id) return '';
      if (contactReply(transcript)) {
        const line=await chat.voiceContact(transcript,operationId);
        if (signal.aborted || context.connection.id!==this.activeConnection?.id) return '';
        if (line) return finish(line,{mode:'contact'});
      }
      const admission=admitVoice(chat,reopen,transcript,operationId,sanitizeLayerIds(cfg.layers));
      this.ctx.waitUntil(admission.then(()=>undefined,()=>this.mirror?.settle(operationId)));
      handedOff=true;
      return this.relayVoice(chat,admission,signal,operationId);
    } catch (error) {
      this.spokenRecord.turnEnded();
      console.error("voice_turn_failed", { err: error instanceof Error ? error.message : String(error) });
      return "I couldn’t connect that turn to the conversation.";
    } finally {
      if(!handedOff)this.mirror?.settle(operationId);
    }
  }
}
