<script lang="ts">
  import { onMount } from "svelte";
  import { fetchJsonShared } from "./session-list-cache";
  import { countLabel, formatTokens, loadTokenUsage, type TokenUsageState, type TokenUsageSummary } from "./token-usage";

  let { open = false }: { open?: boolean } = $props();
  let usage = $state<TokenUsageState>({ kind: "loading" });
  let lastFetchedAt = 0;

  async function refresh(force = false) {
    if (!force && lastFetchedAt > 0 && Date.now() - lastFetchedAt < 3000) return;
    lastFetchedAt = Date.now();
    if (!force) {
      const body = await fetchJsonShared("/api/cost-summary", { ttlMs: 3000 }) as { ok?: boolean; result?: TokenUsageSummary } | null;
      if (body?.ok && body.result) {
        usage = { kind: "ready", summary: body.result };
        return;
      }
    }
    usage = await loadTokenUsage(fetch);
  }

  $effect(() => {
    if (open) void refresh();
  });

  onMount(() => {
    const onOpen = () => void refresh();
    window.addEventListener("my-ax:settings-open", onOpen);
    return () => window.removeEventListener("my-ax:settings-open", onOpen);
  });
</script>

<section class="rounded-xl border border-line bg-bg p-3.5" data-token-usage aria-labelledby="token-usage-title">
  <div class="flex items-center justify-between gap-2 mb-2.5">
    <h3 id="token-usage-title" class="text-[13px] font-medium text-fg">Usage &amp; activity</h3>
    {#if usage.kind === "ready"}
      <span class="text-[11px] text-fg-mut font-mono">Last {usage.summary.windowDays}d</span>
    {/if}
  </div>
  {#if usage.kind === "loading"}
    <p class="text-xs text-fg-mut" data-token-usage-loading>Loading usage…</p>
  {:else if usage.kind === "error"}
    <p class="text-xs text-red-500" role="status" data-token-usage-error>{usage.message}</p>
  {:else}
    <dl class="grid grid-cols-2 sm:grid-cols-4 gap-2">
      <div class="rounded-lg bg-bg-alt/70 border border-line/60 px-2.5 py-2">
        <dt class="text-[11px] text-fg-mut">Today</dt>
        <dd class="mt-0.5 text-[15px] font-semibold font-mono tabular-nums text-fg" data-token-usage-today>{formatTokens(usage.summary.todayTokens)}</dd>
      </div>
      <div class="rounded-lg bg-bg-alt/70 border border-line/60 px-2.5 py-2">
        <dt class="text-[11px] text-fg-mut">Last {usage.summary.windowDays} days</dt>
        <dd class="mt-0.5 text-[15px] font-semibold font-mono tabular-nums text-fg" data-token-usage-week>{formatTokens(usage.summary.weekTokens)}</dd>
      </div>
      <div class="rounded-lg bg-bg-alt/70 border border-line/60 px-2.5 py-2">
        <dt class="text-[11px] text-fg-mut">Cycles</dt>
        <dd class="mt-0.5 text-[15px] font-semibold font-mono tabular-nums text-fg" data-token-usage-cycles>{formatTokens(usage.summary.cycles)}</dd>
      </div>
      <div class="rounded-lg bg-bg-alt/70 border border-line/60 px-2.5 py-2">
        <dt class="text-[11px] text-fg-mut">Sessions</dt>
        <dd class="mt-0.5 text-[15px] font-semibold font-mono tabular-nums text-fg" data-token-usage-sessions>{formatTokens(usage.summary.sessions)}</dd>
      </div>
    </dl>
    {#if usage.summary.models.length > 0}
      <ul class="mt-3 divide-y divide-line/60" data-token-usage-models>
        {#each usage.summary.models as model (model.model ?? "")}
          <li class="flex items-baseline justify-between gap-3 py-1.5 text-xs">
            <span class="truncate text-fg font-medium" title={model.model ?? ""}>{model.label}</span>
            <span class="font-mono tabular-nums text-fg-mut whitespace-nowrap">{countLabel(model.tokens, "token", "tokens")} · {countLabel(model.cycles, "cycle", "cycles")}</span>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="mt-2.5 text-xs text-fg-mut">No usage recorded in the last {usage.summary.windowDays} days.</p>
    {/if}
  {/if}
</section>
