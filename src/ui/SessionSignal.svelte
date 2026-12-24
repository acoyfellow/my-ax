<script lang="ts">
  import { sessionSignalLabel, type SessionSignal } from "./session-signal";

  const { signal }: { signal: SessionSignal } = $props();
</script>

<span class="session-row__signal" data-signal={signal === "mission" ? "running" : signal} role="img" aria-label={sessionSignalLabel(signal)} title={sessionSignalLabel(signal)}></span>

<style>
  :global(.session-row__signal) { flex: none; width: 7px; height: 7px; border-radius: 999px; background: color-mix(in srgb, var(--fg-mut) 45%, transparent); }
  :global(.session-row__signal[data-signal="error"]) { background: var(--bad); }
  :global(.session-row__signal[data-signal="unread"]) { background: var(--await); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--await) 70%, var(--fg)); }
  :global(.session-row__signal[data-signal="running"]) { width: 10px; height: 10px; background: transparent; box-sizing: border-box; border: 2px solid color-mix(in srgb, var(--good) 25%, transparent); border-top-color: var(--good); animation: session-signal-spin 700ms linear infinite; }
  :global(.session-row__signal[data-signal="delegated"]) { background: var(--good); box-shadow: 0 0 0 3px color-mix(in srgb, var(--good) 20%, transparent); }
  @media (prefers-reduced-motion: no-preference) {
    :global(.session-row__signal[data-signal="delegated"]) { animation: session-child-pulse 1.6s ease-in-out infinite; }
  }
  @keyframes -global-session-child-pulse { 50% { opacity: .55; transform: scale(.86); } }
  @keyframes -global-session-signal-spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { :global(.session-row__signal[data-signal="running"]) { animation: none; } }
</style>
