import { installWidgetMediaHost } from "./widget-media-host";

const ARTIFACT_RUNTIME_SPECIFIER = "@my-ax/artifact-runtime";
let sharedRuntimeMapPromise: Promise<Record<string, string>> | null = null;
const installedWindows = new WeakSet<Window>();

export function loadArtifactRuntimeMap(): Promise<Record<string, string>> {
  if (!sharedRuntimeMapPromise) {
    sharedRuntimeMapPromise = import(ARTIFACT_RUNTIME_SPECIFIER).then(
      (mod: { ARTIFACT_SVELTE_IMPORT_MAP: Record<string, string> }) => mod.ARTIFACT_SVELTE_IMPORT_MAP,
    );
  }
  return sharedRuntimeMapPromise;
}

function isLiveChildIframe(win: Window, source: MessageEventSource | null): source is Window {
  if (!source || typeof (source as Window).postMessage !== "function") return false;
  try {
    const frames = win.document.querySelectorAll("iframe");
    for (const frame of frames) {
      if (frame.contentWindow === source) return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function installWidgetRuntimeHost(win: Window | null | undefined): () => void {
  if (!win || installedWindows.has(win)) return () => {};
  installedWindows.add(win);
  const onMessage = (event: MessageEvent) => {
    const data = event.data as { type?: unknown } | null;
    if (data?.type !== "my-ax:widget-need-runtime") return;
    const target = event.source;
    if (!isLiveChildIframe(win, target)) return;
    void loadArtifactRuntimeMap()
      .then((map) => {
        try {
          target.postMessage({ type: "my-ax:widget-runtime", map }, "*");
        } catch {}
      })
      .catch(() => {});
  };
  win.addEventListener("message", onMessage);
  const stopMedia = installWidgetMediaHost(win);
  return () => {
    win.removeEventListener("message", onMessage);
    stopMedia();
    installedWindows.delete(win);
  };
}
