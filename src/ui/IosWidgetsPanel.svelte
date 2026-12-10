<script lang="ts">
  import { readTabSession } from "@my-ax/store";
  import { shareNativeArtifact, triggerIosHaptic } from "./ios-pwa";
  import { webFeatures } from "./web-platform.svelte";

  interface Props {
    open?: boolean;
  }

  interface WidgetSummary {
    activeMissions: number;
    pendingDecisions: number;
    pinnedSessions: number;
    weekTokens: number;
  }

  interface ShortcutTemplate {
    id: string;
    name: string;
    surface: string;
    description: string;
    urlTemplate: string;
    steps: string[];
  }

  interface ShortcutsPayload {
    widgetSpecUrl: string;
    scriptableUrl: string;
    tokenVersion: number;
    shortcuts: ShortcutTemplate[];
    preview: {
      headline: string;
      summary: WidgetSummary;
      missions: Array<{ id: string; title: string; status: string; ticks: number; href: string }>;
      decisions: Array<{ id: string; question: string; href: string }>;
      sessions: Array<{ id: string; name: string; pinned: boolean; href: string }>;
      custom: { title: string; subtitle?: string } | null;
    };
  }

  const { open = false }: Props = $props();

  let loading = $state(false);
  let loaded = $state(false);
  let data = $state<ShortcutsPayload | null>(null);
  let statusText = $state("");
  let rotating = $state(false);
  let expandedShortcuts = $state(false);

  function fmtTokens(n: number): string {
    if (!n) return "0";
    if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
    return String(n);
  }

  function currentSessionId(): string | null {
    if (typeof window === "undefined") return null;
    const fromQuery = new URLSearchParams(window.location.search).get("session")?.trim();
    if (fromQuery) return fromQuery;
    return readTabSession();
  }

  async function loadPack(force = false) {
    if (loading || (loaded && !force)) return;
    loading = true;
    try {
      const res = await fetch("/api/ios/shortcuts", { headers: { Accept: "application/json" } });
      if (!res.ok) return;
      const body = (await res.json()) as { ok?: boolean; result?: ShortcutsPayload };
      if (body.ok && body.result) {
        data = body.result;
        loaded = true;
      }
    } catch {} finally {
      loading = false;
    }
  }

  $effect(() => {
    if (open && !loaded && !loading) void loadPack();
  });

  async function copyText(text: string, label: string) {
    triggerIosHaptic(webFeatures.iosHaptics);
    try {
      await navigator.clipboard.writeText(text);
      statusText = label;
      setTimeout(() => { if (statusText === label) statusText = ""; }, 2600);
    } catch {
      statusText = "Copy unavailable in this browser.";
    }
  }

  async function copyScriptable() {
    triggerIosHaptic(webFeatures.iosHaptics);
    try {
      const res = await fetch("/api/ios/scriptable.js");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const script = await res.text();
      await copyText(script, "Copied Scriptable widget script.");
    } catch {
      statusText = "Could not load Scriptable script.";
    }
  }

  async function rotateToken() {
    if (rotating) return;
    rotating = true;
    triggerIosHaptic(webFeatures.iosHaptics);
    try {
      const res = await fetch("/api/ios/widget-token/rotate", { method: "POST" });
      if (res.ok) {
        await loadPack(true);
        statusText = "Rotated widget token. Re-copy Scriptable script.";
      }
    } finally {
      rotating = false;
    }
  }

  function openSessionPin() {
    triggerIosHaptic(webFeatures.iosHaptics);
    const sid = currentSessionId();
    if (!sid) {
      statusText = "Open a session first to pin it to Home Screen.";
      return;
    }
    window.open(`/s/${encodeURIComponent(sid)}/app`, "_blank", "noopener,noreferrer");
  }

  async function shareCurrentThread() {
    triggerIosHaptic(webFeatures.iosHaptics);
    const sid = currentSessionId();
    const url = sid ? `${window.location.origin}/?session=${encodeURIComponent(sid)}` : window.location.origin;
    const outcome = await shareNativeArtifact({ title: "my · ax", url });
    statusText = outcome === "shared" ? "Shared." : outcome === "copied" ? "Copied link." : "Share unavailable.";
  }
</script>

<section class="ios-widgets" data-ios-widgets>
  <div class="flex items-center justify-between gap-2 mb-1.5">
    <h3 class="text-xs font-medium text-fg-mut">iPhone Widgets &amp; Shortcuts</h3>
    {#if data}
      <span class="text-[11px] font-mono text-fg-mut">token v{data.tokenVersion}</span>
    {/if}
  </div>

  <div class="rounded-lg border border-line bg-bg p-3 space-y-3">
    {#if data}
      <div class="rounded-md border border-line/80 bg-bg-alt p-2.5">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-semibold text-fg">{data.preview.custom?.title || data.preview.headline}</span>
          <span class="text-[11px] font-mono text-brand">
            {data.preview.summary.pendingDecisions > 0
              ? `${data.preview.summary.pendingDecisions} ask`
              : `${data.preview.summary.activeMissions} live`}
          </span>
        </div>
        <div class="mt-1 text-[11px] text-fg-mut font-mono">
          {data.preview.summary.activeMissions} missions · {data.preview.summary.pendingDecisions} decisions · {data.preview.summary.pinnedSessions} pinned · {fmtTokens(data.preview.summary.weekTokens)} 7d
        </div>
      </div>
    {:else if loading}
      <p class="text-xs text-fg-mut">Loading widget preview…</p>
    {/if}

    <div class="flex flex-wrap gap-1.5">
      <button
        type="button"
        class="inline-flex min-h-8 items-center rounded-md bg-brand px-2.5 py-1 text-xs font-medium text-white hover:opacity-90"
        onclick={copyScriptable}
      >
        Copy Scriptable widget
      </button>
      <button
        type="button"
        class="inline-flex min-h-8 items-center rounded-md border border-line bg-bg-alt px-2.5 py-1 text-xs text-fg hover:bg-bg"
        onclick={openSessionPin}
      >
        Pin thread to Home Screen
      </button>
      <button
        type="button"
        class="inline-flex min-h-8 items-center rounded-md border border-line bg-bg-alt px-2.5 py-1 text-xs text-fg hover:bg-bg"
        onclick={shareCurrentThread}
      >
        Share link
      </button>
      <button
        type="button"
        class="inline-flex min-h-8 items-center rounded-md border border-line bg-bg-alt px-2.5 py-1 text-xs text-fg-mut hover:text-fg"
        disabled={rotating}
        onclick={rotateToken}
      >
        {rotating ? "Rotating…" : "Rotate token"}
      </button>
    </div>

    {#if statusText}
      <p class="text-xs text-brand" role="status" aria-live="polite">{statusText}</p>
    {/if}

    {#if data?.shortcuts?.length}
      <div class="pt-1 border-t border-line/60">
        <button
          type="button"
          class="inline-flex min-h-7 items-center text-xs text-fg-mut hover:text-fg underline"
          onclick={() => { expandedShortcuts = !expandedShortcuts; }}
        >
          {expandedShortcuts ? "Hide Apple Shortcuts recipes" : `Apple Shortcuts & NFC recipes (${data.shortcuts.length})`}
        </button>

        {#if expandedShortcuts}
          <ul class="mt-2 space-y-2">
            {#each data.shortcuts as item (item.id)}
              <li class="rounded-md border border-line/70 bg-bg-alt p-2 space-y-1">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-xs font-medium text-fg">{item.name}</span>
                  <span class="text-[10px] text-fg-mut">{item.surface}</span>
                </div>
                <p class="text-[11px] text-fg-mut">{item.description}</p>
                <div class="flex items-center justify-between gap-2 pt-0.5">
                  <code class="text-[10px] font-mono text-fg-mut truncate">{item.urlTemplate}</code>
                  <button
                    type="button"
                    class="inline-flex min-h-6 shrink-0 items-center rounded border border-line px-2 text-[11px] text-fg hover:bg-bg"
                    onclick={() => copyText(item.urlTemplate, `Copied ${item.name} URL.`)}
                  >
                    Copy URL
                  </button>
                </div>
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    {/if}
  </div>
</section>
