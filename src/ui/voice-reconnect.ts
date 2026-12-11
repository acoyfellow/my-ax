export const VOICE_RECONNECT_BACKOFF_MS: readonly number[] = [500, 1200, 2500, 4000, 5000];
export const MAX_VOICE_RECONNECT_ATTEMPTS = VOICE_RECONNECT_BACKOFF_MS.length;

const RETRYABLE_PATTERNS: readonly RegExp[] = [
  /speech recognition connection was lost/i,
  /speech recognition failed to start/i,
  /connection (?:was )?lost/i,
  /disconnected/i,
  /socket (?:closed|did not connect|error)/i,
  /websocket/i,
  /network/i,
  /timed? ?out/i,
  /temporar(?:y|ily)/i,
];

export function isRetryableVoiceError(message: string | null | undefined): boolean {
  if (!message) return false;
  return RETRYABLE_PATTERNS.some((pattern) => pattern.test(message));
}

export type VoiceReconnectPlan =
  | { readonly shouldRetry: true; readonly attempt: number; readonly delayMs: number }
  | { readonly shouldRetry: false; readonly attempt: number };

export function nextVoiceReconnectPlan(currentAttempts: number): VoiceReconnectPlan {
  if (currentAttempts >= MAX_VOICE_RECONNECT_ATTEMPTS) {
    return { shouldRetry: false, attempt: currentAttempts };
  }
  const attempt = currentAttempts + 1;
  const delayMs = VOICE_RECONNECT_BACKOFF_MS[currentAttempts] ?? VOICE_RECONNECT_BACKOFF_MS[VOICE_RECONNECT_BACKOFF_MS.length - 1];
  return { shouldRetry: true, attempt, delayMs };
}
