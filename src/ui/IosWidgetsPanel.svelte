<script lang="ts">
  import { readTabSession } from "@my-ax/store";
  import { shareNativeArtifact, triggerIosHaptic } from "./ios-pwa";
  import { webFeatures } from "./web-platform.svelte";

  interface Props {
    open?: boolean;
    expanded?: boolean;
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

  const { open = false, expanded = false }: Props = $props();

  let loading = $state(false);
  let loaded = $state(false);
  let data = $state<ShortcutsPayload | null>(null);
  let statusText = $state("");
  let rotating = $state(false);
  let expandedShortcuts = $state(false);
  let disclosed = $state(false);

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
    if (open && (expanded || disclosed) && !loaded && !loading) void loadPack();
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
  <details class="ios-disclosure" open={expanded} ontoggle={(e) => { disclosed = (e.currentTarget as HTMLDetailsElement).open; }}>
    <summary class="ios-summary">
      <div class="min-w-0 flex-1">
        <span class="block text-[13.5px] font-medium text-fg">iPhone Widgets &amp; Shortcuts</span>
        <span class="block text-xs text-fg-mut">Scriptable home-screen widgets, thread pinning, and NFC shortcuts</span>
      </div>
      {#if data}
        <span class="ios-badge">v{data.tokenVersion}</span>
      {/if}
      <svg class="ios-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="m6 9 6 6 6-6" />
      </svg>
    </summary>

    <div class="border-t border-line p-3.5 space-y-3">
      {#if data}
        <div class="rounded-lg border border-line/80 bg-bg-alt p-2.5">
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
          class="inline-flex min-h-8 items-center rounded-lg bg-brand px-3 py-1.5 text-xs font-medium text-[var(--on-brand,#fff)] hover:opacity-90"
          onclick={copyScriptable}
        >
          Copy Scriptable widget
        </button>
        <button
          type="button"
          class="inline-flex min-h-8 items-center rounded-lg border border-line bg-bg-alt px-3 py-1.5 text-xs text-fg hover:bg-surface-2"
          onclick={openSessionPin}
        >
          Pin thread to Home Screen
        </button>
        <button
          type="button"
          class="inline-flex min-h-8 items-center rounded-lg border border-line bg-bg-alt px-3 py-1.5 text-xs text-fg hover:bg-surface-2"
          onclick={shareCurrentThread}
        >
          Share link
        </button>
        <button
          type="button"
          class="inline-flex min-h-8 items-center rounded-lg border border-line bg-bg-alt px-3 py-1.5 text-xs text-fg-mut hover:text-fg hover:bg-surface-2"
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
        <div class="pt-2 border-t border-line/60">
          <button
            type="button"
            class="inline-flex min-h-8 items-center text-xs font-medium text-fg-mut hover:text-fg"
            onclick={() => { expandedShortcuts = !expandedShortcuts; }}
          >
            {expandedShortcuts ? "Hide Apple Shortcuts recipes" : `Apple Shortcuts & NFC recipes (${data.shortcuts.length})`}
          </button>

          {#if expandedShortcuts}
            <ul class="mt-2 space-y-2">
              {#each data.shortcuts as item (item.id)}
                <li class="rounded-lg border border-line/70 bg-bg-alt p-2.5 space-y-1">
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-xs font-medium text-fg">{item.name}</span>
                    <span class="text-[10px] text-fg-mut">{item.surface}</span>
                  </div>
                  <p class="text-[11px] text-fg-mut">{item.description}</p>
                  <div class="flex items-center justify-between gap-2 pt-0.5">
                    <code class="text-[10px] font-mono text-fg-mut truncate">{item.urlTemplate}</code>
                    <button
                      type="button"
                      class="inline-flex min-h-7 shrink-0 items-center rounded-md border border-line px-2.5 text-[11px] text-fg hover:bg-bg"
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
  </details>
</section>

<style>
  .ios-disclosure {
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--bg);
    overflow: hidden;
  }

  .ios-summary {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 54px;
    padding: 12px 14px;
    cursor: pointer;
    list-style: none;
    user-select: none;
  }

  .ios-summary::-webkit-details-marker { display: none; }
  .ios-summary:hover { background: color-mix(in srgb, var(--surface-2) 55%, transparent); }
  .ios-summary:focus-visible { outline: 2px solid color-mix(in srgb, var(--brand) 70%, transparent); outline-offset: -2px; }

  .ios-badge {
    flex: none;
    padding: 3px 8px;
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--fg-mut);
    font-family: var(--font-mono);
    font-size: 10.5px;
  }

  .ios-chevron {
    flex: none;
    color: var(--fg-mut);
    transition: transform 160ms ease;
  }

  .ios-disclosure[open] .ios-chevron { transform: rotate(180deg); }
</style>
