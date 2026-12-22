<script lang="ts">
  import { traceSafetyPresentation, type TraceSafetyVerdict } from "../trace-safety";

  let {
    verdict,
    onFalsePositive,
  }: {
    verdict: TraceSafetyVerdict | null;
    onFalsePositive?: (verdict: TraceSafetyVerdict) => void;
  } = $props();

  let expanded = $state(false);
  const vis = $derived(verdict ? traceSafetyPresentation(verdict) : null);
</script>

{#if verdict && vis}
  <div class="ts-wrap" data-trace-safety={vis.label}>
    <button
      type="button"
      class="ts-pill"
      data-tone={vis.tone}
      aria-expanded={expanded}
      aria-label={vis.ariaLabel}
      title={vis.ariaLabel}
      onclick={() => { expanded = !expanded; }}
    >
      <span class="ts-dot" aria-hidden="true"></span>
      <span class="ts-sym" aria-hidden="true">{vis.symbol}</span>
      <span class="ts-label">{vis.text}</span>
    </button>
    {#if expanded}
      <div class="ts-detail" role="status" aria-live="polite">
        <div class="ts-row">
          <strong>{Math.round(verdict.score * 100)}%</strong>
          <span class="ts-mut">{verdict.engine} · {verdict.latencyMs}ms</span>
        </div>
        {#if verdict.tags.length > 0}
          <div class="ts-tags">{verdict.tags.join(", ")}</div>
        {/if}
        <p class="ts-caveat">{vis.caveat}</p>
        {#if onFalsePositive && vis.label !== "ok"}
          <button type="button" class="ts-fp" onclick={() => onFalsePositive(verdict)}>
            Mark false positive
          </button>
        {/if}
      </div>
    {/if}
  </div>
{/if}

<style>
  .ts-wrap { display: inline-flex; flex-direction: column; align-items: flex-start; gap: 4px; }
  .ts-pill {
    display: inline-flex; align-items: center; gap: 4px;
    height: 18px; padding: 0 6px; border-radius: 999px;
    border: 1px solid var(--line); background: transparent;
    color: var(--fg-mut); font-size: 10px; font-weight: 600;
    cursor: pointer; line-height: 1;
  }
  .ts-pill:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
  .ts-dot { width: 6px; height: 6px; border-radius: 999px; background: var(--good); }
  .ts-pill[data-tone="warn"] .ts-dot { background: var(--warn); }
  .ts-pill[data-tone="bad"] .ts-dot { background: var(--bad); }
  .ts-pill[data-tone="bad"] { border-color: color-mix(in srgb, var(--bad) 50%, transparent); color: var(--bad); }
  .ts-pill[data-tone="warn"] { border-color: color-mix(in srgb, var(--warn) 50%, transparent); color: var(--warn); }
  .ts-sym { font-family: ui-monospace, monospace; font-size: 10px; }
  .ts-detail {
    padding: 6px 8px; border-radius: 8px;
    border: 1px solid var(--line); background: var(--card, #fff);
    font-size: 11px; color: var(--fg); max-width: 240px;
  }
  .ts-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-variant-numeric: tabular-nums; }
  .ts-mut { color: var(--fg-mut); font-size: 10px; }
  .ts-tags { margin-top: 3px; font-family: ui-monospace, monospace; font-size: 10px; color: var(--fg-mut); }
  .ts-caveat { margin: 4px 0 0; font-size: 10px; color: var(--fg-mut); }
  .ts-fp {
    margin-top: 6px; border: 1px solid var(--line); background: transparent;
    color: var(--fg); border-radius: 6px; padding: 2px 7px; font-size: 10px; cursor: pointer;
  }
  .ts-fp:focus-visible { outline: 2px solid var(--brand); outline-offset: 1px; }
</style>
