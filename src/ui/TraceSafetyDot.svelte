<script lang="ts">
  import { traceSafetyPresentation, type TraceSafetyVerdict } from "../trace-safety";

  let {
    verdict,
    compact = false,
    onFalsePositive,
  }: {
    verdict: TraceSafetyVerdict | null;
    compact?: boolean;
    onFalsePositive?: (verdict: TraceSafetyVerdict) => void;
  } = $props();

  let expanded = $state(false);
  let hovered = $state(false);
  let triggerEl = $state<HTMLButtonElement | null>(null);
  let tipStyle = $state("");

  const vis = $derived(verdict ? traceSafetyPresentation(verdict) : null);
  const open = $derived(expanded || hovered);

  function positionTip() {
    if (!compact || !triggerEl || typeof window === "undefined") return;
    const r = triggerEl.getBoundingClientRect();
    const tipW = Math.min(252, window.innerWidth - 20);
    const left = Math.max(10, Math.min(window.innerWidth - tipW - 10, r.right - tipW));
    const placeAbove = r.bottom + 132 > window.innerHeight && r.top > 132;
    const top = placeAbove ? Math.max(10, r.top - 8) : Math.min(window.innerHeight - 10, r.bottom + 8);
    tipStyle = `left:${Math.round(left)}px;top:${Math.round(top)}px;width:${Math.round(tipW)}px;${placeAbove ? "transform:translateY(-100%);" : ""}`;
  }

  $effect(() => {
    if (!open || !compact) return;
    positionTip();
    const onDocClick = (ev: MouseEvent) => {
      const target = ev.target as Node | null;
      if (triggerEl && target && triggerEl.contains(target)) return;
      if ((target as HTMLElement | null)?.closest?.("[data-ts-tip]")) return;
      expanded = false;
      hovered = false;
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") { expanded = false; hovered = false; }
    };
    const onMove = () => positionTip();
    document.addEventListener("click", onDocClick, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove, { passive: true });
    return () => {
      document.removeEventListener("click", onDocClick, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onMove, true);
      window.removeEventListener("resize", onMove);
    };
  });

  function onTriggerClick(ev: MouseEvent) {
    if (compact) {
      ev.preventDefault();
      ev.stopPropagation();
    }
    expanded = !expanded;
    if (expanded) positionTip();
  }
</script>

{#if verdict && vis}
  <div
    class="ts-wrap"
    class:ts-wrap--compact={compact}
    data-trace-safety={vis.label}
    role={compact ? "presentation" : undefined}
    onpointerenter={() => { if (compact) { hovered = true; positionTip(); } }}
    onpointerleave={() => { if (compact) hovered = false; }}
  >
    <button
      bind:this={triggerEl}
      type="button"
      class="ts-pill"
      class:ts-pill--dot={compact}
      data-tone={vis.tone}
      aria-expanded={open}
      aria-label={vis.ariaLabel}
      title={compact ? undefined : vis.ariaLabel}
      onclick={onTriggerClick}
    >
      <span class="ts-dot" aria-hidden="true"></span>
      {#if !compact}
        <span class="ts-sym" aria-hidden="true">{vis.symbol}</span>
        <span class="ts-label">{vis.text}</span>
      {/if}
    </button>
    {#if open}
      <div
        class="ts-detail"
        class:ts-detail--float={compact}
        style={compact ? tipStyle : undefined}
        data-ts-tip="1"
        role="tooltip"
      >
        <div class="ts-row">
          <span class="ts-head">
            <span class="ts-dot" data-tone={vis.tone} aria-hidden="true"></span>
            <strong>{vis.text.toUpperCase()} · {Math.round(verdict.score * 100)}%</strong>
          </span>
          <span class="ts-mut">{verdict.engine} · {verdict.latencyMs}ms</span>
        </div>
        {#if verdict.tags.length > 0}
          <div class="ts-tags">{verdict.tags.join(", ")}</div>
        {/if}
        <p class="ts-caveat">{vis.caveat}</p>
        {#if onFalsePositive && vis.label !== "ok"}
          <button
            type="button"
            class="ts-fp"
            onclick={(ev) => {
              ev.stopPropagation();
              onFalsePositive(verdict);
              expanded = false;
              hovered = false;
            }}
          >
            Mark false positive
          </button>
        {/if}
      </div>
    {/if}
  </div>
{/if}

<style>
  .ts-wrap { display: inline-flex; flex-direction: column; align-items: flex-start; gap: 4px; }
  .ts-wrap--compact { display: inline-flex; flex: none; align-items: center; justify-content: center; }
  .ts-pill {
    display: inline-flex; align-items: center; gap: 4px;
    height: 18px; padding: 0 6px; border-radius: 999px;
    border: 1px solid var(--line); background: transparent;
    color: var(--fg-mut); font-size: 10px; font-weight: 600;
    cursor: pointer; line-height: 1;
  }
  .ts-pill--dot {
    width: 20px; height: 20px; padding: 0; border: 0;
    background: transparent; justify-content: center; flex: none;
  }
  .ts-pill:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
  .ts-dot { width: 7px; height: 7px; border-radius: 999px; flex: none; background: var(--good, #6E7F47); }
  .ts-pill[data-tone="warn"] .ts-dot, .ts-dot[data-tone="warn"] { background: var(--warn, #D49A29); }
  .ts-pill[data-tone="bad"] .ts-dot, .ts-dot[data-tone="bad"] { background: var(--bad, #B3261E); }
  .ts-pill--dot[data-tone="ok"] .ts-dot { opacity: 0.72; }
  .ts-pill--dot:hover .ts-dot { transform: scale(1.25); opacity: 1; }
  .ts-pill[data-tone="bad"]:not(.ts-pill--dot) { border-color: color-mix(in srgb, var(--bad) 50%, transparent); color: var(--bad); }
  .ts-pill[data-tone="warn"]:not(.ts-pill--dot) { border-color: color-mix(in srgb, var(--warn) 50%, transparent); color: var(--warn); }
  .ts-sym { font-family: ui-monospace, monospace; font-size: 10px; }
  .ts-detail {
    padding: 8px 10px; border-radius: 10px;
    border: 1px solid var(--line); background: var(--s-card, var(--bg-alt, #1d1b19));
    font-size: 11px; color: var(--fg); max-width: 252px;
    box-shadow: 0 10px 28px rgb(0 0 0 / 0.28);
  }
  .ts-detail--float {
    position: fixed;
    z-index: 80;
    pointer-events: auto;
    white-space: normal;
    text-align: left;
  }
  .ts-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-variant-numeric: tabular-nums; }
  .ts-head { display: inline-flex; align-items: center; gap: 5px; }
  .ts-mut { color: var(--fg-mut); font-size: 10px; }
  .ts-tags { margin-top: 4px; font-family: ui-monospace, monospace; font-size: 10px; color: var(--fg-mut); overflow-wrap: anywhere; }
  .ts-caveat { margin: 4px 0 0; font-size: 10px; color: var(--fg-mut); line-height: 1.35; }
  .ts-fp {
    margin-top: 6px; border: 1px solid var(--line); background: transparent;
    color: var(--fg); border-radius: 6px; padding: 3px 8px; font-size: 10px; cursor: pointer;
  }
  .ts-fp:focus-visible { outline: 2px solid var(--brand); outline-offset: 1px; }
</style>
