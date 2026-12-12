// Voice-mode status helpers extracted from Chat.svelte: the hands-free status
// labels and the turn-boundary chime controller. The pure transition logic
// lives in ./voice-chime.ts; this module owns the (lazy) AudioContext so the
// component only forwards status changes.
import type { VoiceStatus } from "../fsm/voice-status";
import { chimeForTransition, chimeTones, type ChimeCue } from "./voice-chime";

/** Hands-free audio state label (no client-side transcript). */
export function voiceActiveLabel(status: VoiceStatus, starting: boolean): string {
  if (starting) return "Connecting audio…";
  if (status === "listening") return "Listening…";
  if (status === "thinking") return "Working…";
  if (status === "speaking") return "Speaking…";
  return "Audio active";
}

export function voicePreparationLabel(ready: boolean): string {
  return ready ? "Audio ready · tap the microphone again" : "Connecting audio…";
}

type AudioParamLike = {
  value: number;
  setValueAtTime(v: number, t: number): unknown;
  exponentialRampToValueAtTime(v: number, t: number): unknown;
};
type NodeLike = { connect(dest: any): any };
type OscLike = NodeLike & { type: string; frequency: AudioParamLike; start(t: number): void; stop(t: number): void };
type GainLike = NodeLike & { gain: AudioParamLike };
export type ChimeAudioContext = {
  readonly currentTime: number;
  readonly destination: unknown;
  createOscillator(): OscLike;
  createGain(): GainLike;
  resume?(): Promise<unknown> | unknown;
  close?(): Promise<unknown> | unknown;
};

/** Default AudioContext factory (null when WebAudio is unavailable). */
export function browserChimeContext(): ChimeAudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  return Ctor ? (new Ctor() as unknown as ChimeAudioContext) : null;
}

/**
 * Turn-boundary chime controller. `onStatus(next)` plays a cue only on the
 * agent-turn edges decided by chimeForTransition. Best-effort: audio errors
 * never propagate into the voice pipeline.
 */
export function createChimeController(makeContext: () => ChimeAudioContext | null = browserChimeContext) {
  let ctx: ChimeAudioContext | null = null;
  let prev: VoiceStatus = "idle";
  function play(cue: Exclude<ChimeCue, null>) {
    try {
      if (!ctx) ctx = makeContext();
      if (!ctx) return;
      void ctx.resume?.();
      const now = ctx.currentTime;
      for (const tone of chimeTones(cue)) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = tone.freq;
        // Short attack/decay envelope so notes are soft, not clicky.
        gain.gain.setValueAtTime(0.0001, now + tone.start);
        gain.gain.exponentialRampToValueAtTime(tone.gain, now + tone.start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + tone.start + tone.duration);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now + tone.start);
        osc.stop(now + tone.start + tone.duration + 0.02);
      }
    } catch {
      /* chime is best-effort; never block the turn */
    }
  }
  return {
    onStatus(next: VoiceStatus): ChimeCue {
      const cue = chimeForTransition(prev, next);
      prev = next;
      if (cue) play(cue);
      return cue;
    },
    /** Forget the last status (next transition is judged from idle). */
    reset() {
      prev = "idle";
    },
    /** Detach and close the AudioContext. */
    async close() {
      const c = ctx;
      ctx = null;
      try {
        await c?.close?.();
      } catch {
        /* ignore */
      }
    },
  };
}
