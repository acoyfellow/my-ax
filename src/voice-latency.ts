/**
 * Voice Golden Path latency instrumentation & clause-level TTS chunking.
 * Target: <1000ms from end-of-speech (STT final) to first synthesized audio chunk.
 */

export const VOICE_FLUX_GOLDEN_OPTIONS = {
  /** Tightened from 0.75 -> 0.55 so natural pauses finalize ~400-800ms sooner. */
  eotThreshold: 0.55,
  /** Tightened from 3500ms -> 900ms so uncertain pauses never stall for 3.5s. */
  eagerEotThreshold: 0.45,
  eotTimeoutMs: 900,
} as const;

export interface VoiceLatencyWaterfall {
  turnStartMs: number;
  safetyMs: number | null;
  doOpenMs: number | null;
  llmFirstChunkMs: number | null;
  ttsFirstSpeakMs: number | null;
  totalToFirstAudioMs: number | null;
}

export class VoiceLatencyTracker {
  private readonly t0: number;
  private safetyMs: number | null = null;
  private doOpenMs: number | null = null;
  private llmFirstChunkMs: number | null = null;
  private ttsFirstSpeakMs: number | null = null;

  constructor(private readonly now: () => number = Date.now) {
    this.t0 = this.now();
  }

  markSafety(startedAt: number) {
    this.safetyMs = Math.max(0, this.now() - startedAt);
  }

  markDoOpen(startedAt: number) {
    this.doOpenMs = Math.max(0, this.now() - startedAt);
  }

  markLlmFirstChunk() {
    if (this.llmFirstChunkMs === null) {
      this.llmFirstChunkMs = Math.max(0, this.now() - this.t0);
    }
  }

  markTtsFirstSpeak() {
    if (this.ttsFirstSpeakMs === null) {
      this.ttsFirstSpeakMs = Math.max(0, this.now() - this.t0);
    }
  }

  snapshot(): VoiceLatencyWaterfall {
    return {
      turnStartMs: this.t0,
      safetyMs: this.safetyMs,
      doOpenMs: this.doOpenMs,
      llmFirstChunkMs: this.llmFirstChunkMs,
      ttsFirstSpeakMs: this.ttsFirstSpeakMs,
      totalToFirstAudioMs: this.ttsFirstSpeakMs ?? this.llmFirstChunkMs,
    };
  }
}

/**
 * Split a reply into short, natural spoken clauses/sentences so WorkersAITTS
 * begins synthesizing and streaming audio on the first phrase (~6-12 words)
 * rather than blocking until an entire paragraph is synthesized.
 */
export function splitSpeakableClauses(text: string): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  // First split on sentence boundaries (. ! ? ;)
  const sentences = clean.split(/(?<=[.!?;])\s+/u).map((s) => s.trim()).filter(Boolean);
  const out: string[] = [];
  for (const s of sentences) {
    // If a first sentence is long (>90 chars) and has a natural comma/dash pause, split the lead clause
    if (out.length === 0 && s.length > 90) {
      const m = /^(.{20,120}?[,—–:-])\s+(.+)$/u.exec(s);
      if (m) {
        out.push(m[1].trim(), m[2].trim());
        continue;
      }
    }
    out.push(s);
  }
  return out;
}
