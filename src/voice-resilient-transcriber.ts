import type { Transcriber, TranscriberSession, TranscriberSessionOptions } from "@cloudflare/voice";

/**
 * Wraps a streaming Transcriber (e.g. WorkersAIFluxSTT) so that:
 * 1. When client audio pauses (e.g. half-duplex mic suppression while the agent
 *    is thinking or speaking), a tiny 10ms zero-PCM silence keepalive frame is
 *    fed every `keepaliveIntervalMs` so Deepgram Flux never hits its ~10s idle
 *    WebSocket timeout.
 * 2. If the upstream STT WebSocket still drops mid-call (`onFatalError`), it
 *    transparently opens a fresh underlying session (up to `maxReconnects`
 *    consecutive attempts) instead of killing the entire voice call with
 *    "Speech recognition connection was lost".
 */
export interface ResilientTranscriberOptions {
  /** Feed a silence frame when no audio arrived for this many ms. Default: 4000ms. */
  keepaliveIntervalMs?: number;
  /** Max consecutive reconnects before surfacing onFatalError. Default: 3. */
  maxReconnects?: number;
  /** Optional structured logger for keepalive/reconnect events. */
  onEvent?: (event: "keepalive" | "reconnecting" | "reconnected" | "fatal", detail?: Record<string, unknown>) => void;
}

// 10ms of 16kHz 16-bit mono PCM silence (160 samples * 2 bytes = 320 bytes).
const SILENCE_FRAME_10MS = new ArrayBuffer(320);

export class ResilientTranscriber implements Transcriber {
  private readonly keepaliveIntervalMs: number;
  private readonly maxReconnects: number;
  private readonly onEvent?: ResilientTranscriberOptions["onEvent"];

  constructor(
    private readonly inner: Transcriber,
    options: ResilientTranscriberOptions = {},
  ) {
    this.keepaliveIntervalMs = options.keepaliveIntervalMs ?? 4_000;
    this.maxReconnects = options.maxReconnects ?? 3;
    this.onEvent = options.onEvent;
  }

  createSession(options?: TranscriberSessionOptions): TranscriberSession {
    let closed = false;
    let consecutiveFailures = 0;
    let lastFeedAt = Date.now();
    let activeSession: TranscriberSession | null = null;
    let reconnecting = false;

    const startInner = (isReconnect: boolean): TranscriberSession => {
      const innerOpts: TranscriberSessionOptions = {
        ...options,
        onInterim: (text) => {
          consecutiveFailures = 0;
          options?.onInterim?.(text);
        },
        onSpeechStart: () => {
          consecutiveFailures = 0;
          options?.onSpeechStart?.();
        },
        onUtterance: (text) => {
          consecutiveFailures = 0;
          options?.onUtterance?.(text);
        },
        onFatalError: (err) => {
          if (closed) return;
          // Startup failure on the initial connect should still fail fast.
          if (!isReconnect && !activeSession) {
            options?.onFatalError?.(err);
            return;
          }
          if (reconnecting) return;
          consecutiveFailures += 1;
          if (consecutiveFailures > this.maxReconnects) {
            this.onEvent?.("fatal", { attempts: consecutiveFailures, err: err instanceof Error ? err.message : String(err) });
            options?.onFatalError?.(err);
            return;
          }
          reconnecting = true;
          this.onEvent?.("reconnecting", { attempt: consecutiveFailures, err: err instanceof Error ? err.message : String(err) });
          try {
            activeSession?.close();
          } catch {}
          const next = startInner(true);
          activeSession = next;
          const waitReady = next.waitUntilReady?.();
          if (waitReady) {
            void waitReady
              .then(() => {
                reconnecting = false;
                if (!closed) this.onEvent?.("reconnected", { attempt: consecutiveFailures });
              })
              .catch((reconnErr) => {
                reconnecting = false;
                if (!closed) {
                  this.onEvent?.("fatal", { attempts: consecutiveFailures, err: reconnErr instanceof Error ? reconnErr.message : String(reconnErr) });
                  options?.onFatalError?.(reconnErr);
                }
              });
          } else {
            reconnecting = false;
            this.onEvent?.("reconnected", { attempt: consecutiveFailures });
          }
        },
      };
      return this.inner.createSession(innerOpts);
    };

    activeSession = startInner(false);

    const keepaliveTimer =
      this.keepaliveIntervalMs > 0
        ? setInterval(() => {
            if (closed || reconnecting || !activeSession) return;
            if (Date.now() - lastFeedAt >= this.keepaliveIntervalMs - 250) {
              lastFeedAt = Date.now();
              this.onEvent?.("keepalive");
              try {
                activeSession.feed(SILENCE_FRAME_10MS);
              } catch {}
            }
          }, this.keepaliveIntervalMs)
        : null;

    return {
      waitUntilReady: () => activeSession?.waitUntilReady?.() ?? Promise.resolve(),
      feed: (chunk: ArrayBuffer) => {
        if (closed) return;
        lastFeedAt = Date.now();
        activeSession?.feed(chunk);
      },
      close: () => {
        if (closed) return;
        closed = true;
        if (keepaliveTimer !== null) clearInterval(keepaliveTimer);
        try {
          activeSession?.close();
        } catch {}
        activeSession = null;
      },
    };
  }
}
