// link-open.ts: where a link clicked in a chat opens. Pure, shared by Worker and browser.

import { safePublicHttpUrl } from "./public-url";

export const LINK_OPEN_PREFERENCE_KEY = "link_open";

export const LINK_OPEN_MODES = {
  device: { label: "This device", hint: "A normal link, in your own browser." },
  kitesurf: { label: "Kitesurf", hint: "A quick picture of the page on the canvas. You can scroll it but not click in it." },
  container: { label: "Container", hint: "A full browser on the canvas that you and the agent can both use. The first link takes longer to start." },
} as const;

export type LinkOpenMode = keyof typeof LINK_OPEN_MODES;
export const DEFAULT_LINK_OPEN_MODE: LinkOpenMode = "device";

export function normalizeLinkOpenMode(value: unknown): LinkOpenMode | null {
  return typeof value === "string" && Object.hasOwn(LINK_OPEN_MODES, value) ? value as LinkOpenMode : null;
}

/** My AX's own pages and private addresses need this device's sign-in or
 *  network, so they always open here. */
export function linkOpenModeFor(href: string, appOrigin: string, chosen: LinkOpenMode): LinkOpenMode {
  const url = safePublicHttpUrl(href);
  return !url || url.origin === appOrigin ? "device" : chosen;
}
