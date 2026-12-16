<script lang="ts">
  interface OidcReport {
    oidcTokenBound: boolean;
    verified: boolean;
    verifyError: string | null;
    accountId: string | null;
    workerId: string | null;
    sub: string | null;
    iss: string | null;
    federatedIssuer: string | null;
    aud: string | string[] | null;
    execution: string | null;
    alg: string | null;
    kid: string | null;
    jwksUri: string | null;
    federatedBindings: {
      anthropic: boolean;
      openai: boolean;
      googleCloud: boolean;
      aws: boolean;
    };
  }

  let { active = false }: { active?: boolean } = $props();

  let report = $state<OidcReport | null>(null);
  let loading = $state(false);
  let error = $state("");
  let copiedKey = $state<string | null>(null);

  async function loadReport() {
    if (loading) return;
    loading = true;
    error = "";
    try {
      const response = await fetch("/api/system/oidc", { credentials: "include" });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.ok) {
        throw new Error(body?.error?.message ?? `HTTP ${response.status}`);
      }
      report = body.result as OidcReport;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    if (active && !report && !loading) {
      void loadReport();
    }
  });

  async function copyText(key: string, value: string | null) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      copiedKey = key;
      setTimeout(() => {
        if (copiedKey === key) copiedKey = null;
      }, 1500);
    } catch {}
  }

  const providerBadges = $derived.by(() => {
    const fb = report?.federatedBindings;
    return [
      { id: "anthropic", label: "Anthropic", bound: Boolean(fb?.anthropic) },
      { id: "openai", label: "OpenAI", bound: Boolean(fb?.openai) },
      { id: "googleCloud", label: "Google Cloud", bound: Boolean(fb?.googleCloud) },
      { id: "aws", label: "AWS", bound: Boolean(fb?.aws) },
    ];
  });
</script>

<section class="rounded-xl border border-line bg-bg p-4 space-y-3" data-oidc-identity-panel>
  <div class="flex items-start justify-between gap-3">
    <div>
      <h4 class="text-sm font-medium text-fg">Workload Identity (OIDC Bindings)</h4>
      <p class="text-xs text-fg-mut mt-0.5">
        Short-lived Cloudflare Workers OIDC identity and non-extractable federated credentials.
      </p>
    </div>
    <button
      type="button"
      class="job-action-button shrink-0"
      onclick={loadReport}
      disabled={loading}
    >
      {loading ? "Checking…" : "Verify"}
    </button>
  </div>

  {#if error}
    <p class="text-xs text-red-500" role="alert">{error}</p>
  {:else if report}
    <div class="flex flex-wrap items-center gap-2 text-xs">
      <span
        class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium"
        class:border-emerald-500={report.verified}
        class:text-emerald-500={report.verified}
        class:border-line={!report.verified}
        class:text-fg-mut={!report.verified}
        data-oidc-verified={report.verified ? "1" : "0"}
      >
        {report.verified
          ? `OIDC JWKS Verified (${report.alg ?? "ES256"})`
          : report.oidcTokenBound
            ? "OIDC bound (unverified)"
            : "OIDC token not bound"}
      </span>
      {#if report.execution}
        <span class="rounded-full border border-line px-2 py-0.5 text-fg-mut">
          {report.execution}
        </span>
      {/if}
    </div>

    {#if report.verifyError}
      <p class="text-xs text-amber-500">{report.verifyError}</p>
    {/if}

    <div class="grid grid-cols-1 gap-2 text-xs min-w-0">
      {#if report.sub}
        <div class="flex items-center justify-between gap-2 min-w-0 rounded-lg border border-line/70 px-2.5 py-2">
          <div class="min-w-0 flex-1">
            <div class="text-[11px] uppercase tracking-wide text-fg-mut">Worker Subject (sub)</div>
            <div class="font-mono text-fg truncate" data-oidc-sub>{report.sub}</div>
          </div>
          <button type="button" class="job-action-button shrink-0" onclick={() => copyText("sub", report?.sub ?? null)}>
            {copiedKey === "sub" ? "Copied" : "Copy"}
          </button>
        </div>
      {/if}
      {#if report.federatedIssuer}
        <div class="flex items-center justify-between gap-2 min-w-0 rounded-lg border border-line/70 px-2.5 py-2">
          <div class="min-w-0 flex-1">
            <div class="text-[11px] uppercase tracking-wide text-fg-mut">Federated Issuer (iss)</div>
            <div class="font-mono text-fg truncate" data-oidc-federated-issuer>{report.federatedIssuer}</div>
          </div>
          <button type="button" class="job-action-button shrink-0" onclick={() => copyText("iss", report?.federatedIssuer ?? null)}>
            {copiedKey === "iss" ? "Copied" : "Copy"}
          </button>
        </div>
      {/if}
    </div>

    <div class="space-y-1.5">
      <div class="text-[11px] uppercase tracking-wide text-fg-mut">Federated Credential Bindings</div>
      <div class="flex flex-wrap gap-1.5">
        {#each providerBadges as provider (provider.id)}
          <span
            class="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs"
            class:border-emerald-500={provider.bound}
            class:text-emerald-500={provider.bound}
            class:border-line={!provider.bound}
            class:text-fg-mut={!provider.bound}
          >
            {provider.label}: {provider.bound ? "Bound" : "Not bound"}
          </span>
        {/each}
      </div>
    </div>
  {:else if loading}
    <p class="text-xs text-fg-mut">Checking Cloudflare OIDC identity…</p>
  {/if}
</section>
