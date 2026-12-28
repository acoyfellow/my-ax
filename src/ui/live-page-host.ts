import { LIVE_PAGE_HOST_JS } from "../live-page";

/** Lets the agent-made pages framed in this window reach their own files, and nothing else. Safe to call twice. */
export function installLivePageHost(win: Window): void {
  const doc = win.document;
  if (doc.querySelector("script[data-live-page-host]")) return;
  const script = doc.createElement("script");
  script.dataset.livePageHost = "";
  script.textContent = LIVE_PAGE_HOST_JS;
  doc.head.appendChild(script);
}
