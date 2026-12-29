import { BLOODTERM_PATH, isBloodtermCard } from "./bloodterm-card";
import type { CanvasCard } from "./canvas-board";
import { optionalBrowserUrl } from "./computer-browser";

export type BrowserEngine = "chromium" | "firefox" | "bloodterm";

export const BROWSER_ENGINES: ReadonlyArray<{ readonly id: BrowserEngine; readonly label: string; readonly about: string }> = [
  { id: "chromium", label: "Chromium", about: "Chromium on Browser Run" },
  { id: "firefox", label: "Firefox", about: "Firefox in your browser computer" },
  { id: "bloodterm", label: "Bloodterm", about: "Bloodterm in your Sandbox, fast and without JavaScript" },
];

/** The card the Browser button opens, whichever engine it is on. */
export const BROWSER_CARD_ID = "browser";
export const FIREFOX_COMPUTER_ID = "browser";
export const DEFAULT_BROWSER_URL = "https://example.com/";

const PLAIN_TITLES = new Set(["browser", "live browser", "bloodterm"]);

export function browserCard(): CanvasCard {
  return { id: BROWSER_CARD_ID, kind: "browser", title: "Browser", url: DEFAULT_BROWSER_URL, size: { cols: 2, rows: 4, full: false }, collapsed: false };
}

/** Null for cards that are not a live browser, such as replays. A browser card with nothing attached is a Chromium that has not started. */
export function browserEngineOf(card: CanvasCard): BrowserEngine | null {
  if (isBloodtermCard(card)) return "bloodterm";
  if (card.kind !== "browser") return null;
  if (card.liveSessionId) return "chromium";
  if (card.computerId) return "firefox";
  return card.recordingId || card.screenshotSrc ? null : "chromium";
}

/** The page to open after a switch: what is in the address bar, else what the card saved. */
export function browserUrlOf(card: CanvasCard, draft?: string): string {
  return optionalBrowserUrl(draft) ?? (isBloodtermCard(card) ? undefined : optionalBrowserUrl(card.url)) ?? DEFAULT_BROWSER_URL;
}

/** The same card on another engine. Only what belongs to the old engine is dropped, so its place, size and pin stay. */
export function withBrowserEngine(card: CanvasCard, engine: BrowserEngine, url: string, liveSessionId?: string): CanvasCard {
  const { liveSessionId: _session, computerId: _computer, recordingId: _recording, screenshotSrc: _screenshot, ...kept } = card;
  const plain = PLAIN_TITLES.has(card.title.toLowerCase());
  if (engine === "bloodterm") return { ...kept, kind: "embed", title: plain ? "Bloodterm" : card.title, url: BLOODTERM_PATH };
  return {
    ...kept,
    kind: "browser",
    title: plain ? "Browser" : card.title,
    url,
    ...(engine === "firefox" ? { computerId: FIREFOX_COMPUTER_ID } : liveSessionId ? { liveSessionId } : {}),
  };
}

/** The address goes along so that a computer that was asleep wakes up on this page. */
export function firefoxScreenSrc(computerId: string, rawUrl?: string): string {
  const url = optionalBrowserUrl(rawUrl);
  return `/api/computers/${encodeURIComponent(computerId)}/screen/?mode=browser${url ? `&url=${encodeURIComponent(url)}` : ""}`;
}
