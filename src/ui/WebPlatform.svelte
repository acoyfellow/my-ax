<script lang="ts">
  import { onMount } from "svelte";
  import { supportsIosHaptics, supportsViewTransitions } from "./ios-pwa";
  import { WEB_FEATURES, type WebFeature } from "./web-features";
  import { tabLeader } from "./tab-leader.svelte";
  import { setWebFeature, recordWebReceipt, wakeLockState, webFeatures, webReceipts } from "./web-platform.svelte";

  const supportChecks: Record<WebFeature, () => boolean> = {
    wakeLock: () => "wakeLock" in navigator,
    paintRing: () => "CSS" in window && "paintWorklet" in CSS,
    voice: () => "SpeechRecognition" in window || "webkitSpeechRecognition" in window,
    storagePersist: () => "storage" in navigator && typeof navigator.storage.persist === "function",
    tabLeader: () => "locks" in navigator && "BroadcastChannel" in window,
    virtualKeyboard: () => "virtualKeyboard" in navigator || "visualViewport" in window,
    scrollProgress: () => typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("animation-timeline: scroll()"),
    location: () => "geolocation" in navigator,
    iosHaptics: () => supportsIosHaptics(),
    viewTransitions: () => supportsViewTransitions(),
  };

  let { expanded = false }: { expanded?: boolean } = $props();
  let supported = $state<Partial<Record<WebFeature, boolean>>>({});
  const features = Object.keys(WEB_FEATURES) as WebFeature[];
  const enabledCount = $derived(features.filter((f) => supported[f] && webFeatures[f]).length);

  function receiptText(feature: WebFeature): string {
    const receipt = webReceipts[feature];
    if (!receipt) return "";
    return `${receipt.text} · ${new Date(receipt.at).toLocaleTimeString()}`;
  }

  let persisted = $state<boolean | null>(null);
  let usage = $state("");

  const roleText = { unknown: "Checking…", leader: "This tab is live", mirror: "Mirroring another tab", solo: "Only tab" } as const;

  async function refreshEstimate() {
    if (typeof navigator.storage?.estimate !== "function") return;
    const e = await navigator.storage.estimate();
    const mb = (n: number | undefined) => (Math.round(((n ?? 0) / 1048576) * 10) / 10).toFixed(1);
    usage = `${mb(e.usage)} of ${mb(e.quota)} MB`;
  }

  async function keepData() {
    if (typeof navigator.storage?.persist !== "function") return;
    persisted = await navigator.storage.persist();
    recordWebReceipt("storagePersist", persisted ? "Kept" : "Not kept");
    await refreshEstimate().catch(() => {});
  }

  onMount(() => {
    if (typeof navigator.storage?.persisted === "function") navigator.storage.persisted().then((v) => (persisted = v)).catch(() => {});
    refreshEstimate().catch(() => {});
    supported = Object.fromEntries(features.map((feature) => [feature, supportChecks[feature]()]));
  });
</script>

<section class="web-platform" data-web-platform>
  <details class="wp-disclosure" open={expanded}>
    <summary class="wp-summary">
      <div class="min-w-0 flex-1">
        <span class="block text-[13.5px] font-medium text-fg">Browser &amp; device features</span>
        <span class="block text-xs text-fg-mut">Screen wake lock, voice commands, storage persistence, haptics</span>
      </div>
      <span class="wp-count">{enabledCount} active</span>
      <svg class="wp-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="m6 9 6 6 6-6" />
      </svg>
    </summary>
    <ul class="web-platform__list">
      {#each features as feature (feature)}
        <li class="web-platform__row" data-web-feature={feature} data-supported={supported[feature] ? "true" : "false"}>
          <label class="web-platform__label">
            <span class="min-w-0 flex-1 pr-3">
              <span class="block text-[13px] font-medium text-fg">{WEB_FEATURES[feature].label}</span>
              <span class="block text-xs text-fg-mut mt-0.5">{supported[feature] ? WEB_FEATURES[feature].hint : "Not supported in this browser"}</span>
              {#if receiptText(feature) || (feature === "wakeLock" && wakeLockState.held)}
                <span class="block text-[11px] font-mono text-fg-mut/80 mt-0.5" data-web-receipt={feature}>
                  {receiptText(feature)}{feature === "wakeLock" && wakeLockState.held ? " · active now" : ""}
                </span>
              {/if}
            </span>
            <input
              type="checkbox"
              role="switch"
              class="wp-switch"
              checked={webFeatures[feature]}
              disabled={!supported[feature]}
              onchange={(event) => setWebFeature(feature, (event.currentTarget as HTMLInputElement).checked)}
            />
          </label>
          {#if feature === "storagePersist" && supported[feature]}
            <div class="wp-subrow">
              <div class="text-xs text-fg-mut font-mono">
                {#if persisted !== null}<span>{persisted ? "Storage persisted" : "Not persisted yet"}</span>{/if}
                {#if usage}<span>{persisted !== null ? " · " : ""}{usage}</span>{/if}
              </div>
              <button
                type="button"
                class="wp-mini-btn"
                disabled={!webFeatures.storagePersist}
                onclick={keepData}
              >
                Request persistence
              </button>
            </div>
          {/if}
          {#if feature === "tabLeader" && supported[feature] && webFeatures.tabLeader}
            <div class="wp-subrow" data-tab-role={tabLeader.role}>
              <span class="wp-pill">{roleText[tabLeader.role]}</span>
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  </details>
</section>

<style>
  .wp-disclosure {
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--bg);
    overflow: hidden;
  }

  .wp-summary {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 54px;
    padding: 12px 14px;
    cursor: pointer;
    list-style: none;
    user-select: none;
    transition: background 120ms;
  }

  .wp-summary::-webkit-details-marker { display: none; }
  .wp-summary:hover { background: color-mix(in srgb, var(--surface-2) 55%, transparent); }
  .wp-summary:focus-visible { outline: 2px solid color-mix(in srgb, var(--brand) 70%, transparent); outline-offset: -2px; }

  .wp-count {
    flex: none;
    padding: 3px 9px;
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--fg-mut);
    font-size: 11px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
  }

  .wp-chevron {
    flex: none;
    color: var(--fg-mut);
    transition: transform 160ms ease;
  }

  .wp-disclosure[open] .wp-chevron { transform: rotate(180deg); }

  .web-platform__list {
    display: flex;
    flex-direction: column;
    border-top: 1px solid var(--line);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .web-platform__row {
    padding: 0 14px;
    border-bottom: 1px solid color-mix(in srgb, var(--line) 70%, transparent);
  }

  .web-platform__row:last-child { border-bottom: 0; }
  .web-platform__row[data-supported="false"] { opacity: 0.55; }

  .web-platform__label {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 52px;
    padding: 10px 0;
    cursor: pointer;
  }

  .wp-switch {
    position: relative;
    flex: none;
    width: 38px;
    height: 24px;
    margin: 0;
    border: 1px solid color-mix(in srgb, var(--line) 90%, transparent);
    border-radius: 999px;
    background: var(--surface-2);
    appearance: none;
    -webkit-appearance: none;
    cursor: pointer;
    transition: background 150ms ease, border-color 150ms ease;
  }

  .wp-switch::after {
    content: "";
    position: absolute;
    top: 2px;
    left: 2px;
    width: 18px;
    height: 18px;
    border-radius: 999px;
    background: #ffffff;
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.25);
    transition: transform 150ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  .wp-switch:checked {
    background: var(--brand);
    border-color: var(--brand);
  }

  .wp-switch:checked::after { transform: translateX(14px); }

  .wp-switch:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--brand) 75%, transparent);
    outline-offset: 2px;
  }

  .wp-switch:disabled { cursor: not-allowed; opacity: 0.45; }

  .wp-subrow {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 0 0 11px;
  }

  .wp-mini-btn {
    display: inline-flex;
    align-items: center;
    min-height: 30px;
    padding: 0 10px;
    border: 1px solid var(--line);
    border-radius: 7px;
    background: var(--bg-alt);
    color: var(--fg);
    font-size: 11.5px;
    font-weight: 500;
    cursor: pointer;
    transition: border-color 120ms, background 120ms;
  }

  .wp-mini-btn:hover:not(:disabled) { border-color: color-mix(in srgb, var(--brand) 60%, var(--line)); background: var(--surface-2); }
  .wp-mini-btn:disabled { opacity: 0.45; cursor: not-allowed; }

  .wp-pill {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--fg-mut);
    font-size: 11px;
  }
</style>
