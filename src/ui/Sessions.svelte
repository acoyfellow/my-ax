<script lang="ts">

  import { confirmDialog, promptDialog } from "./alert-store.svelte";
  import { activeAppDocument, activeAppWindow, PIP_HOST_CHANGE_EVENT } from "./portal";
  import SessionSignalDot from "./SessionSignal.svelte";
  import { isSessionUnread, resolveRowSignal, runningAncestors, sessionSignalOf, type SessionSignal } from "./session-signal";
  import { recurringJobCount, recurringJobText } from "./session-job-indicator";
  import { emptyListView } from "./session-list-empty";
  import { createPollGate, fetchSessionsShared, invalidateSessionsCache } from "./session-list-cache";
  import { shouldIgnoreRowSwitchTarget } from "./session-row-hit";
  // 1:1 port of src/views/SessionsSidebar.tsx + the conversations-sidebar
  // block of chat.js (~250 lines: refreshSessions, loadMoreSessions,
  // buildSessionRow, renameSession, deleteSession, switchToSession,
  // scrollActiveRowIntoView, open/close, "+ New conversation").
  //
  // The component owns the entire <aside> drawer, including its open
  // state. Chat.js triggers open/close via DOM events:
  //
  //   window.dispatchEvent(new Event("my-ax:sessions-open"))
  //   window.dispatchEvent(new Event("my-ax:sessions-close"))
  //   window.dispatchEvent(new Event("my-ax:sessions-toggle"))
  //
  // Switching to a different session still uses location.reload() — the
  // WebSocket reconnect dance with the new session id is cheaper to
  // bootstrap than a stateful in-page swap.

  import { onMount } from "svelte";
  import { captureTitleEpoch, pushError, readTabSession, writeTabSession, FIRST_SEND_SESSION_ONCE_KEY, isTitleEpochCurrent, RESUME_SESSION_ONCE_KEY, SESSION_KEY, sessionState, setActiveSession, setActiveSessionParent, wsState, rememberSessionEngine } from "@my-ax/store";
  import { planKeyboardStep, planReorder, reorderAnnouncement, splitPinned } from "./pinned-reorder";
  import { matchesTitle, runStateOf } from "./session-groups";
  import { nextSessionSortMode, readSessionSortMode, sortSessionsByLatest, writeSessionSortMode, type SessionSortMode } from "./session-sort";
  import { ancestorIdsOf, buildSessionTree, countDescendants, effectiveUpdatedDateOf, groupTreeLevel, treeGroupKey, wouldCreateReparentCycle } from "./session-tree";
  import { pinSizeOf } from "../session-pin-size";
  import {
    BENTO_GAP_PX,
    BENTO_ROW_PX,
    bentoGridColumnsForWidth,
    bentoSizeOf,
    clampBentoSize,
    formatBentoLabel,
    formatBentoSpec,
    legacyPinSizeForBento,
    resolvedBentoCols,
    type BentoResizeAxis,
    type BentoSize,
  } from "../bento-tile-size";
  import {
    INITIAL_BENTO_RESIZE_STATE,
    stepBentoResize,
    type BentoResizeEvent,
    type BentoResizeState,
  } from "../fsm/bento-resize";
  import type { SeismoPulse } from "../seismograph";
  import Seismograph from "./Seismograph.svelte";
  import ContextMenu from "./ContextMenu.svelte";
  import type { ContextMenuItem } from "./context-menu";
  import TilePanelFrame from "./TilePanelFrame.svelte";
  import { onOwnerEvent, SESSION_TILE_CHANGED } from "./owner-live";
  import { extractTileColors, sanitizeTileColor, type TileStateObject } from "../tile-panel";
  import { COMMAND_EVENT, type CommandEventDetail } from "./command-runner";
  import { DEFAULT_LAYOUT, LAYOUT_STORAGE_KEY, PANEL_DEFAULT_WIDTH, canDock, clampPanelWidth, parseLayout } from "./side-panel-layout";

  type SessionRow = {
    id: string;
    name?: string | null;
    updated_at: string;
    last_read_at?: string | null;
    last_unread_at?: string | null;
    status?: string | null;
    pinned?: number | null;
    pin_rank?: string | null;
    pin_size?: string | null;
    engine?: string | null;
    active_jobs?: number | null;
    mission_running?: boolean;
    amber?: number | null;
    parent_session_id?: string | null;
    pulse?: SeismoPulse | null;
    tile_artifact_id?: string | null;
    tile_artifact_hash?: string | null;
    tile_state?: TileStateObject | null;
  };

  let contextMenu = $state<{ open: boolean; x: number; y: number; row: SessionRow | null }>({ open: false, x: 0, y: 0, row: null });

  function closeContextMenu() {
    contextMenu = { open: false, x: 0, y: 0, row: null };
  }

  function openRowContextMenu(event: MouseEvent, row: SessionRow) {
    event.preventDefault();
    event.stopPropagation();
    closeMenu();
    contextMenu = { open: true, x: event.clientX, y: event.clientY, row };
  }

  async function sendToSession(sessionId: string, content: string) {
    await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/inject`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    }).catch(() => undefined);
  }

  async function editTileSource(row: SessionRow) {
    const title = row.name || "Untitled";
    const res = await fetch(`/api/sessions/${encodeURIComponent(row.id)}/tile`, { credentials: "include" }).catch(() => null);
    const body = res?.ok ? await res.json().catch(() => null) : null;
    const starter = `<script>\n  let state = $state(window.myAxTile?.state ?? {});\n  $effect(() => window.myAxTile?.onUpdate((s) => { state = s; }));\n<` + `/script>\n<div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;color:var(--fg-mut)">\n  <span>{state.label ?? "Live panel"}</span>\n  <strong style="color:var(--brand)">{state.value ?? "ready"}</strong>\n</div>`;
    const current = typeof body?.result?.source === "string" && body.result.source ? body.result.source : starter;
    const next = await promptDialog({ title: `Tile panel for “${title}”`, value: current, multiline: true, confirmLabel: "Save panel" });
    if (!next || !next.trim()) return;
    await fetch(`/api/sessions/${encodeURIComponent(row.id)}/tile`, {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: next, pin: true }),
    });
    void refreshQuietly();
  }

  async function askAgentToDesignTile(row: SessionRow) {
    const idea = await promptDialog({ title: `Design panel for “${row.name || "Untitled"}”`, placeholder: "e.g. live loss curve + GPU temp, or PR diff + check status", confirmLabel: "Send to agent" });
    if (!idea || !idea.trim()) return;
    await sendToSession(row.id, `Use set_tile_panel (with pin: true) to build a compact live Svelte 5 sidebar panel for this conversation that shows: ${idea.trim()}. Update its state with update_tile_state whenever progress changes.`);
  }

  async function resetTilePanel(row: SessionRow) {
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(row.id)}/tile`, { method: "DELETE", credentials: "include" });
      if (!response.ok) {
        pushError(`Couldn't reset tile (HTTP ${response.status})`, { alreadyReported: true });
        return;
      }
      sessions = sessions.map((item) => item.id === row.id ? { ...item, tile_artifact_id: null, tile_state: {} } : item);
    } catch (err: any) {
      pushError("Couldn't reset tile: " + (err?.message || err), { alreadyReported: true });
    }
  }

  let colorDialog = $state<{ open: boolean; row: SessionRow | null; bg: string; fg: string; saving: boolean }>({
    open: false,
    row: null,
    bg: "",
    fg: "",
    saving: false,
  });

  const TILE_COLOR_PRESETS: Array<{ label: string; bg: string; fg: string }> = [
    { label: "Obsidian", bg: "#151413", fg: "#f7f5f2" },
    { label: "Slate", bg: "#1e293b", fg: "#f8fafc" },
    { label: "Paper", bg: "#ffffff", fg: "#1f1a17" },
    { label: "Linen", bg: "#f3f1ed", fg: "#1f1a17" },
    { label: "Ember", bg: "#f6821f", fg: "#1f1a17" },
    { label: "Forest", bg: "#064e3b", fg: "#ecfdf5" },
    { label: "Cobalt", bg: "#1d4ed8", fg: "#eff6ff" },
    { label: "Crimson", bg: "#991b1b", fg: "#fef2f2" },
  ];

  function hexForColorInput(raw: string, fallback: string): string {
    const trimmed = raw.trim();
    if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed;
    if (/^#[0-9a-f]{3}$/i.test(trimmed)) {
      return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`;
    }
    return fallback;
  }

  function openTileColorDialog(row: SessionRow) {
    const current = extractTileColors(row.tile_state);
    colorDialog = {
      open: true,
      row,
      bg: current.bg ?? "",
      fg: current.fg ?? "",
      saving: false,
    };
  }

  function closeTileColorDialog() {
    colorDialog = { open: false, row: null, bg: "", fg: "", saving: false };
  }

  async function saveTileColors(bgRaw: string, fgRaw: string) {
    const row = colorDialog.row;
    if (!row) return;
    const bgClean = bgRaw.trim() ? sanitizeTileColor(bgRaw) : null;
    const fgClean = fgRaw.trim() ? sanitizeTileColor(fgRaw) : null;
    if (bgRaw.trim() && !bgClean) {
      pushError("Invalid background color value", { alreadyReported: true });
      return;
    }
    if (fgRaw.trim() && !fgClean) {
      pushError("Invalid font color value", { alreadyReported: true });
      return;
    }
    colorDialog = { ...colorDialog, saving: true };
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(row.id)}/tile/state`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ patch: { bg: bgClean, fg: fgClean } }),
      });
      if (!response.ok) {
        pushError(`Couldn't save panel colors (HTTP ${response.status})`, { alreadyReported: true });
        colorDialog = { ...colorDialog, saving: false };
        return;
      }
      const nextState: TileStateObject = { ...(row.tile_state ?? {}) };
      delete nextState.background;
      delete nextState.backgroundColor;
      delete nextState.color;
      delete nextState.fontColor;
      if (bgClean) nextState.bg = bgClean;
      else delete nextState.bg;
      if (fgClean) nextState.fg = fgClean;
      else delete nextState.fg;
      sessions = sessions.map((item) => item.id === row.id ? { ...item, tile_state: nextState } : item);
      closeTileColorDialog();
    } catch (err: any) {
      pushError("Couldn't save panel colors: " + (err?.message || err), { alreadyReported: true });
      colorDialog = { ...colorDialog, saving: false };
    }
  }

  function tileInlineStyle(
    bento: ReturnType<typeof effectiveBentoSize> | null,
    clampedCols: number,
    colors: { bg: string | null; fg: string | null },
  ): string | undefined {
    const parts: string[] = [];
    if (bento) {
      parts.push(`grid-column: ${bento.full ? "1 / -1" : `span ${clampedCols}`}`);
      parts.push(`grid-row: span ${bento.rows}`);
    }
    if (colors.bg) parts.push(`--tile-bg: ${colors.bg}`);
    if (colors.fg) parts.push(`--tile-fg: ${colors.fg}`);
    return parts.length > 0 ? parts.join("; ") + ";" : undefined;
  }

  function openAgentSettings(row: SessionRow) {
    window.dispatchEvent(new CustomEvent("my-ax:agent-settings-open", { detail: { sessionId: row.id, title: row.name || "Untitled" } }));
  }

  function menuItemsForRow(row: SessionRow): ContextMenuItem[] {
    const title = row.name || "Untitled";
    const items: ContextMenuItem[] = [
      { kind: "header", label: title },
      {
        kind: "action",
        id: "pin",
        icon: row.pinned === 1 ? "unpin" : "pin",
        label: row.pinned === 1 ? "Unpin" : "Pin to top",
        onSelect: () => { void togglePin(row); },
      },
    ];
    if (row.pinned === 1) {
      const bento = bentoSizeOf(row.pin_size);
      items.push({
        kind: "action",
        id: "tile-reset-size",
        icon: "size",
        label: bento.cols === 1 && bento.rows === 1 ? "Bento size (drag corner)" : "Reset tile size (1 × 1)",
        hint: formatBentoLabel(bento),
        onSelect: () => { void setBentoSize(row, { cols: 1, rows: 1 }); },
      });
    }
    items.push({ kind: "action", id: "agent-settings", icon: "sliders", label: "Agent settings…", onSelect: () => openAgentSettings(row) });
    const rowTileColors = extractTileColors(row.tile_state);
    items.push({
      kind: "submenu",
      id: "tile-panel",
      icon: "sparkles",
      label: "Tile panel",
      hint: row.tile_artifact_id ? "Custom" : rowTileColors.bg || rowTileColors.fg ? "Styled" : "Bars",
      items: [
        { kind: "action", id: "tile-colors", icon: "sliders", label: "Panel colors…", onSelect: () => { openTileColorDialog(row); } },
        { kind: "action", id: "tile-ask", icon: "sparkles", label: "Ask agent to design…", onSelect: () => { void askAgentToDesignTile(row); } },
        { kind: "action", id: "tile-edit", icon: "rename", label: "Edit Svelte source…", onSelect: () => { void editTileSource(row); } },
        ...(row.tile_artifact_id || rowTileColors.bg || rowTileColors.fg ? [{ kind: "action" as const, id: "tile-reset", icon: "sliders" as const, label: "Reset to default bars", onSelect: () => { void resetTilePanel(row); } }] : []),
      ],
    });
    const rowParentId = row.parent_session_id?.trim() || null;
    const activeRow = currentId ? sessions.find((s) => s.id === currentId) : undefined;
    const activeParentId = activeRow?.parent_session_id?.trim() || null;
    const moveTargets = sessions
      .filter((s) => s.id !== row.id && s.id !== rowParentId && !wouldCreateReparentCycle(fullSessionTree.parentById, row.id, s.id))
      .slice(0, 15);
    const moveItems: ContextMenuItem[] = [];
    if (rowParentId) {
      moveItems.push({
        kind: "action",
        id: "move-root",
        icon: "size",
        label: "Top level (no parent)",
        onSelect: () => { void moveConversation(row, null); },
      });
    }
    if (activeRow && activeRow.id !== row.id && activeParentId !== rowParentId && !wouldCreateReparentCycle(fullSessionTree.parentById, row.id, activeParentId)) {
      moveItems.push({
        kind: "action",
        id: "move-sibling-active",
        icon: "size",
        label: "Make sibling of active chat",
        hint: activeParentId ? (sessions.find((s) => s.id === activeParentId)?.name || activeParentId.slice(0, 8)) : "Top level",
        onSelect: () => { void moveConversation(row, activeParentId); },
      });
    }
    if (moveTargets.length > 0 && moveItems.length > 0) {
      moveItems.push({ kind: "separator" });
    }
    for (const target of moveTargets) {
      moveItems.push({
        kind: "action",
        id: `move-${target.id}`,
        icon: "size",
        label: target.name || `Session ${target.id.slice(0, 8)}`,
        hint: target.parent_session_id ? "Nested" : undefined,
        onSelect: () => { void moveConversation(row, target.id); },
      });
    }
    moveItems.push({ kind: "separator" });
    moveItems.push({
      kind: "action",
      id: "move-by-id",
      icon: "rename",
      label: "Move by ID…",
      onSelect: () => { void moveConversationByPrompt(row); },
    });
    items.push(
      { kind: "action", id: "rename", icon: "rename", label: "Rename", onSelect: () => { void rename(row); } },
      { kind: "submenu", id: "move", icon: "size", label: "Move to…", hint: rowParentId ? "Nested" : "Top", items: moveItems },
      {
        kind: "submenu",
        id: "export",
        icon: "export",
        label: "Export",
        items: [
          { kind: "action", id: "export-md", icon: "export", label: "Markdown (.md)", href: `/api/sessions/${encodeURIComponent(row.id)}/export?format=markdown` },
          { kind: "action", id: "export-json", icon: "export", label: "JSON (.json)", href: `/api/sessions/${encodeURIComponent(row.id)}/export?format=json` },
        ],
      },
      {
        kind: "action",
        id: "archive",
        icon: row.status === "archived" ? "unarchive" : "archive",
        label: row.status === "archived" ? "Unarchive" : "Archive",
        onSelect: () => { void setArchived(row, row.status !== "archived"); },
      },
      { kind: "separator" },
      { kind: "action", id: "delete", icon: "delete", label: "Delete", tone: "danger", onSelect: () => { void del(row); } },
    );
    return items;
  }

  const START_FRESH_ONCE_KEY = "my-ax-start-fresh-once";
  const PAGE_SIZE = 50;

  let open = $state(false);
  let viewportWidth = $state(typeof window === "undefined" ? 1280 : window.innerWidth);
  let docked = $derived(canDock(viewportWidth));
  let dockOpen = $state(DEFAULT_LAYOUT.open);
  let panelWidth = $state(DEFAULT_LAYOUT.width);
  let shown = $derived(docked ? dockOpen : open);
  let resizing = false;

  function saveLayout() {
    try {
      const next = JSON.stringify({ open: dockOpen, width: panelWidth });
      if (localStorage.getItem(LAYOUT_STORAGE_KEY) !== next) localStorage.setItem(LAYOUT_STORAGE_KEY, next);
    } catch {}
  }

  function publishDock() {
    document.documentElement.style.setProperty("--sessions-dock-width", docked && dockOpen ? `${panelWidth}px` : "0px");
  }

  $effect(() => {
    void docked;
    void dockOpen;
    void panelWidth;
    publishDock();
  });

  function startResize(event: PointerEvent) {
    if (!docked) return;
    event.preventDefault();
    resizing = true;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }

  function moveResize(event: PointerEvent) {
    if (!resizing) return;
    panelWidth = clampPanelWidth(event.clientX, activeAppWindow().innerWidth);
  }

  function endResize() {
    if (!resizing) return;
    resizing = false;
    saveLayout();
  }

  function resetWidth() {
    panelWidth = clampPanelWidth(PANEL_DEFAULT_WIDTH, activeAppWindow().innerWidth);
    saveLayout();
  }

  function resizeByKey(event: KeyboardEvent) {
    const step = event.shiftKey ? 40 : 10;
    if (event.key === "ArrowLeft") panelWidth = clampPanelWidth(panelWidth - step, window.innerWidth);
    else if (event.key === "ArrowRight") panelWidth = clampPanelWidth(panelWidth + step, window.innerWidth);
    else return;
    event.preventDefault();
    saveLayout();
  }
  const SAVED_SESSIONS_KEY = "my-ax-sessions-list";
  function savedSessions(): SessionRow[] {
    try {
      const parsed = JSON.parse(localStorage.getItem(SAVED_SESSIONS_KEY) ?? "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  function saveSessions(rows: SessionRow[]) {
    try {
      const next = JSON.stringify(rows.slice(0, PAGE_SIZE));
      if (localStorage.getItem(SAVED_SESSIONS_KEY) !== next) localStorage.setItem(SAVED_SESSIONS_KEY, next);
    } catch {}
  }
  let sessions = $state<SessionRow[]>(typeof localStorage === "undefined" ? [] : savedSessions());
  let cursor = $state<string | null>(null);
  let loading = $state(sessions.length === 0);
  let loadingMore = $state(false);
  let errorText = $state<string | null>(null);
  let showArchived = $state(false);
  const sessionsUrl = (extra = "") => `/api/sessions?limit=${PAGE_SIZE}${showArchived ? "&archived=1" : ""}${extra}`;
  let currentId = $derived(sessionState.id);
  // Pinned/unpinned split (server order is authoritative; splitPinned is a
  // defensive re-sort). See ./pinned-reorder.ts.
  let searchQuery = $state("");
  let sortMode = $state<SessionSortMode>(readSessionSortMode());
  function toggleSortMode() {
    sortMode = nextSessionSortMode(sortMode);
    writeSessionSortMode(sortMode);
  }
  let visibleSessions = $derived(sessions.filter((row) => matchesTitle(row.name || "Untitled", searchQuery)));
  let pinnedRows = $derived(sortMode === "recent" ? [] : splitPinned(visibleSessions).pinned);
  let unpinnedRows = $derived(
    sortMode === "recent"
      ? sortSessionsByLatest(visibleSessions, (iso) => parseServerTime(iso).getTime())
      : splitPinned(visibleSessions).unpinned,
  );
  function serverTimeMs(iso: string | null | undefined): number {
    return parseServerTime(iso)?.getTime() ?? 0;
  }
  let fullSessionTree = $derived(buildSessionTree(visibleSessions, (row) => serverTimeMs(row.updated_at)));
  let unpinnedTree = $derived(buildSessionTree(unpinnedRows, (row) => serverTimeMs(row.updated_at)));
  let groupClockNow = $derived.by(() => {
    void unpinnedTree;
    return new Date();
  });
  let expandedParents = $state<Record<string, boolean>>({});
  let activeAncestors = $derived(new Set(ancestorIdsOf(currentId, fullSessionTree.parentById)));
  let pinAnnounce = $state("");

  function isParentExpanded(parentId: string): boolean {
    if (searchQuery.trim()) return true;
    if (parentId in expandedParents) return Boolean(expandedParents[parentId]);
    return activeAncestors.has(parentId);
  }

  function toggleParentExpanded(parentId: string) {
    expandedParents = { ...expandedParents, [parentId]: !isParentExpanded(parentId) };
  }

  $effect(() => {
    const active = currentId ? sessions.find((s) => s.id === currentId) : null;
    const pid = active?.parent_session_id?.trim() || null;
    if (!pid) {
      setActiveSessionParent(null, null);
      return;
    }
    const parentRow = sessions.find((s) => s.id === pid);
    setActiveSessionParent(pid, parentRow?.name || `Session ${pid.slice(0, 8)}`);
  });

  let scrollEl = $state<HTMLDivElement | undefined>(undefined);

  // ── helpers ───────────────────────────────────────────────────────
  function parseServerTime(iso: string | null | undefined): Date | null {
    if (!iso) return null;
    let s = String(iso);
    // D1 datetime('now') is UTC without a timezone marker. Parse as UTC.
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) s = s.replace(" ", "T") + "Z";
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  }

  const delegated = $derived(runningAncestors(sessions, row => row.mission_running === true || sessionSignal(row, row.id === currentId) === "running"));

  function sessionSignal(row: SessionRow, active: boolean): SessionSignal {
    if (active && (wsState.status === "thinking" || wsState.status === "running")) return "running";
    const status = (row.status || "active").toLowerCase();
    if (status === "running" || status === "thinking") return "running";
    if (row.mission_running && status !== "archived") return "mission";
    return sessionSignalOf(row.status);
  }

  function hasRecurringJob(row: SessionRow): boolean {
    return recurringJobCount(row.active_jobs) > 0;
  }

  function recurringJobLabel(row: SessionRow): string {
    return recurringJobText(recurringJobCount(row.active_jobs));
  }

  function shortSessionTime(iso: string | null | undefined): string {
    const d = parseServerTime(iso);
    if (!d) return "";
    const min = Math.floor(Math.max(0, Date.now() - d.getTime()) / 60000);
    if (min < 1) return "now";
    if (min < 60) return `${min}m`;
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }

  let menuFor = $state<string | null>(null);
  let menuAlign = $state<"start" | "end">("end");
  const COLLAPSED_GROUPS_KEY = "my-ax-collapsed-session-groups";
  let collapsedGroups = $state<string[]>(readCollapsedGroups());
  function readCollapsedGroups(): string[] {
    try {
      const parsed = JSON.parse(localStorage.getItem(COLLAPSED_GROUPS_KEY) ?? "[]");
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
    } catch { return []; }
  }
  function toggleGroup(group: string) {
    collapsedGroups = collapsedGroups.includes(group) ? collapsedGroups.filter((item) => item !== group) : [...collapsedGroups, group];
    try {
      const next = JSON.stringify(collapsedGroups);
      if (localStorage.getItem(COLLAPSED_GROUPS_KEY) !== next) localStorage.setItem(COLLAPSED_GROUPS_KEY, next);
    } catch {}
  }
  function toggleMenu(event: Event, id: string) {
    event.stopPropagation();
    if (menuFor === id) { menuFor = null; return; }
    const trigger = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const panel = (event.currentTarget as HTMLElement).closest("#sessions-panel")?.getBoundingClientRect();
    menuAlign = panel && trigger.right - panel.left < MENU_WIDTH + 8 ? "start" : "end";
    menuFor = id;
  }
  const MENU_WIDTH = 172;
  function closeMenu() { menuFor = null; }

  // ── data ──────────────────────────────────────────────────────────
  function uniqueSessions(rows: SessionRow[]): SessionRow[] {
    return [...new Map(rows.map((row) => [row.id, row])).values()];
  }

  let sessionsLoadSeq = 0;

  const sessionPoll = createPollGate({ baseMs: 4000, maxMs: 60_000 });

  async function refreshQuietly() {
    const seq = ++sessionsLoadSeq;
    const archivedSnapshot = showArchived;
    let ok = false;
    try {
      let d: any;
      if (!archivedSnapshot) {
        d = await fetchSessionsShared(PAGE_SIZE);
        if (!d) return;
      } else {
        const r = await fetch(sessionsUrl(), { credentials: "include" });
        if (!r.ok) return;
        d = await r.json();
      }
      ok = true;
      if (seq !== sessionsLoadSeq || showArchived !== archivedSnapshot) return;
      errorText = null;
      loading = false;
      const fresh = uniqueSessions(d?.result?.sessions ?? []);
      const freshIds = new Set(fresh.map((row) => row.id));
      sessions = [...fresh, ...sessions.filter((row) => !freshIds.has(row.id))];
    } catch {} finally {
      sessionPoll.settle(ok, Date.now());
    }
  }

  async function refresh(options: { force?: boolean } = {}) {
    const seq = ++sessionsLoadSeq;
    const archivedSnapshot = showArchived;
    loading = sessions.length === 0;
    errorText = null;
    const lastCursor = cursor;
    cursor = null;
    const titleEpoch = captureTitleEpoch();
    try {
      const requestedId = readTabSession();
      let d: any;
      if (!archivedSnapshot) {
        d = await fetchSessionsShared(PAGE_SIZE, { force: Boolean(options.force) });
        if (!d) throw new Error("Failed to load sessions");
      } else {
        const r = await fetch(sessionsUrl(), {
          credentials: "include",
        });
        if (!r.ok) throw new Error("HTTP " + r.status);
        d = await r.json();
      }
      if (seq !== sessionsLoadSeq || showArchived !== archivedSnapshot) return;
      sessions = uniqueSessions(d?.result?.sessions ?? []);
      if (!archivedSnapshot) saveSessions(sessions);
      const active = sessions.find((row) => row.id === requestedId);
      // Chat bootstrap can choose the latest server session while this eager
      // sidebar fetch is in flight. Do not let a stale pre-bootstrap null reset
      // clobber the newly selected app-bar title.
      // Only push the server title if the active session is unchanged AND no
      // newer local title (rename/fork) landed while this list was in flight.
      if (requestedId === readTabSession() && isTitleEpochCurrent(titleEpoch)) setActiveSession(requestedId, active?.name);
      cursor = d?.result?.nextCursor ?? null;
      // Scroll the active row into view after the next paint.
      if (open) setTimeout(scrollActiveIntoView, 100);
    } catch (err: any) {
      if (seq === sessionsLoadSeq) {
        errorText = err?.message || String(err);
        if (showArchived === archivedSnapshot) cursor = lastCursor;
      }
    } finally {
      if (seq === sessionsLoadSeq) loading = false;
    }
  }

  async function loadMore() {
    if (!cursor) return;
    loadingMore = true;
    try {
      const r = await fetch(
        sessionsUrl(`&before=${encodeURIComponent(cursor)}`),
        { credentials: "include" },
      );
      if (!r.ok) throw new Error("HTTP " + r.status);
      const d = await r.json();
      const page = d?.result?.sessions ?? [];
      sessions = uniqueSessions([...sessions, ...page]);
      cursor = d?.result?.nextCursor ?? null;
    } catch (err) {
      console.error("loadMoreSessions failed:", err);
    } finally {
      loadingMore = false;
    }
  }

  function scrollActiveIntoView() {
    const active = scrollEl?.querySelector('.session-row[data-active="1"]');
    if (!active || !scrollEl) return;
    const el = active as HTMLElement;
    const sc = scrollEl;
    const scRect = sc.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const rawTarget =
      elRect.height > 0
        ? sc.scrollTop + (elRect.top - scRect.top) - sc.clientHeight / 2 + elRect.height / 2
        : el.offsetTop - sc.clientHeight / 2 + el.offsetHeight / 2;
    const maxTop = Math.max(0, sc.scrollHeight - sc.clientHeight);
    sc.scrollTop = Math.max(0, Math.min(rawTarget, maxTop));
  }

  // ── actions ───────────────────────────────────────────────────────
  function prefersReducedMotion(): boolean {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return true;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  function cubicOut(t: number): number {
    const f = t - 1;
    return f * f * f + 1;
  }

  function flipRow(
    _node: Element,
    { from, to }: { from: DOMRect; to: DOMRect },
    params: { duration?: number } = {},
  ) {
    if (prefersReducedMotion()) return { duration: 0 };
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return { duration: 0 };
    return {
      duration: params.duration ?? 160,
      easing: cubicOut,
      css: (_t: number, u: number) => `transform: translate(${dx * u}px, ${dy * u}px);`,
    };
  }

  let hoverPrefetchTimer: ReturnType<typeof setTimeout> | null = null;
  function cancelHoverPrefetch() {
    if (hoverPrefetchTimer) {
      clearTimeout(hoverPrefetchTimer);
      hoverPrefetchTimer = null;
    }
  }

  function prefetchRow(row: SessionRow, force = true) {
    if (!row?.id || row.id === currentId || row.engine !== "pi") return;
    window.dispatchEvent(new CustomEvent("my-ax:prefetch-session", { detail: { id: row.id, engine: row.engine, force } }));
  }

  function onRowPointerPrefetch(event: Event, row: SessionRow) {
    if (shouldIgnoreRowSwitchTarget(event.target)) return;
    cancelHoverPrefetch();
    prefetchRow(row, true);
  }

  function onRowHoverPrefetch(event: PointerEvent, row: SessionRow) {
    if (event.pointerType === "touch") return;
    if (shouldIgnoreRowSwitchTarget(event.target)) return;
    if (!row?.id || row.id === currentId || row.engine !== "pi") return;
    cancelHoverPrefetch();
    hoverPrefetchTimer = setTimeout(() => {
      hoverPrefetchTimer = null;
      prefetchRow(row, true);
    }, 60);
  }

  function onRowClick(event: MouseEvent, row: SessionRow) {
    if (shouldIgnoreRowSwitchTarget(event.target)) return;
    switchTo(row.id);
  }

  const markedReadVersions = new Map<string, string>();

  function markRowRead(id: string, unreadVersion?: string | null) {
    if (!id) return;
    if (unreadVersion && markedReadVersions.get(id) === unreadVersion) return;
    if (unreadVersion) markedReadVersions.set(id, unreadVersion);
    const nowIso = new Date().toISOString();
    sessions = sessions.map((item) => (item.id === id ? { ...item, last_read_at: nowIso } : item));
    invalidateSessionsCache();
    void fetch(`/api/sessions/${encodeURIComponent(id)}/read`, {
      method: "POST",
      credentials: "include",
      keepalive: true,
    }).catch(() => undefined);
  }

  $effect(() => {
    const id = currentId;
    if (!id || typeof document === "undefined" || document.visibilityState !== "visible") return;
    const row = sessions.find((item) => item.id === id);
    if (!row) return;
    if (isSessionUnread(row, false)) {
      markRowRead(id, row.last_unread_at ?? null);
    }
  });

  function switchTo(id: string) {
    if (Date.now() < suppressTileClickUntil) return;
    if (id === readTabSession()) {
      close();
      return;
    }
    const target = sessions.find((row) => row.id === id);
    if (target && isSessionUnread(target, false)) markRowRead(id, target.last_unread_at ?? null);
    const engine = target?.engine === "pi" ? "pi" : "think";
    const knownTitle = typeof target?.name === "string" && target.name.trim() ? target.name.trim() : undefined;
    rememberSessionEngine(id, engine);

    close();
    let handled = false;
    const ack = () => { handled = true; };
    window.addEventListener("my-ax:switch-session-ack", ack, { once: true });
    window.dispatchEvent(new CustomEvent("my-ax:switch-session", { detail: { id, title: knownTitle } }));
    setTimeout(() => { window.removeEventListener("my-ax:switch-session-ack", ack); if (!handled) { writeTabSession(id); setActiveSession(id, knownTitle ?? sessions.find((row) => row.id === id)?.name); sessionStorage.setItem(RESUME_SESSION_ONCE_KEY, "1"); location.reload(); } }, 600);
  }

  async function rename(row: SessionRow) {
    const current = row.name || "";
    const next = await promptDialog({ title: "Rename", value: current, placeholder: "Conversation name" });
    if (next === null) return;
    const trimmed = next.trim();
    if (!trimmed || trimmed === current) return;
    try {
      const r = await fetch(`/api/sessions/${encodeURIComponent(row.id)}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      if (!r.ok) {
        const text = await r.text();
        throw new Error("HTTP " + r.status + ": " + text.slice(0, 200));
      }
      if (row.id === currentId) setActiveSession(row.id, trimmed);
      invalidateSessionsCache();
      void refresh({ force: true });
    } catch (err: any) {
      console.error("renameSession failed:", err);
      pushError("Couldn't rename: " + (err?.message || err), { alreadyReported: true });
    }
  }

  async function moveConversation(row: SessionRow, targetParentId: string | null) {
    try {
      const r = await fetch(`/api/sessions/${encodeURIComponent(row.id)}/parent`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parentId: targetParentId }),
      });
      const data = await r.json().catch(() => null) as { ok?: boolean; error?: { message?: string } } | null;
      if (!r.ok || !data?.ok) {
        throw new Error(data?.error?.message || ("HTTP " + r.status));
      }
      sessions = sessions.map((s) => s.id === row.id ? { ...s, parent_session_id: targetParentId } : s);
      if (targetParentId) {
        expandedParents = { ...expandedParents, [targetParentId]: true };
      }
      invalidateSessionsCache();
      void refresh({ force: true });
    } catch (err: any) {
      console.error("moveConversation failed:", err);
      pushError("Couldn't move conversation: " + (err?.message || err), { alreadyReported: true });
    }
  }

  async function moveConversationByPrompt(row: SessionRow) {
    const raw = await promptDialog({
      title: "Move conversation",
      value: row.parent_session_id || "",
      placeholder: "Parent conversation ID (blank = top level)",
    });
    if (raw === null) return;
    const trimmed = raw.trim();
    await moveConversation(row, trimmed || null);
  }

  async function del(row: SessionRow) {
    const title = row.name || "Untitled";
    if (!(await confirmDialog({ title: `Delete “${title}”?`, body: "Its history goes too.", confirmLabel: "Delete", tone: "danger" }))) return;
    try {
      const r = await fetch(`/api/sessions/${encodeURIComponent(row.id)}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!r.ok) throw new Error("HTTP " + r.status);
      if (row.id === currentId) {
        writeTabSession(null);
        location.reload();
        return;
      }
      invalidateSessionsCache();
      void refresh({ force: true });
    } catch (err: any) {
      console.error("deleteSession failed:", err);
      pushError("Couldn't delete that conversation: " + (err?.message || err), { alreadyReported: true });
    }
  }

  async function setArchived(row: SessionRow, archived: boolean) {
    try {
      const r = await fetch(`/api/sessions/${encodeURIComponent(row.id)}/archive`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived }),
      });
      if (!r.ok) {
        const d = await r.json().catch(() => null);
        throw new Error(d?.error?.message || "HTTP " + r.status);
      }
      sessions = sessions.filter((candidate) => candidate.id !== row.id);
      pinAnnounce = archived ? `Archived ${row.name || "conversation"}.` : `Restored ${row.name || "conversation"}.`;
      invalidateSessionsCache();
      void refresh({ force: true });
    } catch (err: any) {
      pushError(`Couldn't ${archived ? "archive" : "restore"} that conversation: ` + (err?.message || err), { alreadyReported: true });
    }
  }

  function toggleArchivedView() {
    showArchived = !showArchived;
    sessions = [];
    cursor = null;
    invalidateSessionsCache();
    void refresh({ force: true });
  }

  let tilesGridEl = $state<HTMLUListElement | null>(null);
  let tileResize = $state<BentoResizeState>(INITIAL_BENTO_RESIZE_STATE);
  let suppressTileClickUntil = 0;
  const sizeSaveSeq = new Map<string, number>();
  let bentoCols = $derived(bentoGridColumnsForWidth(docked ? panelWidth : Math.min(viewportWidth * 0.88, 360)));

  function effectiveBentoSize(row: SessionRow): BentoSize {
    if (tileResize.phase === "dragging" && tileResize.sessionId === row.id) return tileResize.preview;
    return bentoSizeOf(row.pin_size);
  }

  function dispatchTileResize(event: BentoResizeEvent) {
    const next = stepBentoResize(tileResize, event, BENTO_ROW_PX, BENTO_GAP_PX);
    tileResize = next.state;
    for (const effect of next.effects) {
      if (effect.type === "suppress_click") {
        suppressTileClickUntil = Date.now() + 260;
      } else if (effect.type === "commit") {
        const targetRow = sessions.find((item) => item.id === effect.sessionId);
        if (targetRow) void setBentoSize(targetRow, effect.size);
      }
    }
  }

  async function setBentoSize(row: SessionRow, nextSize: BentoSize) {
    const spec = formatBentoSpec(nextSize);
    const previous = row.pin_size ?? null;
    if (previous === spec) return;
    const seq = (sizeSaveSeq.get(row.id) ?? 0) + 1;
    sizeSaveSeq.set(row.id, seq);
    row.pin_size = spec;
    sessions = [...sessions];
    const response = await fetch(`/api/sessions/${encodeURIComponent(row.id)}/pin-size`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ size: spec }),
    }).catch(() => null);
    if (sizeSaveSeq.get(row.id) !== seq) return;
    if (!response?.ok) {
      row.pin_size = previous;
      sessions = [...sessions];
      pinAnnounce = "Could not resize the tile.";
      return;
    }
    pinAnnounce = `${row.name || "Conversation"} resized to ${formatBentoLabel(nextSize)}.`;
  }

  function startTileResize(event: PointerEvent, row: SessionRow, axis: BentoResizeAxis) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget as HTMLElement | null;
    target?.setPointerCapture?.(event.pointerId);
    const gridWidth = tilesGridEl?.clientWidth || (docked ? panelWidth - 24 : 300);
    const maxCols = bentoCols;
    const colWidth = Math.max(60, (gridWidth - BENTO_GAP_PX * (maxCols - 1)) / maxCols);
    const raw = bentoSizeOf(row.pin_size);
    const startSize = clampBentoSize(resolvedBentoCols(raw, maxCols), raw.rows, maxCols, Boolean(raw.full));
    dispatchTileResize({
      type: "start",
      sessionId: row.id,
      pointerId: event.pointerId,
      axis,
      clientX: event.clientX,
      clientY: event.clientY,
      startSize,
      colWidth,
      maxCols,
    });
  }

  function moveTileResize(event: PointerEvent) {
    if (tileResize.phase !== "dragging") return;
    event.preventDefault();
    event.stopPropagation();
    dispatchTileResize({
      type: "move",
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
    });
  }

  function endTileResize(event: PointerEvent) {
    if (tileResize.phase !== "dragging") return;
    event.stopPropagation();
    dispatchTileResize({ type: "end", pointerId: event.pointerId });
  }

  function cancelTileResize() {
    if (tileResize.phase !== "dragging") return;
    dispatchTileResize({ type: "cancel" });
  }

  function onTileResizeKeydown(event: KeyboardEvent, row: SessionRow) {
    if (event.key === "Escape" && tileResize.phase === "dragging") {
      event.preventDefault();
      event.stopPropagation();
      cancelTileResize();
      return;
    }
    const cur = bentoSizeOf(row.pin_size);
    const curCols = resolvedBentoCols(cur, bentoCols);
    let next: BentoSize | null = null;
    if (event.key === "ArrowRight") next = clampBentoSize(curCols + 1, cur.rows, bentoCols, curCols + 1 >= bentoCols);
    else if (event.key === "ArrowLeft") next = clampBentoSize(curCols - 1, cur.rows, bentoCols, false);
    else if (event.key === "ArrowDown") next = clampBentoSize(curCols, cur.rows + 1, bentoCols, Boolean(cur.full));
    else if (event.key === "ArrowUp") next = clampBentoSize(curCols, cur.rows - 1, bentoCols, Boolean(cur.full));
    else if (event.key === "r" || event.key === "R") next = { cols: 1, rows: 1, full: false };
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    void setBentoSize(row, next);
  }
  async function togglePin(row: SessionRow) {
    const nextPinned = row.pinned === 1 ? false : true;
    const prev = row.pinned;
    row.pinned = nextPinned ? 1 : 0;
    sessions = [...sessions];
    try {
      const r = await fetch(`/api/sessions/${encodeURIComponent(row.id)}/pin`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pinned: nextPinned }),
      });
      if (!r.ok) throw new Error("HTTP " + r.status);
      pinAnnounce = nextPinned ? `Pinned ${row.name || "conversation"}.` : `Unpinned ${row.name || "conversation"}.`;
      invalidateSessionsCache();
      void refresh({ force: true });
    } catch (err: any) {
      row.pinned = prev;
      sessions = [...sessions];
      console.error("togglePin failed:", err);
      pushError("Couldn't change pin: " + (err?.message || err), { alreadyReported: true });
    }
  }

  async function sendReorder(movedId: string, beforeId: string | null) {
    try {
      const r = await fetch(`/api/sessions/${encodeURIComponent(movedId)}/rank`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ beforeId }),
      });
      if (!r.ok) throw new Error("HTTP " + r.status);
      invalidateSessionsCache();
      void refresh({ force: true });
    } catch (err: any) {
      console.error("reorderPinned failed:", err);
      pushError("Couldn't reorder: " + (err?.message || err), { alreadyReported: true });
      invalidateSessionsCache();
      void refresh({ force: true });
    }
  }

  // ── HTML5 drag-and-drop reorder (pinned group; pointer parity with keyboard) ──
  let dragId = $state<string | null>(null);
  let dragOverId = $state<string | null>(null);
  function onPinDragStart(e: DragEvent, row: SessionRow) {
    dragId = row.id;
    if (e.dataTransfer) { e.dataTransfer.effectAllowed = "move"; try { e.dataTransfer.setData("text/plain", row.id); } catch {} }
  }
  function onPinDragOver(e: DragEvent, row: SessionRow) {
    if (!dragId || dragId === row.id) return;
    e.preventDefault(); // allow drop
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    dragOverId = row.id;
  }
  function onPinDrop(e: DragEvent, target: SessionRow) {
    e.preventDefault();
    const moved = dragId;
    dragId = null; dragOverId = null;
    if (!moved || moved === target.id) return;
    const order = pinnedRows.map((r) => r.id);
    const toIndex = order.indexOf(target.id);
    if (toIndex < 0) return;
    const plan = planReorder(order, moved, toIndex);
    if (!plan) return;
    // Optimistic local order; server refresh replaces with real fractional keys.
    plan.order.forEach((id, i) => { const s = sessions.find((x) => x.id === id); if (s) s.pin_rank = String(i).padStart(6, "0"); });
    sessions = [...sessions];
    void sendReorder(moved, plan.beforeId);
  }
  function onPinDragEnd() { dragId = null; dragOverId = null; }

  // Accessible keyboard reorder within the pinned group. Up/Down move one slot.
  function reorderPinnedByKey(row: SessionRow, direction: "up" | "down") {
    const order = pinnedRows.map((r) => r.id);
    const plan = planKeyboardStep(order, row.id, direction);
    if (!plan) return; // at the edge
    // Optimistic: reflect the new order locally by nudging pin_rank ordering.
    const moved = sessions.find((s) => s.id === row.id);
    if (moved) {
      // Renumber local pin_rank to the planned order so the derived split
      // re-sorts immediately; server refresh replaces these with real keys.
      plan.order.forEach((id, i) => {
        const s = sessions.find((x) => x.id === id);
        if (s) s.pin_rank = String(i).padStart(6, "0");
      });
      sessions = [...sessions];
    }
    pinAnnounce = reorderAnnouncement(row.name || "Conversation", plan.toIndex, order.length);
    void sendReorder(row.id, plan.beforeId);
  }

  function newConversation() {
    // "New" = blank composer, not "persist an empty DB session". The
    // first SEND creates the durable session row.
    writeTabSession(null);
    setActiveSession(null);
    sessionStorage.removeItem(RESUME_SESSION_ONCE_KEY);
    sessionStorage.removeItem(FIRST_SEND_SESSION_ONCE_KEY);
    sessionStorage.removeItem("my-ax-pending-first-message");
    sessionStorage.removeItem("my-ax-pending-first-session");
    sessionStorage.removeItem("my-ax-pending-first-attachments");
    sessionStorage.setItem(START_FRESH_ONCE_KEY, "1");
    location.reload();
  }

  // ── open/close ────────────────────────────────────────────────────
  function openSidebar() {
    if (docked) {
      dockOpen = true;
      saveLayout();
      refresh();
      return;
    }
    open = true;
    // chat.js checks this attribute before letting global Esc trigger
    // the chat-cancel handler.
    document.documentElement.setAttribute("data-svelte-sessions-open", "1");
    // Refresh in case anything changed while closed.
    refresh();
    setTimeout(scrollActiveIntoView, 240);
  }
  function close() {
    if (docked) return;
    open = false;
    document.documentElement.removeAttribute("data-svelte-sessions-open");
    // Return focus to whatever opened us. chat.js still owns the hamburger.
    activeAppDocument().getElementById("sessions-button")?.focus();
  }
  function dismissPanel() {
    if (docked) {
      dockOpen = false;
      saveLayout();
      return;
    }
    close();
  }
  function toggle() {
    if (docked) {
      dockOpen = !dockOpen;
      saveLayout();
      if (dockOpen) refresh();
      return;
    }
    if (open) close();
    else openSidebar();
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === "Escape" && open && !docked) close();
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "b") {
      e.preventDefault();
      toggle();
    }
  }

  function onViewportResize() {
    viewportWidth = activeAppWindow().innerWidth;
    if (docked) panelWidth = clampPanelWidth(panelWidth, viewportWidth);
  }

  async function onBuiltinCommand(event: Event) {
    const detail = (event as CustomEvent<CommandEventDetail>).detail;
    const id = detail.sessionId;
    if (detail.name === "new") return newConversation();
    if (detail.name === "skill-new") return window.dispatchEvent(new CustomEvent("my-ax:skills-open", { detail: { mode: "new" } }));
    if (detail.name === "skill-save") return window.dispatchEvent(new CustomEvent("my-ax:skills-open", { detail: { mode: "save", sessionId: id } }));
    if (detail.name === "tools") return window.dispatchEvent(new CustomEvent("my-ax:settings-open", { detail: { section: "connections" } }));
    if (!id) return window.dispatchEvent(new CustomEvent("my-ax:toast", { detail: { text: "Send a first message, then use that command", kind: "info" } }));
    const row = sessions.find((candidate) => candidate.id === id) ?? ({ id, name: "" } as SessionRow);
    if (detail.name === "archive") return setArchived(row, true);
    if (detail.name === "export") { location.href = `/api/sessions/${encodeURIComponent(id)}/export?format=markdown`; return; }
    if (detail.name === "rename" && detail.args.name) {
      try {
        const res = await fetch(`/api/sessions/${encodeURIComponent(id)}`, { method: "PATCH", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: detail.args.name }) });
        if (!res.ok) throw new Error("HTTP " + res.status);
        invalidateSessionsCache();
        void refresh({ force: true });
      } catch (err: any) {
        pushError("Couldn't rename: " + (err?.message || err), { alreadyReported: true });
      }
      return;
    }
  }

  onMount(() => {
    window.addEventListener(COMMAND_EVENT, onBuiltinCommand);
    const saved = parseLayout(localStorage.getItem(LAYOUT_STORAGE_KEY));
    dockOpen = saved.open;
    let resizeHost: Window = activeAppWindow();
    panelWidth = clampPanelWidth(saved.width, resizeHost.innerWidth);
    viewportWidth = resizeHost.innerWidth;
    resizeHost.addEventListener("resize", onViewportResize, { passive: true });
    const onPipHostChange = () => {
      resizeHost.removeEventListener("resize", onViewportResize);
      resizeHost = activeAppWindow();
      resizeHost.addEventListener("resize", onViewportResize, { passive: true });
      onViewportResize();
      publishDock();
    };
    window.addEventListener(PIP_HOST_CHANGE_EVENT, onPipHostChange);
    // Eager-fetch so opening the drawer reveals an already-rendered list.
    refresh();
    window.addEventListener("my-ax:sessions-open", openSidebar);
    window.addEventListener("my-ax:sessions-close", close);
    window.addEventListener("my-ax:sessions-toggle", toggle);
    const onForcedRefresh = () => {
      invalidateSessionsCache();
      void refresh({ force: true });
    };
    window.addEventListener("my-ax:sessions-refresh", onForcedRefresh);
    const rowForEvent = (event: Event) => sessions.find((row) => row.id === (event as CustomEvent<{ sessionId?: string }>).detail?.sessionId);
    const onTileEdit = (event: Event) => { const row = rowForEvent(event); if (row) void editTileSource(row); };
    const onTileReset = () => { void refreshQuietly(); };
    window.addEventListener("my-ax:tile-edit", onTileEdit);
    window.addEventListener("my-ax:tile-reset", onTileReset);
    const stopTileLive = onOwnerEvent(SESSION_TILE_CHANGED, (payload) => {
      const sid = typeof payload?.sessionId === "string" ? payload.sessionId : "";
      if (!sid) return;
      const nextArtifact = typeof payload?.tileArtifactId === "string" ? payload.tileArtifactId : null;
      const nextState = payload?.tileState && typeof payload.tileState === "object" ? (payload.tileState as TileStateObject) : {};
      let matched = false;
      sessions = sessions.map((item) => {
        if (item.id !== sid) return item;
        matched = true;
        return { ...item, tile_artifact_id: nextArtifact, tile_state: nextState };
      });
      if (!matched) void refreshQuietly();
    });
    const statusPoll = setInterval(() => { if (shown && document.visibilityState === "visible" && sessionPoll.ready(Date.now())) void refreshQuietly(); }, 4000);
    const onResizeEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && tileResize.phase === "dragging") {
        event.preventDefault();
        cancelTileResize();
      }
    };
    window.addEventListener("blur", cancelTileResize);
    window.addEventListener("keydown", onResizeEscape, true);
    document.addEventListener("keydown", handleKeydown);
    return () => {
      stopTileLive();
      window.removeEventListener("blur", cancelTileResize);
      window.removeEventListener("keydown", onResizeEscape, true);
      window.removeEventListener("my-ax:tile-edit", onTileEdit);
      window.removeEventListener("my-ax:tile-reset", onTileReset);
      window.removeEventListener("my-ax:sessions-open", openSidebar);
      window.removeEventListener("my-ax:sessions-close", close);
      window.removeEventListener("my-ax:sessions-toggle", toggle);
      window.removeEventListener("my-ax:sessions-refresh", onForcedRefresh);
      window.removeEventListener(COMMAND_EVENT, onBuiltinCommand);
      clearInterval(statusPoll);
      resizeHost.removeEventListener("resize", onViewportResize);
      window.removeEventListener(PIP_HOST_CHANGE_EVENT, onPipHostChange);
      document.removeEventListener("keydown", handleKeydown);
    };
  });
</script>

<div
  class="fixed inset-0 z-40 bg-black/32 backdrop-blur-[2px] transition-opacity duration-200"
  class:opacity-100={open && !docked}
  class:opacity-0={!open || docked}
  class:pointer-events-auto={open && !docked}
  class:pointer-events-none={!open || docked}
  aria-hidden="true"
  onclick={close}
></div>

<aside
  role={docked ? "complementary" : "dialog"}
  aria-modal={docked ? undefined : "true"}
  aria-label="Conversations"
  id="sessions-panel"
  data-docked={docked ? "1" : "0"}
  data-open={shown ? "1" : "0"}
  tabindex={-1}
  style={docked ? `width:${panelWidth}px` : undefined}
  class={docked
    ? "fixed z-30 top-[var(--appbar-height,52px)] bottom-0 left-0 bg-[var(--s-sidebar)] border-r border-line flex flex-col"
    : "fixed z-50 top-0 bottom-0 left-0 w-[88vw] max-w-[360px] bg-[var(--s-sidebar)] border-r border-line shadow-2xl sessions-docked-motion flex flex-col"}
  inert={!shown}
  class:sessions-docked-motion={docked}
  class:-translate-x-full={!shown}
  class:opacity-100={shown}
  class:opacity-0={!shown}
  class:pointer-events-auto={shown}
  class:pointer-events-none={!shown}
>
  <div class="sessions-head flex-none flex flex-col" class:safe-area-appbar={!docked}>
    {#if !docked}
      <div class="flex items-center justify-between pb-2">
        <button type="button" onclick={dismissPanel} class="sessions-icon" aria-label="Close sidebar" title="Close">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </div>
    {/if}
    <div class="sessions-tools">
      <label class="sessions-search">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
        <input type="search" bind:value={searchQuery} placeholder="Search" aria-label="Search conversations" />
      </label>
      <button
        type="button"
        onclick={toggleSortMode}
        class="sessions-sort"
        class:sessions-sort--active={sortMode === "recent"}
        aria-pressed={sortMode === "recent"}
        aria-label={sortMode === "recent" ? "Sorted by latest updated first. Switch to pinned first." : "Pinned first. Switch to latest updated first."}
        title={sortMode === "recent" ? "Latest updated up top" : "Pinned first"}
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
      </button>
      <button type="button" onclick={newConversation} class="sessions-plus" aria-label="New conversation" title="New conversation">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
      </button>
    </div>
  </div>


  <div
    bind:this={scrollEl}
    class="sessions-scroll flex-1 min-h-0 overflow-y-auto overflow-x-hidden [scrollbar-width:thin] pb-3"
  >
    {#if errorText && sessions.length > 0}
      <p class="px-3 py-1 text-xs text-fg-mut" role="status">Could not refresh. Showing the last list.</p>
    {/if}
    {#if loading}
      <div class="px-3 py-4 text-center text-xs text-fg-mut">Loading…</div>
    {:else if errorText && sessions.length === 0}
      <ul class="flex flex-col gap-0.5" aria-live="polite">
        <li class="session-row" style="color: var(--bad); cursor: default;">
          <div class="session-row__main">
            <span class="session-row__title">Failed to load</span>
            <span class="session-row__meta">{errorText}</span>
          </div>
        </li>
      </ul>
    {:else if sessions.length === 0}
      {@const empty = emptyListView(showArchived)}
      <div class="flex flex-col items-center gap-3 px-3 py-8">
        <p class="text-xs text-fg-mut">{empty.text}</p>
        <button type="button" class="session-archive-toggle session-footer-btn" aria-pressed={showArchived} onclick={toggleArchivedView}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="5" rx="1" /><path d="M5 9v10h14V9M10 13h4" /></svg>
          {empty.toggleLabel}
        </button>
      </div>
    {:else}
      {#snippet rowMenu(row: SessionRow, title: string, pinnedGroup: boolean, indexInGroup: number, groupTotal: number)}
        <div class="session-row__actions">
          <button
            type="button"
            class="session-row__more"
            aria-label={`More actions for ${title}`}
            aria-haspopup="menu"
            aria-expanded={menuFor === row.id}
            onclick={(e) => toggleMenu(e, row.id)}
          >⋯</button>
          {#if pinnedGroup}
            <button
              type="button"
              class="session-row__reorder"
              aria-label={`Reorder ${title}. Use arrow up and down to move; ${indexInGroup + 1} of ${groupTotal}.`}
              title="Reorder (↑/↓)"
              onkeydown={(e) => {
                if (e.key === "ArrowUp") { e.preventDefault(); e.stopPropagation(); reorderPinnedByKey(row, "up"); }
                else if (e.key === "ArrowDown") { e.preventDefault(); e.stopPropagation(); reorderPinnedByKey(row, "down"); }
              }}
              onclick={(e) => e.stopPropagation()}
            ></button>
          {/if}
          {#if menuFor === row.id}
            <div class="session-menu" role="menu" data-align={menuAlign}>
              <button
                type="button"
                role="menuitem"
                class="session-row__pin"
                data-pinned={row.pinned === 1 ? "1" : "0"}
                aria-pressed={row.pinned === 1}
                aria-label={row.pinned === 1 ? `Unpin ${title}` : `Pin ${title}`}
                onclick={(e) => { e.stopPropagation(); closeMenu(); togglePin(row); }}
              >{@render sessionMenuIcon(row.pinned === 1 ? "unpin" : "pin")}<span>{row.pinned === 1 ? "Unpin" : "Pin"}</span></button>
              <button
                type="button"
                role="menuitem"
                onclick={(e) => { e.stopPropagation(); closeMenu(); openAgentSettings(row); }}
              >{@render sessionMenuIcon("sliders")}<span>Agent settings…</span></button>
              {#if row.pinned === 1}
                {@const curBento = bentoSizeOf(row.pin_size)}
                {#if curBento.full || curBento.cols > 1 || curBento.rows > 1}
                  <button type="button" role="menuitem" onclick={(e) => { e.stopPropagation(); closeMenu(); void setBentoSize(row, { cols: 1, rows: 1, full: false }); }}>
                    {@render sessionMenuIcon("size")}<span>Reset size ({formatBentoLabel(curBento)})</span>
                  </button>
                {/if}
              {/if}
              <button type="button" role="menuitem" aria-label={`Rename ${title}`} onclick={(e) => { e.stopPropagation(); closeMenu(); rename(row); }}>{@render sessionMenuIcon("rename")}<span>Rename</span></button>
              <a role="menuitem" href={`/api/sessions/${encodeURIComponent(row.id)}/export?format=markdown`} aria-label={`Export ${title}`} onclick={(e) => { e.stopPropagation(); closeMenu(); }}>{@render sessionMenuIcon("export")}<span>Export markdown</span></a>
              <button type="button" role="menuitem" aria-label={row.status === "archived" ? `Unarchive ${title}` : `Archive ${title}`} onclick={(e) => { e.stopPropagation(); closeMenu(); setArchived(row, row.status !== "archived"); }}>{@render sessionMenuIcon(row.status === "archived" ? "unarchive" : "archive")}<span>{row.status === "archived" ? "Unarchive" : "Archive"}</span></button>
              <hr />
              <button type="button" role="menuitem" class="danger" aria-label={`Delete ${title}`} onclick={(e) => { e.stopPropagation(); closeMenu(); del(row); }}>{@render sessionMenuIcon("delete")}<span>Delete</span></button>
            </div>
          {/if}
        </div>
      {/snippet}

      {#snippet sessionRowItem(row: SessionRow, pinnedGroup: boolean, indexInGroup: number, groupTotal: number, depth = 0)}
        {@const title = row.name || "Untitled"}
        {@const active = row.id === currentId}
        {@const signal = sessionSignal(row, active)}
        {@const unread = isSessionUnread(row, active)}
        {@const effectiveTime = pinnedGroup ? parseServerTime(row.updated_at) : effectiveUpdatedDateOf(row.id, unpinnedTree.effectiveUpdatedMs, parseServerTime(row.updated_at))}
        {@const displayUpdatedAt = effectiveTime ? effectiveTime.toISOString() : row.updated_at}
        {@const fullTime = effectiveTime?.toLocaleString() || ""}
        {@const bento = pinnedGroup ? effectiveBentoSize(row) : null}
        {@const legacyTileSize = bento ? legacyPinSizeForBento(bento) : undefined}
        {@const clampedCols = bento ? resolvedBentoCols(bento, bentoCols) : 1}
        {@const isResizingThis = tileResize.phase === "dragging" && tileResize.sessionId === row.id}
        {@const tileColors = pinnedGroup ? extractTileColors(row.tile_state) : { bg: null, fg: null }}
        {@const childRows = !pinnedGroup ? (unpinnedTree.childrenByParent.get(row.id) ?? []) : []}
        {@const descendantCount = !pinnedGroup && childRows.length > 0 ? countDescendants(row.id, unpinnedTree.childrenByParent) : 0}
        {@const childrenOpen = childRows.length > 0 && isParentExpanded(row.id)}
        <svelte:element
          this={pinnedGroup ? "li" : "div"}
          class={pinnedGroup ? "session-row session-tile" : depth > 0 ? "session-row session-row--child" : "session-row"}
          data-size={pinnedGroup ? (legacyTileSize ?? pinSizeOf(row.pin_size)) : undefined}
          data-bento-size={bento ? formatBentoSpec(bento) : undefined}
          data-bento-cols={bento ? clampedCols : undefined}
          data-bento-rows={bento ? bento.rows : undefined}
          data-resizing={isResizingThis ? "1" : "0"}
          data-custom-bg={tileColors.bg ? "1" : "0"}
          data-custom-fg={tileColors.fg ? "1" : "0"}
          data-tree-depth={depth > 0 ? depth : undefined}
          data-has-children={childRows.length > 0 ? "1" : undefined}
          style={tileInlineStyle(bento, clampedCols, tileColors)}
          data-custom-panel={pinnedGroup && row.tile_artifact_id ? "1" : "0"}
          data-session-id={row.id}
          data-active={active ? "1" : "0"}
          data-unread={unread ? "1" : undefined}
          data-pinned={row.pinned === 1 ? "1" : "0"}
          data-menu-open={menuFor === row.id || (contextMenu.open && contextMenu.row?.id === row.id) ? "1" : "0"}
          data-drag-over={pinnedGroup && dragOverId === row.id ? "1" : "0"}
          data-dragging={pinnedGroup && dragId === row.id ? "1" : "0"}
          draggable={pinnedGroup && tileResize.phase !== "dragging" ? true : undefined}
          onpointerenter={(e) => onRowHoverPrefetch(e, row)}
          onpointerleave={cancelHoverPrefetch}
          onfocusin={(e) => onRowPointerPrefetch(e, row)}
          onpointerdown={(e) => onRowPointerPrefetch(e, row)}
          ontouchstart={(e) => onRowPointerPrefetch(e, row)}
          onclick={(e) => onRowClick(e, row)}
          oncontextmenu={(e) => openRowContextMenu(e, row)}
          ondragstart={pinnedGroup ? (e) => { if (tileResize.phase === "dragging") { e.preventDefault(); return; } onPinDragStart(e, row); } : undefined}
          ondragover={pinnedGroup ? (e) => onPinDragOver(e, row) : undefined}
          ondrop={pinnedGroup ? (e) => onPinDrop(e, row) : undefined}
          ondragend={pinnedGroup ? onPinDragEnd : undefined}
        >
          <span class="session-row__status" data-testid="session-row-status">
            <SessionSignalDot signal={resolveRowSignal(signal, delegated.has(row.id), unread)} />
            {#if hasRecurringJob(row)}
              <span class="session-row__job" data-testid="session-job-indicator" role="img" aria-label={recurringJobLabel(row)} title={recurringJobLabel(row)}>
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 3v6h-6"/><path d="M12 7v5l3 2"/></svg>
              </span>
            {/if}
          </span>
          <div
            class="session-row__main"
            data-run-state={runStateOf(signal)}
            tabindex="0"
            role="button"
            aria-label={unread ? `Switch to ${title}, unread` : `Switch to ${title}`}
            title={unread ? `${title} · Unread · ${fullTime}` : `${title} · ${fullTime}`}
            onkeydown={(e) => {
              if (e.key === "Enter" || e.key === " ") { e.preventDefault(); switchTo(row.id); }
            }}
          >
            <span class="session-row__title">{title}</span>
            {#if pinnedGroup && legacyTileSize}
              <span class="session-tile__trace" data-size={legacyTileSize} data-custom-panel={row.tile_artifact_id ? "1" : "0"}>
                {#if shown && row.tile_artifact_id}
                  <TilePanelFrame
                    sessionId={row.id}
                    {title}
                    artifactId={row.tile_artifact_id}
                    sourceHash={row.tile_artifact_hash ?? undefined}
                    tileState={row.tile_state ?? {}}
                    running={signal === "running" || signal === "mission"}
                    blocked={row.amber === 1}
                    size={legacyTileSize}
                    updatedAt={shortSessionTime(row.updated_at)}
                    pulse={row.pulse ?? null}
                    dragging={dragId !== null || tileResize.phase === "dragging"}
                    onSend={(text) => { void sendToSession(row.id, text); }}
                    onSelect={() => switchTo(row.id)}
                    onContextMenu={(x, y) => { closeMenu(); contextMenu = { open: true, x, y, row }; }}
                  />
                {:else}
                  <Seismograph pulse={row.pulse ?? null} running={signal === "running" || signal === "mission"} blocked={row.amber === 1} size={legacyTileSize} />
                {/if}
              </span>
            {/if}
            <span class="session-row__meta">{shortSessionTime(displayUpdatedAt)}</span>
          </div>
          {#if childRows.length > 0}
            <button
              type="button"
              class="session-tree-toggle"
              data-tree-toggle={row.id}
              aria-expanded={childrenOpen}
              aria-label={`${childrenOpen ? "Hide" : "Show"} ${descendantCount} child thread${descendantCount === 1 ? "" : "s"}`}
              onclick={(e) => { e.stopPropagation(); toggleParentExpanded(row.id); }}
            >
              <span class="session-tree-toggle__caret" aria-hidden="true">{childrenOpen ? "▾" : "▸"}</span>
              <span>{descendantCount}</span>
            </button>
          {/if}
          {@render rowMenu(row, title, pinnedGroup, indexInGroup, groupTotal)}
          {#if pinnedGroup && bento}
            {#if isResizingThis}
              <span class="bento-size-pill" data-bento-pill aria-live="polite">{formatBentoLabel(bento)}</span>
            {/if}
            <button
              type="button"
              class="bento-handle bento-handle--right"
              data-bento-handle="right"
              tabindex={-1}
              aria-hidden="true"
              onpointerdown={(e) => startTileResize(e, row, "right")}
              onpointermove={moveTileResize}
              onpointerup={endTileResize}
              onpointercancel={cancelTileResize}
              onclick={(e) => e.stopPropagation()}
            ></button>
            <button
              type="button"
              class="bento-handle bento-handle--bottom"
              data-bento-handle="bottom"
              tabindex={-1}
              aria-hidden="true"
              onpointerdown={(e) => startTileResize(e, row, "bottom")}
              onpointermove={moveTileResize}
              onpointerup={endTileResize}
              onpointercancel={cancelTileResize}
              onclick={(e) => e.stopPropagation()}
            ></button>
            <button
              type="button"
              class="bento-handle bento-handle--corner"
              data-bento-handle="corner"
              aria-label={`Resize ${title} tile (${formatBentoLabel(bento)}). Drag or use arrow keys, press R to reset.`}
              title={`Drag to resize (${formatBentoLabel(bento)})`}
              onpointerdown={(e) => startTileResize(e, row, "both")}
              onpointermove={moveTileResize}
              onpointerup={endTileResize}
              onpointercancel={cancelTileResize}
              onkeydown={(e) => onTileResizeKeydown(e, row)}
              onclick={(e) => e.stopPropagation()}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" aria-hidden="true">
                <path d="M9 4.5L4.5 9M9 8L8 9" />
              </svg>
            </button>
          {/if}
        </svelte:element>
      {/snippet}

      <div class="sr-only" aria-live="polite" role="status">{pinAnnounce}</div>
      {#if pinnedRows.length > 0}
        <ul
          bind:this={tilesGridEl}
          class="session-tiles"
          data-bento-grid="1"
          data-bento-cols={bentoCols}
          data-bento-resizing={tileResize.phase === "dragging" ? "1" : "0"}
          style={`--bento-cols: ${bentoCols}; --bento-row-px: ${BENTO_ROW_PX}px;`}
          aria-label="Pinned conversations"
        >
          {#each pinnedRows as row, i (row.id)}
            {@render sessionRowItem(row, true, i, pinnedRows.length)}
          {/each}
        </ul>
        <div class="session-sep" aria-hidden="true"></div>
      {/if}
      {#snippet renderTreeBranch(branchRows: SessionRow[], parentId: string | null, depth: number)}
        {@const buckets = groupTreeLevel(branchRows, unpinnedTree.effectiveUpdatedMs, (row) => parseServerTime(row.updated_at), groupClockNow)}
        {#each buckets as bucket (bucket.group)}
          {@const groupKey = treeGroupKey(parentId, bucket.group)}
          {@const containsActive = bucket.rows.some((r) => r.id === currentId || activeAncestors.has(r.id))}
          {@const collapsed = !searchQuery && !(depth > 0 && containsActive) && collapsedGroups.includes(groupKey)}
          {@const listId = parentId ? `session-group-${parentId}-${bucket.group}` : `session-group-${bucket.group}`}
          <h3 class={depth > 0 ? "session-group-header session-group-header--nested" : "session-group-header"} data-tree-group-depth={depth} data-tree-group={bucket.group}>
            <button type="button" class="session-group-toggle" aria-expanded={!collapsed} aria-controls={listId} onclick={() => toggleGroup(groupKey)}>
              <svg class="session-group-chevron" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
              <span>{bucket.group}</span>
              {#if collapsed}<span class="session-group-count">{bucket.rows.length}</span>{/if}
            </button>
          </h3>
          {#if !collapsed}
            <ul id={listId} class="session-group-list flex flex-col" aria-label={`${bucket.group} conversations`}>
              {#each bucket.rows as row (row.id)}
                {@const kids = unpinnedTree.childrenByParent.get(row.id) ?? []}
                <li class="session-tree-item" animate:flipRow={{ duration: 160 }}>
                  {@render sessionRowItem(row, false, 0, 0, depth)}
                  {#if kids.length > 0 && isParentExpanded(row.id)}
                    <ul class="session-tree-children" data-tree-children-of={row.id} data-tree-depth={depth + 1} aria-label={`Subagent threads of ${row.name || "Untitled"}`}>
                      {@render renderTreeBranch(kids, row.id, depth + 1)}
                    </ul>
                  {/if}
                </li>
              {/each}
            </ul>
          {/if}
        {/each}
      {/snippet}
      {@render renderTreeBranch(unpinnedTree.roots, null, 0)}
      {#if visibleSessions.length === 0}
        <p class="px-3 py-4 text-center text-xs text-fg-mut">No conversation matches “{searchQuery}”.</p>
      {/if}
      <div class="flex flex-col gap-2 px-2 pt-2 pb-2">
        {#if cursor}
          <button
            type="button"
            onclick={loadMore}
            disabled={loadingMore}
            class="session-footer-btn"
          >
            {loadingMore ? "Loading…" : "Load more"}
          </button>
        {/if}
        <button type="button" class="session-archive-toggle session-footer-btn" aria-pressed={showArchived} onclick={toggleArchivedView}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="5" rx="1" /><path d="M5 9v10h14V9M10 13h4" /></svg>
          {showArchived ? "Back to conversations" : "Archived"}
        </button>
      </div>
    {/if}
  </div>
  {#if docked}
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize conversations panel"
      aria-valuenow={panelWidth}
      tabindex="0"
      data-resize-handle
      title="Drag to resize, double-click to reset"
      class="absolute top-0 bottom-0 -right-1 w-2 cursor-col-resize hover:bg-brand/30 focus:bg-brand/30 focus:outline-none"
      onpointerdown={startResize}
      onpointermove={moveResize}
      onpointerup={endResize}
      onpointercancel={endResize}
      ondblclick={resetWidth}
      onkeydown={resizeByKey}
    ></div>
  {/if}
</aside>

<svelte:window onclick={closeMenu} />

<ContextMenu
  open={contextMenu.open}
  x={contextMenu.x}
  y={contextMenu.y}
  items={contextMenu.row ? menuItemsForRow(contextMenu.row) : []}
  label={contextMenu.row ? `Actions for ${contextMenu.row.name || "Untitled"}` : "Conversation actions"}
  onClose={closeContextMenu}
/>

{#if colorDialog.open && colorDialog.row}
  <div
    class="tile-color-backdrop"
    role="presentation"
    onclick={(e) => { if (e.target === e.currentTarget) closeTileColorDialog(); }}
  >
    <div class="tile-color-modal" role="dialog" aria-modal="true" aria-label="Panel colors" data-tile-color-dialog="1">
      <div class="tile-color-head">
        <strong>Panel colors · {colorDialog.row.name || "Untitled"}</strong>
        <button type="button" class="tile-color-close" aria-label="Close" onclick={closeTileColorDialog}>×</button>
      </div>
      <div
        class="tile-color-preview"
        style={`background: ${sanitizeTileColor(colorDialog.bg) ?? "var(--bg)"}; color: ${sanitizeTileColor(colorDialog.fg) ?? "var(--fg)"};`}
      >
        <span>{colorDialog.row.name || "Untitled"}</span>
        <span class="tile-color-preview__sub">Full panel background &amp; font preview</span>
      </div>
      <div class="tile-color-presets">
        {#each TILE_COLOR_PRESETS as preset (preset.label)}
          <button
            type="button"
            class="tile-color-swatch"
            style={`background: ${preset.bg}; color: ${preset.fg};`}
            onclick={() => { colorDialog = { ...colorDialog, bg: preset.bg, fg: preset.fg }; }}
          >{preset.label}</button>
        {/each}
      </div>
      <label class="tile-color-field">
        <span>Background color</span>
        <div class="tile-color-row">
          <input
            type="color"
            aria-label="Background color picker"
            value={hexForColorInput(colorDialog.bg, "#151413")}
            oninput={(e) => { colorDialog = { ...colorDialog, bg: (e.currentTarget as HTMLInputElement).value }; }}
          />
          <input
            type="text"
            placeholder="e.g. #111827 or linear-gradient(...)"
            value={colorDialog.bg}
            oninput={(e) => { colorDialog = { ...colorDialog, bg: (e.currentTarget as HTMLInputElement).value }; }}
          />
        </div>
      </label>
      <label class="tile-color-field">
        <span>Font color</span>
        <div class="tile-color-row">
          <input
            type="color"
            aria-label="Font color picker"
            value={hexForColorInput(colorDialog.fg, "#f7f5f2")}
            oninput={(e) => { colorDialog = { ...colorDialog, fg: (e.currentTarget as HTMLInputElement).value }; }}
          />
          <input
            type="text"
            placeholder="e.g. #ffffff or #1f1a17"
            value={colorDialog.fg}
            oninput={(e) => { colorDialog = { ...colorDialog, fg: (e.currentTarget as HTMLInputElement).value }; }}
          />
        </div>
      </label>
      <div class="tile-color-actions">
        <button type="button" class="tile-color-btn" disabled={colorDialog.saving} onclick={() => { void saveTileColors("", ""); }}>Reset</button>
        <div class="tile-color-actions__right">
          <button type="button" class="tile-color-btn" disabled={colorDialog.saving} onclick={closeTileColorDialog}>Cancel</button>
          <button type="button" class="tile-color-btn tile-color-btn--primary" disabled={colorDialog.saving} onclick={() => { void saveTileColors(colorDialog.bg, colorDialog.fg); }}>
            {colorDialog.saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  </div>
{/if}

{#snippet sessionMenuIcon(icon: "pin" | "unpin" | "rename" | "export" | "archive" | "unarchive" | "delete" | "sliders" | "size")}
  <svg class="session-menu__icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    {#if icon === "pin"}
      <path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>
    {:else if icon === "unpin"}
      <path d="M2 2l20 20"/><path d="M12 17v5"/><path d="M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h11"/><path d="M15 9.34V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H7.89"/>
    {:else if icon === "sliders"}
      <path d="M4 21v-7"/><path d="M4 10V3"/><path d="M12 21v-9"/><path d="M12 8V3"/><path d="M20 21v-5"/><path d="M20 12V3"/><path d="M1 14h6"/><path d="M9 8h6"/><path d="M17 16h6"/>
    {:else if icon === "size"}
      <rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/><path d="M3 12h18"/>
    {:else if icon === "rename"}
      <path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z"/>
    {:else if icon === "export"}
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>
    {:else if icon === "archive"}
      <rect x="2" y="4" width="20" height="5" rx="1"/><path d="M4 9v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9"/><path d="M10 13h4"/>
    {:else if icon === "unarchive"}
      <rect x="2" y="4" width="20" height="5" rx="1"/><path d="M4 9v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9"/><path d="M12 17v-6"/><path d="m9 14 3-3 3 3"/>
    {:else}
      <path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
    {/if}
  </svg>
{/snippet}

<style>

  .session-group-toggle { display: flex; align-items: center; gap: 6px; width: 100%; min-height: 24px; padding: 0; background: none; border: 0; font: inherit; color: inherit; text-align: left; cursor: pointer; }
  .session-group-toggle:hover { color: var(--fg); }
  .session-group-chevron { flex: none; transition: transform 160ms ease; }
  .session-group-toggle[aria-expanded="false"] .session-group-chevron { transform: rotate(-90deg); }
  .session-group-count { margin-left: auto; font-weight: 400; font-variant-numeric: tabular-nums; }
  @media (prefers-reduced-motion: reduce) { .session-group-chevron { transition: none; } }
  .sessions-new { color: var(--fg); }
  .session-footer-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; width: 100%; min-height: 36px; padding: 8px 12px; border: 1px solid color-mix(in srgb, var(--line) 60%, transparent); border-radius: 8px; background: color-mix(in srgb, var(--bg) 40%, transparent); font-size: 13px; color: var(--fg-mut); }
  .session-footer-btn:hover:not(:disabled) { color: var(--fg); background: var(--color-surface-1); border-color: var(--line); }
  .session-footer-btn:active:not(:disabled) { background: var(--color-surface-2); }
  .session-footer-btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .sessions-icon:hover { background: var(--color-surface-1); color: var(--fg); }
  .sessions-docked-motion { transition: transform 300ms cubic-bezier(0.32, 0.72, 0, 1), opacity 220ms ease; }
  #sessions-panel[data-open="1"] :global(.session-row:not(.session-tile)) { animation: session-row-in 320ms cubic-bezier(0.32, 0.72, 0, 1) backwards; }
  #sessions-panel[data-open="1"] :global(.session-tree-item:nth-child(2) > .session-row) { animation-delay: 20ms; }
  #sessions-panel[data-open="1"] :global(.session-tree-item:nth-child(3) > .session-row) { animation-delay: 40ms; }
  #sessions-panel[data-open="1"] :global(.session-tree-item:nth-child(4) > .session-row) { animation-delay: 60ms; }
  #sessions-panel[data-open="1"] :global(.session-tree-item:nth-child(n+5) > .session-row) { animation-delay: 80ms; }
  .session-tree-item { list-style: none; }
  @keyframes session-row-in { from { opacity: 0; transform: translateX(-8px); } to { opacity: 1; transform: none; } }
  @media (prefers-reduced-motion: reduce) { .sessions-docked-motion { transition: none; } #sessions-panel :global(.session-row), #sessions-panel .session-root { animation: none; } }
  .sessions-icon { width: 32px; height: 32px; border: 1px solid var(--line); border-radius: 8px; background: var(--bg); display: grid; place-items: center; color: var(--fg-mut); }
  .sessions-icon:hover { border-color: color-mix(in srgb, var(--fg-mut) 45%, var(--line)); background: var(--color-surface-2); color: var(--fg); }
  .sessions-head, .sessions-scroll { --rail-inset: 12px; --rail-gap: 6px; padding-inline: var(--rail-inset); scrollbar-gutter: stable; }
  .sessions-head { padding-block: 10px var(--rail-gap); overflow-y: hidden; scrollbar-width: thin; }
  .sessions-tools { display: flex; align-items: center; gap: var(--rail-gap); }
  .sessions-search { flex: 1; min-width: 0; display: flex; align-items: center; gap: 7px; height: 32px; padding: 0 9px; border-radius: 9px; border: 1px solid color-mix(in srgb, var(--line) 80%, transparent); background: color-mix(in srgb, var(--color-surface-1) 70%, var(--bg)); color: var(--fg-mut); }
  .sessions-search:hover { background: var(--color-surface-1); border-color: var(--line); }
  .sessions-search:focus-within { background: var(--bg); border-color: var(--line); }
  .sessions-plus { flex: none; width: 32px; height: 32px; display: grid; place-items: center; border-radius: 8px; border: 1px solid var(--line); background: var(--bg); color: var(--fg); }
  .sessions-plus:hover { border-color: color-mix(in srgb, var(--fg-mut) 45%, var(--line)); background: var(--color-surface-2); }
  .sessions-sort { flex: none; width: 32px; height: 32px; display: grid; place-items: center; border-radius: 8px; border: 1px solid var(--line); background: var(--bg); color: var(--fg-mut); }
  .sessions-sort:hover { border-color: color-mix(in srgb, var(--fg-mut) 45%, var(--line)); background: var(--color-surface-2); color: var(--fg); }
  .sessions-sort--active { border-color: color-mix(in srgb, var(--brand) 55%, var(--line)); background: color-mix(in srgb, var(--brand) 12%, var(--bg)); color: var(--brand); }
  .sessions-search:focus-within { box-shadow: 0 0 0 1px color-mix(in srgb, var(--brand) 55%, transparent); }
  .sessions-search input { flex: 1; min-width: 0; height: 100%; padding: 0; border: 0; outline: 0; box-shadow: none; background: transparent; font-size: 13px; color: var(--fg); appearance: none; }
  .sessions-search input::placeholder { color: var(--fg-mut); }
  .session-tiles { display: grid; grid-template-columns: repeat(var(--bento-cols, 2), minmax(0, 1fr)); grid-auto-rows: var(--bento-row-px, 64px); grid-auto-flow: row dense; gap: var(--rail-gap); padding: 0 0 8px; }
  :global(.session-tile[data-bento-rows="2"]),
  :global(.session-tile[data-bento-rows="3"]),
  :global(.session-tile[data-bento-rows="4"]),
  :global(.session-tile[data-bento-rows="5"]),
  :global(.session-tile[data-bento-rows="6"]) { padding: 12px 14px; }
  :global(.session-tile[data-bento-rows="2"] .session-row__title),
  :global(.session-tile[data-bento-rows="3"] .session-row__title),
  :global(.session-tile[data-bento-rows="4"] .session-row__title),
  :global(.session-tile[data-bento-rows="5"] .session-row__title),
  :global(.session-tile[data-bento-rows="6"] .session-row__title) { font-size: 14.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  :global(.session-tile[data-resizing="1"]) { border-color: var(--brand); border-style: dashed; box-shadow: 0 0 0 2px color-mix(in srgb, var(--brand) 20%, transparent); z-index: 25; }
  :global(.bento-size-pill) { position: absolute; right: 20px; bottom: 6px; z-index: 26; pointer-events: none; padding: 2px 6px; border-radius: 5px; border: 1px solid var(--line); background: var(--bg-alt); color: var(--fg); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10.5px; font-variant-numeric: tabular-nums; line-height: 1.2; }
  :global(.bento-handle) { position: absolute; z-index: 15; padding: 0; border: 0; background: transparent; touch-action: none; }
  :global(.bento-handle--right) { top: 26px; right: -3px; bottom: 16px; width: 8px; cursor: ew-resize; }
  :global(.bento-handle--bottom) { left: 12px; right: 18px; bottom: -3px; height: 8px; cursor: ns-resize; }
  :global(.bento-handle--corner) { right: 2px; bottom: 2px; width: 24px; height: 24px; display: grid; place-items: center; border-radius: 4px; color: var(--fg-mut); opacity: 0; cursor: nwse-resize; transition: opacity 120ms ease, color 120ms ease, background-color 120ms ease; }
  :global(.session-tile:hover .bento-handle--corner),
  :global(.session-tile:focus-within .bento-handle--corner),
  :global(.session-tile[data-resizing="1"] .bento-handle--corner) { opacity: 0.75; }
  :global(.bento-handle--corner:hover),
  :global(.bento-handle--corner:focus-visible),
  :global(.session-tile[data-resizing="1"] .bento-handle--corner) { opacity: 1; color: var(--fg); background: var(--color-surface-1); outline: none; }
  @media (pointer: coarse) {
    :global(.bento-handle--right), :global(.bento-handle--bottom) { display: none; }
    :global(.bento-handle--corner) { opacity: 0.45; width: 24px; height: 24px; }
  }
  .session-sep { height: 1px; background: var(--line); margin: 2px 8px 2px; }

  .session-group-list { gap: 3px; }
  :global(.session-row) { position: relative; display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 10px; border-radius: 7px; border: 1px solid transparent; color: var(--fg); cursor: pointer; touch-action: manipulation; }
  :global(.session-row:not(.session-tile)) { height: auto; min-height: 38px; padding: 8px 12px; gap: 9px; border-radius: 8px; }
  :global(.session-row:hover) { background: var(--color-surface-1); }
  :global(.session-row[data-active="1"]) { background: var(--s-card); border-color: var(--line); box-shadow: 0 1px 2px rgb(0 0 0 / 0.06); }
  :global(.session-row[data-unread="1"] .session-row__title) { font-weight: 600; color: var(--fg); }
  :global(.session-row[data-unread="1"] .session-row__meta) { color: var(--fg); }
  :global(.session-row__main) { flex: 1; align-self: center; width: 100%; min-width: 0; display: flex; align-items: center; gap: 8px; height: auto; outline: none; cursor: inherit; }
  :global(.session-row__title) { flex: 1; min-width: 0; font-size: 13.5px; line-height: 1.3; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  :global(.session-row__status) { flex: none; align-self: center; display: inline-flex; align-items: center; gap: 4px; height: 12px; line-height: 0; cursor: inherit; }
  :global(.session-row__job) { display: inline-flex; flex: none; align-items: center; width: 11px; height: 11px; color: var(--accent, var(--fg-mut)); }
  :global(.session-row__job svg) { display: block; }
  :global(.session-row__meta) { font-size: 11.5px; color: var(--fg-mut); font-variant-numeric: tabular-nums; white-space: nowrap; }
  :global(.session-row__main:focus-visible) { box-shadow: 0 0 0 2px color-mix(in srgb, var(--brand) 45%, transparent); border-radius: 6px; }

  :global(.session-tile) { min-width: 0; flex-direction: column; align-items: stretch; justify-content: space-between; gap: 0; height: 100%; padding: 10px 12px; border-radius: 12px; background: var(--bg-alt); border: 1px solid var(--line); box-shadow: var(--edge-light); cursor: pointer; touch-action: manipulation; }
  :global(.session-tile:hover) { background: var(--bg); border-color: color-mix(in srgb, var(--fg) 20%, transparent); }
  :global(.session-tile[data-custom-bg="1"]),
  :global(.session-tile[data-custom-bg="1"]:hover) { background: var(--tile-bg); border-color: color-mix(in srgb, var(--tile-fg, var(--fg)) 22%, transparent); }
  :global(.session-tile[data-custom-fg="1"]) { color: var(--tile-fg); --fg: var(--tile-fg); --fg-mut: color-mix(in srgb, var(--tile-fg) 72%, transparent); }
  :global(.session-tile[data-custom-fg="1"] .session-menu) { --fg: var(--color-fg, #f7f5f2); --fg-mut: var(--color-fg-mut, #b7b1a9); color: var(--fg); }
  :global(.session-tile[data-active="1"]) { border-color: var(--brand); box-shadow: 0 0 0 2px color-mix(in srgb, var(--brand) 16%, transparent); }
  :global(.session-tile .session-row__main) { align-self: stretch; height: 100%; flex-direction: column; align-items: stretch; justify-content: space-between; gap: 6px; min-height: 0; overflow: hidden; }
  :global(.session-tile .session-row__title) { flex: none; width: 100%; font-weight: 500; font-size: 13px; line-height: 1.25; padding-right: 20px; }
  :global(.session-tile .session-row__status) { position: absolute; top: 12px; right: 11px; transition: right 120ms ease; pointer-events: none; }
  :global(.session-tile[data-bento-rows="2"] .session-row__status),
  :global(.session-tile[data-bento-rows="3"] .session-row__status),
  :global(.session-tile[data-bento-rows="4"] .session-row__status),
  :global(.session-tile[data-bento-rows="5"] .session-row__status),
  :global(.session-tile[data-bento-rows="6"] .session-row__status) { top: 15px; }
  :global(.session-tile:hover .session-row__status), :global(.session-tile:focus-within .session-row__status), :global(.session-tile[data-menu-open="1"] .session-row__status) { right: 32px; }
  :global(.session-tile:has(.session-row__status):hover .session-row__title), :global(.session-tile:has(.session-row__status):focus-within .session-row__title), :global(.session-tile:has(.session-row__status)[data-menu-open="1"] .session-row__title) { padding-right: 46px; }
  :global(.session-tile:has(.session-row__job) .session-row__title) { padding-right: 34px; }
  :global(.session-tile:has(.session-row__job):hover .session-row__title), :global(.session-tile:has(.session-row__job):focus-within .session-row__title), :global(.session-tile:has(.session-row__job)[data-menu-open="1"] .session-row__title) { padding-right: 60px; }
  :global(.session-tile .session-row__actions) { position: absolute; right: 6px; top: 6px; }
  :global(.session-tile__trace) { flex: 1; min-height: 0; display: flex; align-items: flex-end; width: 100%; min-width: 0; overflow: hidden; }
  :global(.session-tile__trace[data-custom-panel="1"]) { align-items: stretch; }
  :global(.session-tile .session-row__meta) { flex: none; line-height: 1.2; }
  :global(.session-tile[data-size="small"] .session-row__meta),
  :global(.session-tile[data-size="medium"] .session-row__meta),
  :global(.session-tile[data-custom-panel="1"] .session-row__meta) { display: none; }

  
  :global(.session-row__actions) { flex: none; display: flex; align-items: center; }
  :global(.session-menu[data-align="start"]) { right: auto; left: -2px; }
  :global(.session-row__more) { display: grid; width: 24px; height: 24px; border-radius: 5px; place-items: center; color: var(--fg-mut); font-size: 15px; line-height: 1; opacity: 0; }
  :global(.session-row__more:hover) { background: var(--color-surface-2); color: var(--fg); }
  :global(.session-row:hover .session-row__more), :global(.session-row:focus-within .session-row__more), :global(.session-row[data-menu-open="1"] .session-row__more) { opacity: 1; }
  :global(.session-row:not(.session-tile) .session-row__actions) { position: absolute; right: 6px; top: 50%; transform: translateY(-50%); }
  :global(.session-row:not(.session-tile):hover .session-row__meta), :global(.session-row:not(.session-tile):focus-within .session-row__meta), :global(.session-row:not(.session-tile)[data-menu-open="1"] .session-row__meta) { visibility: hidden; }
  :global(.session-row__reorder) { position: absolute; width: 1px; height: 1px; opacity: 0; overflow: hidden; }
  :global(.session-row__reorder:focus-visible) { position: static; width: 22px; height: 22px; opacity: 1; border-radius: 5px; box-shadow: 0 0 0 2px var(--brand); }

  :global(.session-row[data-menu-open="1"]), :global(.session-tiles > li:has(.session-row[data-menu-open="1"])) { z-index: 30; }
  :global(.session-menu) { position: absolute; right: 0; top: calc(100% + 4px); z-index: 20; width: max-content; min-width: 172px; max-width: min(260px, calc(100vw - 24px)); padding: 4px; background: var(--bg-alt); border: 0; border-radius: 10px; box-shadow: 0 0 0 1px var(--line), 0 12px 28px -10px rgb(0 0 0 / 0.28); cursor: default; }
  :global(.session-menu > button), :global(.session-menu > a) { display: flex; align-items: center; gap: 7px; width: 100%; height: 30px; padding: 0 8px; border-radius: 6px; font-size: 13px; color: var(--fg); text-decoration: none; text-align: left; }
  :global(.session-menu__icon) { flex: none; color: var(--fg-mut); }
  :global(.session-menu > .danger .session-menu__icon) { color: var(--bad); }
  :global(.session-menu > button:hover), :global(.session-menu > a:hover) { background: var(--color-surface-1); }
  :global(.session-menu > .danger) { color: var(--bad); }
  :global(.session-menu > hr) { border: 0; border-top: 1px solid var(--line); margin: 4px 2px; }

  :global(.session-row[data-dragging="1"]) { opacity: 0.45; }
  :global(.session-row[data-drag-over="1"]) { box-shadow: inset 0 2px 0 0 var(--brand); }
  .session-group-header { padding: 12px 10px 4px; font-size: 11px; font-weight: 600; color: var(--fg-mut); }
  .session-group-header--nested { padding: 5px 6px 2px; font-size: 10.5px; }
  :global(.session-row[data-has-children="1"]:not(.session-tile)) { padding-right: 32px; }
  .session-tree-toggle { position: relative; z-index: 2; flex: none; display: inline-flex; align-items: center; justify-content: center; gap: 3px; min-width: 24px; min-height: 24px; height: 24px; padding: 0 7px; border: 1px solid var(--line); border-radius: 999px; background: var(--bg); color: var(--fg-mut); font-size: 10.5px; font-weight: 600; font-variant-numeric: tabular-nums; cursor: pointer; }
  .session-tree-toggle:hover { color: var(--fg); border-color: var(--fg-mut); }
  .session-tree-toggle__caret { font-size: 10px; line-height: 1; }
  .session-tree-children { list-style: none; margin: 2px 0 4px 12px; padding: 0 0 0 8px; border-left: 1px solid var(--fork-line); display: flex; flex-direction: column; gap: 3px; --fork-reach: 8px; }
  .session-tree-children .session-tree-children { margin-left: 8px; padding-left: 6px; --fork-reach: 6px; }
  .session-tree-children .session-tree-item { position: relative; }
  .session-tree-children .session-tree-item::before { content: ""; position: absolute; top: 19px; left: calc(-1 * var(--fork-reach)); width: var(--fork-reach); height: 1px; background: var(--fork-line); pointer-events: none; }
  .session-tree-children .session-tree-item:has(> :global(.session-row[data-active="1"]))::before { background: var(--fork-active); }
  :global(.session-row--child) { font-size: 12.5px; }
  .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
  @media (max-width: 767px) {
    .session-group-list { gap: 4px; }
    :global(.session-row:not(.session-tile)) { min-height: 44px; padding: 10px 12px; }
    .session-tree-children .session-tree-item::before { top: 22px; }
    :global(.session-row__more) { opacity: 1; }
    :global(.session-tile .session-row__status) { right: 32px; }
    :global(.session-tile .session-row__title) { padding-right: 28px; }
    :global(.session-tile:has(.session-row__status) .session-row__title) { padding-right: 46px; }
    :global(.session-tile:has(.session-row__job) .session-row__title) { padding-right: 60px; }
    :global(.session-row:not(.session-tile) .session-row__meta) { visibility: hidden; }
  }
  .tile-color-backdrop { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; padding: 16px; background: rgba(0, 0, 0, 0.45); }
  .tile-color-modal { width: min(360px, 100%); display: flex; flex-direction: column; gap: 10px; padding: 14px; border-radius: 12px; border: 0; background: var(--bg-alt); color: var(--fg); box-shadow: 0 0 0 1px var(--line), 0 20px 50px rgb(0 0 0 / 0.35); }
  .tile-color-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 13px; }
  .tile-color-close { width: 24px; height: 24px; border: 0; border-radius: 6px; background: transparent; color: var(--fg-mut); font-size: 16px; line-height: 1; cursor: pointer; }
  .tile-color-close:hover { background: var(--color-surface-1); color: var(--fg); }
  .tile-color-preview { display: flex; flex-direction: column; gap: 2px; padding: 10px 12px; border-radius: 9px; border: 1px solid var(--line); font-size: 13px; font-weight: 500; }
  .tile-color-preview__sub { font-size: 11px; font-weight: 400; opacity: 0.78; }
  .tile-color-presets { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; }
  .tile-color-swatch { padding: 5px 6px; border-radius: 6px; border: 1px solid color-mix(in srgb, currentColor 22%, transparent); font-size: 11px; font-weight: 500; cursor: pointer; text-align: center; }
  .tile-color-field { display: flex; flex-direction: column; gap: 4px; font-size: 11.5px; color: var(--fg-mut); }
  .tile-color-row { display: flex; align-items: center; gap: 8px; }
  .tile-color-row input[type="color"] { width: 32px; height: 30px; padding: 2px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); cursor: pointer; }
  .tile-color-row input[type="text"] { flex: 1; min-width: 0; height: 30px; padding: 0 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); color: var(--fg); font-family: var(--font-mono); font-size: 12px; }
  .tile-color-actions { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-top: 4px; }
  .tile-color-actions__right { display: flex; align-items: center; gap: 6px; }
  .tile-color-btn { height: 30px; padding: 0 11px; border-radius: 7px; border: 1px solid var(--line); background: var(--bg); color: var(--fg); font-size: 12px; cursor: pointer; }
  .tile-color-btn--primary { border-color: var(--fg); background: var(--fg); color: var(--bg); font-weight: 600; }
  .tile-color-btn:disabled { opacity: 0.5; cursor: default; }
  @media (max-width: 280px) {
    .session-tiles { grid-template-columns: minmax(0, 1fr); }
    :global(.session-tile[data-size="medium"]), :global(.session-tile[data-size="large"]), :global(.session-tile[data-size="xlarge"]) { grid-column: span 1; }
  }
</style>
