// Private pictures and videos inside sandboxed widgets.
//
// A widget iframe has no login and no network: connect-src is 'none' and it can
// only show blob: media. So it asks the page around it for one picture or video,
// the page fetches it with the owner's login, and hands over the bytes. No link
// or credential ever enters the widget. The Worker decides what a widget may
// have: only files its own saved source names (routes/artifacts.ts).

export const MEDIA_REQUEST = "my-ax:media-request";
export const MEDIA_RESULT = "my-ax:media-result";
/** Same as the largest video My AX stores (uploads.ts MAX_VIDEO_BYTES). */
export const MAX_MEDIA_BYTES = 64 * 1024 * 1024;
/** Large files share the connection with chat, so only a few load at once. */
export const MAX_MEDIA_LOADS = 2;
const MAX_MEDIA_WAITING = 200;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const UUID_RE = new RegExp(`^${UUID}$`, "i");
const FRAME_SRC_RE = new RegExp(`^/api/artifacts/(${UUID})/preview(?:[?#]|$)`, "i");
const INSTALLED = "__myAxWidgetMedia";

export function parseMediaRequest(data: unknown): { callId: string; mediaId: string } | null {
  if (!data || typeof data !== "object") return null;
  const raw = data as Record<string, unknown>;
  if (raw.type !== MEDIA_REQUEST) return null;
  if (typeof raw.callId !== "string" || !raw.callId || raw.callId.length > 100) return null;
  if (typeof raw.mediaId !== "string" || !UUID_RE.test(raw.mediaId)) return null;
  return { callId: raw.callId, mediaId: raw.mediaId.toLowerCase() };
}

/** Which widget is asking: read from our own iframe element, never from the message. */
function widgetIdFor(win: Window, source: unknown): string | null {
  if (!source) return null;
  for (const frame of win.document.querySelectorAll("iframe")) {
    if (frame.contentWindow === source) return FRAME_SRC_RE.exec(frame.getAttribute("src") ?? "")?.[1] ?? null;
  }
  return null;
}

async function loadMedia(win: Window, widgetId: string, mediaId: string): Promise<Blob> {
  const response = await win.fetch(`/api/artifacts/${widgetId}/media/${mediaId}`, { credentials: "include" });
  if (!response.ok) throw new Error("media_unavailable");
  if (!/^(?:image|video)\//i.test(response.headers.get("content-type") ?? "")) throw new Error("media_unavailable");
  if (Number(response.headers.get("content-length") ?? 0) > MAX_MEDIA_BYTES) throw new Error("media_too_large");
  return response.blob();
}

/** One listener per page, however many bundles call this. */
export function installWidgetMediaHost(win: Window): () => void {
  const flags = win as unknown as Record<string, unknown>;
  if (flags[INSTALLED]) return () => {};
  flags[INSTALLED] = true;
  const waiting: Array<() => Promise<void>> = [];
  let loading = 0;
  const next = () => {
    while (loading < MAX_MEDIA_LOADS && waiting.length > 0) {
      loading += 1;
      void waiting.shift()!().finally(() => { loading -= 1; next(); });
    }
  };
  const onMessage = (event: MessageEvent) => {
    const request = parseMediaRequest(event.data);
    if (!request) return;
    const source = event.source as Window | null;
    const widgetId = widgetIdFor(win, source);
    if (!source || !widgetId) return;
    const answer = (result: { ok: true; blob: Blob } | { ok: false; error: string }) => {
      try { source.postMessage({ type: MEDIA_RESULT, callId: request.callId, ...result }, "*"); } catch {}
    };
    if (waiting.length >= MAX_MEDIA_WAITING) { answer({ ok: false, error: "media_busy" }); return; }
    waiting.push(async () => {
      if (widgetIdFor(win, source) !== widgetId) return; // closed while it waited
      try {
        const blob = await loadMedia(win, widgetId, request.mediaId);
        if (widgetIdFor(win, source) === widgetId) answer({ ok: true, blob });
      } catch (error) {
        answer({ ok: false, error: error instanceof Error && error.message.startsWith("media_") ? error.message : "media_unavailable" });
      }
    });
    next();
  };
  win.addEventListener("message", onMessage);
  return () => {
    win.removeEventListener("message", onMessage);
    waiting.length = 0;
    delete flags[INSTALLED];
  };
}
