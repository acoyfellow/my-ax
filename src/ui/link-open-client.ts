// link-open-client.ts: the "Open links in" choice in the live page, and the
// click that follows it. The choice is kept in localStorage so separately built
// bundles agree on it and the first click never waits for the network.

import { DEFAULT_LINK_OPEN_MODE, linkOpenModeFor, normalizeLinkOpenMode, type LinkOpenMode } from "../link-open";

export const LINK_OPEN_EVENT = "my-ax:link-open-changed";
export const OPEN_LINK_EVENT = "my-ax:open-link";
export type OpenLinkDetail = { url: string; mode: Exclude<LinkOpenMode, "device"> };

const STORAGE_KEY = "my-ax-link-open";
const ENDPOINT = "/api/preferences/link-open";
const REFRESH_INTERVAL_MS = 60_000;

let saveSeq = 0;

export function currentLinkOpenMode(): LinkOpenMode {
  try { return normalizeLinkOpenMode(localStorage.getItem(STORAGE_KEY)) ?? DEFAULT_LINK_OPEN_MODE; } catch { return DEFAULT_LINK_OPEN_MODE; }
}

function applyLinkOpenMode(value: LinkOpenMode): void {
  try { localStorage.setItem(STORAGE_KEY, value); } catch {}
  window.dispatchEvent(new CustomEvent(LINK_OPEN_EVENT, { detail: { value } }));
}

/** Applies at once, then saves. Restores the previous choice if the save fails. */
export async function saveLinkOpenMode(value: LinkOpenMode): Promise<void> {
  const previous = currentLinkOpenMode();
  const seq = ++saveSeq;
  applyLinkOpenMode(value);
  try {
    const response = await fetch(ENDPOINT, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ value }),
    });
    if (!response.ok) throw new Error(`POST ${ENDPOINT} -> ${response.status}`);
  } catch (error) {
    if (seq === saveSeq) applyLinkOpenMode(previous);
    throw error;
  }
}

/** Follow the choice for plain clicks on chat links. Cmd, Ctrl, Shift and
 *  middle clicks stay with the browser. */
export function handleReplyLinkClick(event: MouseEvent, sessionId: string | null | undefined): void {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const anchor = (event.target as Element | null)?.closest?.<HTMLAnchorElement>("a[data-reply-link]");
  if (!anchor || !sessionId) return;
  const mode = linkOpenModeFor(anchor.href, location.origin, currentLinkOpenMode());
  if (mode === "device") return;
  event.preventDefault();
  window.dispatchEvent(new CustomEvent<OpenLinkDetail>(OPEN_LINK_EVENT, { detail: { url: anchor.href, mode } }));
}

/** Pick up the saved choice at start and when this page becomes visible again. */
export function installLinkOpenSync(): () => void {
  let lastRefresh = 0;
  const refresh = async () => {
    if (document.visibilityState !== "visible" || Date.now() - lastRefresh < REFRESH_INTERVAL_MS) return;
    lastRefresh = Date.now();
    const seq = saveSeq;
    const before = currentLinkOpenMode();
    try {
      const response = await fetch(ENDPOINT, { credentials: "include" });
      if (!response.ok) return;
      const next = normalizeLinkOpenMode(((await response.json()) as { result?: { value?: unknown } }).result?.value);
      if (next && seq === saveSeq && before === currentLinkOpenMode() && next !== before) applyLinkOpenMode(next);
    } catch {}
  };
  void refresh();
  document.addEventListener("visibilitychange", refresh);
  return () => document.removeEventListener("visibilitychange", refresh);
}
