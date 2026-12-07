<script module lang="ts">
  const artifactRuntimeSpecifier = "@my-ax/artifact-runtime";
  let sharedRuntimeMapPromise: Promise<Record<string, string>> | null = null;

  function loadArtifactRuntimeMap(): Promise<Record<string, string>> {
    if (!sharedRuntimeMapPromise) {
      sharedRuntimeMapPromise = import(artifactRuntimeSpecifier).then(
        (mod: { ARTIFACT_SVELTE_STATIC_IMPORT_MAP?: Record<string, string>; ARTIFACT_SVELTE_IMPORT_MAP?: Record<string, string> }) => {
          const staticEntries = Object.entries(mod.ARTIFACT_SVELTE_STATIC_IMPORT_MAP ?? {});
          if (staticEntries.length > 0 && typeof window !== "undefined" && window.location?.origin) {
            return Object.fromEntries(staticEntries.map(([spec, path]) => [spec, `${window.location.origin}${path}`]));
          }
          return mod.ARTIFACT_SVELTE_IMPORT_MAP ?? {};
        },
      );
    }
    return sharedRuntimeMapPromise;
  }
</script>

<script lang="ts">
  import { onMount } from "svelte";
  import type { SeismoPulse } from "../seismograph";
  import type { TileStateObject } from "../tile-panel";
  import { activeAppDocument, activeAppWindow, PIP_HOST_CHANGE_EVENT } from "./portal";

  interface Props {
    sessionId: string;
    title: string;
    artifactId: string;
    sourceHash?: string;
    tileState: TileStateObject;
    running: boolean;
    blocked: boolean;
    size: "small" | "medium" | "large" | "xlarge";
    updatedAt: string;
    pulse: SeismoPulse | null;
    dragging?: boolean;
    onSend?: (text: string) => void;
    onSelect?: () => void;
    onContextMenu?: (x: number, y: number) => void;
  }

  const { sessionId, title, artifactId, sourceHash, tileState, running, blocked, size, updatedAt, pulse, dragging = false, onSend, onSelect, onContextMenu }: Props = $props();

  function currentTheme(): "light" | "dark" {
    if (typeof document === "undefined") return "dark";
    return activeAppDocument().documentElement.classList.contains("light") ? "light" : "dark";
  }

  let hostEl = $state<HTMLDivElement | null>(null);
  let frameEl = $state<HTMLIFrameElement | null>(null);
  let visible = $state(false);
  let theme = $state<"light" | "dark">(currentTheme());
  let ready = $state(false);
  let lastPushedJson = "";
  let lastPushedWin: Window | null = null;
  let lastArtifactId = "";

  function pushRuntime() {
    const win = frameEl?.contentWindow;
    if (!win) return;
    void loadArtifactRuntimeMap()
      .then((map) => {
        if (frameEl?.contentWindow === win) {
          win.postMessage({ type: "my-ax:tile-runtime", map }, "*");
        }
      })
      .catch(() => {});
  }

  function pushState(force = false) {
    const win = frameEl?.contentWindow;
    if (!win) return;
    try {
      const payload = {
        type: "my-ax:tile-state",
        theme,
        state: JSON.parse(JSON.stringify(tileState ?? {})),
        session: { id: sessionId, title, running, blocked, size, updatedAt, pulse: pulse ? JSON.parse(JSON.stringify(pulse)) : null },
      };
      const serialized = JSON.stringify(payload);
      if (!force && win === lastPushedWin && serialized === lastPushedJson) return;
      lastPushedWin = win;
      lastPushedJson = serialized;
      win.postMessage(payload, "*");
    } catch {}
  }

  onMount(() => {
    theme = currentTheme();
    const observer = new MutationObserver(() => {
      const next = currentTheme();
      if (next !== theme) {
        theme = next;
        pushState(true);
      }
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    let visObserver: IntersectionObserver | null = null;
    if (typeof IntersectionObserver === "function" && hostEl) {
      visObserver = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            visible = true;
            visObserver?.disconnect();
            visObserver = null;
          }
        },
        { rootMargin: "120px" },
      );
      visObserver.observe(hostEl);
    } else {
      visible = true;
    }
    let msgHost: Window = activeAppWindow();
    const onMessage = (event: MessageEvent) => {
      if (!frameEl || event.source !== frameEl.contentWindow) return;
      const data = event.data as { type?: unknown; text?: unknown; x?: unknown; y?: unknown } | null;
      if (data?.type === "my-ax:tile-need-runtime") {
        pushRuntime();
      } else if (data?.type === "my-ax:tile-ready") {
        ready = true;
        pushState(true);
      } else if (data?.type === "my-ax:tile-send" && typeof data.text === "string" && data.text.trim()) {
        onSend?.(data.text.trim());
      } else if (data?.type === "my-ax:tile-select") {
        onSelect?.();
      } else if (data?.type === "my-ax:tile-contextmenu" && typeof data.x === "number" && typeof data.y === "number") {
        const rect = frameEl.getBoundingClientRect();
        onContextMenu?.(rect.left + data.x, rect.top + data.y);
      }
    };
    const onPipHostChange = () => {
      msgHost.removeEventListener("message", onMessage);
      msgHost = activeAppWindow();
      msgHost.addEventListener("message", onMessage);
      lastPushedJson = "";
      lastPushedWin = null;
      theme = currentTheme();
      pushState(true);
    };
    const onVisibilityChange = () => {
      if (activeAppDocument().visibilityState === "visible") pushState(true);
    };
    msgHost.addEventListener("message", onMessage);
    window.addEventListener(PIP_HOST_CHANGE_EVENT, onPipHostChange);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      visObserver?.disconnect();
      observer.disconnect();
      msgHost.removeEventListener("message", onMessage);
      window.removeEventListener(PIP_HOST_CHANGE_EVENT, onPipHostChange);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  });

  $effect(() => {
    const nextArtifact = artifactId;
    if (nextArtifact !== lastArtifactId) {
      lastArtifactId = nextArtifact;
      lastPushedJson = "";
      lastPushedWin = null;
    }
    void tileState;
    void running;
    void blocked;
    void size;
    void updatedAt;
    void pulse;
    void theme;
    pushState();
  });
</script>

<div bind:this={hostEl} class="tile-panel-host">
  {#if visible}
    <iframe
      bind:this={frameEl}
      class="tile-panel-frame"
      data-size={size}
      data-ready={ready ? "1" : "0"}
      data-dragging={dragging ? "1" : "0"}
      data-tile-panel-id={artifactId}
      src={`/api/artifacts/${encodeURIComponent(artifactId)}/preview?tile=1&shared=1${sourceHash ? `&v=${encodeURIComponent(sourceHash)}` : ""}`}
      title={`${title} panel`}
      loading="lazy"
      sandbox="allow-scripts"
      referrerpolicy="no-referrer"
      onload={() => { pushRuntime(); pushState(true); }}
    ></iframe>
  {/if}
</div>

<style>
  .tile-panel-host {
    display: block;
    width: 100%;
    height: 100%;
    min-height: 0;
  }
  .tile-panel-frame {
    display: block;
    width: 100%;
    height: 100%;
    min-height: 0;
    border: 0;
    background: transparent;
    overflow: hidden;
  }
  .tile-panel-frame[data-dragging="1"] {
    pointer-events: none;
  }
</style>
