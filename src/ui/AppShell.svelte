<script lang="ts">
  // 1:1 port of src/views/AppShell.tsx + chat.js's header-controls block
  // and connection-pill block.

  import { onMount, tick } from "svelte";
  import { startTabLeader } from "./tab-leader.svelte";
  import { startKeyboardInset } from "./keyboard-inset.svelte";
  import { pushError, sessionState, setActiveSession } from "@my-ax/store";
  import Attention from "./Attention.svelte";
  import Alert from "./Alert.svelte";
  import Desk from "./Desk.svelte";
  import RunReceiptModal from "./RunReceiptModal.svelte";
  import NavIconButton from "./NavIconButton.svelte";
  import ActivitySignal from "./ActivitySignal.svelte";
  import AppPopOut from "./AppPopOut.svelte";
  import VoiceListen from "./VoiceListen.svelte";
  import NavSheet from "./NavSheet.svelte";
  import Miniplayer from "./Miniplayer.svelte";

  interface Props {
    identityEmail?: string | null;
  }
  const { identityEmail = null }: Props = $props();

  function openSessions() {
    window.dispatchEvent(new Event("my-ax:sessions-toggle"));
  }
  function openSettings() {
    window.dispatchEvent(new Event("my-ax:settings-toggle"));
  }
  let editingTitle = $state(false);
  let titleDraft = $state("");
  let titleInput = $state<HTMLInputElement | null>(null);
  async function beginRename() {
    if (!sessionState.id) return;
    titleDraft = sessionState.title;
    editingTitle = true;
    await tick();
    titleInput?.focus();
    titleInput?.select();
  }
  function cancelRename() { editingTitle = false; }
  async function saveRename() {
    const id = sessionState.id;
    const title = titleDraft.trim();
    if (!id || !title) return cancelRename();
    if (title === sessionState.title) return cancelRename();
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(id)}`, { method: "PATCH", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: title }) });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        pushError(body?.error?.message || `Couldn't rename conversation (HTTP ${response.status})`, { alreadyReported: true });
        return;
      }
      invalidateSessionsCache();
      if (sessionState.id === id) setActiveSession(id, title);
      window.dispatchEvent(new Event("my-ax:sessions-refresh"));
      editingTitle = false;
    } catch (err) {
      pushError(`Couldn't rename conversation: ${err instanceof Error ? err.message : String(err)}`, { alreadyReported: true });
    }
  }
  function renameKeydown(event: KeyboardEvent) {
    if (event.key === "Enter") { event.preventDefault(); void saveRename(); }
    else if (event.key === "Escape") { event.preventDefault(); cancelRename(); }
  }

  let hasAgentOverrides = $state(false);
  let artifactCount = $state(0);
  let artifactsOpen = $state(false);
  function openAgentSettings() {
    if (!sessionState.id) return;
    window.dispatchEvent(new CustomEvent("my-ax:agent-settings-open", { detail: { sessionId: sessionState.id, title: sessionState.title } }));
  }
  function toggleArtifacts() {
    window.dispatchEvent(new CustomEvent("my-ax:artifacts-toggle"));
  }
  function onArtifactsState(event: Event) {
    const detail = (event as CustomEvent<{ sessionId?: string | null; count?: number; open?: boolean }>).detail;
    if (detail?.sessionId !== undefined && detail.sessionId !== sessionState.id) return;
    if (typeof detail?.count === "number") artifactCount = detail.count;
    if (typeof detail?.open === "boolean") artifactsOpen = detail.open;
  }
  import { invalidateSessionsCache } from "./session-list-cache";
  function onOverrides(event: Event) {
    const detail = (event as CustomEvent<{ sessionId?: string | null; active?: boolean }>).detail;
    if (detail?.sessionId !== undefined && detail.sessionId !== sessionState.id) return;
    hasAgentOverrides = Boolean(detail?.active);
  }
  function onSaved(event: Event) {
    const detail = (event as CustomEvent<{ sessionId?: string; settings?: Record<string, unknown> }>).detail;
    if (detail?.sessionId && detail.sessionId !== sessionState.id) return;
    const settings = detail?.settings;
    hasAgentOverrides = Boolean(settings && Object.entries(settings).some(([key, value]) => (key === "context" ? Object.values((value as Record<string, unknown>) ?? {}).some((inner) => inner !== null) : value !== null && value !== false)));
  }

  let appBarHeight = $state(57);
  $effect(() => {
    document.documentElement.style.setProperty("--appbar-height", `${appBarHeight}px`);
  });

  onMount(() => {
    startKeyboardInset();
    startTabLeader();
    window.addEventListener("my-ax:agent-settings-overrides", onOverrides);
    window.addEventListener("my-ax:agent-settings-saved", onSaved);
    window.addEventListener("my-ax:artifacts-state", onArtifactsState);
    return () => {
      window.removeEventListener("my-ax:agent-settings-overrides", onOverrides);
      window.removeEventListener("my-ax:agent-settings-saved", onSaved);
      window.removeEventListener("my-ax:artifacts-state", onArtifactsState);
    };
  });
</script>

<header
  bind:offsetHeight={appBarHeight}
  class="safe-area-appbar relative z-30 flex-none flex items-center gap-2 sm:gap-3 px-3 sm:px-4 py-2 border-b border-line bg-bg text-fg min-h-[52px]"
  role="banner"
>
    <NavIconButton label="Toggle conversations sidebar" title="Conversations (⌘B)" onclick={openSessions} aria-controls="sessions-panel">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16" /></svg>
    </NavIconButton>

  {#if sessionState.id}<span class="appbar-signal"><ActivitySignal /></span>{/if}

  <div class="flex-1 min-w-0 overflow-hidden">
    {#if editingTitle}
      <input bind:this={titleInput} bind:value={titleDraft} onkeydown={renameKeydown} onblur={saveRename} maxlength={200} class="w-full min-w-0 rounded border border-brand/40 bg-bg px-2 py-1 text-sm text-fg outline-none" aria-label="Rename active conversation" />
    {:else}
      <button type="button" onclick={beginRename} disabled={!sessionState.id} data-active-session-id={sessionState.id ?? undefined} class="group flex min-h-6 w-full max-w-full min-w-0 items-center overflow-hidden rounded-md text-left focus-visible:outline-2 focus-visible:outline-brand/70 focus-visible:-outline-offset-2 disabled:cursor-default" aria-label={sessionState.id ? "Rename active conversation" : "New conversation"} title={sessionState.id ? "Rename active conversation" : "New conversation"}>
        <span class="flex items-center gap-1.5 min-w-0">{#if sessionState.id}<span class="block truncate text-sm font-semibold text-fg">{sessionState.title}</span>{/if}{#if sessionState.id}<span class="hidden sm:inline text-sm text-fg-mut opacity-0 group-hover:opacity-70">✎</span>{/if}</span>
      </button>
    {/if}
  </div>


  <span class="appbar-voice"><VoiceListen /></span>

  <span class="appbar-desk"><Desk /></span>

  <span class="appbar-pip"><AppPopOut /></span>

  <span class="appbar-bell"><Attention /></span>
  <Alert />

  <span class="appbar-tools">
    {#if sessionState.id}
      <NavIconButton label="Agent settings" title="Agent settings" data-agent-settings-trigger onclick={openAgentSettings} class="relative" aria-haspopup="dialog">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 21v-7"/><path d="M4 10V3"/><path d="M12 21v-9"/><path d="M12 8V3"/><path d="M20 21v-5"/><path d="M20 12V3"/><path d="M1 14h6"/><path d="M9 8h6"/><path d="M17 16h6"/></svg>
        {#if hasAgentOverrides}<span class="absolute top-2 right-2 w-1.5 h-1.5 rounded-full bg-brand" aria-hidden="true"></span>{/if}
      </NavIconButton>
    {/if}
    <NavIconButton id="settings-button" label="Settings" onclick={openSettings} aria-haspopup="dialog">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
      </svg>
    </NavIconButton>
  </span>

  <NavSheet hasSession={Boolean(sessionState.id)} {hasAgentOverrides} onAgentSettings={openAgentSettings} onSettings={openSettings} />

  <NavIconButton
    label="Toggle right drawer"
    title="Right drawer (⌘.)"
    data-artifacts-toggle
    aria-controls="artifacts-panel"
    aria-expanded={artifactsOpen}
    class="relative"
    onclick={toggleArtifacts}
  >
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M15 4v16" /></svg>
    {#if artifactCount > 0}
      <span class="absolute top-1.5 right-1.5 min-w-[14px] h-[14px] px-0.5 rounded-full bg-fg text-bg text-[9px] font-semibold leading-[14px] text-center" aria-hidden="true">{artifactCount}</span>
    {/if}
  </NavIconButton>
</header>

<RunReceiptModal />

{#if typeof localStorage !== "undefined" && localStorage.getItem("my-ax-miniplayer") === "1"}
  <Miniplayer />
{/if}

<style>
  .appbar-signal, .appbar-voice, .appbar-pip, .appbar-desk, .appbar-bell, .appbar-tools { display: contents; }
  @media (max-width: 559px) {
    .appbar-desk, .appbar-pip, .appbar-tools { display: none; }
    .safe-area-appbar { gap: 0; padding-inline: 4px; }
    .appbar-signal { display: inline-flex; margin-inline: 2px 8px; }
    .safe-area-appbar :global(.nav-icon-button),
    .safe-area-appbar :global([data-attention-button]),
    .safe-area-appbar :global(.appbar-bell > *) { width: 44px; height: 44px; display: inline-flex; align-items: center; justify-content: center; }
  }
  @media (max-width: 359px) {
    .safe-area-appbar { min-height: 44px; padding: 2px; }
    .safe-area-appbar :global(.nav-icon-button),
    .safe-area-appbar :global([data-attention-button]),
    .safe-area-appbar :global(.appbar-bell > *) { width: 40px; height: 40px; }
  }
  @media (max-width: 260px), (max-height: 260px) {
    .appbar-signal, .appbar-voice, .appbar-pip, .appbar-desk, .appbar-bell { display: none; }
    .safe-area-appbar { min-height: 34px; padding: 2px 4px; gap: 2px; }
    .safe-area-appbar :global(.nav-icon-button) { width: 26px; height: 26px; }
    .safe-area-appbar :global(.nav-icon-button svg) { width: 15px; height: 15px; }
  }
  :global(html[data-pip="1"]) .appbar-pip { display: contents !important; }
  @keyframes context-pulse { 50% { opacity: 0.25; } }
</style>
