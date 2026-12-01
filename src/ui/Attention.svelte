<script lang="ts">
  import { confirmDialog, promptDialog } from "./alert-store.svelte";
  import { portal } from "./portal";
  import { onMount } from "svelte";
  import NavIconButton from "./NavIconButton.svelte";
  import { parseMyAxDeepLink } from "./deep-links";
  import { attentionSourceLabel, isExternalSourceHref } from "../source-href";
  import { reconcileSeen } from "./attention-state";
  import { fetchJsonShared, invalidateSharedGet } from "./session-list-cache";
  import {
    buildNotificationStream,
    unreadCount,
    type AttentionItem,
    type FailedRun,
    type Notification,
  } from "./notification-stream";

  let open = $state(false);
  let unread = $state(0);
  let items = $state<AttentionItem[]>([]);
  let failedRuns = $state<FailedRun[]>([]);
  let dismissedRuns = $state<Set<string>>(new Set());
  let loading = $state(false);
  let clearing = $state(false);
  let error = $state<string | null>(null);
  let selectedId = $state<string | null>(null);

  // The single unified, reverse-chronological stream (attention pings + failed
  // runs), with owner-dismissed runs filtered out. See notification-stream.ts.
  const stream = $derived(buildNotificationStream(items, failedRuns, dismissedRuns));
  const selected = $derived(stream.find((note) => note.id === selectedId) ?? null);

  function updateBadge() {
    if (unread > 0) void (navigator as any).setAppBadge?.(unread).catch?.(() => {});
    else void (navigator as any).clearAppBadge?.().catch?.(() => {});
  }
  async function refresh(force = false) {
    try {
      const body = await fetchJsonShared("/api/attention", { ttlMs: 3000, force });
      if (!body) throw new Error("Notifications unavailable");
      unread = Number(body?.result?.unread ?? 0);
      items = body?.result?.items ?? [];
      error = null;
      updateBadge();
    } catch (err: any) {
      error = err?.message || "Notifications unavailable";
    }
  }
  async function refreshFailedRuns() {
    try {
      const r = await fetch("/api/runs?status=failed&limit=8", { credentials: "include" });
      if (!r.ok) throw new Error("Failed runs unavailable");
      const body = await r.json();
      failedRuns = Array.isArray(body?.result?.runs) ? body.result.runs : [];
    } catch {
      // A failed-runs fetch error is non-fatal for the stream; pings still show.
    }
  }
  async function markSeen() {
    const ids = items.filter((item) => !item.seen_at).map((item) => item.id);
    if (!ids.length) return;
    try {
      const response = await fetch("/api/attention/seen", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      if (!response.ok) throw new Error("Could not mark notifications as seen");
      invalidateSharedGet("/api/attention");
      const body = await response.json();
      const serverUnread = Number(body?.result?.unread);
      if (!Number.isFinite(serverUnread)) throw new Error("Could not reconcile notification state");
      const reconciled = reconcileSeen(items as any, serverUnread, ids, new Date().toISOString());
      unread = reconciled.unread;
      items = reconciled.items as any;
      error = null;
      updateBadge();
    } catch (err: any) {
      error = err?.message || "Could not mark notifications as seen";
    }
  }
  async function clearAll() {
    if (!stream.length || clearing) return;
    if (!(await confirmDialog({ title: "Clear all?", body: "Chats and runs stay.", confirmLabel: "Clear", tone: "danger" }))) return;
    clearing = true;
    try {
      // Clear attention pings and dismiss listed failed runs together.
      const hasRuns = failedRuns.some((run) => !dismissedRuns.has(`run:${run.id}`));
      const requests: Promise<Response>[] = [fetch("/api/attention", { method: "DELETE", credentials: "include" })];
      if (hasRuns) requests.push(fetch("/api/runs/dismiss-all", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "failed" }) }));
      const [attnRes] = await Promise.all(requests);
      if (!attnRes.ok) throw new Error("Could not clear notifications");
      invalidateSharedGet("/api/attention");
      const body = await attnRes.json();
      const serverItems = body?.result?.items;
      const serverUnread = Number(body?.result?.unread);
      if (!Array.isArray(serverItems) || !Number.isFinite(serverUnread)) throw new Error("Could not reconcile notification state");
      items = serverItems;
      unread = serverUnread;
      failedRuns = [];
      dismissedRuns = new Set();
      error = null;
      updateBadge();
    } catch (err: any) {
      error = err?.message || "Could not clear notifications";
    } finally {
      clearing = false;
    }
  }
  async function dismiss(event: MouseEvent, note: Notification) {
    event.preventDefault();
    event.stopPropagation();
    if (note.source === "run") {
      const runId = note.id.slice("run:".length);
      // Optimistic removal, then persist.
      dismissedRuns = new Set([...dismissedRuns, note.id]);
      try {
        const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/dismiss`, { method: "POST", credentials: "include" });
        if (!res.ok) throw new Error("dismiss failed");
      } catch {
        // Roll back on failure so the item reappears rather than silently vanish.
        const next = new Set(dismissedRuns);
        next.delete(note.id);
        dismissedRuns = next;
        error = "Could not dismiss that failed run.";
      }
    } else {
      // Attention pings clear as a group today (no per-item DELETE endpoint);
      // dismissing one marks it seen so it stops counting toward unread.
      items = items.map((item) => (item.id === note.id ? { ...item, seen_at: item.seen_at ?? new Date().toISOString() } : item));
      const target = items.find((item) => item.id === note.id);
      if (target) void markSeenOne(note.id);
    }
  }
  async function markSeenOne(id: string) {
    try {
      const response = await fetch("/api/attention/seen", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: [id] }) });
      if (response.ok) {
        const body = await response.json();
        const serverUnread = Number(body?.result?.unread);
        if (Number.isFinite(serverUnread)) { unread = serverUnread; updateBadge(); }
      }
    } catch {}
  }
  function replaceAttentionUrl(attentionId: string | null, keepPanel: boolean) {
    const url = new URL(location.href);
    if (keepPanel) url.searchParams.set("action", "attention");
    else if (url.searchParams.get("action") === "attention") url.searchParams.delete("action");
    if (attentionId) url.searchParams.set("attentionId", attentionId);
    else url.searchParams.delete("attentionId");
    history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }
  async function ensureItem(id: string) {
    if (stream.some((note) => note.id === id) || id.startsWith("run:")) return;
    const response = await fetch(`/api/attention/${encodeURIComponent(id)}`, { credentials: "include" });
    if (!response.ok) throw new Error("That notification is no longer available");
    const body = await response.json();
    const item = body?.result?.item;
    if (!item?.id) throw new Error("That notification is no longer available");
    items = [item, ...items.filter((candidate) => candidate.id !== item.id)];
  }
  $effect(() => {
    document.documentElement.style.setProperty("--attention-dock-width", "0px");
  });
  let lastActiveElement: HTMLElement | null = null;
  function closePanel(restoreFocus = true) {
    if (!open) return;
    open = false;
    selectedId = null;
    replaceAttentionUrl(null, false);
    if (restoreFocus) lastActiveElement?.focus?.();
    lastActiveElement = null;
  }
  async function openPanel(attentionId: string | null = null) {
    lastActiveElement = document.activeElement as HTMLElement | null;
    window.dispatchEvent(new CustomEvent("my-ax:overlays-close", { detail: { except: "attention" } }));
    window.dispatchEvent(new Event("my-ax:agent-settings-close"));
    selectedId = attentionId;
    if (attentionId) replaceAttentionUrl(attentionId, true);
    open = true;
    loading = true;
    await Promise.all([refresh(), refreshFailedRuns()]);
    if (attentionId) {
      try {
        await ensureItem(attentionId);
        await markSeenOne(attentionId);
      } catch (err: any) {
        error = err?.message || "That notification is no longer available";
      }
    }
    loading = false;
    if (!attentionId) await markSeen();
  }
  async function toggle() {
    if (open) closePanel();
    else await openPanel();
  }
  function showDetail(event: MouseEvent, note: Notification) {
    event.preventDefault();
    selectedId = note.id;
    replaceAttentionUrl(note.source === "attention" ? note.id : null, true);
    if (note.source === "attention") void markSeenOne(note.id);
  }
  function showList() {
    selectedId = null;
    replaceAttentionUrl(null, true);
  }
  function sourceLabel(href: string | null) {
    return attentionSourceLabel(href, location.href);
  }
  function runReceiptId(href: string): string | null {
    try {
      const url = new URL(href, location.origin);
      if (url.origin !== location.origin) return null;
      const match = /^\/runs\/([^/?#]+)$/.exec(url.pathname);
      return match ? decodeURIComponent(match[1]) : null;
    } catch {
      return null;
    }
  }
  // Secondary action: open the run receipt / artifact as a nested modal.
  function openWidget(event: MouseEvent, href: string) {
    event.preventDefault();
    event.stopPropagation();
    const receipt = runReceiptId(href);
    if (receipt) {
      window.dispatchEvent(new CustomEvent("my-ax:run-receipt-open", { detail: { runId: receipt } }));
      return;
    }
    follow(event, href);
  }
  // Primary action: go to the conversation (or the deep-link target).
  function follow(event: MouseEvent, href: string | null) {
    if (!href) return;
    event.preventDefault();
    if (isExternalSourceHref(href, location.href)) {
      window.open(href, "_blank", "noopener,noreferrer");
      return;
    }
    const receipt = runReceiptId(href);
    if (receipt) {
      window.dispatchEvent(new CustomEvent("my-ax:run-receipt-open", { detail: { runId: receipt } }));
      return;
    }
    const target = parseMyAxDeepLink(href, location.href);
    if (!target) return;
    closePanel();
    window.dispatchEvent(new CustomEvent("my-ax:navigate", { detail: target }));
  }
  function age(ts: number) {
    const ms = Date.now() - ts;
    if (!Number.isFinite(ms) || ms < 60_000) return "now";
    if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m`;
    if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)}h`;
    return `${Math.floor(ms / 86_400_000)}d`;
  }
  onMount(() => {
    void refresh();
    const refreshVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    const refreshMessage = (event: MessageEvent) => { if (event.data?.type === "my-ax:attention") void refresh(); };
    document.addEventListener("visibilitychange", refreshVisible);
    const openFromLaunch = (event: Event) => {
      const attentionId = (event as CustomEvent<{ attentionId?: string | null }>).detail?.attentionId ?? null;
      void openPanel(attentionId);
    };
    const closeFromOther = () => { if (open) closePanel(false); };
    const onOverlaysClose = (event: Event) => {
      const except = (event as CustomEvent<{ except?: string }>).detail?.except;
      if (except !== "attention" && open) closePanel(false);
    };
    navigator.serviceWorker?.addEventListener("message", refreshMessage);
    window.addEventListener("my-ax:attention-open", openFromLaunch);
    window.addEventListener("my-ax:attention-close", closeFromOther);
    window.addEventListener("my-ax:overlays-close", onOverlaysClose);
    return () => {
      document.removeEventListener("visibilitychange", refreshVisible);
      navigator.serviceWorker?.removeEventListener("message", refreshMessage);
      window.removeEventListener("my-ax:attention-open", openFromLaunch);
      window.removeEventListener("my-ax:attention-close", closeFromOther);
      window.removeEventListener("my-ax:overlays-close", onOverlaysClose);
    };
  });
</script>

<svelte:window onkeydown={(event) => { if (open && event.key === "Escape") closePanel(); }} />

<div class="relative h-10 w-10 flex-shrink-0" data-attention-root>
  <NavIconButton label={unread ? `${unread} unread notifications` : "Notifications"} title="Notifications" class="relative" onclick={toggle} aria-haspopup="dialog" aria-expanded={open}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
    {#if unread > 0}<span class="absolute top-0.5 right-0.5 min-w-3 h-3 px-0.5 rounded-full bg-brand text-white text-[8px] leading-3 text-center">{unread > 9 ? "9+" : unread}</span>{/if}
  </NavIconButton>
  <button use:portal type="button" class="notif-scrim" data-open={open ? "1" : "0"} tabindex="-1" aria-label="Close notifications" aria-hidden={!open} onclick={closePanel}></button>
  <aside use:portal class="notif-rail" role="dialog" aria-modal="true" data-attention-owner-panel="" data-open={open ? "1" : "0"} aria-label="Notifications" aria-hidden={!open} inert={!open}>
    <header class="notif-rail__bar">
      {#if selectedId}
        <button type="button" onclick={showList} class="ax-icon-btn" aria-label="Back to notifications">←</button>
      {/if}
      <h2 class="flex-1 truncate text-sm font-semibold text-fg">{selectedId ? "Notification" : "Notifications"}</h2>
      {#if !selectedId && stream.length > 0}
        <button type="button" onclick={clearAll} disabled={clearing} class="notif-clear-all">{clearing ? "Clearing…" : "Clear all"}</button>
      {/if}
      <button type="button" class="ax-icon-btn" onclick={closePanel} aria-label="Close notifications" title="Close (Esc)">×</button>
    </header>
    <div class="notif-rail__body" data-attention-owner-content>
        {#if selected}
          <article class="notif-detail" data-notification-detail={selected.id}>
            <div class="flex items-center gap-2">
              <span class="notif-pill" data-tone={selected.tone}>{selected.label}</span>
              <time class="notif-detail-time">{new Date(selected.ts).toLocaleString()}</time>
            </div>
            <h3 class="notif-detail-title">{selected.title}</h3>
            {#if selected.body}<p class="notif-detail-body">{selected.body}</p>{/if}
            {#if selected.decisionHref}
              <a class="notif-detail-source" href={selected.decisionHref} onclick={(event) => follow(event, selected.decisionHref)}>Decide</a>
            {:else if sourceLabel(selected.href)}
              <button type="button" class="notif-detail-source" onclick={(event) => follow(event, selected.href)}>{sourceLabel(selected.href)}</button>
            {/if}
          </article>
        {:else if selectedId && loading}
          <p class="notif-empty">Loading notification…</p>
        {:else if selectedId}
          <p class="notif-empty text-bad">{error ?? "That notification is no longer available"}</p>
        {:else if loading && stream.length === 0}
          <p class="notif-empty">Loading…</p>
        {:else if error && stream.length === 0}
          <p class="notif-empty text-bad">{error}</p>
        {:else if stream.length === 0}
          <p class="notif-empty">You're all caught up.</p>
        {:else}
          <ul class="notif-list">
            {#each stream as note (note.id)}
              <li class="notif-item" data-tone={note.tone} data-unread={note.unread ? "1" : undefined}>
                <a class="notif-item-main" href={note.source === "attention" ? `/?action=attention&attentionId=${encodeURIComponent(note.id)}` : "#"} onclick={(event) => showDetail(event, note)}>
                  <span class="notif-row">
                    <span class="notif-pill" data-tone={note.tone}>{note.label}</span>
                    <strong class="notif-title">{note.title}</strong>
                    <time class="notif-time">{age(note.ts)}</time>
                  </span>
                  {#if note.body}<span class="notif-body-text">{note.body}</span>{/if}
                </a>
                <div class="notif-actions">
                  {#if note.widgetHref}
                    <button type="button" class="notif-action" onclick={(event) => openWidget(event, note.widgetHref!)}>View</button>
                  {/if}
                  <button type="button" class="notif-dismiss" aria-label="Dismiss notification" title="Dismiss" onclick={(event) => dismiss(event, note)}>×</button>
                </div>
              </li>
            {/each}
          </ul>
        {/if}
      </div>
  </aside>
</div>

<style>
  .notif-rail { position: fixed; z-index: 50; top: 0; padding-top: env(safe-area-inset-top, 0px); right: 0; bottom: 0; width: min(360px, 100vw); display: flex; flex-direction: column; background: var(--bg-alt); border-left: 1px solid var(--line); transform: translateX(100%); transition: transform 300ms cubic-bezier(0.32, 0.72, 0, 1); }
  .notif-rail[data-open="1"] { transform: translateX(0); }
  .notif-scrim { position: fixed; inset: 0; z-index: 49; border: 0; padding: 0; background: rgb(0 0 0 / 0.32); backdrop-filter: blur(2px); -webkit-backdrop-filter: blur(2px); opacity: 0; pointer-events: none; transition: opacity 220ms ease; }
  .notif-scrim[data-open="1"] { opacity: 1; pointer-events: auto; }
  .notif-rail__bar { flex: none; display: flex; align-items: center; gap: 6px; height: 48px; padding: 0 10px 0 14px; border-bottom: 1px solid var(--line); }
  .notif-rail__body { flex: 1; min-height: 0; min-width: 0; overflow-y: auto; overflow-x: hidden; padding: 8px; }
  @media (prefers-reduced-motion: reduce) { .notif-rail, .notif-scrim { transition: none; } }
  .notif-clear-all {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 32px;
    border: 1px solid var(--line);
    border-radius: 7px;
    background: var(--bg);
    color: var(--fg-mut);
    padding: 0 10px;
    font-size: 12px;
    font-weight: 500;
    transition: color 120ms, border-color 120ms, background 120ms;
  }
  .notif-clear-all:hover { color: var(--fg); border-color: color-mix(in srgb, var(--fg-mut) 45%, var(--line)); background: var(--surface-2); }
  .notif-empty {
    padding: 2.5rem 1.25rem;
    text-align: center;
    color: var(--fg-mut);
    font-size: 0.875rem;
  }
  .notif-list { display: flex; flex-direction: column; }
  .notif-item {
    display: flex;
    align-items: stretch;
    gap: 6px;
    padding: 10px 10px 10px 12px;
    border-bottom: 1px solid color-mix(in srgb, var(--line) 60%, transparent);
    position: relative;
  }
  .notif-item[data-unread="1"]::before {
    content: "";
    position: absolute;
    left: 4px;
    top: 16px;
    width: 5px;
    height: 5px;
    border-radius: 999px;
    background: var(--brand);
  }
  .notif-item-main { display: block; min-width: 0; flex: 1; }
  .notif-row { display: flex; align-items: center; gap: 7px; }
  .notif-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.85rem; font-weight: 600; color: var(--fg); }
  .notif-time { flex: none; margin-left: auto; font-size: 10px; color: var(--fg-mut); }
  .notif-body-text {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    margin-top: 2px;
    font-size: 0.78rem;
    line-height: 1.45;
    color: var(--fg-mut);
  }
  .notif-detail {
    display: flex;
    min-height: 280px;
    flex-direction: column;
    align-items: flex-start;
    min-width: 0;
    max-width: 100%;
    padding: 22px;
    overflow-wrap: anywhere;
  }
  .notif-detail-title, .notif-detail-body { max-width: 100%; }
  .notif-detail-time { font-size: 11px; color: var(--fg-mut); }
  .notif-detail-title {
    margin-top: 18px;
    font-size: 1.15rem;
    font-weight: 700;
    line-height: 1.35;
    color: var(--fg);
  }
  .notif-detail-body {
    margin-top: 12px;
    white-space: pre-wrap;
    font-size: 0.95rem;
    line-height: 1.65;
    color: var(--fg);
  }
  .notif-detail-source {
    margin-top: 24px;
    border-radius: 0.5rem;
    background: var(--brand);
    padding: 0.6rem 0.85rem;
    font-size: 0.8rem;
    font-weight: 700;
    color: white;
  }
  .notif-detail-source:hover { opacity: 0.9; }
  .notif-actions { display: flex; flex: none; align-items: center; gap: 4px; }
  .notif-action {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 28px;
    border: 1px solid var(--line);
    border-radius: 7px;
    background: var(--bg);
    color: var(--fg-mut);
    padding: 0 9px;
    font-size: 12px;
    font-weight: 500;
  }
  .notif-action:hover { color: var(--fg); border-color: color-mix(in srgb, var(--fg-mut) 45%, var(--line)); background: var(--surface-2); }
  .notif-dismiss {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border: 1px solid transparent;
    color: var(--fg-mut);
    border-radius: 7px;
    font-size: 14px;
    line-height: 1;
  }
  .notif-dismiss:hover { color: var(--fg); border-color: var(--line); background: var(--bg); }

  /* Type pill — colour by tone. */
  .notif-pill {
    flex: none;
    display: inline-flex;
    align-items: center;
    padding: 1px 7px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 500;
    border: 1px solid var(--line);
    color: var(--fg-mut);
  }
  .notif-pill[data-tone="bad"] { border-color: color-mix(in srgb, var(--bad) 45%, var(--line)); color: var(--bad); background: color-mix(in srgb, var(--bad) 10%, transparent); }
  .notif-pill[data-tone="attention"] { border-color: color-mix(in srgb, var(--brand) 50%, var(--line)); color: var(--brand); background: color-mix(in srgb, var(--brand) 10%, transparent); }
  .notif-pill[data-tone="retrying"] { border-color: color-mix(in srgb, #f59e0b 45%, var(--line)); color: #f59e0b; background: color-mix(in srgb, #f59e0b 10%, transparent); }
  .notif-pill[data-tone="ok"] { border-color: color-mix(in srgb, #16a34a 45%, var(--line)); color: #16a34a; background: color-mix(in srgb, #16a34a 10%, transparent); }

</style>
