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

  interface ProviderProbe {
    bound: boolean;
    ok: boolean;
    status: number | null;
    modelCount: number | null;
    error: string | null;
  }

  let { active = false }: { active?: boolean } = $props();

  let report = $state<OidcReport | null>(null);
  let probes = $state<{ anthropic: ProviderProbe; openai: ProviderProbe } | null>(null);
  let loading = $state(false);
  let probing = $state(false);
  let error = $state("");
  let copiedKey = $state<string | null>(null);
  let setupTab = $state<"anthropic" | "openai" | "aws" | "gcp">("anthropic");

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

  async function runProbe() {
    if (probing) return;
    probing = true;
    error = "";
    try {
      const response = await fetch("/api/system/oidc/probe", {
        method: "POST",
        credentials: "include",
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.ok) {
        throw new Error(body?.error?.message ?? `HTTP ${response.status}`);
      }
      report = body.result.identity as OidcReport;
      probes = body.result.providers as { anthropic: ProviderProbe; openai: ProviderProbe };
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      probing = false;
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
      { id: "anthropic", label: "Anthropic", bound: Boolean(fb?.anthropic), probe: probes?.anthropic ?? null },
      { id: "openai", label: "OpenAI", bound: Boolean(fb?.openai), probe: probes?.openai ?? null },
      { id: "googleCloud", label: "Google Cloud", bound: Boolean(fb?.googleCloud), probe: null },
      { id: "aws", label: "AWS", bound: Boolean(fb?.aws), probe: null },
    ];
  });

  const setupSnippet = $derived.by(() => {
    const iss = report?.federatedIssuer ?? "https://oidc.cloudflare.com/accounts/<ACCOUNT_ID>/federated";
    const sub = report?.sub ?? "worker:<WORKER_ID>";
    if (setupTab === "anthropic") {
      return `Issuer URL: ${iss}
Subject (sub): ${sub}
Condition: claims.execution == "deployed"
Scope: workspace:inference

wrangler.jsonc:
"federated_credentials": [{
  "binding": "ANTHROPIC",
  "provider": "anthropic",
  "organization_id": "<ORG_UUID>",
  "federation_rule_id": "fdrl_...",
  "workspace_id": "wrkspc_..."
}]`;
    }
    if (setupTab === "openai") {
      return `Issuer URL: ${iss}
Audience: https://api.openai.com/v1
Subject (sub): ${sub}

wrangler.jsonc:
"federated_credentials": [{
  "binding": "OPENAI",
  "provider": "openai",
  "identity_provider_id": "<IDP_ID>",
  "service_account_id": "<SERVICE_ACCOUNT_ID>"
}]`;
    }
    if (setupTab === "aws") {
      return `OIDC Provider: ${iss}
Audience: sts.amazonaws.com
Subject (sub): ${sub}

wrangler.jsonc:
"federated_credentials": [{
  "binding": "AWS",
  "provider": "aws",
  "role_arn": "arn:aws:iam::<ACCOUNT>:role/my-ax",
  "region": "us-east-1"
}]`;
    }
    return `OIDC Issuer: ${iss}
Subject (sub): ${sub}

wrangler.jsonc:
"federated_credentials": [{
  "binding": "GOOGLE_CLOUD",
  "provider": "gcp",
  "workload_identity_provider": "projects/<NUM>/locations/global/workloadIdentityPools/<POOL>/providers/<PROVIDER>"
}]`;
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
      onclick={runProbe}
      disabled={loading || probing}
    >
      {probing ? "Testing…" : "Verify & test"}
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
            class:border-emerald-500={provider.bound && (!provider.probe || provider.probe.ok)}
            class:text-emerald-500={provider.bound && (!provider.probe || provider.probe.ok)}
            class:border-red-500={provider.bound && provider.probe && !provider.probe.ok}
            class:text-red-500={provider.bound && provider.probe && !provider.probe.ok}
            class:border-line={!provider.bound}
            class:text-fg-mut={!provider.bound}
          >
            {provider.label}: {provider.bound
              ? provider.probe
                ? provider.probe.ok
                  ? `OK (${provider.probe.modelCount ?? "live"})`
                  : `Failed (${provider.probe.error ?? provider.probe.status})`
                : "Bound"
              : "Not bound"}
          </span>
        {/each}
      </div>
    </div>

    <details class="rounded-lg border border-line/70 px-3 py-2 text-xs">
      <summary class="cursor-pointer font-medium text-fg select-none">
        Connect a provider with zero static keys
      </summary>
      <div class="mt-2.5 space-y-2">
        <div class="flex flex-wrap gap-1.5">
          {#each [["anthropic", "Anthropic"], ["openai", "OpenAI"], ["aws", "AWS"], ["gcp", "Google Cloud"]] as [id, label] (id)}
            <button
              type="button"
              class="job-action-button"
              class:border-brand={setupTab === id}
              class:text-brand={setupTab === id}
              onclick={() => { setupTab = id as typeof setupTab; }}
            >
              {label}
            </button>
          {/each}
        </div>
        <pre class="overflow-x-auto rounded-md border border-line/60 bg-surface-1 p-2.5 font-mono text-[11px] leading-relaxed text-fg">{setupSnippet}</pre>
        <div class="flex justify-end">
          <button type="button" class="job-action-button" onclick={() => copyText("snippet", setupSnippet)}>
            {copiedKey === "snippet" ? "Copied config" : "Copy snippet"}
          </button>
        </div>
      </div>
    </details>
  {:else if loading}
    <p class="text-xs text-fg-mut">Checking Cloudflare OIDC identity…</p>
  {/if}
</section>
