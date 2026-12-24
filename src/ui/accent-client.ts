// accent-client.ts: apply and save the per-user accent in the live page.
// State lives on <html data-accent>, so separately built bundles agree on it.

import { accentCss, accentShades, DEFAULT_ACCENT, normalizeAccent } from "../accent";

export const ACCENT_EVENT = "my-ax:accent-changed";
const STYLE_ID = "myax-accent";
const REFRESH_INTERVAL_MS = 60_000;

let saveSeq = 0;

export function currentAccent(): string {
  if (typeof document === "undefined") return DEFAULT_ACCENT;
  return normalizeAccent(document.documentElement.dataset?.accent) ?? DEFAULT_ACCENT;
}

function accentMessage() {
  const accent = currentAccent();
  return { type: "my-ax:accent", brand: accent === DEFAULT_ACCENT ? null : accentShades(accent) };
}

export function applyAccent(value: unknown): string {
  const accent = normalizeAccent(value) ?? DEFAULT_ACCENT;
  let style = document.getElementById(STYLE_ID);
  if (!style) {
    style = document.createElement("style");
    style.id = STYLE_ID;
    document.head.appendChild(style);
  }
  style.textContent = accentCss(accent);
  document.documentElement.dataset.accent = accent;
  for (const frame of document.querySelectorAll<HTMLIFrameElement>('iframe[src^="/api/artifacts/"]')) {
    try { frame.contentWindow?.postMessage(accentMessage(), "*"); } catch {}
  }
  window.dispatchEvent(new CustomEvent(ACCENT_EVENT, { detail: { value: accent } }));
  return accent;
}

/** Paint first, then save. Restores the previous accent if the save fails. */
export async function saveAccent(value: unknown, previous = currentAccent()): Promise<string> {
  const accent = normalizeAccent(value);
  if (!accent) throw new Error("accent must be a preset name or #rrggbb");
  const seq = ++saveSeq;
  applyAccent(accent);
  try {
    const response = await fetch("/api/preferences/accent", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ value: accent }),
    });
    if (!response.ok) throw new Error(`POST /api/preferences/accent -> ${response.status}`);
    return accent;
  } catch (error) {
    if (seq === saveSeq) applyAccent(previous);
    throw error;
  }
}

/** Answer widget frames asking for the accent, and pick up changes made on
 *  another device when this page becomes visible again. */
export function installAccentSync(): () => void {
  let lastRefresh = Date.now();
  const onMessage = (event: MessageEvent) => {
    if (event.data?.type !== "my-ax:accent-request" || !event.source) return;
    try { (event.source as Window).postMessage(accentMessage(), "*"); } catch {}
  };
  const onVisible = async () => {
    if (document.visibilityState !== "visible" || Date.now() - lastRefresh < REFRESH_INTERVAL_MS) return;
    lastRefresh = Date.now();
    const seq = saveSeq;
    try {
      const response = await fetch("/api/preferences/accent", { credentials: "include" });
      if (!response.ok) return;
      const next = normalizeAccent(((await response.json()) as { result?: { value?: unknown } }).result?.value);
      if (next && seq === saveSeq && next !== currentAccent()) applyAccent(next);
    } catch {}
  };
  window.addEventListener("message", onMessage);
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    window.removeEventListener("message", onMessage);
    document.removeEventListener("visibilitychange", onVisible);
  };
}
