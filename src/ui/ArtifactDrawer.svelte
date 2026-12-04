<script lang="ts">
  import { onMount } from "svelte";
  import { sessionState } from "@my-ax/store";
  import Terminal from "./Terminal.svelte";
  import {
    ARTIFACT_PANEL_DEFAULT_WIDTH,
    ARTIFACT_PANEL_LAYOUT_KEY,
    artifactBoardColumnsForWidth,
    artifactDockReservation,
    boardStorageKey,
    canDockArtifactPanel,
    cardsFromSessionPayload,
    clampArtifactPanelWidth,
    defaultSizeForKind,
    emptySavedBoard,
    maxArtifactPanelWidth,
    parseArtifactPanelLayout,
    parseSavedBoard,
    reconcileArtifactBoard,
    reorderArtifactCards,
    withCardAdded,
    withCardCollapsedToggled,
    withCardRemoved,
    withCardSize,
    withOrderSaved,
    type ArtifactCard,
    type ArtifactCardKind,
    type SavedArtifactBoard,
  } from "./artifact-board";
  import {
    BENTO_GAP_PX,
    BENTO_ROW_PX,
    clampBentoSize,
    formatBentoLabel,
    formatBentoSpec,
    resolvedBentoCols,
    type BentoResizeAxis,
    type BentoSize,
  } from "../bento-tile-size";
  import {
    INITIAL_BENTO_RESIZE_STATE,
    stepBentoResize,
    type BentoResizeState,
  } from "../fsm/bento-resize";

  interface ComputerOption {
    computer_id: string;
    title: string;
    updated_at?: string;
  }

  interface WidgetOption {
    id: string;
    kind: string;
    title: string;
    updated_at?: string;
  }

  interface RecordingOption {
    id: string;
    session_id?: string;
    created_at?: string;
  }

  const initialLayout =
    typeof localStorage !== "undefined"
      ? parseArtifactPanelLayout(localStorage.getItem(ARTIFACT_PANEL_LAYOUT_KEY))
      : { open: false, width: ARTIFACT_PANEL_DEFAULT_WIDTH, maximized: false };

  let open = $state(initialLayout.open);
  let width = $state(initialLayout.width);
  let maximized = $state(initialLayout.maximized);
  let viewportWidth = $state(typeof window !== "undefined" ? window.innerWidth : 1280);
  let panelResizing = $state(false);
  let boardEl = $state<HTMLOListElement | null>(null);

  let savedBoard = $state<SavedArtifactBoard>(emptySavedBoard());
  let discoveredCards = $state<ArtifactCard[]>([]);
  let liveSeenCards = $state<ArtifactCard[]>([]);
  let computers = $state<ComputerOption[]>([]);
  let libraryWidgets = $state<WidgetOption[]>([]);
  let libraryRecordings = $state<RecordingOption[]>([]);
  let loading = $state(false);

  let picker = $state<"computer" | "browser" | "widget" | null>(null);
  let newComputerName = $state("");
  let creatingComputer = $state(false);
  let pickerError = $state<string | null>(null);

  let fullscreenCardId = $state<string | null>(null);
  let dragId = $state<string | null>(null);
  let dragOverId = $state<string | null>(null);
  let cardResize = $state<BentoResizeState>(INITIAL_BENTO_RESIZE_STATE);
  let terminalCounter = 0;

  const activeSessionId = $derived(sessionState.id);
  const docked = $derived(canDockArtifactPanel(viewportWidth));
  const leftDockWidth = $derived.by(() => {
    if (typeof document === "undefined") return 0;
    const raw = getComputedStyle(document.documentElement).getPropertyValue("--sessions-dock-width").trim();
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) ? parsed : 0;
  });
  const effectiveWidth = $derived(
    maximized ? maxArtifactPanelWidth(viewportWidth) : clampArtifactPanelWidth(width, viewportWidth),
  );
  const dockReservation = $derived(
    open && docked ? artifactDockReservation(effectiveWidth, viewportWidth, leftDockWidth) : 0,
  );
  const overlaying = $derived(open && docked && effectiveWidth > dockReservation);
  const boardCols = $derived(artifactBoardColumnsForWidth(effectiveWidth));

  const mergedDiscovered = $derived.by(() => {
    const map = new Map<string, ArtifactCard>();
    for (const c of liveSeenCards) map.set(c.id, c);
    for (const c of discoveredCards) if (!map.has(c.id)) map.set(c.id, c);
    return [...map.values()];
  });

  const cards = $derived(reconcileArtifactBoard(mergedDiscovered, savedBoard));
  const hiddenCount = $derived(savedBoard.hidden.length);
  const fullscreenCard = $derived(cards.find((c) => c.id === fullscreenCardId) ?? null);
  const interactionBusy = $derived(panelResizing || dragId !== null || cardResize.phase === "dragging");

  function persistPanelLayout() {
    try {
      localStorage.setItem(ARTIFACT_PANEL_LAYOUT_KEY, JSON.stringify({ open, width, maximized }));
    } catch {}
  }

  function toggleMaximize() {
    maximized = !maximized;
    persistPanelLayout();
  }

  function persistBoard(sessionId: string | null, next: SavedArtifactBoard) {
    savedBoard = next;
    if (!sessionId) return;
    try {
      localStorage.setItem(boardStorageKey(sessionId), JSON.stringify(next));
    } catch {}
  }

  function effectiveCardSize(card: ArtifactCard): BentoSize {
    if (cardResize.phase === "dragging" && cardResize.sessionId === card.id) {
      return cardResize.preview;
    }
    if (card.collapsed) {
      return { cols: card.size.cols, rows: 1, full: card.size.full };
    }
    return card.size;
  }

  let fetchEpoch = 0;
  async function loadSessionArtifacts(sessionId: string | null) {
    const epoch = ++fetchEpoch;
    picker = null;
    pickerError = null;
    fullscreenCardId = null;
    liveSeenCards = [];

    if (!sessionId) {
      savedBoard = emptySavedBoard();
      discoveredCards = [];
      loading = false;
      return;
    }

    try {
      savedBoard = parseSavedBoard(localStorage.getItem(boardStorageKey(sessionId)));
    } catch {
      savedBoard = emptySavedBoard();
    }

    loading = true;
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/artifacts`, {
        credentials: "include",
      });
      if (epoch !== fetchEpoch) return;
      if (!response.ok) {
        discoveredCards = [];
        return;
      }
      const body = (await response.json().catch(() => null)) as {
        result?: {
          artifacts?: Array<{ id: string; kind: string; title: string; created_at?: string; updated_at?: string }>;
          recordings?: Array<{ id: string; created_at?: string }>;
          computers?: ComputerOption[];
        };
      } | null;
      if (epoch !== fetchEpoch) return;
      discoveredCards = cardsFromSessionPayload({
        artifacts: body?.result?.artifacts ?? [],
        recordings: body?.result?.recordings ?? [],
      });
      computers = body?.result?.computers ?? [];
    } catch {
      if (epoch === fetchEpoch) discoveredCards = [];
    } finally {
      if (epoch === fetchEpoch) loading = false;
    }
  }

  async function openComputerPicker() {
    if (picker === "computer") {
      picker = null;
      return;
    }
    picker = "computer";
    pickerError = null;
    try {
      const res = await fetch("/api/computers", { credentials: "include" });
      if (res.ok) {
        const body = (await res.json().catch(() => null)) as { result?: { computers?: ComputerOption[] } } | null;
        computers = body?.result?.computers ?? [];
      }
    } catch {}
  }

  async function openBrowserPicker() {
    if (picker === "browser") {
      picker = null;
      return;
    }
    picker = "browser";
    pickerError = null;
    try {
      const res = await fetch("/api/browser/recordings", { credentials: "include" });
      if (res.ok) {
        const body = (await res.json().catch(() => null)) as { result?: { recordings?: RecordingOption[] } } | null;
        libraryRecordings = body?.result?.recordings ?? [];
      }
    } catch {}
  }

  async function openWidgetPicker() {
    if (picker === "widget") {
      picker = null;
      return;
    }
    picker = "widget";
    pickerError = null;
    try {
      const res = await fetch("/api/artifacts?limit=50", { credentials: "include" });
      if (res.ok) {
        const body = (await res.json().catch(() => null)) as { result?: { artifacts?: WidgetOption[] } } | null;
        libraryWidgets = (body?.result?.artifacts ?? []).filter((a) => a.kind === "svelte");
      }
    } catch {}
  }

  function addTerminalCard() {
    if (!activeSessionId) return;
    picker = null;
    const existingNums = cards
      .filter((c) => c.kind === "terminal")
      .map((c) => Number(c.id.split(":")[1] || 0));
    const nextNum = Math.max(terminalCounter, ...existingNums, 0) + 1;
    terminalCounter = nextNum;
    const card: ArtifactCard = {
      id: `terminal:${nextNum}`,
      kind: "terminal",
      title: `Terminal ${nextNum}`,
      source: "manual",
      size: defaultSizeForKind("terminal"),
    };
    persistBoard(activeSessionId, withCardAdded(savedBoard, card));
    open = true;
    persistPanelLayout();
  }

  function attachComputerCard(comp: ComputerOption) {
    if (!activeSessionId) return;
    const card: ArtifactCard = {
      id: `computer:${comp.computer_id}`,
      kind: "computer",
      title: comp.title || comp.computer_id,
      source: "manual",
      computerId: comp.computer_id,
      size: defaultSizeForKind("computer"),
    };
    persistBoard(activeSessionId, withCardAdded(savedBoard, card));
    picker = null;
  }

  async function createAndAttachComputer() {
    const raw = newComputerName.trim();
    if (!raw || creatingComputer || !activeSessionId) return;
    const slug = raw
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
    if (!slug) {
      pickerError = "Use letters, numbers, or dashes.";
      return;
    }
    creatingComputer = true;
    pickerError = null;
    try {
      const res = await fetch("/api/computers", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: slug, title: raw }),
      });
      const body = (await res.json().catch(() => null)) as {
        result?: { computer?: ComputerOption };
        error?: { message?: string };
      } | null;
      if (!res.ok || !body?.result?.computer) {
        pickerError = body?.error?.message || `Could not create computer (HTTP ${res.status})`;
        return;
      }
      const created = body.result.computer;
      computers = [created, ...computers.filter((c) => c.computer_id !== created.computer_id)];
      newComputerName = "";
      attachComputerCard(created);
    } catch (err) {
      pickerError = err instanceof Error ? err.message : String(err);
    } finally {
      creatingComputer = false;
    }
  }

  function attachBrowserCard(rec: RecordingOption) {
    if (!activeSessionId) return;
    const card: ArtifactCard = {
      id: `browser:${rec.id}`,
      kind: "browser",
      title: `Browser replay`,
      source: "manual",
      recordingId: rec.id,
      size: defaultSizeForKind("browser"),
    };
    persistBoard(activeSessionId, withCardAdded(savedBoard, card));
    picker = null;
  }

  function attachWidgetCard(art: WidgetOption) {
    if (!activeSessionId) return;
    const card: ArtifactCard = {
      id: `widget:${art.id}`,
      kind: "widget",
      title: art.title || "Widget",
      source: "manual",
      artifactId: art.id,
      size: defaultSizeForKind("widget"),
    };
    persistBoard(activeSessionId, withCardAdded(savedBoard, card));
    picker = null;
  }

  function removeCard(card: ArtifactCard) {
    if (!activeSessionId) return;
    if (fullscreenCardId === card.id) fullscreenCardId = null;
    persistBoard(activeSessionId, withCardRemoved(savedBoard, card));
  }

  function toggleCollapse(card: ArtifactCard) {
    if (!activeSessionId) return;
    persistBoard(activeSessionId, withCardCollapsedToggled(savedBoard, card.id));
  }

  function restoreHidden() {
    if (!activeSessionId || !savedBoard.hidden.length) return;
    persistBoard(activeSessionId, { ...savedBoard, hidden: [] });
  }

  function onCardDragStart(event: DragEvent, card: ArtifactCard) {
    if (cardResize.phase === "dragging") {
      event.preventDefault();
      return;
    }
    dragId = card.id;
    dragOverId = card.id;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", card.id);
    }
  }

  function onCardDragOver(event: DragEvent, card: ArtifactCard) {
    if (!dragId || dragId === card.id) return;
    event.preventDefault();
    dragOverId = card.id;
  }

  function onCardDrop(event: DragEvent, target: ArtifactCard) {
    event.preventDefault();
    const fromId = dragId;
    dragId = null;
    dragOverId = null;
    if (!fromId || fromId === target.id || !activeSessionId) return;
    const next = reorderArtifactCards(cards, fromId, target.id);
    persistBoard(activeSessionId, withOrderSaved(savedBoard, next));
  }

  function onCardDragEnd() {
    dragId = null;
    dragOverId = null;
  }

  function startCardResize(event: PointerEvent, card: ArtifactCard, axis: BentoResizeAxis) {
    if (event.button !== 0 || card.collapsed) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget as HTMLElement | null;
    target?.setPointerCapture?.(event.pointerId);
    const listRect = boardEl?.getBoundingClientRect();
    const cols = boardCols;
    const colWidth = listRect ? (listRect.width - BENTO_GAP_PX * Math.max(0, cols - 1)) / cols : 180;
    const { state } = stepBentoResize(cardResize, {
      type: "start",
      pointerId: event.pointerId,
      sessionId: card.id,
      axis,
      startSize: card.size,
      clientX: event.clientX,
      clientY: event.clientY,
      colWidth,
      maxCols: cols,
    });
    cardResize = state;
  }

  function moveCardResize(event: PointerEvent) {
    if (cardResize.phase === "idle") return;
    const { state } = stepBentoResize(
      cardResize,
      {
        type: "move",
        pointerId: event.pointerId,
        clientX: event.clientX,
        clientY: event.clientY,
      },
      BENTO_ROW_PX,
      BENTO_GAP_PX,
    );
    if (state !== cardResize) cardResize = state;
  }

  function endCardResize(event: PointerEvent) {
    if (cardResize.phase === "idle") return;
    const { state, effects } = stepBentoResize(cardResize, {
      type: "end",
      pointerId: event.pointerId,
    });
    cardResize = state;
    for (const effect of effects) {
      if (effect.type === "commit" && activeSessionId) {
        const clamped = clampBentoSize(
          effect.size.cols,
          Math.max(2, effect.size.rows),
          boardCols,
          Boolean(effect.size.full),
        );
        persistBoard(activeSessionId, withCardSize(savedBoard, effect.sessionId, clamped));
      }
    }
  }

  function cancelCardResize() {
    if (cardResize.phase === "idle") return;
    const { state } = stepBentoResize(cardResize, { type: "cancel" });
    cardResize = state;
  }

  function onResizeHandleKeydown(event: KeyboardEvent, card: ArtifactCard) {
    if (!activeSessionId || card.collapsed) return;
    const cur = card.size;
    let next: BentoSize | null = null;
    if (event.key === "ArrowRight") next = clampBentoSize(resolvedBentoCols(cur, boardCols) + 1, cur.rows, boardCols, false);
    else if (event.key === "ArrowLeft") next = clampBentoSize(resolvedBentoCols(cur, boardCols) - 1, cur.rows, boardCols, false);
    else if (event.key === "ArrowDown") next = clampBentoSize(cur.cols, cur.rows + 1, boardCols, Boolean(cur.full));
    else if (event.key === "ArrowUp") next = clampBentoSize(cur.cols, Math.max(2, cur.rows - 1), boardCols, Boolean(cur.full));
    else if (event.key === "r" || event.key === "R") next = defaultSizeForKind(card.kind);
    if (!next) return;
    event.preventDefault();
    persistBoard(activeSessionId, withCardSize(savedBoard, card.id, next));
  }

  let panelDragStartX = 0;
  let panelDragStartWidth = ARTIFACT_PANEL_DEFAULT_WIDTH;

  function startPanelResize(event: PointerEvent) {
    if (event.button !== 0 || !docked) return;
    event.preventDefault();
    const target = event.currentTarget as HTMLElement | null;
    target?.setPointerCapture?.(event.pointerId);
    panelResizing = true;
    panelDragStartX = event.clientX;
    panelDragStartWidth = effectiveWidth;
    if (maximized) {
      width = effectiveWidth;
      maximized = false;
    }
  }

  function movePanelResize(event: PointerEvent) {
    if (!panelResizing) return;
    const delta = panelDragStartX - event.clientX;
    width = clampArtifactPanelWidth(panelDragStartWidth + delta, viewportWidth);
  }

  function endPanelResize() {
    if (!panelResizing) return;
    panelResizing = false;
    persistPanelLayout();
  }

  function toggleOpen() {
    open = !open;
    persistPanelLayout();
  }

  function closeDrawer() {
    open = false;
    picker = null;
    persistPanelLayout();
  }

  $effect(() => {
    void loadSessionArtifacts(activeSessionId);
  });

  $effect(() => {
    if (typeof document === "undefined") return;
    const dockPx = open && docked ? `${dockReservation}px` : "0px";
    document.documentElement.style.setProperty("--artifacts-dock-width", dockPx);
  });

  $effect(() => {
    if (typeof window === "undefined") return;
    window.dispatchEvent(
      new CustomEvent("my-ax:artifacts-state", {
        detail: { sessionId: activeSessionId, count: cards.length, open },
      }),
    );
  });

  onMount(() => {
    const onResize = () => {
      viewportWidth = window.innerWidth;
    };
    const onToggle = () => toggleOpen();
    const onOpen = () => {
      if (!open) {
        open = true;
        persistPanelLayout();
      }
    };
    const onArtifactSeen = (event: Event) => {
      const detail = (event as CustomEvent<{
        sessionId?: string | null;
        card?: Partial<ArtifactCard> & { id: string; kind: ArtifactCardKind; title: string };
      }>).detail;
      if (!detail?.card || (detail.sessionId && detail.sessionId !== activeSessionId)) return;
      const incoming: ArtifactCard = {
        id: detail.card.id,
        kind: detail.card.kind,
        title: detail.card.title,
        source: "session",
        artifactId: detail.card.artifactId,
        computerId: detail.card.computerId,
        recordingId: detail.card.recordingId,
        url: detail.card.url,
        screenshotSrc: detail.card.screenshotSrc,
        size: detail.card.size ?? defaultSizeForKind(detail.card.kind),
      };
      if (liveSeenCards.some((c) => c.id === incoming.id)) return;
      liveSeenCards = [incoming, ...liveSeenCards];
    };
    const onKeydown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === ".") {
        event.preventDefault();
        toggleOpen();
      } else if (event.key === "Escape") {
        if (fullscreenCardId) {
          fullscreenCardId = null;
        } else if (picker) {
          picker = null;
        } else if (cardResize.phase !== "idle") {
          cancelCardResize();
        } else if (open && !docked) {
          closeDrawer();
        }
      }
    };
    window.addEventListener("resize", onResize, { passive: true });
    window.addEventListener("my-ax:artifacts-toggle", onToggle);
    window.addEventListener("my-ax:artifacts-open", onOpen);
    window.addEventListener("my-ax:session-artifact-seen", onArtifactSeen);
    window.addEventListener("keydown", onKeydown);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("my-ax:artifacts-toggle", onToggle);
      window.removeEventListener("my-ax:artifacts-open", onOpen);
      window.removeEventListener("my-ax:session-artifact-seen", onArtifactSeen);
      window.removeEventListener("keydown", onKeydown);
      document.documentElement.style.setProperty("--artifacts-dock-width", "0px");
    };
  });
</script>

{#snippet kindIcon(kind: ArtifactCardKind)}
  {#if kind === "terminal"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>
  {:else if kind === "computer"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>
  {:else if kind === "browser"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>
  {:else}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>
  {/if}
{/snippet}

{#snippet cardBody(card: ArtifactCard, isFullscreen: boolean)}
  {#if card.kind === "terminal"}
    <div class="artifact-card__terminal">
      <Terminal onClose={() => removeCard(card)} />
    </div>
  {:else if card.kind === "computer" && card.computerId}
    <iframe
      class="artifact-card__frame"
      data-dragging={!isFullscreen && interactionBusy ? "1" : "0"}
      src={`/api/computers/${encodeURIComponent(card.computerId)}/screen/`}
      title={card.title}
      allow="clipboard-read; clipboard-write"
    ></iframe>
  {:else if card.kind === "browser"}
    {#if card.recordingId}
      <iframe
        class="artifact-card__frame"
        data-dragging={!isFullscreen && interactionBusy ? "1" : "0"}
        src={`/browser/replay/${encodeURIComponent(card.recordingId)}?embed=1`}
        title={card.title}
        sandbox="allow-scripts"
      ></iframe>
    {:else if card.screenshotSrc}
      <div class="artifact-card__media">
        {#if card.url}<div class="artifact-card__url">{card.url}</div>{/if}
        <img src={card.screenshotSrc} alt={card.title} />
      </div>
    {:else}
      <div class="artifact-card__fallback">{card.url || "Browser run"}</div>
    {/if}
  {:else if card.kind === "widget" && card.artifactId}
    <iframe
      class="artifact-card__frame"
      data-dragging={!isFullscreen && interactionBusy ? "1" : "0"}
      src={`/api/artifacts/${encodeURIComponent(card.artifactId)}/preview?inline=1`}
      title={card.title}
      sandbox="allow-scripts"
    ></iframe>
  {:else}
    <div class="artifact-card__fallback">Artifact unavailable</div>
  {/if}
{/snippet}

{#if open && !docked}
  <button
    type="button"
    class="artifact-drawer__scrim"
    aria-label="Close artifacts drawer"
    onclick={closeDrawer}
  ></button>
{/if}

<aside
  id="artifacts-panel"
  class="artifact-drawer"
  data-open={open ? "1" : "0"}
  data-docked={docked ? "1" : "0"}
  data-maximized={maximized ? "1" : "0"}
  data-overlaying={overlaying ? "1" : "0"}
  data-resizing={panelResizing ? "1" : "0"}
  style={`width: ${docked ? `${effectiveWidth}px` : "min(95vw, 560px)"}; --board-cols: ${boardCols};`}
  aria-label="Conversation artifacts"
  aria-hidden={!open}
  inert={!open}
>
  {#if docked}
    <div
      class="artifact-drawer__edge"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize artifacts drawer"
      title="Drag to resize (double-click to maximize)"
      ondblclick={toggleMaximize}
      onpointerdown={startPanelResize}
      onpointermove={movePanelResize}
      onpointerup={endPanelResize}
      onpointercancel={endPanelResize}
    ></div>
  {/if}

  <header class="artifact-drawer__header">
    <div class="artifact-drawer__title">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/></svg>
      <span>Artifacts</span>
      {#if cards.length > 0}
        <span class="artifact-drawer__count">{cards.length}</span>
      {/if}
    </div>
    <div class="artifact-drawer__head-actions">
      {#if docked}
        <button
          type="button"
          class="artifact-drawer__icon-btn"
          data-artifacts-maximize
          aria-label={maximized ? "Restore artifacts drawer width" : "Maximize artifacts drawer"}
          title={maximized ? "Restore width" : "Maximize (95%)"}
          aria-pressed={maximized}
          onclick={toggleMaximize}
        >
          {#if maximized}
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>
          {:else}
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>
          {/if}
        </button>
      {/if}
      <button type="button" class="artifact-drawer__icon-btn" aria-label="Close artifacts drawer" title="Close (⌘.)" onclick={closeDrawer}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
      </button>
    </div>
  </header>

  <div class="artifact-drawer__toolbar" role="toolbar" aria-label="Add artifact">
    <button type="button" class="artifact-add-btn" disabled={!activeSessionId} onclick={addTerminalCard}>
      {@render kindIcon("terminal")}<span>Terminal</span>
    </button>
    <button type="button" class="artifact-add-btn" data-active={picker === "computer" ? "1" : "0"} disabled={!activeSessionId} onclick={openComputerPicker}>
      {@render kindIcon("computer")}<span>Computer</span>
    </button>
    <button type="button" class="artifact-add-btn" data-active={picker === "browser" ? "1" : "0"} disabled={!activeSessionId} onclick={openBrowserPicker}>
      {@render kindIcon("browser")}<span>Browser</span>
    </button>
    <button type="button" class="artifact-add-btn" data-active={picker === "widget" ? "1" : "0"} disabled={!activeSessionId} onclick={openWidgetPicker}>
      {@render kindIcon("widget")}<span>Widget</span>
    </button>
    {#if hiddenCount > 0}
      <button type="button" class="artifact-add-btn artifact-add-btn--ghost" onclick={restoreHidden}>
        Restore {hiddenCount}
      </button>
    {/if}
  </div>

  {#if picker === "computer"}
    <div class="artifact-picker" data-picker="computer">
      <form class="artifact-picker__create" onsubmit={(e) => { e.preventDefault(); void createAndAttachComputer(); }}>
        <input
          type="text"
          bind:value={newComputerName}
          placeholder="New computer name (e.g. desk)"
          aria-label="New computer name"
        />
        <button type="submit" disabled={creatingComputer || !newComputerName.trim()}>Add</button>
      </form>
      {#if pickerError}<p class="artifact-picker__err">{pickerError}</p>{/if}
      {#if computers.length > 0}
        <ul class="artifact-picker__list">
          {#each computers as comp (comp.computer_id)}
            <li>
              <button type="button" onclick={() => attachComputerCard(comp)}>
                <span class="truncate">{comp.title || comp.computer_id}</span>
                <span class="artifact-picker__meta">{comp.computer_id}</span>
              </button>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="artifact-picker__empty">No saved computers yet. Enter a name above to create one.</p>
      {/if}
    </div>
  {:else if picker === "browser"}
    <div class="artifact-picker" data-picker="browser">
      {#if libraryRecordings.length > 0}
        <ul class="artifact-picker__list">
          {#each libraryRecordings as rec (rec.id)}
            <li>
              <button type="button" onclick={() => attachBrowserCard(rec)}>
                <span class="truncate">Replay {rec.id.slice(0, 12)}</span>
                <span class="artifact-picker__meta">{rec.created_at ? rec.created_at.slice(0, 16) : "replay"}</span>
              </button>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="artifact-picker__empty">No browser replays yet. Browser runs in this conversation appear on the board automatically.</p>
      {/if}
    </div>
  {:else if picker === "widget"}
    <div class="artifact-picker" data-picker="widget">
      {#if libraryWidgets.length > 0}
        <ul class="artifact-picker__list">
          {#each libraryWidgets as art (art.id)}
            <li>
              <button type="button" onclick={() => attachWidgetCard(art)}>
                <span class="truncate">{art.title || "Untitled widget"}</span>
                <span class="artifact-picker__meta">widget</span>
              </button>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="artifact-picker__empty">No Svelte widgets yet. Ask the agent to build one in chat.</p>
      {/if}
    </div>
  {/if}

  <div class="artifact-drawer__scroll">
    {#if !activeSessionId}
      <div class="artifact-empty">
        <p>Select or start a conversation to pin terminals, computers, browsers, and widgets here.</p>
      </div>
    {:else if cards.length === 0 && !loading}
      <div class="artifact-empty" data-testid="artifact-board-empty">
        <p class="artifact-empty__title">No artifacts on this board yet</p>
        <p class="artifact-empty__hint">Widgets and browser replays from this conversation land here automatically, or add a live surface below.</p>
        <div class="artifact-empty__actions">
          <button type="button" class="artifact-add-btn" onclick={addTerminalCard}>
            {@render kindIcon("terminal")}<span>Open terminal</span>
          </button>
          <button type="button" class="artifact-add-btn" onclick={openComputerPicker}>
            {@render kindIcon("computer")}<span>Attach computer</span>
          </button>
        </div>
      </div>
    {:else}
      <ol
        bind:this={boardEl}
        class="artifact-board"
        data-testid="artifact-board"
        data-board-cols={boardCols}
      >
        {#each cards as card (card.id)}
          {@const size = effectiveCardSize(card)}
          {@const clampedCols = resolvedBentoCols(size, boardCols)}
          {@const isResizingThis = cardResize.phase === "dragging" && cardResize.sessionId === card.id}
          <li
            class="artifact-card"
            data-card-id={card.id}
            data-card-kind={card.kind}
            data-collapsed={card.collapsed ? "1" : "0"}
            data-resizing={isResizingThis ? "1" : "0"}
            data-dragging={dragId === card.id ? "1" : "0"}
            data-drag-over={dragOverId === card.id && dragId !== card.id ? "1" : "0"}
            data-bento-size={formatBentoSpec(size)}
            style={`grid-column: ${size.full ? "1 / -1" : `span ${clampedCols}`}; grid-row: span ${card.collapsed ? 1 : size.rows * 2};`}
            draggable={cardResize.phase !== "dragging"}
            ondragstart={(e) => onCardDragStart(e, card)}
            ondragover={(e) => onCardDragOver(e, card)}
            ondrop={(e) => onCardDrop(e, card)}
            ondragend={onCardDragEnd}
          >
            <header class="artifact-card__head">
              <span class="artifact-card__grip" title="Drag to reorder" aria-hidden="true">
                <svg width="10" height="10" viewBox="0 0 16 16" fill="currentColor"><circle cx="5" cy="4" r="1.2"/><circle cx="11" cy="4" r="1.2"/><circle cx="5" cy="8" r="1.2"/><circle cx="11" cy="8" r="1.2"/><circle cx="5" cy="12" r="1.2"/><circle cx="11" cy="12" r="1.2"/></svg>
              </span>
              <span class="artifact-card__icon">{@render kindIcon(card.kind)}</span>
              <span class="artifact-card__name" title={card.title}>{card.title}</span>
              <span class="artifact-card__kind">{card.kind}</span>
              <div class="artifact-card__actions">
                {#if card.kind === "widget" && card.artifactId}
                  <a
                    class="artifact-card__btn"
                    href={`/apps/${encodeURIComponent(card.artifactId)}`}
                    target="_blank"
                    rel="noopener"
                    title="Open standalone app"
                    aria-label={`Open ${card.title} standalone`}
                    onclick={(e) => e.stopPropagation()}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
                  </a>
                {/if}
                <button
                  type="button"
                  class="artifact-card__btn"
                  title={card.collapsed ? "Expand card" : "Collapse card"}
                  aria-label={card.collapsed ? `Expand ${card.title}` : `Collapse ${card.title}`}
                  onclick={() => toggleCollapse(card)}
                >
                  {#if card.collapsed}
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
                  {:else}
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><polyline points="18 15 12 9 6 15"/></svg>
                  {/if}
                </button>
                <button
                  type="button"
                  class="artifact-card__btn"
                  title="Fullscreen"
                  aria-label={`Fullscreen ${card.title}`}
                  onclick={() => { fullscreenCardId = card.id; }}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>
                </button>
                <button
                  type="button"
                  class="artifact-card__btn"
                  title="Remove from board"
                  aria-label={`Remove ${card.title}`}
                  onclick={() => removeCard(card)}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
                </button>
              </div>
            </header>

            {#if !card.collapsed}
              <div class="artifact-card__body">
                {@render cardBody(card, false)}
              </div>

              {#if isResizingThis}
                <span class="artifact-size-pill" aria-live="polite">{formatBentoLabel(size, boardCols)}</span>
              {/if}

              <button
                type="button"
                class="bento-handle bento-handle--right"
                tabindex={-1}
                aria-hidden="true"
                onpointerdown={(e) => startCardResize(e, card, "right")}
                onpointermove={moveCardResize}
                onpointerup={endCardResize}
                onpointercancel={cancelCardResize}
              ></button>
              <button
                type="button"
                class="bento-handle bento-handle--bottom"
                tabindex={-1}
                aria-hidden="true"
                onpointerdown={(e) => startCardResize(e, card, "bottom")}
                onpointermove={moveCardResize}
                onpointerup={endCardResize}
                onpointercancel={cancelCardResize}
              ></button>
              <button
                type="button"
                class="bento-handle bento-handle--corner"
                aria-label={`Resize ${card.title} (${formatBentoLabel(size, boardCols)}). Drag or use arrow keys, press R to reset.`}
                title={`Drag to resize (${formatBentoLabel(size, boardCols)})`}
                onpointerdown={(e) => startCardResize(e, card, "both")}
                onpointermove={moveCardResize}
                onpointerup={endCardResize}
                onpointercancel={cancelCardResize}
                onkeydown={(e) => onResizeHandleKeydown(e, card)}
              ></button>
            {/if}
          </li>
        {/each}
      </ol>
    {/if}
  </div>
</aside>

{#if fullscreenCard}
  <div class="artifact-fullscreen" role="dialog" aria-modal="true" aria-label={fullscreenCard.title}>
    <header class="artifact-fullscreen__head">
      <span class="artifact-card__icon">{@render kindIcon(fullscreenCard.kind)}</span>
      <strong>{fullscreenCard.title}</strong>
      <span class="artifact-card__kind">{fullscreenCard.kind}</span>
      <button type="button" class="artifact-add-btn" onclick={() => { fullscreenCardId = null; }}>
        Close (Esc)
      </button>
    </header>
    <div class="artifact-fullscreen__body">
      {@render cardBody(fullscreenCard, true)}
    </div>
  </div>
{/if}

<style>
  .artifact-drawer__scrim {
    position: fixed;
    inset: 0;
    z-index: 38;
    border: 0;
    padding: 0;
    background: rgb(0 0 0 / 0.34);
    backdrop-filter: blur(2px);
    -webkit-backdrop-filter: blur(2px);
  }
  .artifact-drawer {
    position: fixed;
    z-index: 39;
    top: var(--appbar-height, 52px);
    right: 0;
    bottom: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg-alt);
    color: var(--fg);
    border-left: 1px solid var(--line);
    transform: translateX(100%);
    transition: transform 280ms cubic-bezier(0.32, 0.72, 0, 1);
  }
  .artifact-drawer[data-open="1"] {
    transform: translateX(0);
  }
  .artifact-drawer[data-overlaying="1"] {
    z-index: 44;
    box-shadow: -12px 0 32px rgb(0 0 0 / 0.16);
  }
  .artifact-drawer[data-resizing="1"] {
    transition: none;
    user-select: none;
  }
  .artifact-drawer__head-actions {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }
  @media (prefers-reduced-motion: reduce) {
    .artifact-drawer { transition: none; }
  }
  .artifact-drawer__edge {
    position: absolute;
    top: 0;
    bottom: 0;
    left: -4px;
    width: 8px;
    cursor: col-resize;
    z-index: 5;
  }
  .artifact-drawer__edge:hover::after,
  .artifact-drawer[data-resizing="1"] .artifact-drawer__edge::after {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    left: 3px;
    width: 2px;
    background: var(--brand);
    opacity: 0.7;
  }
  .artifact-drawer__header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 12px 8px;
    border-bottom: 1px solid var(--line);
    flex: none;
  }
  .artifact-drawer__title {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--fg);
  }
  .artifact-drawer__count {
    font-size: 11px;
    font-weight: 500;
    color: var(--fg-mut);
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 999px;
    padding: 0 6px;
    line-height: 17px;
  }
  .artifact-drawer__icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--fg-mut);
    cursor: pointer;
  }
  .artifact-drawer__icon-btn:hover {
    background: var(--bg);
    color: var(--fg);
  }
  .artifact-drawer__toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 8px 12px;
    border-bottom: 1px solid var(--line);
    flex: none;
  }
  .artifact-add-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 9px;
    border-radius: 7px;
    border: 1px solid var(--line);
    background: var(--bg);
    color: var(--fg);
    font-size: 11.5px;
    font-weight: 500;
    cursor: pointer;
    line-height: 1.3;
  }
  .artifact-add-btn:hover:not(:disabled),
  .artifact-add-btn[data-active="1"] {
    border-color: var(--fg-mut);
  }
  .artifact-add-btn:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .artifact-add-btn--ghost {
    margin-left: auto;
    background: transparent;
    color: var(--fg-mut);
  }
  .artifact-picker {
    padding: 8px 12px 10px;
    border-bottom: 1px solid var(--line);
    background: var(--bg);
    display: flex;
    flex-direction: column;
    gap: 8px;
    flex: none;
  }
  .artifact-picker__create {
    display: flex;
    gap: 6px;
  }
  .artifact-picker__create input {
    flex: 1;
    min-width: 0;
    padding: 5px 8px;
    border-radius: 6px;
    border: 1px solid var(--line);
    background: var(--bg-alt);
    color: var(--fg);
    font-size: 12px;
  }
  .artifact-picker__create button {
    padding: 5px 10px;
    border-radius: 6px;
    border: 1px solid var(--line);
    background: var(--bg-alt);
    color: var(--fg);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
  }
  .artifact-picker__err {
    margin: 0;
    font-size: 11.5px;
    color: #ef4444;
  }
  .artifact-picker__empty {
    margin: 0;
    font-size: 12px;
    color: var(--fg-mut);
  }
  .artifact-picker__list {
    list-style: none;
    margin: 0;
    padding: 0;
    max-height: 168px;
    overflow: auto;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .artifact-picker__list button {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 5px 8px;
    border: 1px solid transparent;
    border-radius: 6px;
    background: transparent;
    color: var(--fg);
    font-size: 12px;
    text-align: left;
    cursor: pointer;
  }
  .artifact-picker__list button:hover {
    background: var(--bg-alt);
    border-color: var(--line);
  }
  .artifact-picker__meta {
    font-size: 10.5px;
    color: var(--fg-mut);
    flex: none;
  }
  .artifact-drawer__scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 10px;
  }
  .artifact-empty {
    border: 1px dashed var(--line);
    border-radius: 10px;
    padding: 20px 16px;
    text-align: center;
    color: var(--fg-mut);
    font-size: 12.5px;
  }
  .artifact-empty__title {
    margin: 0;
    font-weight: 600;
    color: var(--fg);
  }
  .artifact-empty__hint {
    margin: 6px 0 12px;
    line-height: 1.45;
  }
  .artifact-empty__actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
  }
  .artifact-board {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(var(--board-cols, 1), minmax(0, 1fr));
    grid-auto-rows: 36px;
    grid-auto-flow: dense;
    gap: 8px;
  }
  .artifact-card {
    position: relative;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--bg);
    overflow: hidden;
  }
  .artifact-card[data-drag-over="1"] {
    outline: 2px solid var(--brand);
    outline-offset: -2px;
  }
  .artifact-card[data-dragging="1"] {
    opacity: 0.45;
  }
  .artifact-card[data-resizing="1"] {
    outline: 2px solid var(--brand);
    outline-offset: -1px;
    z-index: 4;
  }
  .artifact-card__head {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 8px;
    border-bottom: 1px solid var(--line);
    background: var(--bg-alt);
    flex: none;
    min-height: 34px;
  }
  .artifact-card[data-collapsed="1"] .artifact-card__head {
    border-bottom: 0;
    flex: 1;
  }
  .artifact-card__grip {
    display: inline-flex;
    color: var(--fg-mut);
    opacity: 0.55;
    cursor: grab;
    flex: none;
  }
  .artifact-card__icon {
    display: inline-flex;
    color: var(--fg-mut);
    flex: none;
  }
  .artifact-card__name {
    font-size: 12px;
    font-weight: 600;
    color: var(--fg);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
    flex: 1;
  }
  .artifact-card__kind {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--fg-mut);
    padding: 1px 5px;
    border-radius: 4px;
    border: 1px solid var(--line);
    flex: none;
  }
  .artifact-card__actions {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex: none;
  }
  .artifact-card__btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--fg-mut);
    cursor: pointer;
    text-decoration: none;
  }
  .artifact-card__btn:hover {
    background: var(--bg);
    color: var(--fg);
  }
  .artifact-card__body {
    flex: 1;
    min-height: 0;
    position: relative;
    overflow: hidden;
    background: var(--bg);
  }
  .artifact-card__frame {
    display: block;
    width: 100%;
    height: 100%;
    border: 0;
    background: var(--bg);
  }
  .artifact-card__frame[data-dragging="1"] {
    pointer-events: none;
  }
  .artifact-card__terminal {
    width: 100%;
    height: 100%;
    overflow: auto;
    display: flex;
    flex-direction: column;
  }
  .artifact-card__terminal :global(.inline-terminal) {
    margin: 0;
    border: 0;
    border-radius: 0;
    min-width: 0;
    flex: 1;
    display: flex;
    flex-direction: column;
  }
  .artifact-card__terminal :global(.term-bar) {
    padding: 4px 8px;
    font-size: 11px;
  }
  .artifact-card__terminal :global(.term-bar .term-btn:last-child) {
    display: none;
  }
  .artifact-card__terminal :global(.term-host) {
    flex: 1;
    min-width: 0;
    min-height: 120px;
  }
  .artifact-card__media {
    width: 100%;
    height: 100%;
    overflow: auto;
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px;
  }
  .artifact-card__media img {
    width: 100%;
    height: auto;
    border-radius: 6px;
    border: 1px solid var(--line);
  }
  .artifact-card__url {
    font-size: 11px;
    color: var(--fg-mut);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .artifact-card__fallback {
    display: grid;
    place-items: center;
    height: 100%;
    padding: 12px;
    font-size: 12px;
    color: var(--fg-mut);
    text-align: center;
  }
  .artifact-size-pill {
    position: absolute;
    right: 10px;
    bottom: 10px;
    z-index: 6;
    padding: 2px 7px;
    border-radius: 999px;
    background: var(--fg);
    color: var(--bg);
    font-size: 10.5px;
    font-weight: 600;
    pointer-events: none;
  }
  .bento-handle {
    position: absolute;
    border: 0;
    padding: 0;
    background: transparent;
    z-index: 4;
  }
  .bento-handle--right {
    top: 34px;
    right: 0;
    bottom: 14px;
    width: 8px;
    cursor: ew-resize;
  }
  .bento-handle--bottom {
    left: 10px;
    right: 14px;
    bottom: 0;
    height: 8px;
    cursor: ns-resize;
  }
  .bento-handle--corner {
    right: 0;
    bottom: 0;
    width: 16px;
    height: 16px;
    cursor: nwse-resize;
  }
  .bento-handle--corner::after {
    content: "";
    position: absolute;
    right: 4px;
    bottom: 4px;
    width: 6px;
    height: 6px;
    border-right: 1.5px solid var(--fg-mut);
    border-bottom: 1.5px solid var(--fg-mut);
    opacity: 0.45;
    border-radius: 0 0 2px 0;
  }
  .artifact-card:hover .bento-handle--corner::after,
  .bento-handle--corner:focus-visible::after {
    opacity: 0.95;
  }
  .artifact-fullscreen {
    position: fixed;
    inset: 0;
    z-index: 70;
    display: flex;
    flex-direction: column;
    background: var(--bg);
    color: var(--fg);
  }
  .artifact-fullscreen__head {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 14px;
    border-bottom: 1px solid var(--line);
    background: var(--bg-alt);
    flex: none;
  }
  .artifact-fullscreen__head strong {
    font-size: 13px;
    margin-right: auto;
  }
  .artifact-fullscreen__body {
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }
</style>
