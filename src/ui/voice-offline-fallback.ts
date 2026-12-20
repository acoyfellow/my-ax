import type { LocalTtsFallback } from "../voice-tts";

export type OfflineTtsEngine = "sanotts-local" | "speech-synthesis" | "none";

export interface OfflineTtsSpeakResult {
  readonly played: boolean;
  readonly engine: OfflineTtsEngine;
  readonly bytes: number;
}

export interface BrowserOfflineTtsDeps {
  readonly localProvider?: LocalTtsFallback | null;
  readonly playWav?: (wav: ArrayBuffer, signal?: AbortSignal) => Promise<void>;
  readonly speakWithBrowser?: (text: string, signal?: AbortSignal) => Promise<boolean>;
}

async function defaultPlayWav(wav: ArrayBuffer, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted || typeof AudioContext === "undefined") return;
  const ctx = new AudioContext();
  try {
    const audioBuffer = await ctx.decodeAudioData(wav.slice(0));
    if (signal?.aborted) return;
    await new Promise<void>((resolve) => {
      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(ctx.destination);
      const cleanup = () => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      };
      const onAbort = () => {
        try {
          source.stop();
        } catch {
        }
        cleanup();
      };
      source.onended = cleanup;
      signal?.addEventListener("abort", onAbort, { once: true });
      source.start();
    });
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

async function defaultSpeakWithBrowser(text: string, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted || typeof window === "undefined" || !("speechSynthesis" in window)) return false;
  const synth = window.speechSynthesis;
  return await new Promise<boolean>((resolve) => {
    const utterance = new SpeechSynthesisUtterance(text);
    const finish = (ok: boolean) => {
      signal?.removeEventListener("abort", onAbort);
      resolve(ok);
    };
    const onAbort = () => {
      try {
        synth.cancel();
      } catch {
      }
      finish(false);
    };
    utterance.onend = () => finish(true);
    utterance.onerror = () => finish(false);
    signal?.addEventListener("abort", onAbort, { once: true });
    synth.speak(utterance);
  });
}

export function createBrowserOfflineTtsFallback(deps: BrowserOfflineTtsDeps = {}) {
  let activeController: AbortController | null = null;
  const playWav = deps.playWav ?? defaultPlayWav;
  const speakWithBrowser = deps.speakWithBrowser ?? defaultSpeakWithBrowser;

  const stop = () => {
    activeController?.abort();
    activeController = null;
  };

  const speak = async (text: string, externalSignal?: AbortSignal): Promise<OfflineTtsSpeakResult> => {
    const trimmed = text.trim();
    if (!trimmed || externalSignal?.aborted) {
      return { played: false, engine: "none", bytes: 0 };
    }
    stop();
    const controller = new AbortController();
    activeController = controller;
    const onExternalAbort = () => controller.abort();
    externalSignal?.addEventListener("abort", onExternalAbort, { once: true });

    try {
      if (deps.localProvider) {
        try {
          const wav = await deps.localProvider.synthesize(trimmed, controller.signal);
          if (!controller.signal.aborted && wav && wav.byteLength > 44) {
            await playWav(wav, controller.signal);
            if (!controller.signal.aborted) {
              return { played: true, engine: "sanotts-local", bytes: wav.byteLength };
            }
            return { played: false, engine: "sanotts-local", bytes: 0 };
          }
        } catch {
          if (controller.signal.aborted) {
            return { played: false, engine: "none", bytes: 0 };
          }
        }
      }

      if (controller.signal.aborted) {
        return { played: false, engine: "none", bytes: 0 };
      }

      const spoke = await speakWithBrowser(trimmed, controller.signal);
      return {
        played: spoke && !controller.signal.aborted,
        engine: spoke ? "speech-synthesis" : "none",
        bytes: 0,
      };
    } finally {
      externalSignal?.removeEventListener("abort", onExternalAbort);
      if (activeController === controller) {
        activeController = null;
      }
    }
  };

  return { speak, stop };
}
