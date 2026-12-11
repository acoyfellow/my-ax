import type { Transcriber, TranscriberSession, TranscriberSessionOptions } from "agents/voice";

export const STT_KEEPALIVE_INTERVAL_MS = 4_000;
export const STT_RECONNECT_BACKOFF_MS: readonly number[] = [250, 600, 1200, 2000, 3000];
export const STT_HEALTHY_RESET_MS = 10_000;
export const STT_AUDIO_RING_MAX_CHUNKS = 32;
export const STT_SILENCE_FRAME_BYTES = 320;

export type ReconnectingTranscriberOptions = {
  readonly keepaliveIntervalMs?: number;
  readonly backoffMs?: readonly number[];
  readonly healthyResetMs?: number;
  readonly maxBufferedChunks?: number;
  readonly now?: () => number;
  readonly setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  readonly clearTimeoutFn?: (handle: ReturnType<typeof setTimeout>) => void;
  readonly setIntervalFn?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  readonly clearIntervalFn?: (handle: ReturnType<typeof setInterval>) => void;
  readonly onReconnectAttempt?: (attempt: number, error: Error) => void;
  readonly onReconnected?: (attempt: number) => void;
};

function createSilenceFrame(): ArrayBuffer {
  return new ArrayBuffer(STT_SILENCE_FRAME_BYTES);
}

class ReconnectingTranscriberSession implements TranscriberSession {
  private current: TranscriberSession | null = null;
  private generation = 0;
  private closed = false;
  private ready = false;
  private everReady = false;
  private reconnecting = false;
  private consecutiveFailures = 0;
  private lastConnectedAt = 0;
  private lastAudioSentAt = 0;
  private lastAgentContext: string | null = null;
  private pendingChunks: ArrayBuffer[] = [];
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  private initialReadyResolve: (() => void) | null = null;
  private initialReadyReject: ((error: Error) => void) | null = null;
  private readonly initialReadyPromise: Promise<void>;

  private readonly keepaliveIntervalMs: number;
  private readonly backoffMs: readonly number[];
  private readonly healthyResetMs: number;
  private readonly maxBufferedChunks: number;
  private readonly now: () => number;
  private readonly setTimeoutFn: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimeoutFn: (handle: ReturnType<typeof setTimeout>) => void;
  private readonly setIntervalFn: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  private readonly clearIntervalFn: (handle: ReturnType<typeof setInterval>) => void;

  constructor(
    private readonly inner: Transcriber,
    private readonly sessionOptions: TranscriberSessionOptions,
    private readonly config: ReconnectingTranscriberOptions,
  ) {
    this.keepaliveIntervalMs = config.keepaliveIntervalMs ?? STT_KEEPALIVE_INTERVAL_MS;
    this.backoffMs = config.backoffMs ?? STT_RECONNECT_BACKOFF_MS;
    this.healthyResetMs = config.healthyResetMs ?? STT_HEALTHY_RESET_MS;
    this.maxBufferedChunks = config.maxBufferedChunks ?? STT_AUDIO_RING_MAX_CHUNKS;
    this.now = config.now ?? Date.now;
    this.setTimeoutFn = config.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimeoutFn = config.clearTimeoutFn ?? ((handle) => clearTimeout(handle));
    this.setIntervalFn = config.setIntervalFn ?? ((fn, ms) => setInterval(fn, ms));
    this.clearIntervalFn = config.clearIntervalFn ?? ((handle) => clearInterval(handle));
    this.initialReadyPromise = new Promise<void>((resolve, reject) => {
      this.initialReadyResolve = resolve;
      this.initialReadyReject = reject;
    });
    this.initialReadyPromise.catch(() => undefined);
    this.startKeepalive();
    this.openInnerSession(false);
  }

  waitUntilReady(): Promise<void> {
    return this.initialReadyPromise;
  }

  feed(chunk: ArrayBuffer): void {
    if (this.closed) return;
    if (this.ready && this.current) {
      this.lastAudioSentAt = this.now();
      this.current.feed(chunk);
      return;
    }
    this.pendingChunks.push(chunk);
    if (this.pendingChunks.length > this.maxBufferedChunks) {
      this.pendingChunks.splice(0, this.pendingChunks.length - this.maxBufferedChunks);
    }
  }

  updateAgentContext(text: string): void {
    this.lastAgentContext = text;
    if (this.ready && this.current?.updateAgentContext) {
      this.current.updateAgentContext(text);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.ready = false;
    this.reconnecting = false;
    this.pendingChunks = [];
    this.clearReconnectTimer();
    this.stopKeepalive();
    this.closeCurrentInner();
    this.resolveInitialReady();
  }

  private startKeepalive(): void {
    if (this.keepaliveIntervalMs <= 0) return;
    this.keepaliveTimer = this.setIntervalFn(() => {
      if (this.closed || !this.ready || !this.current) return;
      const elapsed = this.now() - this.lastAudioSentAt;
      if (elapsed < this.keepaliveIntervalMs) return;
      this.lastAudioSentAt = this.now();
      try {
        this.current.feed(createSilenceFrame());
      } catch {}
    }, this.keepaliveIntervalMs);
  }

  private stopKeepalive(): void {
    if (this.keepaliveTimer !== null) {
      this.clearIntervalFn(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      this.clearTimeoutFn(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private closeCurrentInner(): void {
    const active = this.current;
    this.current = null;
    this.ready = false;
    if (!active) return;
    try {
      active.close();
    } catch {}
  }

  private resolveInitialReady(): void {
    if (!this.initialReadyResolve) return;
    const resolve = this.initialReadyResolve;
    this.initialReadyResolve = null;
    this.initialReadyReject = null;
    resolve();
  }

  private rejectInitialReady(error: Error): void {
    if (!this.initialReadyReject) return;
    const reject = this.initialReadyReject;
    this.initialReadyResolve = null;
    this.initialReadyReject = null;
    reject(error);
  }

  private openInnerSession(isRetry: boolean): void {
    if (this.closed) return;
    const gen = ++this.generation;
    this.closeCurrentInner();
    let session: TranscriberSession;
    try {
      session = this.inner.createSession({
        ...this.sessionOptions,
        onInterim: (text) => {
          if (this.closed || gen !== this.generation) return;
          this.sessionOptions.onInterim?.(text);
        },
        onSpeechStart: (text) => {
          if (this.closed || gen !== this.generation) return;
          this.sessionOptions.onSpeechStart?.(text);
        },
        onUtterance: (transcript) => {
          if (this.closed || gen !== this.generation) return;
          this.sessionOptions.onUtterance?.(transcript);
        },
        onFatalError: (error) => {
          if (this.closed || gen !== this.generation) return;
          this.handleInnerFailure(gen, error instanceof Error ? error : new Error(String(error)));
        },
      });
    } catch (error) {
      this.handleInnerFailure(gen, error instanceof Error ? error : new Error(String(error)));
      return;
    }

    this.current = session;
    const readyPromise = session.waitUntilReady ? session.waitUntilReady() : Promise.resolve();
    void readyPromise.then(
      () => {
        if (this.closed || gen !== this.generation) return;
        this.ready = true;
        this.everReady = true;
        this.reconnecting = false;
        this.lastConnectedAt = this.now();
        this.lastAudioSentAt = this.lastConnectedAt;
        if (this.lastAgentContext && session.updateAgentContext) {
          session.updateAgentContext(this.lastAgentContext);
        }
        const queued = this.pendingChunks;
        this.pendingChunks = [];
        for (const chunk of queued) {
          if (this.closed || gen !== this.generation) return;
          session.feed(chunk);
        }
        this.resolveInitialReady();
        if (isRetry) {
          this.config.onReconnected?.(this.consecutiveFailures);
        }
      },
      (error) => {
        if (this.closed || gen !== this.generation) return;
        this.handleInnerFailure(gen, error instanceof Error ? error : new Error(String(error)));
      },
    );
  }

  private handleInnerFailure(gen: number, error: Error): void {
    if (this.closed || gen !== this.generation) return;
    if (this.everReady && this.lastConnectedAt > 0 && this.now() - this.lastConnectedAt >= this.healthyResetMs) {
      this.consecutiveFailures = 0;
    }
    this.closeCurrentInner();
    const maxAttempts = this.everReady ? this.backoffMs.length : Math.min(2, this.backoffMs.length);
    if (this.consecutiveFailures >= maxAttempts) {
      this.reconnecting = false;
      this.rejectInitialReady(error);
      this.sessionOptions.onFatalError?.(error);
      return;
    }
    const attemptIndex = this.consecutiveFailures;
    this.consecutiveFailures += 1;
    this.reconnecting = true;
    const delayMs = this.backoffMs[Math.min(attemptIndex, this.backoffMs.length - 1)] ?? 250;
    this.config.onReconnectAttempt?.(this.consecutiveFailures, error);
    this.clearReconnectTimer();
    this.reconnectTimer = this.setTimeoutFn(() => {
      this.reconnectTimer = null;
      if (this.closed) return;
      this.openInnerSession(true);
    }, delayMs);
  }
}

export class ReconnectingTranscriber implements Transcriber {
  constructor(
    private readonly inner: Transcriber,
    private readonly config: ReconnectingTranscriberOptions = {},
  ) {}

  createSession(options?: TranscriberSessionOptions): TranscriberSession {
    return new ReconnectingTranscriberSession(this.inner, options ?? {}, this.config);
  }
}
