import type { MentionOption } from "./slash-menu-state";

export const MENTION_FETCH_DEBOUNCE_MS = 120;
export const MENTION_FETCH_TIMEOUT_MS = 4_000;

export type MentionLoaderState = {
  loading: boolean;
  mentions: MentionOption[];
  error: string | null;
};

export type MentionLoaderOptions = {
  fetchImpl?: typeof fetch;
  debounceMs?: number;
  timeoutMs?: number;
  onStateChange: (state: MentionLoaderState) => void;
};

export type MentionLoader = {
  request(query: string, sessionId: string | null): void;
  cancel(): void;
  dispose(): void;
};

export function createMentionLoader(options: MentionLoaderOptions): MentionLoader {
  const fetchFn = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const debounceMs = options.debounceMs ?? MENTION_FETCH_DEBOUNCE_MS;
  const timeoutMs = options.timeoutMs ?? MENTION_FETCH_TIMEOUT_MS;

  let seq = 0;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
  let activeController: AbortController | null = null;

  const clearTimers = () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (timeoutTimer !== null) {
      clearTimeout(timeoutTimer);
      timeoutTimer = null;
    }
  };

  const abortActive = () => {
    if (activeController) {
      try {
        activeController.abort();
      } catch {
      }
      activeController = null;
    }
  };

  const cancel = () => {
    seq += 1;
    clearTimers();
    abortActive();
  };

  return {
    request(query: string, sessionId: string | null) {
      cancel();
      const mySeq = seq;
      options.onStateChange({ loading: true, mentions: [], error: null });

      debounceTimer = setTimeout(async () => {
        debounceTimer = null;
        if (mySeq !== seq) return;
        const controller = new AbortController();
        activeController = controller;
        let timedOut = false;

        timeoutTimer = setTimeout(() => {
          timeoutTimer = null;
          timedOut = true;
          try {
            controller.abort();
          } catch {
          }
        }, Math.max(1, timeoutMs));

        try {
          const params = new URLSearchParams({ q: query });
          if (sessionId) params.set("sessionId", sessionId);
          const response = await fetchFn(`/api/mentions?${params}`, {
            credentials: "include",
            signal: controller.signal,
          });
          if (mySeq !== seq) return;
          if (!response || !response.ok) {
            options.onStateChange({
              loading: false,
              mentions: [],
              error: "Could not load mentions",
            });
            return;
          }
          const body = (await response.json().catch(() => null)) as {
            ok?: boolean;
            result?: { mentions?: unknown };
          } | null;
          if (mySeq !== seq) return;
          if (!body || body.ok === false) {
            options.onStateChange({
              loading: false,
              mentions: [],
              error: "Could not load mentions",
            });
            return;
          }
          const mentions: MentionOption[] = Array.isArray(body?.result?.mentions) ? body.result.mentions : [];
          options.onStateChange({ loading: false, mentions, error: null });
        } catch {
          if (mySeq !== seq) return;
          options.onStateChange({
            loading: false,
            mentions: [],
            error: timedOut ? "Mentions timed out" : "Could not load mentions",
          });
        } finally {
          if (timeoutTimer !== null && activeController === controller) {
            clearTimeout(timeoutTimer);
            timeoutTimer = null;
          }
          if (activeController === controller) {
            activeController = null;
          }
        }
      }, Math.max(0, debounceMs));
    },
    cancel,
    dispose: cancel,
  };
}
