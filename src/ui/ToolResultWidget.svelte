<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import CodeDiffWidget from "./CodeDiffWidget.svelte";
  import DecisionWidget from "./DecisionWidget.svelte";
  import DelegationGroup from "./DelegationGroup.svelte";
  import McpAppWidget from "./McpAppWidget.svelte";
  import { recordingAvailable, resolveToolResultWidget } from "./tool-result-widgets";
  import { LIVE_PAGE_SANDBOX } from "../live-page";
  import { installLivePageHost } from "./live-page-host";
  import { installWidgetRuntimeHost } from "./widget-runtime-host";

  let { result, toolName = "tool" }: { result: unknown; toolName?: string } = $props();
  let widget = $derived(resolveToolResultWidget(result, toolName));
  let fullscreen = $state(false);
  // Media that fails to load/decode (404, dead artifact, unsupported codec like
  // .mov in some browsers) flips to a direct-open link instead of a silent
  // broken/blank player. Keyed by src so multiple widgets don't clobber.
  let mediaError = $state<Record<string, boolean>>({});
  let replayLoaded = $state(false);
  let replayFailed = $state(false);
  let reusableToolAction = $state<"idle" | "approving" | "enabled" | "error">("idle");
  let reusableToolMessage = $state("");

  function inlineSrc(src: string): string {
    return src + (src.includes("?") ? "&" : "?") + "inline=1&shared=1&rt=4";
  }

  onMount(() => {
    if (typeof window === "undefined") return;
    installWidgetRuntimeHost(window);
    installLivePageHost(window);
  });

  let savedBodyOverflow: string | null = null;
  function openFullscreen() {
    if (fullscreen) return;
    fullscreen = true;
    if (typeof document !== "undefined") {
      savedBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }
  }

  function closeFullscreen() {
    if (!fullscreen) return;
    fullscreen = false;
    if (typeof document !== "undefined" && savedBodyOverflow !== null) {
      document.body.style.overflow = savedBodyOverflow;
      savedBodyOverflow = null;
    }
  }

  onDestroy(() => {
    if (typeof document !== "undefined" && savedBodyOverflow !== null) {
      document.body.style.overflow = savedBodyOverflow;
      savedBodyOverflow = null;
    }
  });

  function onKeydown(event: KeyboardEvent) {
    if (event.key === "Escape" && fullscreen) closeFullscreen();
  }

  function openReusableTools(recipeName: string) {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent("my-ax:settings-open", {
      detail: { section: "recipes", recipeName },
    }));
  }

  async function approveReusableTool(recipeName: string, sourceCode: string) {
    if (reusableToolAction === "approving" || reusableToolAction === "enabled") return;
    reusableToolAction = "approving";
    reusableToolMessage = "Enabling reusable tool…";
    try {
      const response = await fetch("/api/recipes/by-name/approval", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: recipeName, sourceCode, action: "approve" }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error?.message || "Could not enable this reusable tool.");
      reusableToolAction = "enabled";
      reusableToolMessage = "Enabled. My AX can now use this reusable tool in future tasks.";
    } catch (error) {
      reusableToolAction = "error";
      reusableToolMessage = error instanceof Error ? error.message : "Could not enable this reusable tool.";
    }
  }

  let recordingHref = $derived(widget.kind === "browser-run" ? widget.recordingHref : undefined);

  $effect(() => {
    const href = recordingHref;
    if (!href) {
      replayLoaded = false;
      replayFailed = false;
      return;
    }
    if (!replayLoaded) {
      replayFailed = false;
      return;
    }
    replayFailed = false;
    let cancelled = false;
    void recordingAvailable(href).then((available) => { if (!cancelled) replayFailed = !available; });
    return () => { cancelled = true; };
  });
</script>

<svelte:window onkeydown={onKeydown} />

{#if widget.kind === "decision"}
  <DecisionWidget decisionId={widget.decisionId} options={widget.options} />
{:else if widget.kind === "code-diff"}
  <CodeDiffWidget diff={widget} />
{:else if widget.kind === "delegation-group"}
  <DelegationGroup group={widget} />
{:else if widget.kind === "named-computer"}
  <section class="svelte-artifact-shell" data-fullscreen={fullscreen ? "1" : "0"}>
    <div class="tool-call__result tool-call__browser-summary" data-tool-widget="named-computer">
      <strong>{widget.title}</strong>
      <span>Named computer</span>
    </div>
    <div class="svelte-artifact-stage">
      {#if fullscreen}
        <button type="button" class="svelte-artifact-exit" aria-label="Exit fullscreen computer" title="Exit fullscreen (Esc)" onclick={closeFullscreen}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          <span>Exit</span>
        </button>
      {:else}
        <button type="button" class="svelte-artifact-fullscreen" aria-label="Open computer fullscreen" title="Fullscreen" onclick={openFullscreen}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3H3v6M15 3h6v6M9 21H3v-6M15 21h6v-6" /></svg>
        </button>
      {/if}
      <iframe
        class="svelte-artifact-frame"
        data-tool-widget-frame="named-computer"
        src={widget.src}
        title={widget.title}
        loading="lazy"
        allow="fullscreen"
        allowfullscreen
        referrerpolicy="no-referrer"
        data-computer-id={widget.computerId}
      ></iframe>
    </div>
  </section>
{:else if widget.kind === "mcp-app"}
  <McpAppWidget
    server={widget.server}
    toolName={widget.toolName}
    resourceUri={widget.resourceUri}
    title={widget.title}
    renderUrl={widget.renderUrl}
    toolInput={widget.toolInput}
    toolResultText={widget.toolResultText}
  />
{:else if widget.kind === "svelte-artifact"}
  <section class="svelte-artifact-shell" data-fullscreen={fullscreen ? "1" : "0"}>
    <div class="tool-call__result tool-call__browser-summary" data-tool-widget="svelte-artifact">
      <strong>{widget.title}</strong>
      <span>Interactive widget</span>
      <a class="inline-flex min-h-6 items-center text-xs text-brand hover:underline ml-auto" href={`/apps/${encodeURIComponent(widget.artifactId)}`} target="_blank" rel="noopener" data-install-artifact-app>Install app ↗</a>
    </div>
    <div class="svelte-artifact-stage">
      {#if fullscreen}
        <!-- Mobile-friendly, always-visible exit affordance: large labelled button, never hidden behind iframe focus. -->
        <button
          type="button"
          class="svelte-artifact-exit"
          aria-label="Exit fullscreen widget"
          title="Exit fullscreen (Esc)"
          onclick={closeFullscreen}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          <span>Exit</span>
        </button>
        <button type="button" class="svelte-artifact-close-strip" aria-label="Close fullscreen widget" onclick={closeFullscreen}>Close widget</button>
      {:else}
        <button
          type="button"
          class="svelte-artifact-fullscreen"
          aria-label="Open widget fullscreen"
          title="Fullscreen"
          onclick={openFullscreen}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3H3v6M15 3h6v6M9 21H3v-6M15 21h6v-6" /></svg>
        </button>
      {/if}
      <iframe
        class="svelte-artifact-frame"
        data-tool-widget-frame="svelte-artifact"
        src={inlineSrc(widget.src)}
        title={widget.title}
        loading="lazy"
        sandbox="allow-scripts"
        allow="fullscreen"
        allowfullscreen
        referrerpolicy="no-referrer"
        data-artifact-id={widget.artifactId}
      ></iframe>
    </div>
  </section>
{:else if widget.kind === "audio-message"}
  <section class="tool-call__result audio-message" data-tool-widget="audio-message" data-audio-id={widget.audioId}>
    <div class="audio-message__head">
      <span class="audio-message__icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10v4h4l5 5V5L7 10H3z"/><path d="M16 8a5 5 0 0 1 0 8"/></svg>
      </span>
      <div class="audio-message__meta">
        <strong>{widget.title}</strong>
        <span class="audio-message__voice">Voice message · {widget.voice}</span>
      </div>
    </div>
    <audio class="audio-message__player" controls preload="metadata" src={widget.src}></audio>
  </section>
{:else if widget.kind === "browser-run"}
  <div class="tool-call__result tool-call__browser-summary" data-tool-widget="browser-run">
    <div class="flex flex-wrap items-center gap-2">
      <strong>{widget.heading}</strong>
      {#if widget.engine}
        <span class="rounded border border-line px-1.5 py-0.5 font-mono text-[10px] text-fg-mut">{widget.engine}{widget.elapsedMs !== undefined ? ` · ${widget.elapsedMs < 1000 ? `${widget.elapsedMs}ms` : `${(widget.elapsedMs / 1000).toFixed(1)}s`}` : ""}</span>
      {/if}
      {#if widget.liveViewUrl}
        <a
          class="ml-auto inline-flex items-center rounded-md border border-line bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-fg hover:border-brand/60"
          href={widget.liveViewUrl}
          target="_blank"
          rel="noopener noreferrer"
          data-tool-widget="browser-run-live-view"
        >Open Live View</a>
      {/if}
    </div>
    {#if widget.title}<span>{widget.title}</span>{/if}
    {#if widget.url}<span>{widget.url}</span>{/if}
    {#if widget.text}<span>{widget.text}</span>{/if}
  </div>
  {#if widget.screenshotSrc}
    <img
      class="tool-call__inline-image"
      src={widget.screenshotSrc}
      alt="Browser Run captured view"
      loading="lazy"
      data-tool-widget="browser-run-screenshot"
    />
  {/if}
  {#if widget.replaySrc && !replayFailed}
    {#if replayLoaded}
      <iframe
        class="browser-replay-frame"
        src={widget.replaySrc}
        title="Browser Run replay"
        loading="lazy"
        referrerpolicy="no-referrer"
      ></iframe>
    {:else}
      <div class="mt-2 flex items-center gap-2 rounded-md border border-line bg-bg px-3 py-2 text-xs text-fg-mut" data-tool-widget="browser-run-replay-gate">
        <button
          type="button"
          class="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface-2 px-2.5 py-1 text-xs font-medium text-fg hover:border-brand/60"
          data-load-browser-replay
          onclick={() => (replayLoaded = true)}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>
          Load replay
        </button>
        <a
          class="ml-auto inline-flex min-h-6 items-center text-xs text-fg-mut hover:text-fg underline-offset-2 hover:underline"
          href={widget.replaySrc.replace(/\?embed=1$/, "")}
          target="_blank"
          rel="noopener"
        >Open in new tab</a>
      </div>
    {/if}
  {:else if widget.replaySrc && replayFailed}
    <span class="browser-replay-unavailable" data-tool-widget="browser-run-replay-unavailable">Replay unavailable — showing captured screenshot.</span>
  {/if}
{:else if widget.kind === "personal-app"}
  <div class="personal-app-card" data-tool-widget="personal-app" data-personal-app-slug={widget.slug}>
    <div class="personal-app-card__head">
      <div class="personal-app-card__meta">
        <strong class="personal-app-card__title">{widget.title}</strong>
        {#if widget.description}
          <span class="personal-app-card__desc">{widget.description}</span>
        {/if}
      </div>
      <div class="personal-app-card__actions">
        <button
          type="button"
          class="personal-app-card__btn"
          onclick={() => window.dispatchEvent(new Event("my-ax:artifacts-open"))}
        >Canvas</button>
        <a class="personal-app-card__btn personal-app-card__btn--primary" href={widget.pwaUrl} target="_blank" rel="noopener">Open PWA</a>
      </div>
    </div>
    <iframe
      class="personal-app-card__frame"
      src={widget.liveUrl}
      title={widget.title}
      loading="lazy"
      sandbox={LIVE_PAGE_SANDBOX}
      allowfullscreen
      referrerpolicy="no-referrer"
    ></iframe>
  </div>
{:else if widget.kind === "mission-card"}
  <div class="personal-app-card" data-tool-widget="mission-card" data-mission-id={widget.id}>
    <div class="personal-app-card__head">
      <div class="personal-app-card__meta">
        <strong class="personal-app-card__title">{widget.title}</strong>
        <span class="personal-app-card__desc">
          {widget.status} · {widget.ticksUsed}/{widget.maxTicks} ticks · ${(widget.spentUsd > 0 && widget.spentUsd < 0.01 ? widget.spentUsd.toFixed(4) : widget.spentUsd.toFixed(2))}/${widget.budgetUsd.toFixed(2)}{widget.goal ? ` · ${widget.goal}` : ""}
        </span>
      </div>
      <div class="personal-app-card__actions">
        <button
          type="button"
          class="personal-app-card__btn"
          onclick={() => window.dispatchEvent(new Event("my-ax:artifacts-open"))}
        >Canvas</button>
        <a class="personal-app-card__btn personal-app-card__btn--primary" href={widget.boardUrl} target="_blank" rel="noopener">Mission Control</a>
      </div>
    </div>
  </div>
{:else if widget.kind === "inline-raster-image"}
  {#if mediaError[widget.src]}
    <a class="tool-call__media-fallback" href={widget.src} target="_blank" rel="noreferrer" data-tool-widget="inline-raster-image-fallback">Image unavailable — open it directly</a>
  {:else}
    <figure class="tool-call__image-card">
      <img class="tool-call__inline-image" src={widget.src} alt={widget.alt} loading="lazy" data-tool-widget="inline-raster-image" onerror={() => (mediaError[widget.src] = true)} />
      {#if widget.caption}
        <figcaption class="tool-call__image-meta">
          <span>{widget.caption}</span>
          <a href={widget.src} download target="_blank" rel="noreferrer">Open</a>
        </figcaption>
      {/if}
    </figure>
  {/if}
{:else if widget.kind === "generated-images"}
  <div class="generated-images-grid" data-tool-widget="generated-images">
    {#each widget.images as item, idx (`${item.model}-${item.src ?? idx}`)}
      <figure class="generated-image-card">
        {#if item.src && !mediaError[item.src]}
          <img class="tool-call__inline-image" src={item.src} alt={item.alt} loading="lazy" onerror={() => { if (item.src) mediaError[item.src] = true; }} />
          <figcaption class="tool-call__image-meta">
            <span>{item.caption ?? item.model}</span>
            <a href={item.src} download target="_blank" rel="noreferrer">Open</a>
          </figcaption>
        {:else if item.src}
          <a class="tool-call__media-fallback" href={item.src} target="_blank" rel="noreferrer">{item.model} — open image</a>
        {:else}
          <div class="generated-image-error">
            <strong>{item.model}</strong>
            <span>{item.error ?? "Generation failed"}</span>
          </div>
        {/if}
      </figure>
    {/each}
  </div>
{:else if widget.kind === "inline-video"}
  {#if mediaError[widget.src]}
    <a class="tool-call__media-fallback" href={widget.src} target="_blank" rel="noreferrer" data-tool-widget="inline-video-fallback">Video couldn’t play here — open or download it</a>
  {:else}
    <figure class="tool-call__image-card">
      <video class="tool-call__inline-video" src={widget.src} controls preload="metadata" playsinline aria-label={widget.label} data-tool-widget="inline-video" onerror={() => (mediaError[widget.src] = true)}></video>
      {#if widget.title || widget.bytes}
        <figcaption class="tool-call__image-meta">
          <span>{widget.title ?? widget.label}{widget.bytes ? ` · ${(widget.bytes / (1024 * 1024)).toFixed(1)} MB` : ""}</span>
          <a href={widget.src} download target="_blank" rel="noreferrer">Open</a>
        </figcaption>
      {/if}
    </figure>
  {/if}
{:else if widget.kind === "reusable-tool-candidate"}
  <section
    class="tool-call__result reusable-tool-candidate"
    data-tool-widget="reusable-tool-candidate"
    data-fingerprint={widget.fingerprint}
  >
    <div class="reusable-tool-candidate__head">
      <strong>Reusable tool</strong>
      <span class="reusable-tool-candidate__name">{widget.proposedName}</span>
    </div>
    {#if widget.approvalMode === "auto"}
      <p class="reusable-tool-candidate__desc">Auto-enable is on. My AX will enable this tool when the response finishes; you can review, disable, or delete it in Reusable tools.</p>
    {:else}
      <p class="reusable-tool-candidate__desc">My AX thinks this code could be useful again. Enable it now, or review the source and permissions first.</p>
    {/if}
    {#if widget.proposedDescription}
      <p class="reusable-tool-candidate__muted">{widget.proposedDescription}</p>
    {/if}
    {#if widget.capabilities.length}
      <div class="reusable-tool-candidate__caps" aria-label="Inferred capabilities">
        {#each widget.capabilities as capability}
          <code>{capability}</code>
        {/each}
      </div>
    {:else}
      <p class="reusable-tool-candidate__muted">No host capabilities were used.</p>
    {/if}
    <details class="reusable-tool-candidate__review">
      <summary>Review source and result</summary>
      <div class="reusable-tool-candidate__source-label" aria-label="Source">{widget.source}</div>
      <pre>{widget.sourceCode}</pre>
      {#if widget.resultPreview}<pre>{widget.resultPreview}</pre>{/if}
    </details>
    <div class="reusable-tool-candidate__actions">
      {#if widget.approvalMode === "review"}
        <button
          type="button"
          class="reusable-tool-candidate__action inline-flex items-center justify-center rounded-lg bg-fg text-bg text-sm font-medium px-4 py-2.5 min-h-[44px] w-full sm:w-auto hover:opacity-88 focus:outline-none focus:ring-2 focus:ring-brand/60 disabled:opacity-50"
          aria-label={`Approve and enable reusable tool ${widget.proposedName}`}
          data-tool-widget-action="approve-reusable-tool"
          disabled={reusableToolAction === "approving" || reusableToolAction === "enabled"}
          onclick={() => approveReusableTool(widget.proposedName, widget.sourceCode)}
        >
          {reusableToolAction === "approving" ? "Enabling…" : reusableToolAction === "enabled" ? "Enabled" : "Approve & enable"}
        </button>
      {/if}
      <button
        type="button"
        class="reusable-tool-candidate__secondary inline-flex items-center justify-center rounded-lg border border-line bg-bg-alt text-fg text-sm font-medium px-4 py-2.5 min-h-[44px] w-full sm:w-auto hover:border-brand/60 focus:outline-none focus:ring-2 focus:ring-brand/60"
        aria-label={`Open reusable tool settings for ${widget.proposedName}`}
        data-tool-widget-action="review-reusable-tool"
        onclick={() => openReusableTools(widget.proposedName)}
      >
        Open Reusable tools
      </button>
    </div>
    {#if reusableToolMessage}
      <p class:reusable-tool-candidate__error={reusableToolAction === "error"} class="reusable-tool-candidate__status" role="status" aria-live="polite">{reusableToolMessage}</p>
    {/if}
  </section>
{:else}
  <pre class="tool-call__result" data-tool-widget="raw-text">{widget.text}</pre>
{/if}
