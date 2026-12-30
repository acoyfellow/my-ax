<script lang="ts">
  import SessionSignalDot from "./SessionSignal.svelte";
  import { onMount, tick } from "svelte";
  import { sessionState } from "@my-ax/store";
  import Terminal from "./Terminal.svelte";
  import { hostContextAction } from "./host-context";
  import { ARTIFACT_UPDATED, onOwnerEvent, PERSONAL_APP_UPDATED, SESSION_CANVAS_CHANGED } from "./owner-live";
  import { OPEN_LINK_EVENT, type OpenLinkDetail } from "./link-open-client";
  import { cardPopOutTarget, listExternalScreens, popOutCanvasCard, supportsMultiScreenPlacement, type ScreenOption } from "./card-popout";
  import { installWidgetPwa } from "./pwa-launch";
  import { LIVE_PAGE_SANDBOX } from "../live-page";
  import { installLivePageHost } from "./live-page-host";
  import { BLOODTERM_PATH, isBloodtermCard } from "../bloodterm-card";
  const WORK_BLOODTERM_PATH = "/api/machinectl/bloodterm/work/";
  async function resolveBloodtermUrl(): Promise<string> {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 1800);
      const res = await fetch(`${WORK_BLOODTERM_PATH}healthz`, { credentials: "include", signal: ctrl.signal });
      clearTimeout(t);
      if (res.ok) return WORK_BLOODTERM_PATH;
    } catch {}
    return BLOODTERM_PATH;
  }
  import { BROWSER_CARD_ID, BROWSER_ENGINES, browserCard, browserEngineOf, browserUrlOf, firefoxScreenSrc, withBrowserEngine, type BrowserEngine } from "../browser-engine";
  import { optionalBrowserUrl } from "../computer-browser";
  import { focusPaneContent, isMacPlatform, paneAfterMove, paneKeyLabel, paneKeysInFrame, paneMoveForKey, panesOnScreen } from "./canvas-pane-switch";
  import { installWidgetRuntimeHost } from "./widget-runtime-host";
  import {
    ARTIFACT_PANEL_DEFAULT_WIDTH,
    ARTIFACT_PANEL_LAYOUT_KEY,
    artifactBoardColumnsForWidth,
    artifactDockReservation,
    canDockArtifactPanel,
    clampArtifactPanelWidth,
    maxArtifactPanelWidth,
    parseArtifactPanelLayout,
  } from "./artifact-drawer-layout";
  import {
    addCanvasCard,
    defaultCanvasCardSize,
    effectiveCanvasCardStatus,
    groupAndSortCanvasCards,
    nextTerminalCardId,
    removeCanvasCard,
    reorderCanvasCards,
    sanitizeCanvasCards,
    updateCanvasCard,
    type CanvasCard,
    type CanvasCardKind,
    type CanvasSortMode,
  } from "../canvas-board";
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
  import { CANVAS_ROW_GAP_PX, computeCanvasCardLayout } from "./canvas-card-layout";
  import {
    extractMissionIdFromCard,
    missionBoardCardIds,
    missionStatusPresentation,
    type MissionStatusPresentation,
  } from "./mission-card-status";

  interface ComputerOption {
    computer_id: string;
    title: string;
    updated_at?: string;
  }

  interface WidgetOption {
    id: string;
    kind: string;
    title: string;
    session_id?: string;
    updated_at?: string;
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

  let cards = $state<CanvasCard[]>([]);
  let computers = $state<ComputerOption[]>([]);
  let libraryWidgets = $state<WidgetOption[]>([]);
  let loading = $state(false);

  let picker = $state<"computer" | "widget" | null>(null);
  let addMenuOpen = $state(false);
  let addMenuQuery = $state("");
  const filteredPersonalApps = $derived.by(() => {
    const q = addMenuQuery.trim().toLowerCase();
    if (!q) return personalApps;
    return personalApps.filter((p) => p.title.toLowerCase().includes(q) || p.slug.toLowerCase().includes(q) || (p.description || "").toLowerCase().includes(q));
  });
  const filteredMissions = $derived.by(() => {
    const q = addMenuQuery.trim().toLowerCase();
    if (!q) return missions;
    return missions.filter((m) => m.title.toLowerCase().includes(q) || m.status.toLowerCase().includes(q));
  });
  let personalApps = $state<Array<{ slug: string; title: string; description: string; liveUrl: string; pwaUrl: string }>>([]);
  let personalAppsLoaded = false;
  let missions = $state<Array<{ id: string; title: string; status: string; ticksUsed: number; maxTicks: number; boardUrl: string }>>([]);
  let missionsInFlight: Promise<void> | null = null;
  const missionCardIdsKey = $derived(missionBoardCardIds(cards).sort().join(","));
  const missionStatusById = $derived(new Map(missions.map((item) => [item.id, item.status])));

  function missionPresentationForCard(card: CanvasCard): MissionStatusPresentation | null {
    const missionId = extractMissionIdFromCard(card);
    if (!missionId) return null;
    return missionStatusPresentation(missionStatusById.get(missionId));
  }

  async function loadMissions() {
    if (missionsInFlight) return missionsInFlight;
    const req = (async () => {
      try {
        const res = await fetch("/api/missions", { headers: { accept: "application/json" } });
        if (!res.ok) return;
        const body = (await res.json()) as { result?: { missions?: typeof missions } };
        if (Array.isArray(body?.result?.missions)) {
          missions = body.result.missions;
        }
      } catch {} finally {
        if (missionsInFlight === req) missionsInFlight = null;
      }
    })();
    missionsInFlight = req;
    return req;
  }

  function addMissionCard(item: { id: string; title: string; boardUrl: string }) {
    addMenuOpen = false;
    const next = addCanvasCard(
      { cards },
      {
        id: `mission:${item.id}`,
        kind: "app",
        title: `Mission: ${item.title}`,
        url: item.boardUrl,
        size: defaultCanvasCardSize("app"),
      },
    );
    cards = next.cards;
    void commitCards(activeSessionId, next.cards);
  }

  async function loadPersonalApps() {
    try {
      const res = await fetch("/api/personal-apps", { headers: { accept: "application/json" } });
      if (!res.ok) return;
      const body = (await res.json()) as { result?: { apps?: typeof personalApps } };
      if (Array.isArray(body?.result?.apps)) {
        personalApps = body.result.apps;
        personalAppsLoaded = true;
      }
    } catch {}
  }

  function addPersonalAppCard(appItem: { slug: string; title: string; liveUrl: string }) {
    addMenuOpen = false;
    const next = addCanvasCard(
      { cards },
      {
        id: `papp:${appItem.slug}`,
        kind: "app",
        title: appItem.title,
        url: appItem.liveUrl,
        size: defaultCanvasCardSize("app"),
      },
    );
    cards = next.cards;
    void commitCards(activeSessionId, next.cards);
  }

  function personalAppPwaHref(card: CanvasCard): string | null {
    if (card.kind !== "app" || typeof card.url !== "string") return null;
    const match = /^\/p\/([a-z0-9][a-z0-9-]{0,62})\/live\/?$/i.exec(card.url);
    return match ? `/p/${match[1]}` : null;
  }
  let newComputerName = $state("");
  let creatingComputer = $state(false);
  let browserUrlDrafts = $state<Record<string, string>>({});
  let browserBusy = $state<Record<string, boolean>>({});
  let browserErrors = $state<Record<string, string | null>>({});
  let browserPendingBoot = $state<Record<string, boolean>>({});
  let chromiumStarting = $state<Record<string, boolean>>({});
  // By Browser Run session, because card ids repeat between chats.
  let liveViewUrls = $state<Record<string, string>>({});
  let liveViewLoading = $state<Record<string, boolean>>({});

  async function ensureLiveViewUrl(card: CanvasCard, force = false) {
    const live = card.liveSessionId;
    if (!live) return;
    if (!force && (liveViewUrls[live] || liveViewLoading[live])) return;
    const fail = (message: string) => {
      if (cards.some((c) => c.id === card.id && c.liveSessionId === live)) browserErrors = { ...browserErrors, [card.id]: message };
    };
    liveViewLoading = { ...liveViewLoading, [live]: true };
    browserErrors = { ...browserErrors, [card.id]: null };
    try {
      const res = await fetch(`/api/browser/sessions/${encodeURIComponent(live)}/live-view?mode=tab`, {
        credentials: "include",
      });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; result?: { liveViewUrl?: string; url?: string }; error?: { message?: string } } | null;
      if (!res.ok || !body?.ok || !body.result?.liveViewUrl) {
        fail(body?.error?.message || `Live View unavailable (HTTP ${res.status})`);
        return;
      }
      liveViewUrls = { ...liveViewUrls, [live]: body.result.liveViewUrl };
      if (body.result.url && !browserUrlDrafts[card.id]) {
        browserUrlDrafts = { ...browserUrlDrafts, [card.id]: body.result.url };
      }
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
    } finally {
      liveViewLoading = { ...liveViewLoading, [live]: false };
    }
  }

  async function navigateLiveSession(card: CanvasCard, targetUrl: string) {
    const live = card.liveSessionId;
    const sessionId = activeSessionId;
    if (!live || !targetUrl.trim()) return;
    const current = () => sessionId === activeSessionId && cards.some((c) => c.id === card.id && c.liveSessionId === live);
    browserBusy = { ...browserBusy, [card.id]: true };
    browserErrors = { ...browserErrors, [card.id]: null };
    try {
      const url = optionalBrowserUrl(targetUrl) ?? targetUrl.trim();
      const res = await fetch(`/api/browser/sessions/${encodeURIComponent(live)}/navigate`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; error?: { message?: string } } | null;
      if (!current()) return;
      if (!res.ok || !body?.ok) {
        browserErrors = { ...browserErrors, [card.id]: body?.error?.message || `Navigate failed (HTTP ${res.status})` };
        return;
      }
      browserUrlDrafts = { ...browserUrlDrafts, [card.id]: url };
      void commitCards(sessionId, cards.map((c) => (c.id === card.id ? { ...c, url } : c)));
      if (!liveViewUrls[live]) void ensureLiveViewUrl(card, true);
    } catch (err) {
      if (current()) browserErrors = { ...browserErrors, [card.id]: err instanceof Error ? err.message : String(err) };
    } finally {
      browserBusy = { ...browserBusy, [card.id]: false };
    }
  }

  $effect(() => {
    for (const c of cards) {
      if (c.kind === "browser" && c.liveSessionId && !c.collapsed && !liveViewUrls[c.liveSessionId] && !liveViewLoading[c.liveSessionId] && !browserErrors[c.id]) {
        void ensureLiveViewUrl(c);
      }
    }
  });
  let frameState = $state<Record<string, "loading" | "loaded" | "slow">>({});
  let frameNonce = $state<Record<string, number>>({});
  const frameTimers = new Map<string, ReturnType<typeof setTimeout>>();

  function trackFrameStart(cardId: string) {
    if (frameState[cardId] === "loaded") return;
    frameState = { ...frameState, [cardId]: "loading" };
    const existing = frameTimers.get(cardId);
    if (existing) clearTimeout(existing);
    frameTimers.set(cardId, setTimeout(() => {
      if (frameState[cardId] !== "loaded") {
        frameState = { ...frameState, [cardId]: "slow" };
      }
    }, 10_000));
  }
  function trackFrameLoaded(cardId: string) {
    const existing = frameTimers.get(cardId);
    if (existing) { clearTimeout(existing); frameTimers.delete(cardId); }
    frameState = { ...frameState, [cardId]: "loaded" };
  }
  function reloadFrame(cardId: string) {
    if (cardId === KITESURF_CARD_ID) {
      const url = cards.find((c) => c.id === cardId)?.url;
      if (url) void loadPagePicture(url);
      return;
    }
    frameNonce = { ...frameNonce, [cardId]: (frameNonce[cardId] ?? 0) + 1 };
    frameState = { ...frameState, [cardId]: "loading" };
    trackFrameStart(cardId);
  }
  function cardLiveRev(card: CanvasCard): string {
    const nonce = frameNonce[card.id] ?? 0;
    const parts: string[] = [];
    if (card.kind === "widget" && card.artifactId && artifactHashes[card.artifactId]) {
      parts.push(artifactHashes[card.artifactId]!);
    }
    if (card.updatedAt) parts.push(card.updatedAt);
    if (cardDates[card.id]) parts.push(cardDates[card.id]!);
    if (nonce) parts.push(String(nonce));
    return parts.join("|");
  }
  function withLiveRevision(rawUrl: string, rev: string): string {
    if (!rev) return rawUrl;
    const sep = rawUrl.includes("?") ? "&" : "?";
    return `${rawUrl}${sep}_r=${encodeURIComponent(rev)}`;
  }
  let pickerError = $state<string | null>(null);

  let fullscreenCardId = $state<string | null>(null);
  let screenPickerFor = $state<string | null>(null);
  let availableScreens = $state<ScreenOption[]>([]);
  let dragId = $state<string | null>(null);
  let dragOverId = $state<string | null>(null);
  let cardResize = $state<BentoResizeState>(INITIAL_BENTO_RESIZE_STATE);
  let cardHeightDrag = $state<{
    cardId: string;
    pointerId: number;
    startY: number;
    startHeightPx: number;
    currentHeightPx: number;
  } | null>(null);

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
  const fullscreenCard = $derived(cards.find((c) => c.id === fullscreenCardId) ?? null);
  const interactionBusy = $derived(panelResizing || dragId !== null || cardResize.phase === "dragging");

  function persistPanelLayout() {
    try {
      const serialized = JSON.stringify({ open, width, maximized });
      if (localStorage.getItem(ARTIFACT_PANEL_LAYOUT_KEY) === serialized) return;
      localStorage.setItem(ARTIFACT_PANEL_LAYOUT_KEY, serialized);
    } catch {}
  }

  function toggleMaximize() {
    maximized = !maximized;
    persistPanelLayout();
  }

  let saveSeq = 0;
  async function commitCards(sessionId: string | null, nextCards: readonly CanvasCard[]) {
    const clean = sanitizeCanvasCards(nextCards);
    cards = clean;
    // Saving before the board has loaded would replace it with these cards alone.
    if (!sessionId || boardLoadedFor !== sessionId) return;
    const seq = ++saveSeq;
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/canvas`, {
        method: "PUT",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          cards: clean.map((card) => ({
            ...card,
            size: formatBentoSpec(card.size),
          })),
        }),
      });
      if (seq !== saveSeq || sessionId !== activeSessionId) return;
      if (response.ok) {
        const body = (await response.json().catch(() => null)) as { result?: { cards?: unknown } } | null;
        if (Array.isArray(body?.result?.cards)) {
          cards = sanitizeCanvasCards(body.result.cards);
        }
      }
    } catch {}
  }

  function effectiveCardSize(card: CanvasCard): BentoSize {
    if (cardResize.phase === "dragging" && cardResize.sessionId === card.id) {
      return cardResize.preview;
    }
    if (card.collapsed) {
      return { cols: card.size.cols, rows: 1, full: card.size.full };
    }
    return card.size;
  }

  let fetchEpoch = 0;
  const CANVAS_SORT_KEY = "my-ax:canvas-sort";
  function readSavedSort(): CanvasSortMode {
    if (typeof localStorage === "undefined") return "newest";
    const v = localStorage.getItem(CANVAS_SORT_KEY);
    return v === "kind" || v === "status" || v === "newest" ? v : "newest";
  }

  let sortMode = $state<CanvasSortMode>(readSavedSort());
  let earlierOpen = $state(false);
  let menuCardId = $state<string | null>(null);
  let undoNotice = $state<{ text: string; restore: () => void } | null>(null);
  let undoTimer: ReturnType<typeof setTimeout> | null = null;
  let clockNowMs = $state(Date.now());

  function setSortMode(next: CanvasSortMode) {
    sortMode = next;
    menuCardId = null;
    if (typeof localStorage !== "undefined") {
      try { localStorage.setItem(CANVAS_SORT_KEY, next); } catch {}
    }
  }

  function showUndo(text: string, restore: () => void) {
    if (undoTimer) clearTimeout(undoTimer);
    undoNotice = { text, restore };
    undoTimer = setTimeout(() => {
      undoNotice = null;
      undoTimer = null;
    }, 8_000);
  }

  let artifactHashes = $state<Record<string, string>>({});
  let cardDates = $state<Record<string, string>>({});
  let cardMissionStatuses = $state<Record<string, string>>({});

  const mergedMissionStatuses = $derived.by(() => {
    const out: Record<string, string> = { ...cardMissionStatuses };
    for (const card of cards) {
      const mid = extractMissionIdFromCard(card);
      if (mid && missionStatusById.has(mid)) {
        out[card.id] = missionStatusById.get(mid)!;
      }
    }
    return out;
  });

  const groupedCards = $derived(
    groupAndSortCanvasCards(cards, sortMode, clockNowMs, cardDates, mergedMissionStatuses),
  );
  const paneOrder = $derived(panesOnScreen(groupedCards, earlierOpen));

  function kindLabel(card: CanvasCard): string {
    if (extractMissionIdFromCard(card)) return "Mission";
    switch (card.kind) {
      case "app":
      case "mcp_app":
        return "App";
      case "widget":
        return "Widget";
      case "browser":
        return "Browser";
      case "embed":
        return "Preview";
      case "computer":
        return "Computer";
      case "terminal":
        return "Terminal";
    }
  }

  function tinyKindTag(card: CanvasCard): string {
    if (extractMissionIdFromCard(card)) return "mission";
    switch (card.kind) {
      case "app":
      case "mcp_app":
        return "app";
      case "widget":
        return "widget";
      case "browser":
        return "web";
      case "embed":
        return "preview";
      case "computer":
        return "mac";
      case "terminal":
        return "term";
    }
  }

  function cardUpdatedIso(card: CanvasCard): string | undefined {
    const a = card.updatedAt;
    const b = cardDates[card.id];
    if (a && b) return a >= b ? a : b;
    return a ?? b;
  }

  let lastMetaSyncMs = 0;
  async function syncCanvasMetaQuietly(sessionId: string | null) {
    if (!sessionId) return;
    const now = Date.now();
    if (now - lastMetaSyncMs < 8_000) return;
    lastMetaSyncMs = now;
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/canvas`, { credentials: "include" });
      if (!response.ok || sessionId !== activeSessionId) return;
      const body = (await response.json().catch(() => null)) as {
        result?: {
          artifactHashes?: Record<string, string>;
          cardDates?: Record<string, string>;
          missionStatuses?: Record<string, string>;
        };
      } | null;
      if (!body?.result || sessionId !== activeSessionId) return;
      if (body.result.artifactHashes && typeof body.result.artifactHashes === "object") {
        artifactHashes = { ...artifactHashes, ...body.result.artifactHashes };
      }
      if (body.result.cardDates && typeof body.result.cardDates === "object") {
        cardDates = { ...cardDates, ...body.result.cardDates };
      }
      if (body.result.missionStatuses && typeof body.result.missionStatuses === "object") {
        cardMissionStatuses = { ...cardMissionStatuses, ...body.result.missionStatuses };
      }
    } catch {}
  }

  function formatRelativeAge(iso: string | undefined): string {
    if (!iso) return "";
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return "";
    const mins = Math.max(0, Math.round((clockNowMs - ts) / 60_000));
    if (mins < 1) return "now";
    if (mins < 60) return `${mins} min`;
    const hours = Math.round(mins / 60);
    if (hours < 24) return `${hours} h`;
    return `${Math.round(hours / 24)} d`;
  }

  function cardSubtitle(card: CanvasCard, missionVis: MissionStatusPresentation | null): string {
    const eff = effectiveCanvasCardStatus(card, mergedMissionStatuses[card.id]);
    if (eff === "waiting") return card.statusText || "Waiting for you";
    if (eff === "checked") return card.statusText || "Checked";
    if (eff === "done") return card.statusText || "Finished";
    if (missionVis) return missionVis.pillLabel;
    return card.statusText || kindLabel(card);
  }

  function widgetCardPreviewSrc(artifactId: string): string {
    if (typeof window !== "undefined") installWidgetRuntimeHost(window);
    const hash = artifactHashes[artifactId];
    return `/api/artifacts/${encodeURIComponent(artifactId)}/preview?inline=1&shared=1&rt=4${hash ? `&v=${encodeURIComponent(hash)}` : ""}`;
  }
  let boardLoadedFor: string | null = null;
  let boardLoading: Promise<void> = Promise.resolve();

  async function loadSessionCanvas(sessionId: string | null) {
    const epoch = ++fetchEpoch;
    boardLoadedFor = null;
    picker = null;
    addMenuOpen = false;
    pickerError = null;
    fullscreenCardId = null;

    menuCardId = null;
    earlierOpen = false;
    undoNotice = null;
    clockNowMs = Date.now();
    chromiumStarts.clear();
    chromiumStarting = {};
    browserPendingBoot = {};
    browserErrors = {};
    browserUrlDrafts = {};

    if (!sessionId) {
      cards = [];
      artifactHashes = {};
      cardDates = {};
      cardMissionStatuses = {};
      loading = false;
      return;
    }

    loading = true;
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/canvas`, {
        credentials: "include",
      });
      if (epoch !== fetchEpoch) return;
      if (!response.ok) {
        cards = [];
        artifactHashes = {};
        cardDates = {};
        cardMissionStatuses = {};
        return;
      }
      const body = (await response.json().catch(() => null)) as {
        result?: {
          cards?: unknown;
          artifactHashes?: Record<string, string>;
          cardDates?: Record<string, string>;
          missionStatuses?: Record<string, string>;
        };
      } | null;
      if (epoch !== fetchEpoch) return;
      cards = sanitizeCanvasCards(body?.result?.cards);
      if (Array.isArray(body?.result?.cards)) boardLoadedFor = sessionId;
      artifactHashes = body?.result?.artifactHashes && typeof body.result.artifactHashes === "object" ? body.result.artifactHashes : {};
      cardDates = body?.result?.cardDates && typeof body.result.cardDates === "object" ? body.result.cardDates : {};
      cardMissionStatuses = body?.result?.missionStatuses && typeof body.result.missionStatuses === "object" ? body.result.missionStatuses : {};
    } catch {
      if (epoch === fetchEpoch) {
        cards = [];
        artifactHashes = {};
        cardDates = {};
        cardMissionStatuses = {};
      }
    } finally {
      if (epoch === fetchEpoch) loading = false;
    }
  }

  async function openComputerPicker() {
    addMenuOpen = false;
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

  async function openWidgetPicker() {
    addMenuOpen = false;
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
        const rows = (body?.result?.artifacts ?? []).filter((a) => a.kind === "svelte");
        libraryWidgets = [...rows].sort((a, b) => {
          const aHere = a.session_id === activeSessionId ? 0 : 1;
          const bHere = b.session_id === activeSessionId ? 0 : 1;
          return aHere - bHere;
        });
      }
    } catch {}
  }

  function addLiveAppCard() {
    if (!activeSessionId) return;
    addMenuOpen = false;
    picker = null;
    const card: CanvasCard = {
      id: `app:${activeSessionId.slice(0, 8)}`,
      kind: "app",
      title: "Live App",
      url: `/api/sessions/${encodeURIComponent(activeSessionId)}/live/`,
      size: defaultCanvasCardSize("app"),
    };
    void commitCards(activeSessionId, addCanvasCard({ cards }, card).cards);
    open = true;
    persistPanelLayout();
  }

  function addTerminalCard() {
    if (!activeSessionId) return;
    addMenuOpen = false;
    picker = null;
    const next = nextTerminalCardId(cards);
    const card: CanvasCard = {
      id: next.id,
      kind: "terminal",
      title: next.title,
      size: defaultCanvasCardSize("terminal"),
    };
    void commitCards(activeSessionId, addCanvasCard({ cards }, card).cards);
    open = true;
    persistPanelLayout();
  }

  /** The Browser button: one card, on Chromium until the owner picks another engine for it. */
  async function openBrowserCard() {
    const sessionId = activeSessionId;
    if (!sessionId) return;
    addMenuOpen = false;
    await boardLoading;
    if (sessionId !== activeSessionId) return;
    const existing = cards.find((c) => c.id === BROWSER_CARD_ID);
    if (!existing) void commitCards(sessionId, addCanvasCard({ cards }, browserCard()).cards);
    else if (existing.archived) void commitCards(sessionId, updateCanvasCard({ cards }, BROWSER_CARD_ID, { archived: false }).state.cards);
    const card = cards.find((c) => c.id === BROWSER_CARD_ID);
    if (!card) return;
    const connected = card.liveSessionId && (liveViewUrls[card.liveSessionId] || !browserErrors[card.id]);
    if (browserEngineOf(card) === "chromium" && !connected && !chromiumStarting[card.id]) void startChromium(card, browserUrlOf(card, browserUrlDrafts[card.id]));
    await showPane(card.id);
  }

  function closeLiveSession(liveSessionId: string) {
    void fetch(`/api/browser/sessions/${encodeURIComponent(liveSessionId)}`, { method: "DELETE", credentials: "include" }).catch(() => {});
  }

  // The latest start per card. One that is no longer here was given up on, and closes its session when it arrives.
  const chromiumStarts = new Map<string, symbol>();

  function leaveChromium(card: CanvasCard) {
    chromiumStarts.delete(card.id);
    chromiumStarting = { ...chromiumStarting, [card.id]: false };
    if (card.kind === "browser" && card.liveSessionId) closeLiveSession(card.liveSessionId);
  }

  /** Puts the card on a new Browser Run session, closing the one it had. */
  async function startChromium(card: CanvasCard, url: string) {
    const sessionId = activeSessionId;
    if (!sessionId) return;
    leaveChromium(card);
    const start = Symbol();
    chromiumStarts.set(card.id, start);
    const wanted = () => chromiumStarts.get(card.id) === start && cards.some((c) => c.id === card.id);
    const put = (live?: string) => void commitCards(sessionId, cards.map((c) => (c.id === card.id ? withBrowserEngine(c, "chromium", url, live) : c)));
    const fail = (message: string) => {
      if (wanted()) browserErrors = { ...browserErrors, [card.id]: `Chromium could not start: ${message}` };
    };
    chromiumStarting = { ...chromiumStarting, [card.id]: true };
    browserErrors = { ...browserErrors, [card.id]: null };
    browserUrlDrafts = { ...browserUrlDrafts, [card.id]: url };
    put();
    try {
      const res = await fetch("/api/browser/sessions", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        result?: { sessionId?: string; liveViewUrl?: string; navigateError?: string };
        error?: { message?: string };
      } | null;
      const live = body?.result?.sessionId;
      if (!res.ok || !body?.ok || !live) {
        fail(body?.error?.message || `HTTP ${res.status}`);
        return;
      }
      if (!wanted()) {
        closeLiveSession(live);
        return;
      }
      if (body.result?.liveViewUrl) liveViewUrls = { ...liveViewUrls, [live]: body.result.liveViewUrl };
      if (body.result?.navigateError) browserErrors = { ...browserErrors, [card.id]: `Chromium could not open this page: ${body.result.navigateError}` };
      put(live);
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
    } finally {
      if (chromiumStarts.get(card.id) === start) {
        chromiumStarts.delete(card.id);
        chromiumStarting = { ...chromiumStarting, [card.id]: false };
      }
    }
  }

  /** A Firefox that is already awake may be on another page, so the page is opened as well as named in the frame address. */
  async function startFirefox(card: CanvasCard, url: string) {
    const next = withBrowserEngine(card, "firefox", url);
    browserPendingBoot = { ...browserPendingBoot, [card.id]: true };
    void commitCards(activeSessionId, cards.map((c) => (c.id === card.id ? withBrowserEngine(c, "firefox", url) : c)));
    try {
      await sendBrowserCommand(next, { action: "open", url });
    } finally {
      browserPendingBoot = { ...browserPendingBoot, [card.id]: false };
    }
  }

  function switchBrowserEngine(card: CanvasCard, engine: BrowserEngine, url = browserUrlOf(card, browserUrlDrafts[card.id])) {
    if (!activeSessionId || cardEngine(card) === engine) return;
    leaveChromium(card);
    browserErrors = { ...browserErrors, [card.id]: null };
    browserUrlDrafts = { ...browserUrlDrafts, [card.id]: url };
    const { [card.id]: _frame, ...frames } = frameState;
    frameState = frames;
    if (engine === "chromium") void startChromium({ ...card, liveSessionId: undefined }, url);
    else if (engine === "firefox") void startFirefox(card, url);
    else void commitCards(activeSessionId, cards.map((c) => (c.id === card.id ? withBrowserEngine(c, "bloodterm", url) : c)));
  }

  /** The Kitesurf card is a picture of a page until an engine is picked for it. */
  function showsPagePicture(card: CanvasCard): boolean {
    return card.id === KITESURF_CARD_ID && Boolean(card.url) && browserEngineOf(card) === "chromium"
      && !card.liveSessionId && !chromiumStarting[card.id] && !browserErrors[card.id];
  }

  function cardEngine(card: CanvasCard): BrowserEngine | null {
    return showsPagePicture(card) ? null : browserEngineOf(card);
  }

  /** Set once, not bound: a new address must not reload a screen that is already showing Firefox. */
  function firefoxScreen(frame: HTMLIFrameElement, card: CanvasCard) {
    frame.src = firefoxScreenSrc(card.computerId!, card.url);
  }

  const onMac = typeof navigator !== "undefined" && isMacPlatform(navigator.platform);
  let panelEl = $state<HTMLElement | null>(null);
  let lastPaneId: string | null = null;

  function currentPaneId(): string | null {
    if (fullscreenCardId) return fullscreenCardId;
    // A focused frame is the active element here, so this also covers typing inside a pane.
    return document.activeElement?.closest<HTMLElement>("[data-card-id]")?.dataset.cardId ?? lastPaneId;
  }

  async function showPane(id: string) {
    const card = cards.find((c) => c.id === id);
    if (!card) return;
    lastPaneId = id;
    menuCardId = null;
    addMenuOpen = false;
    picker = null;
    if (!open) {
      open = true;
      persistPanelLayout();
    }
    if (fullscreenCardId) fullscreenCardId = id;
    if (card.collapsed && activeSessionId) {
      void commitCards(activeSessionId, updateCanvasCard({ cards }, id, { collapsed: false }).state.cards);
    }
    await tick();
    const pane = fullscreenCardId
      ? document.querySelector<HTMLElement>(".artifact-fullscreen__body")
      : panelEl?.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(id)}"]`);
    if (!pane) return;
    pane.scrollIntoView({ block: "nearest" });
    if (!focusPaneContent(pane)) pane.querySelector<HTMLElement>(".artifact-card__main")?.focus({ preventScroll: true });
    // Terminals take the focus when they finish loading, and opening the drawer loads all of them.
    // Hold it on this pane until they are done or the owner does something.
    const owner = new AbortController();
    for (const type of ["keydown", "pointerdown"]) window.addEventListener(type, () => owner.abort(), { capture: true, signal: owner.signal });
    for (let tries = 0; tries < 30; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (owner.signal.aborted || lastPaneId !== id || !pane.isConnected) break;
      const held = document.activeElement;
      if (!held?.matches(".cloudterm-input, iframe") || !pane.contains(held)) focusPaneContent(pane);
    }
    owner.abort();
  }

  function onPaneKey(event: KeyboardEvent) {
    const move = paneMoveForKey(event, onMac);
    if (!move) return;
    const target = paneAfterMove(paneOrder, currentPaneId(), move);
    if (!target) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void showPane(target);
  }

  function paneKeys(frame: HTMLIFrameElement) {
    return paneKeysInFrame(frame, onPaneKey);
  }

  function attachComputerCard(comp: ComputerOption) {
    if (!activeSessionId) return;
    const card: CanvasCard = {
      id: `computer:${comp.computer_id}`,
      kind: "computer",
      title: comp.title || comp.computer_id,
      computerId: comp.computer_id,
      size: defaultCanvasCardSize("computer"),
    };
    void commitCards(activeSessionId, addCanvasCard({ cards }, card).cards);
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

  async function sendBrowserCommand(
    card: CanvasCard,
    payload: { action: "open" | "new_tab" | "back" | "forward" | "reload"; url?: string },
  ) {
    if (!card.computerId) return;
    const sessionId = activeSessionId;
    const current = () => sessionId === activeSessionId && cards.some((c) => c.id === card.id && !c.liveSessionId && c.computerId === card.computerId);
    browserBusy = { ...browserBusy, [card.id]: true };
    browserErrors = { ...browserErrors, [card.id]: null };
    try {
      const res = await fetch(`/api/computers/${encodeURIComponent(card.computerId)}/browser`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        result?: { url?: string };
        error?: { message?: string };
      } | null;
      if (!current()) return;
      if (!res.ok || !body?.ok) {
        browserErrors = { ...browserErrors, [card.id]: body?.error?.message || `Browser command failed (HTTP ${res.status})` };
        return;
      }
      const nextUrl = body.result?.url;
      if (nextUrl && activeSessionId) {
        browserUrlDrafts = { ...browserUrlDrafts, [card.id]: nextUrl };
        const nextCards = cards.map((c) => (c.id === card.id ? { ...c, url: nextUrl } : c));
        void commitCards(activeSessionId, nextCards);
      }
    } catch (err) {
      if (current()) browserErrors = { ...browserErrors, [card.id]: err instanceof Error ? err.message : String(err) };
    } finally {
      browserBusy = { ...browserBusy, [card.id]: false };
    }
  }

  async function attachLiveBrowserCard(computerId: string, initialUrl = "") {
    if (!activeSessionId) return;
    const slug = computerId.trim() || "browser";
    const trimmedUrl = initialUrl.trim();
    const card: CanvasCard = {
      id: `browser:${slug}`,
      kind: "browser",
      title: slug === "browser" ? "Browser" : `Browser (${slug})`,
      computerId: slug,
      ...(trimmedUrl ? { url: trimmedUrl } : {}),
      size: defaultCanvasCardSize("browser"),
    };
    if (trimmedUrl) {
      browserUrlDrafts = { ...browserUrlDrafts, [card.id]: trimmedUrl };
    }
    browserPendingBoot = { ...browserPendingBoot, [card.id]: true };
    void commitCards(activeSessionId, addCanvasCard({ cards }, card).cards);
    picker = null;
    try {
      await sendBrowserCommand(
        card,
        trimmedUrl ? { action: "open", url: trimmedUrl } : { action: "new_tab" },
      );
    } finally {
      browserPendingBoot = { ...browserPendingBoot, [card.id]: false };
    }
  }

  // ── chat links ──────────────────────────────────────────────────────
  const KITESURF_CARD_ID = "browser:kitesurf";
  type PagePicture = { url: string; src?: string; error?: string };
  let pagePicture = $state<PagePicture | null>(null);

  async function loadPagePicture(url: string) {
    const request: PagePicture = { url };
    pagePicture = request;
    let next: PagePicture;
    try {
      const res = await fetch("/api/browser/preview", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url, width: Math.min(1280, Math.max(390, boardEl?.clientWidth ?? 1000)), fullPage: true }),
      });
      const body = (await res.json().catch(() => null)) as { result?: { dataUrl?: string }; error?: { message?: string } } | null;
      next = res.ok && body?.result?.dataUrl
        ? { url, src: body.result.dataUrl }
        : { url, error: body?.error?.message || `Kitesurf could not open this page (HTTP ${res.status})` };
    } catch (err) {
      next = { url, error: err instanceof Error ? err.message : String(err) };
    }
    if (pagePicture?.url === url && !pagePicture.src) pagePicture = next;
  }

  $effect(() => {
    const card = open ? cards.find((c) => c.id === KITESURF_CARD_ID && !c.collapsed) : undefined;
    if (card?.url && card.url !== pagePicture?.url) void loadPagePicture(card.url);
  });

  /** One card per kind of browser, reused by every link so the board never fills up. */
  async function openLink({ url, mode }: OpenLinkDetail) {
    const sessionId = activeSessionId;
    if (!sessionId) return;
    if (!open) {
      open = true;
      persistPanelLayout();
    }
    await boardLoading;
    if (sessionId !== activeSessionId) return;
    const id = mode === "kitesurf" ? KITESURF_CARD_ID : "browser:browser";
    let existing = cards.find((c) => c.id === id);
    if (mode === "container") {
      if (existing?.liveSessionId) {
        void navigateLiveSession(existing, url);
      } else if (existing && browserEngineOf(existing) !== "firefox") {
        switchBrowserEngine(existing, "firefox", url);
      } else if (existing) {
        browserUrlDrafts = { ...browserUrlDrafts, [id]: url };
        const card = { ...existing, url, collapsed: false };
        void commitCards(sessionId, addCanvasCard({ cards }, card).cards);
        void sendBrowserCommand(card, { action: "open", url });
      } else {
        void attachLiveBrowserCard("browser", url);
      }
    } else {
      if (existing && !showsPagePicture(existing)) {
        leaveChromium(existing);
        browserErrors = { ...browserErrors, [id]: null };
        existing = withBrowserEngine(existing, "chromium", url);
        cards = cards.map((c) => (c.id === id ? existing! : c));
      }
      const card: CanvasCard = { size: defaultCanvasCardSize("browser"), ...existing, id, kind: "browser", title: new URL(url).hostname, url, collapsed: false };
      void commitCards(sessionId, addCanvasCard({ cards }, card).cards);
    }
    await tick();
    boardEl?.querySelector(`[data-card-id="${id}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  function attachWidgetCard(art: WidgetOption) {
    if (!activeSessionId) return;
    const card: CanvasCard = {
      id: `widget:${art.id}`,
      kind: "widget",
      title: art.title || "Widget",
      artifactId: art.id,
      size: defaultCanvasCardSize("widget"),
    };
    void commitCards(activeSessionId, addCanvasCard({ cards }, card).cards);
    picker = null;
  }

  function removeCard(card: CanvasCard) {
    if (!activeSessionId) return;
    const prevCards = cards;
    const sid = activeSessionId;
    menuCardId = null;
    if (fullscreenCardId === card.id) fullscreenCardId = null;
    leaveChromium(card);
    void commitCards(sid, removeCanvasCard({ cards }, card.id).state.cards);
    showUndo(`Removed ${card.title}.`, () => {
      undoNotice = null;
      void commitCards(sid, prevCards);
    });
  }

  function togglePin(card: CanvasCard) {
    if (!activeSessionId) return;
    menuCardId = null;
    const nextPinned = !card.pinned;
    const next = updateCanvasCard({ cards }, card.id, {
      pinned: nextPinned,
      ...(nextPinned ? { archived: false } : {}),
    }).state.cards;
    void commitCards(activeSessionId, next);
  }

  function toggleArchive(card: CanvasCard, isCurrentlyEarlier: boolean) {
    if (!activeSessionId) return;
    const prevCards = cards;
    const sid = activeSessionId;
    menuCardId = null;
    if (isCurrentlyEarlier) {
      const next = updateCanvasCard({ cards }, card.id, {
        archived: false,
        updatedAt: new Date().toISOString(),
      }).state.cards;
      clockNowMs = Date.now();
      void commitCards(sid, next);
      return;
    }
    const next = updateCanvasCard({ cards }, card.id, {
      archived: true,
      pinned: false,
      collapsed: true,
    }).state.cards;
    void commitCards(sid, next);
    showUndo(`${card.title} is in Earlier.`, () => {
      undoNotice = null;
      void commitCards(sid, prevCards);
    });
  }

  function clearAllCards() {
    if (!activeSessionId) return;
    addMenuOpen = false;
    picker = null;
    fullscreenCardId = null;
    void commitCards(activeSessionId, []);
  }

  async function handleCardPopOut(card: CanvasCard, event: MouseEvent) {
    event.stopPropagation();
    if (event.shiftKey && supportsMultiScreenPlacement()) {
      const screens = await listExternalScreens();
      if (screens.length > 1) {
        availableScreens = screens;
        screenPickerFor = screenPickerFor === card.id ? null : card.id;
        return;
      }
    }
    screenPickerFor = null;
    await popOutCanvasCard(card);
  }

  async function sendCardToScreen(card: CanvasCard, screen: ScreenOption) {
    screenPickerFor = null;
    await popOutCanvasCard(card, { screen });
  }

  function handleWidgetInstall(artifactId: string, event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    void installWidgetPwa(artifactId, typeof location !== "undefined" ? location.origin : "");
  }

  function toggleCollapse(card: CanvasCard) {
    if (!activeSessionId) return;
    menuCardId = null;
    const next = updateCanvasCard({ cards }, card.id, { collapsed: !card.collapsed }).state.cards;
    void commitCards(activeSessionId, next);
  }

  function onCardDragStart(event: DragEvent, card: CanvasCard) {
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

  function onCardDragOver(event: DragEvent, card: CanvasCard) {
    if (!dragId || dragId === card.id) return;
    event.preventDefault();
    dragOverId = card.id;
  }

  function onCardDrop(event: DragEvent, target: CanvasCard) {
    event.preventDefault();
    const fromId = dragId;
    dragId = null;
    dragOverId = null;
    if (!fromId || fromId === target.id || !activeSessionId) return;
    const ids = cards.map((c) => c.id);
    const fromIdx = ids.indexOf(fromId);
    const toIdx = ids.indexOf(target.id);
    if (fromIdx < 0 || toIdx < 0) return;
    ids.splice(fromIdx, 1);
    ids.splice(toIdx, 0, fromId);
    void commitCards(activeSessionId, reorderCanvasCards({ cards }, ids).cards);
  }

  function onCardDragEnd() {
    dragId = null;
    dragOverId = null;
  }

  function startCardResize(event: PointerEvent, card: CanvasCard, axis: BentoResizeAxis) {
    if (event.button !== 0) return;
    if (card.collapsed && axis !== "right") return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget as HTMLElement | null;
    target?.setPointerCapture?.(event.pointerId);
    const listRect = boardEl?.getBoundingClientRect();
    const cols = boardCols;
    const colWidth = listRect ? (listRect.width - CANVAS_ROW_GAP_PX * Math.max(0, cols - 1)) / cols : 180;
    const cardEl = target?.closest<HTMLElement>(".artifact-card");
    const measuredHeight = Math.max(120, Math.round(cardEl?.getBoundingClientRect().height ?? card.heightPx ?? 320));
    if (!card.collapsed && (axis === "bottom" || axis === "both")) {
      cardHeightDrag = {
        cardId: card.id,
        pointerId: event.pointerId,
        startY: event.clientY,
        startHeightPx: measuredHeight,
        currentHeightPx: measuredHeight,
      };
    } else {
      cardHeightDrag = null;
    }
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
    if (cardHeightDrag && cardHeightDrag.pointerId === event.pointerId) {
      const nextHeight = Math.max(120, Math.round(cardHeightDrag.startHeightPx + (event.clientY - cardHeightDrag.startY)));
      if (nextHeight !== cardHeightDrag.currentHeightPx) {
        cardHeightDrag = { ...cardHeightDrag, currentHeightPx: nextHeight };
      }
    }
    const { state } = stepBentoResize(
      cardResize,
      {
        type: "move",
        pointerId: event.pointerId,
        clientX: event.clientX,
        clientY: event.clientY,
      },
      BENTO_ROW_PX,
      CANVAS_ROW_GAP_PX,
    );
    if (state !== cardResize) cardResize = state;
  }

  function endCardResize(event: PointerEvent) {
    if (cardResize.phase === "idle") return;
    const dragAxis = cardResize.phase === "dragging" ? cardResize.axis : null;
    const heightCommit = cardHeightDrag && cardHeightDrag.pointerId === event.pointerId ? cardHeightDrag : null;
    cardHeightDrag = null;
    const { state, effects } = stepBentoResize(cardResize, {
      type: "end",
      pointerId: event.pointerId,
    });
    cardResize = state;
    let committed = false;
    for (const effect of effects) {
      if (effect.type === "commit" && activeSessionId) {
        committed = true;
        const prevCard = cards.find((c) => c.id === effect.sessionId);
        const widthOnly = dragAxis === "right" || Boolean(prevCard?.collapsed);
        const nextRows = widthOnly ? Math.max(2, prevCard?.size.rows ?? effect.size.rows) : Math.max(2, effect.size.rows);
        const clamped = clampBentoSize(
          effect.size.cols,
          nextRows,
          boardCols,
          Boolean(effect.size.full),
        );
        const patch: Partial<CanvasCard> = { size: clamped };
        if (!widthOnly && heightCommit && heightCommit.cardId === effect.sessionId) {
          patch.heightPx = heightCommit.currentHeightPx;
        }
        const next = updateCanvasCard({ cards }, effect.sessionId, patch).state.cards;
        void commitCards(activeSessionId, next);
      }
    }
    if (!committed && heightCommit && activeSessionId && heightCommit.currentHeightPx !== heightCommit.startHeightPx) {
      const next = updateCanvasCard({ cards }, heightCommit.cardId, { heightPx: heightCommit.currentHeightPx }).state.cards;
      void commitCards(activeSessionId, next);
    }
  }

  function cancelCardResize() {
    cardHeightDrag = null;
    if (cardResize.phase === "idle") return;
    const { state } = stepBentoResize(cardResize, { type: "cancel" });
    cardResize = state;
  }

  function onResizeHandleKeydown(event: KeyboardEvent, card: CanvasCard) {
    if (!activeSessionId) return;
    const cur = card.size;
    let next: BentoSize | null = null;
    if (event.key === "ArrowRight") next = clampBentoSize(resolvedBentoCols(cur, boardCols) + 1, cur.rows, boardCols, false);
    else if (event.key === "ArrowLeft") next = clampBentoSize(resolvedBentoCols(cur, boardCols) - 1, cur.rows, boardCols, false);
    else if (!card.collapsed && event.key === "ArrowDown") next = clampBentoSize(cur.cols, cur.rows + 1, boardCols, Boolean(cur.full));
    else if (!card.collapsed && event.key === "ArrowUp") next = clampBentoSize(cur.cols, Math.max(2, cur.rows - 1), boardCols, Boolean(cur.full));
    else if (event.key === "r" || event.key === "R") {
      const def = defaultCanvasCardSize(card.kind);
      next = card.collapsed ? clampBentoSize(def.cols, cur.rows, boardCols, Boolean(def.full)) : def;
    }
    if (!next) return;
    event.preventDefault();
    const updated = updateCanvasCard({ cards }, card.id, { size: next }).state.cards;
    void commitCards(activeSessionId, updated);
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
    addMenuOpen = false;
    persistPanelLayout();
  }

  function toggleAddMenu() {
    addMenuOpen = !addMenuOpen;
    if (addMenuOpen) addMenuQuery = "";
    if (addMenuOpen) {
      picker = null;
      if (!personalAppsLoaded) void loadPersonalApps();
      void loadMissions();
    }
  }

  $effect(() => {
    boardLoading = loadSessionCanvas(activeSessionId);
  });

  $effect(() => {
    if (!open || !missionCardIdsKey) return;
    void loadMissions();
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
    installLivePageHost(window);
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
    const stopCanvasLive = onOwnerEvent(SESSION_CANVAS_CHANGED, (payload) => {
      const targetId = typeof payload?.sessionId === "string" ? payload.sessionId : "";
      if (!targetId || targetId !== activeSessionId) return;
      if (payload?.artifactHashes && typeof payload.artifactHashes === "object") {
        artifactHashes = { ...artifactHashes, ...(payload.artifactHashes as Record<string, string>) };
      }
      if (payload?.cardDates && typeof payload.cardDates === "object") {
        cardDates = { ...cardDates, ...(payload.cardDates as Record<string, string>) };
      }
      if (Array.isArray(payload?.cards)) {
        const incoming = sanitizeCanvasCards(payload.cards);
        const prevById = new Map(cards.map((c) => [c.id, c]));
        cards = incoming.map((c) => {
          if (resizeState.cardId === c.id) {
            const local = prevById.get(c.id);
            if (local) return { ...c, size: local.size, heightPx: local.heightPx };
          }
          return c;
        });
        boardLoadedFor = targetId;
        if (fullscreenCardId && !cards.some((c) => c.id === fullscreenCardId)) {
          fullscreenCardId = null;
        }
      }
      if (payload?.open === true && !open) {
        open = true;
        persistPanelLayout();
      } else if (payload?.open === false && open) {
        open = false;
        persistPanelLayout();
      }
      if (open && missionBoardCardIds(cards).length > 0) {
        void loadMissions();
      }
    });
    const stopArtifactLive = onOwnerEvent(ARTIFACT_UPDATED, (payload) => {
      const artifactId = typeof payload?.artifactId === "string" ? payload.artifactId : "";
      const sourceHash = typeof payload?.sourceHash === "string" ? payload.sourceHash : "";
      const updatedAt = typeof payload?.updatedAt === "string" ? payload.updatedAt : new Date().toISOString();
      if (!artifactId) return;
      if (sourceHash) {
        artifactHashes = { ...artifactHashes, [artifactId]: sourceHash };
      }
      const nextDates = { ...cardDates };
      for (const c of cards) {
        if (c.kind === "widget" && c.artifactId === artifactId) nextDates[c.id] = updatedAt;
      }
      cardDates = nextDates;
    });
    const stopPersonalAppLive = onOwnerEvent(PERSONAL_APP_UPDATED, (payload) => {
      const slug = typeof payload?.slug === "string" ? payload.slug : "";
      const updatedAt = typeof payload?.updatedAt === "string" ? payload.updatedAt : new Date().toISOString();
      if (!slug) return;
      const prefix = `/p/${slug}/`;
      const nextDates = { ...cardDates };
      let matched = false;
      for (const c of cards) {
        if (c.id === `papp:${slug}` || (c.kind === "app" && typeof c.url === "string" && c.url.startsWith(prefix))) {
          nextDates[c.id] = updatedAt;
          matched = true;
        }
      }
      if (matched) cardDates = nextDates;
    });
    const onVisibility = () => {
      if (document.visibilityState === "visible" && open && activeSessionId) {
        void syncCanvasMetaQuietly(activeSessionId);
      }
    };
    const onKeydown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === ".") {
        event.preventDefault();
        toggleOpen();
      } else if (event.key === "Escape") {
        if (fullscreenCardId) {
          fullscreenCardId = null;
        } else if (menuCardId) {
          menuCardId = null;
        } else if (addMenuOpen) {
          addMenuOpen = false;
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
    const onOpenLink = (event: Event) => void openLink((event as CustomEvent<OpenLinkDetail>).detail);
    window.addEventListener(OPEN_LINK_EVENT, onOpenLink);
    window.addEventListener("keydown", onKeydown);
    // First in line, so a terminal does not also receive the keys.
    window.addEventListener("keydown", onPaneKey, true);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stopCanvasLive();
      stopArtifactLive();
      stopPersonalAppLive();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("my-ax:artifacts-toggle", onToggle);
      window.removeEventListener("my-ax:artifacts-open", onOpen);
      window.removeEventListener(OPEN_LINK_EVENT, onOpenLink);
      window.removeEventListener("keydown", onKeydown);
      window.removeEventListener("keydown", onPaneKey, true);
      document.documentElement.style.setProperty("--artifacts-dock-width", "0px");
    };
  });
</script>

{#snippet missionStatusIcon(vis: MissionStatusPresentation)}
  {#if vis.iconKind === "pause"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="9" y1="5" x2="9" y2="19"/><line x1="15" y1="5" x2="15" y2="19"/></svg>
  {:else if vis.iconKind === "check"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>
  {:else if vis.iconKind === "stop"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>
  {:else if vis.iconKind === "alert"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
  {:else}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
  {/if}
  {#if vis.dot}
    <span class="artifact-card__status-dot" data-pulse={vis.pulse ? "1" : "0"} aria-hidden="true"></span>
  {/if}
{/snippet}

{#snippet kindIcon(kind: CanvasCardKind)}
  {#if kind === "terminal"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>
  {:else if kind === "computer"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>
  {:else if kind === "browser" || kind === "embed"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>
  {:else if kind === "app" || kind === "mcp_app"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
  {:else}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>
  {/if}
{/snippet}

{#snippet cardBody(card: CanvasCard, isFullscreen: boolean)}
  {#if card.kind === "terminal"}
    <div class="artifact-card__terminal">
      <Terminal onClose={() => removeCard(card)} />
    </div>
  {:else if card.kind === "computer" && card.computerId}
    <iframe
      class="artifact-card__frame"
      data-dragging={!isFullscreen && interactionBusy ? "1" : "0"}
      src={`/api/computers/${encodeURIComponent(card.computerId)}/screen/`}
      use:paneKeys
      title={card.title}
      loading="lazy"
      allow="clipboard-read; clipboard-write"
    ></iframe>
  {:else if card.kind === "browser"}
    {#if cardEngine(card) === "chromium"}
      {@const live = card.liveSessionId ?? ""}
      {@const url = browserUrlOf(card, browserUrlDrafts[card.id])}
      <div class="artifact-browser" data-live-view-browser={live}>
        <div class="artifact-browser__bar">
          <button
            type="button"
            class="artifact-browser__btn"
            title="Refresh Live View"
            aria-label="Refresh Live View"
            disabled={!live || Boolean(liveViewLoading[live])}
            onclick={() => void ensureLiveViewUrl(card, true)}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
          <form
            class="artifact-browser__form"
            onsubmit={(e) => {
              e.preventDefault();
              const target = (browserUrlDrafts[card.id] ?? card.url ?? "").trim();
              if (target && live) void navigateLiveSession(card, target);
              else if (target) void startChromium(card, optionalBrowserUrl(target) ?? target);
            }}
          >
            <input
              type="text"
              class="artifact-browser__url"
              value={browserUrlDrafts[card.id] ?? card.url ?? ""}
              oninput={(e) => {
                browserUrlDrafts = { ...browserUrlDrafts, [card.id]: (e.currentTarget as HTMLInputElement).value };
              }}
              placeholder="https://..."
              aria-label="Live browser address"
              autocomplete="off"
              spellcheck="false"
            />
          </form>
          {#if liveViewUrls[live]}
            <a href={liveViewUrls[live]} target="_blank" rel="noopener noreferrer" class="artifact-browser__btn" title="Open Live View" aria-label="Open Live View">↗</a>
          {/if}
        </div>
        {#if browserErrors[card.id]}
          <div class="artifact-browser__err artifact-browser__err--choices" role="alert" data-chromium-error>
            <span>{browserErrors[card.id]}</span>
            <button type="button" class="artifact-browser__live" onclick={() => void startChromium(card, url)}>Restart Chromium</button>
            <button type="button" class="artifact-browser__live" data-engine-fallback="firefox" onclick={() => switchBrowserEngine(card, "firefox")}>Use Firefox</button>
            <button type="button" class="artifact-browser__live" data-engine-fallback="bloodterm" onclick={() => switchBrowserEngine(card, "bloodterm")}>Use Bloodterm</button>
          </div>
        {/if}
        {#if liveViewUrls[live]}
          <iframe
            class="artifact-card__frame"
            data-dragging={!isFullscreen && interactionBusy ? "1" : "0"}
            src={liveViewUrls[live]}
            title={card.title}
            loading="lazy"
            allow="clipboard-read; clipboard-write"
            referrerpolicy="no-referrer"
            onload={() => trackFrameLoaded(card.id)}
          ></iframe>
        {:else}
          <div class="artifact-card__fallback" role="status">
            {#if chromiumStarting[card.id]}
              Starting Chromium…
            {:else if live && !browserErrors[card.id]}
              Connecting to Chromium…
            {:else if browserErrors[card.id]}
              Chromium is not connected.
            {:else}
              <button type="button" class="artifact-browser__live" data-chromium-start onclick={() => void startChromium(card, url)}>Start Chromium</button>
            {/if}
          </div>
        {/if}
      </div>
    {:else if card.computerId}
      <div class="artifact-browser" data-live-browser={card.computerId}>
        <div class="artifact-browser__bar">
          <button
            type="button"
            class="artifact-browser__btn"
            title="Back"
            aria-label="Back"
            disabled={Boolean(browserBusy[card.id])}
            onclick={() => void sendBrowserCommand(card, { action: "back" })}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
          <button
            type="button"
            class="artifact-browser__btn"
            title="Forward"
            aria-label="Forward"
            disabled={Boolean(browserBusy[card.id])}
            onclick={() => void sendBrowserCommand(card, { action: "forward" })}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>
          </button>
          <button
            type="button"
            class="artifact-browser__btn"
            title="Reload"
            aria-label="Reload"
            disabled={Boolean(browserBusy[card.id])}
            onclick={() => void sendBrowserCommand(card, { action: "reload" })}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
          <form
            class="artifact-browser__form"
            onsubmit={(e) => {
              e.preventDefault();
              const target = (browserUrlDrafts[card.id] ?? card.url ?? "").trim();
              if (target) void sendBrowserCommand(card, { action: "open", url: target });
            }}
          >
            <input
              type="text"
              class="artifact-browser__url"
              value={browserUrlDrafts[card.id] ?? card.url ?? ""}
              oninput={(e) => {
                browserUrlDrafts = { ...browserUrlDrafts, [card.id]: (e.currentTarget as HTMLInputElement).value };
              }}
              placeholder="localhost:3000 or a URL"
              aria-label="Browser address"
              autocomplete="off"
              spellcheck="false"
            />
          </form>
          <button
            type="button"
            class="artifact-browser__btn"
            title="New tab"
            aria-label="New tab"
            disabled={Boolean(browserBusy[card.id])}
            onclick={() => void sendBrowserCommand(card, { action: "new_tab" })}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
          </button>
        </div>
        {#if browserErrors[card.id]}
          <div class="artifact-browser__err">{browserErrors[card.id]}</div>
        {/if}
        {#if browserPendingBoot[card.id]}
          <div class="artifact-card__fallback">Starting browser…</div>
        {:else}
          {#if frameState[card.id] === "slow"}
            <div class="artifact-browser__err" role="status">
              Browser frame is still loading — container may be booting.
              {#if card.url}
                <a href={card.url} target="_blank" rel="noopener noreferrer" class="underline ml-1">Open URL</a>
              {/if}
              <button type="button" class="underline ml-2" onclick={() => reloadFrame(card.id)}>Retry</button>
            </div>
          {/if}
          {#key frameNonce[card.id] ?? 0}
            <iframe
              class="artifact-card__frame"
              data-dragging={!isFullscreen && interactionBusy ? "1" : "0"}
              use:firefoxScreen={card}
              use:paneKeys
              title={card.title}
              loading="lazy"
              allow="clipboard-read; clipboard-write"
              onload={() => trackFrameLoaded(card.id)}
              onerror={() => { frameState = { ...frameState, [card.id]: "slow" }; }}
            ></iframe>
          {/key}
        {/if}
      </div>
    {:else if card.id === KITESURF_CARD_ID && card.url}
      {@const url = card.url}
      <div class="artifact-browser" data-page-picture={url}>
        <div class="artifact-browser__bar">
          <div class="artifact-browser__url truncate flex items-center">{url}</div>
          <button type="button" class="artifact-browser__live" onclick={() => void openLink({ url, mode: "container" })}>Open live</button>
          <a href={url} target="_blank" rel="noopener noreferrer" class="artifact-browser__btn" title="Open on this device" aria-label="Open on this device">↗</a>
        </div>
        {#if pagePicture?.url === url && pagePicture.src}
          <div class="artifact-page-picture"><img src={pagePicture.src} alt={`Picture of ${url}`} /></div>
        {:else if pagePicture?.url === url && pagePicture.error}
          <div class="artifact-browser__err" role="alert">{pagePicture.error}</div>
        {:else}
          <div class="artifact-card__fallback" role="status">Opening page…</div>
        {/if}
      </div>
    {:else if card.recordingId}
      <iframe
        class="artifact-card__frame"
        data-dragging={!isFullscreen && interactionBusy ? "1" : "0"}
        src={`/browser/replay/${encodeURIComponent(card.recordingId)}?embed=1`}
        title={card.title}
        loading="lazy"
        referrerpolicy="no-referrer"
      ></iframe>
    {:else if card.screenshotSrc}
      <div class="artifact-card__media">
        {#if card.url}<div class="artifact-card__url">{card.url}</div>{/if}
        <img src={card.screenshotSrc} alt={card.title} />
      </div>
    {:else}
      <div class="artifact-card__fallback">{card.url || "Browser"}</div>
    {/if}
  {:else if isBloodtermCard(card)}
    <div class="artifact-browser" data-bloodterm>
      {#if frameState[card.id] !== "loaded"}
        <div class="artifact-card__fallback" style="height:auto" role="status">Starting Bloodterm in your Sandbox…</div>
      {/if}
      <iframe
        class="artifact-card__frame"
        data-dragging={!isFullscreen && interactionBusy ? "1" : "0"}
        data-pane-input="#kb"
        src={BLOODTERM_PATH}
        title={card.title}
        allow="clipboard-read; clipboard-write"
        referrerpolicy="no-referrer"
        use:paneKeys
        onload={(event) => {
          trackFrameLoaded(card.id);
          const frame = event.currentTarget as HTMLIFrameElement;
          if (document.activeElement === frame && frame.parentElement) focusPaneContent(frame.parentElement);
        }}
      ></iframe>
    </div>
  {:else if card.kind === "embed" && card.url}
    {@const rev = cardLiveRev(card)}
    <div class="artifact-browser" data-embed-card={card.id}>
      <div class="artifact-browser__bar">
        <div class="artifact-browser__url truncate flex items-center">{card.url}</div>
        <a href={card.url} target="_blank" rel="noopener noreferrer" class="artifact-browser__btn" title="Open in new tab" aria-label="Open in new tab">↗</a>
      </div>
      {#if frameState[card.id] === "slow"}
        <div class="artifact-browser__err" role="status">
          Still loading — this site may block framing (X-Frame-Options/CSP).
          <button type="button" class="underline ml-1" onclick={() => reloadFrame(card.id)}>Retry</button>
          <a href={card.url} target="_blank" rel="noopener noreferrer" class="underline ml-2">Open directly</a>
        </div>
      {/if}
      {#key `${card.url}:${rev}`}
        <iframe
          class="artifact-card__frame"
          data-dragging={!isFullscreen && interactionBusy ? "1" : "0"}
          src={withLiveRevision(card.url, rev)}
          title={card.title}
          loading="lazy"
          sandbox="allow-scripts allow-forms allow-same-origin allow-popups"
          referrerpolicy="no-referrer"
          onload={() => trackFrameLoaded(card.id)}
          onerror={() => { frameState = { ...frameState, [card.id]: "slow" }; }}
        ></iframe>
      {/key}
    </div>
  {:else if card.kind === "app" && card.url}
    {@const rev = cardLiveRev(card)}
    {#key `${card.url}:${rev}`}
      <iframe
        class="artifact-card__frame"
        data-dragging={!isFullscreen && interactionBusy ? "1" : "0"}
        src={withLiveRevision(card.url, rev)}
        title={card.title}
        loading="lazy"
        sandbox={LIVE_PAGE_SANDBOX}
        allowfullscreen
        referrerpolicy="no-referrer"
      ></iframe>
    {/key}
  {:else if card.kind === "mcp_app" && card.url}
    {@const rev = cardLiveRev(card)}
    {#key `${card.url}:${rev}`}
      <iframe
        class="artifact-card__frame"
        data-dragging={!isFullscreen && interactionBusy ? "1" : "0"}
        src={withLiveRevision(card.url, rev)}
        data-surface-frame="mcp-app"
        title={card.title}
        loading="lazy"
        sandbox="allow-scripts allow-forms allow-pointer-lock"
        referrerpolicy="no-referrer"
        use:hostContextAction={{ getExtra: () => ({ displayMode: isFullscreen ? "fullscreen" : "inline" }) }}
      ></iframe>
    {/key}
  {:else if card.kind === "widget" && card.artifactId}
    {@const rev = cardLiveRev(card)}
    {#key `${card.artifactId}:${rev}`}
      <iframe
        class="artifact-card__frame"
        data-dragging={!isFullscreen && interactionBusy ? "1" : "0"}
        src={withLiveRevision(widgetCardPreviewSrc(card.artifactId), rev)}
        data-surface-frame="widget"
        data-artifact-id={card.artifactId}
        title={card.title}
        loading="lazy"
        sandbox="allow-scripts"
        referrerpolicy="no-referrer"
      ></iframe>
    {/key}
  {:else}
    <div class="artifact-card__fallback">Panel unavailable</div>
  {/if}
{/snippet}

{#if open && !docked}
  <button
    type="button"
    class="artifact-drawer__scrim"
    aria-label="Close right drawer"
    onclick={closeDrawer}
  ></button>
{/if}

<aside
  bind:this={panelEl}
  id="artifacts-panel"
  class="artifact-drawer"
  data-open={open ? "1" : "0"}
  data-docked={docked ? "1" : "0"}
  data-maximized={maximized ? "1" : "0"}
  data-overlaying={overlaying ? "1" : "0"}
  data-resizing={panelResizing ? "1" : "0"}
  style={`width: ${docked ? `${effectiveWidth}px` : "min(95vw, 560px)"}; --board-cols: ${boardCols};`}
  aria-label="Workspace canvas"
  aria-hidden={!open}
  inert={!open}
>
  {#if docked}
    <div
      class="artifact-drawer__edge"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize right drawer"
      title="Drag to resize (double-click to maximize)"
      ondblclick={toggleMaximize}
      onpointerdown={startPanelResize}
      onpointermove={movePanelResize}
      onpointerup={endPanelResize}
      onpointercancel={endPanelResize}
    ></div>
  {/if}

  <header class="artifact-drawer__header">
    <div class="artifact-add-wrap">
      <button
        type="button"
        class="artifact-drawer__plus-btn"
        data-canvas-add
        disabled={!activeSessionId}
        aria-label="Add to canvas"
        aria-haspopup="menu"
        aria-expanded={addMenuOpen}
        title="Add"
        onclick={toggleAddMenu}
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14"/><path d="M5 12h14"/></svg>
      </button>

      {#if addMenuOpen}
        <div class="artifact-add-menu" role="menu" data-canvas-add-menu>
          <div class="artifact-add-menu__search">
            <input
              type="search"
              bind:value={addMenuQuery}
              placeholder="Filter panels, apps, missions…"
              aria-label="Filter panels, apps, and missions"
              data-canvas-add-filter
              onclick={(e) => e.stopPropagation()}
            />
          </div>
          <div class="artifact-add-menu__body">
            {#if !addMenuQuery.trim()}
              <div class="artifact-add-menu__quick-grid">
                <button type="button" role="menuitem" class="artifact-add-menu__tile" data-canvas-add-terminal onclick={addTerminalCard}>
                  <span class="artifact-add-menu__tile-icon">{@render kindIcon("terminal")}</span>
                  <span>Terminal</span>
                </button>
                <button type="button" role="menuitem" class="artifact-add-menu__tile" data-canvas-add-browser onclick={() => void openBrowserCard()}>
                  <span class="artifact-add-menu__tile-icon">{@render kindIcon("browser")}</span>
                  <span>Browser</span>
                </button>
                <button type="button" role="menuitem" class="artifact-add-menu__tile" onclick={openComputerPicker}>
                  <span class="artifact-add-menu__tile-icon">{@render kindIcon("computer")}</span>
                  <span>Computer</span>
                </button>
                <button type="button" role="menuitem" class="artifact-add-menu__tile" onclick={openWidgetPicker}>
                  <span class="artifact-add-menu__tile-icon">{@render kindIcon("widget")}</span>
                  <span>Widget</span>
                </button>
                <button type="button" role="menuitem" class="artifact-add-menu__tile artifact-add-menu__tile--wide" onclick={addLiveAppCard}>
                  <span class="artifact-add-menu__tile-icon">{@render kindIcon("app")}</span>
                  <span>Live App preview</span>
                </button>
              </div>
            {/if}
            {#if filteredPersonalApps.length > 0}
              <div class="artifact-add-menu__section">Apps <span>{filteredPersonalApps.length}</span></div>
              {#each filteredPersonalApps as papp (papp.slug)}
                <button type="button" role="menuitem" class="artifact-add-menu__row" data-canvas-add-personal-app={papp.slug} title={papp.description || papp.title} onclick={() => addPersonalAppCard(papp)}>
                  <span class="artifact-add-menu__row-icon">{@render kindIcon("app")}</span>
                  <span class="artifact-add-menu__row-title">{papp.title}</span>
                  <span class="artifact-add-menu__row-meta">/{papp.slug}</span>
                </button>
              {/each}
            {/if}
            {#if filteredMissions.length > 0}
              <div class="artifact-add-menu__section">Missions <span>{filteredMissions.length}</span></div>
              {#each filteredMissions as msn (msn.id)}
                <button type="button" role="menuitem" class="artifact-add-menu__row" data-canvas-add-mission={msn.id} title={msn.title} onclick={() => addMissionCard(msn)}>
                  <span class="artifact-add-menu__row-icon">
                    {#if msn.status === "running"}<SessionSignalDot signal="mission" />{:else}{@render kindIcon("app")}{/if}
                  </span>
                  <span class="artifact-add-menu__row-title">{msn.title}</span>
                  <span class="artifact-add-menu__row-meta">{msn.status}</span>
                </button>
              {/each}
            {/if}
            {#if addMenuQuery.trim() && filteredPersonalApps.length === 0 && filteredMissions.length === 0}
              <div class="artifact-add-menu__empty">No matches for “{addMenuQuery.trim()}”</div>
            {/if}
          </div>
          {#if cards.length > 0}
            <div class="artifact-add-menu__foot">
              <button type="button" role="menuitem" class="artifact-add-menu__clear" data-canvas-clear-all onclick={clearAllCards}>
                Close all ({cards.length})
              </button>
            </div>
          {/if}
        </div>
      {/if}
    </div>

    <div class="artifact-drawer__head-actions">
      {#if cards.length > 1}
        <label class="artifact-card__engine-wrap artifact-sort-wrap" data-canvas-sort>
          <select
            class="artifact-card__engine-select"
            aria-label="Sort panels"
            data-canvas-sort-select
            value={sortMode}
            onchange={(e) => setSortMode(e.currentTarget.value as CanvasSortMode)}
          >
            <option value="newest">Newest</option>
            <option value="kind">Kind</option>
            <option value="status">Status</option>
          </select>
          <svg class="artifact-card__engine-caret" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
        </label>
      {/if}
      {#if docked}
        <button
          type="button"
          class="artifact-drawer__icon-btn"
          data-artifacts-maximize
          aria-label={maximized ? "Restore drawer width" : "Maximize drawer"}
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
      <button type="button" class="artifact-drawer__icon-btn" aria-label="Close right drawer" title="Close (⌘.)" onclick={closeDrawer}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
      </button>
    </div>
  </header>

  {#if picker === "computer"}
    <div class="artifact-picker" data-picker="computer">
      <div class="artifact-picker__head">
        <span>Computer</span>
        <button type="button" class="artifact-drawer__icon-btn" aria-label="Close picker" onclick={() => { picker = null; }}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
        </button>
      </div>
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
  {:else if picker === "widget"}
    <div class="artifact-picker" data-picker="widget">
      <div class="artifact-picker__head">
        <span>Widget</span>
        <button type="button" class="artifact-drawer__icon-btn" aria-label="Close picker" onclick={() => { picker = null; }}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
        </button>
      </div>
      {#if libraryWidgets.length > 0}
        <ul class="artifact-picker__list">
          {#each libraryWidgets as art (art.id)}
            <li>
              <button type="button" onclick={() => attachWidgetCard(art)}>
                <span class="truncate">{art.title || "Untitled widget"}</span>
                <span class="artifact-picker__meta">{art.session_id === activeSessionId ? "this chat" : "widget"}</span>
              </button>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="artifact-picker__empty">No Svelte widgets yet. Ask the agent to build one.</p>
      {/if}
    </div>
  {/if}

{#snippet cardTile(card: CanvasCard, inEarlier: boolean)}
  {@const size = effectiveCardSize(card)}
  {@const isResizingThis = cardResize.phase === "dragging" && cardResize.sessionId === card.id}
  {@const liveHeightPx = cardHeightDrag && cardHeightDrag.cardId === card.id ? cardHeightDrag.currentHeightPx : undefined}
  {@const layout = computeCanvasCardLayout(card, boardCols, size, liveHeightPx)}
  {@const missionVis = missionPresentationForCard(card)}
  {@const effStatus = effectiveCanvasCardStatus(card, mergedMissionStatuses[card.id])}
  {@const typeTag = tinyKindTag(card)}
  {@const popOutHref = cardPopOutTarget(card)}
  {@const menuOpen = menuCardId === card.id}
  {@const paneKey = paneKeyLabel(paneOrder.indexOf(card.id), onMac)}
  <li
    class="artifact-card"
    role="region"
    aria-label={card.title}
    data-card-id={card.id}
    data-card-kind={card.kind}
    data-card-status={effStatus}
    data-mission-status={missionVis?.status}
    data-collapsed={card.collapsed ? "1" : "0"}
    data-menu-open={menuOpen ? "1" : "0"}
    data-resizing={isResizingThis ? "1" : "0"}
    data-dragging={dragId === card.id ? "1" : "0"}
    data-drag-over={dragOverId === card.id && dragId !== card.id ? "1" : "0"}
    data-bento-size={formatBentoSpec(size)}
    style={layout.style}
    ondragover={(e) => onCardDragOver(e, card)}
    ondrop={(e) => onCardDrop(e, card)}
    ondragend={onCardDragEnd}
  >
    <header
      class="artifact-card__head"
      draggable={cardResize.phase !== "dragging"}
      ondragstart={(e) => onCardDragStart(e, card)}
    >
      <button
        type="button"
        class="artifact-card__main"
        aria-expanded={!card.collapsed}
        aria-keyshortcuts={paneKey ? `Control+Alt+${paneOrder.indexOf(card.id) + 1}` : undefined}
        title={paneKey ? `${card.title} (${paneKey})` : card.title}
        onclick={() => toggleCollapse(card)}
      >
        {#if missionVis}
          <span
            class="artifact-card__icon artifact-card__icon--mission"
            data-mission-tone={missionVis.tone}
            data-mission-status={missionVis.status}
            role="img"
            title={missionVis.ariaLabel}
            aria-label={missionVis.ariaLabel}
          >{@render missionStatusIcon(missionVis)}</span>
        {:else}
          <span class="artifact-card__icon">{@render kindIcon(card.kind)}</span>
        {/if}
        <span class="artifact-card__name">{card.title}</span>
        {#if !browserEngineOf(card)}
          <span class="artifact-card__tag">{typeTag}</span>
        {/if}
        {#if effStatus === "waiting"}
          <i class="artifact-card__await-dot" title={card.statusText || "Waiting for you"} aria-label={card.statusText || "Waiting for you"}></i>
        {:else if effStatus === "checked"}
          <svg class="artifact-card__check-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-label="Checked"><title>Checked</title><path d="M5 13l4 4L19 7" /></svg>
        {/if}
        {#if card.pinned}
          <svg class="artifact-card__pin-mark" width="11" height="11" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-label="Pinned"><title>Pinned</title><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 1 1 0 0 0 0-2H8a1 1 0 0 0 0 2 1 1 0 0 1 1 1z"/></svg>
        {/if}
      </button>
      <div class="artifact-card__actions">
        {#if !card.collapsed && browserEngineOf(card)}
          {@const active = cardEngine(card)}
          <label class="artifact-card__engine-wrap" data-browser-engine-toggle onclick={(e) => e.stopPropagation()}>
            <select
              class="artifact-card__engine-select"
              aria-label="Browser engine"
              data-browser-engine-select
              value={active}
              onchange={(e) => {
                e.stopPropagation();
                switchBrowserEngine(card, e.currentTarget.value as BrowserEngine);
              }}
            >
              {#each BROWSER_ENGINES as engine (engine.id)}
                <option value={engine.id} data-browser-engine={engine.id}>{engine.label}</option>
              {/each}
            </select>
            <svg class="artifact-card__engine-caret" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
          </label>
        {/if}
        {#if popOutHref}
          <button
            type="button"
            class="artifact-card__ico"
            data-card-popout
            aria-label={`Open ${card.title}`}
            title="Open"
            onclick={(e) => { e.stopPropagation(); menuCardId = null; void handleCardPopOut(card, e); }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
          </button>
        {:else}
          <button
            type="button"
            class="artifact-card__ico"
            class:is-active={Boolean(card.pinned)}
            aria-label={card.pinned ? `Unpin ${card.title}` : `Pin ${card.title}`}
            title={card.pinned ? "Unpin" : "Pin"}
            onclick={(e) => { e.stopPropagation(); togglePin(card); }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill={card.pinned ? "currentColor" : "none"} stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 1 1 0 0 0 0-2H8a1 1 0 0 0 0 2 1 1 0 0 1 1 1z"/></svg>
          </button>
        {/if}
        <button
          type="button"
          class="artifact-card__ico"
          aria-label={`Full screen ${card.title}`}
          title="Full screen"
          onclick={(e) => { e.stopPropagation(); menuCardId = null; fullscreenCardId = card.id; }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>
        </button>
        <button
          type="button"
          class="artifact-card__more"
          class:is-open={menuOpen}
          data-card-menu-toggle={card.id}
          aria-label={`More for ${card.title}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onclick={(e) => { e.stopPropagation(); menuCardId = menuOpen ? null : card.id; }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
        </button>
      </div>
    </header>

    {#if menuOpen}
      <div class="artifact-card__menu" role="menu" tabindex="-1" data-card-menu={card.id} onclick={(e) => e.stopPropagation()} onkeydown={(e) => { if (e.key === "Escape") menuCardId = null; }}>
        {#if popOutHref}
          <button type="button" role="menuitem" onclick={() => togglePin(card)}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill={card.pinned ? "currentColor" : "none"} stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 1 1 0 0 0 0-2H8a1 1 0 0 0 0 2 1 1 0 0 1 1 1z"/></svg>
            <span>{card.pinned ? "Unpin" : "Pin"}</span>
          </button>
        {/if}
        {#if card.kind === "widget" && card.artifactId}
          <button type="button" role="menuitem" data-card-install onclick={(e) => { menuCardId = null; handleWidgetInstall(card.artifactId!, e); }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
            <span>Install</span>
          </button>
        {:else if personalAppPwaHref(card)}
          <a class="artifact-card__menu-link" role="menuitem" data-card-install href={personalAppPwaHref(card)!} target="_blank" rel="noopener" onclick={() => { menuCardId = null; }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
            <span>Install</span>
          </a>
        {/if}
        <button type="button" role="menuitem" onclick={() => toggleArchive(card, inEarlier)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="5" rx="1.5"/><path d="M4 9v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9"/><path d="M10 13h4"/></svg>
          <span>{inEarlier ? "Restore" : "Archive"}</span>
        </button>
        <div class="artifact-card__menu-sep" role="separator"></div>
        <button type="button" role="menuitem" class="artifact-card__menu-danger" onclick={() => removeCard(card)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
          <span>Remove</span>
        </button>
      </div>
    {/if}

    {#if screenPickerFor === card.id && availableScreens.length > 0}
      <div class="artifact-screen-picker" role="menu">
        {#each availableScreens as screen (screen.id)}
          <button type="button" role="menuitem" onclick={() => void sendCardToScreen(card, screen)}>
            <span>{screen.label}</span>
            <span class="artifact-picker__meta">{screen.width}×{screen.height}</span>
          </button>
        {/each}
      </div>
    {/if}

    {#if open && !card.collapsed}
      {#if card.proof && card.proof.length > 0}
        <div class="artifact-card__proof" data-card-proof>
          <p class="artifact-card__proof-lead">What was checked</p>
          <ul>
            {#each card.proof as line}
              <li>{line}</li>
            {/each}
          </ul>
        </div>
      {/if}
      <div class="artifact-card__body">
        {@render cardBody(card, false)}
      </div>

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

    {#if open && isResizingThis}
      <span class="artifact-size-pill" aria-live="polite">{card.collapsed ? (size.full ? "Full" : `${resolvedBentoCols(size, boardCols)}/${boardCols}`) : formatBentoLabel(size, boardCols)}</span>
    {/if}

    {#if open && boardCols > 1}
      <button
        type="button"
        class="bento-handle bento-handle--right"
        data-collapsed-handle={card.collapsed ? "1" : "0"}
        tabindex={card.collapsed ? 0 : -1}
        aria-hidden={card.collapsed ? undefined : "true"}
        aria-label={card.collapsed ? `Resize ${card.title} width (${size.full ? "Full" : `${resolvedBentoCols(size, boardCols)} of ${boardCols} columns`}). Drag or use Left/Right arrows, press R to reset.` : undefined}
        title={card.collapsed ? `Drag to resize width (${size.full ? "Full" : `${resolvedBentoCols(size, boardCols)}/${boardCols}`})` : undefined}
        onpointerdown={(e) => startCardResize(e, card, "right")}
        onpointermove={moveCardResize}
        onpointerup={endCardResize}
        onpointercancel={cancelCardResize}
        onkeydown={card.collapsed ? (e) => onResizeHandleKeydown(e, card) : undefined}
      ></button>
    {/if}
  </li>
{/snippet}

  <div class="artifact-drawer__scroll" data-empty={cards.length === 0 ? "1" : "0"} onclick={() => { if (addMenuOpen) addMenuOpen = false; if (menuCardId) menuCardId = null; }}>
    {#if cards.length === 0 && !loading}
      <div class="canvas-empty" data-testid="artifact-board-empty">
        <div class="canvas-empty__grid">
          <button type="button" class="canvas-starter" disabled={!activeSessionId} onclick={addTerminalCard}>
            <span class="canvas-starter__icon">{@render kindIcon("terminal")}</span>
            <span class="canvas-starter__title">Terminal</span>
            <span class="canvas-starter__sub">Live workspace shell</span>
          </button>
          <button type="button" class="canvas-starter" disabled={!activeSessionId} onclick={openComputerPicker}>
            <span class="canvas-starter__icon">{@render kindIcon("computer")}</span>
            <span class="canvas-starter__title">Computer</span>
            <span class="canvas-starter__sub">Linux desktop display</span>
          </button>
          <button type="button" class="canvas-starter" disabled={!activeSessionId} onclick={() => void openBrowserCard()}>
            <span class="canvas-starter__icon">{@render kindIcon("browser")}</span>
            <span class="canvas-starter__title">Browser</span>
            <span class="canvas-starter__sub">Chromium, Firefox or Bloodterm</span>
          </button>
          <button type="button" class="canvas-starter" disabled={!activeSessionId} onclick={openWidgetPicker}>
            <span class="canvas-starter__icon">{@render kindIcon("widget")}</span>
            <span class="canvas-starter__title">Widget</span>
            <span class="canvas-starter__sub">Interactive Svelte view</span>
          </button>
        </div>
      </div>
    {:else if cards.length > 0}


      {#if groupedCards.waiting.length > 0}
        <h3 class="canvas-section__title" data-canvas-section="waiting">Waiting for you</h3>
        <ol class="artifact-board" data-board-cols={boardCols} data-section="waiting">
          {#each groupedCards.waiting as card (card.id)}
            {@render cardTile(card, false)}
          {/each}
        </ol>
      {/if}

      {#if groupedCards.now.length > 0}
        {#if groupedCards.waiting.length > 0 || groupedCards.earlier.length > 0}
          <h3 class="canvas-section__title" data-canvas-section="now">Now</h3>
        {/if}
        <ol
          bind:this={boardEl}
          class="artifact-board"
          data-testid="artifact-board"
          data-board-cols={boardCols}
          data-section="now"
        >
          {#each groupedCards.now as card (card.id)}
            {@render cardTile(card, false)}
          {/each}
        </ol>
      {:else}
        <ol bind:this={boardEl} class="artifact-board artifact-board--empty" data-testid="artifact-board" data-board-cols={boardCols}></ol>
      {/if}

      {#if groupedCards.earlier.length > 0}
        <button
          type="button"
          class="canvas-earlier"
          data-canvas-earlier
          aria-expanded={earlierOpen}
          onclick={() => { earlierOpen = !earlierOpen; menuCardId = null; }}
        >
          <span>Earlier</span>
          <span class="canvas-earlier__count">{groupedCards.earlier.length}</span>
          <svg class="canvas-earlier__chev" data-open={earlierOpen ? "1" : "0"} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
        </button>
        {#if earlierOpen}
          <ol class="artifact-board" data-board-cols={boardCols} data-section="earlier">
            {#each groupedCards.earlier as card (card.id)}
              {@render cardTile(card, true)}
            {/each}
          </ol>
        {/if}
      {/if}

      {#if undoNotice}
        <div class="canvas-undo" role="status" data-canvas-undo>
          <span class="truncate">{undoNotice.text}</span>
          <button type="button" onclick={undoNotice.restore}>Undo</button>
        </div>
      {/if}
    {/if}
  </div>
</aside>

{#if fullscreenCard}
  {@const fsMissionVis = missionPresentationForCard(fullscreenCard)}
  <div class="artifact-fullscreen" role="dialog" aria-modal="true" aria-label={fullscreenCard.title}>
    <header class="artifact-fullscreen__head">
      {#if fsMissionVis}
        <span
          class="artifact-card__icon artifact-card__icon--mission"
          data-mission-tone={fsMissionVis.tone}
          data-mission-status={fsMissionVis.status}
          role="img"
          title={fsMissionVis.ariaLabel}
          aria-label={fsMissionVis.ariaLabel}
        >{@render missionStatusIcon(fsMissionVis)}</span>
      {:else}
        <span class="artifact-card__icon">{@render kindIcon(fullscreenCard.kind)}</span>
      {/if}
      <strong title={fullscreenCard.title}>{fullscreenCard.title}</strong>
      {#if fsMissionVis}
        <span class="artifact-card__kind artifact-card__kind--mission" data-mission-tone={fsMissionVis.tone} title={fsMissionVis.ariaLabel}>{fsMissionVis.pillLabel}</span>
      {:else}
        <span class="artifact-card__kind">{fullscreenCard.kind}</span>
      {/if}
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
    z-index: 46;
    border: 0;
    padding: 0;
    background: rgb(0 0 0 / 0.32);
    backdrop-filter: blur(2px);
    -webkit-backdrop-filter: blur(2px);
  }
  .artifact-drawer {
    position: fixed;
    z-index: 47;
    top: 0;
    padding-top: env(safe-area-inset-top, 0px);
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
    z-index: 48;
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
    height: var(--appbar-height, 52px);
    padding: 0 10px 0 10px;
    border-bottom: 1px solid var(--line);
    flex: none;
  }
  .artifact-add-wrap {
    position: relative;
  }
  .artifact-drawer__plus-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border-radius: 7px;
    border: 1px solid var(--line);
    background: var(--bg);
    color: var(--fg);
    cursor: pointer;
  }
  .artifact-drawer__plus-btn:hover:not(:disabled),
  .artifact-drawer__plus-btn[aria-expanded="true"] {
    border-color: var(--fg-mut);
  }
  .artifact-drawer__plus-btn:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .artifact-add-menu {
    position: absolute;
    top: calc(100% + 6px);
    left: 0;
    z-index: 20;
    width: 276px;
    max-width: calc(100vw - 24px);
    max-height: min(460px, calc(100dvh - 72px));
    overflow: hidden;
    border-radius: 11px;
    border: 1px solid var(--line);
    background: var(--bg);
    box-shadow: 0 12px 30px rgb(0 0 0 / 0.18);
    display: flex;
    flex-direction: column;
  }
  .artifact-add-menu__search {
    flex: none;
    padding: 6px;
    border-bottom: 1px solid var(--line);
  }
  .artifact-add-menu__search input {
    width: 100%;
    height: 28px;
    padding: 0 9px;
    border-radius: 7px;
    border: 1px solid var(--line);
    background: var(--bg-alt);
    color: var(--fg);
    font-size: 12px;
    outline: none;
  }
  .artifact-add-menu__search input:focus {
    border-color: var(--fg-mut);
  }
  .artifact-add-menu__body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    overscroll-behavior: contain;
    padding: 6px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .artifact-add-menu__quick-grid {
    display: grid;
    flex: none;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 4px;
    margin-bottom: 4px;
  }
  .artifact-add-menu button.artifact-add-menu__tile {
    width: auto;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    height: 30px;
    padding: 0 8px;
    border: 1px solid var(--line);
    border-radius: 7px;
    background: var(--bg-alt);
    color: var(--fg);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    overflow: hidden;
  }
  .artifact-add-menu button.artifact-add-menu__tile:hover {
    background: color-mix(in srgb, var(--fg) 7%, var(--bg-alt));
  }
  .artifact-add-menu button.artifact-add-menu__tile--wide {
    grid-column: 1 / -1;
  }
  .artifact-add-menu__tile-icon {
    flex: none;
    width: 15px;
    height: 15px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--fg-mut);
  }
  .artifact-add-menu__section {
    display: flex;
    flex: none;
    align-items: center;
    justify-content: space-between;
    padding: 6px 6px 2px;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: var(--fg-mut);
  }
  .artifact-add-menu__section span {
    font-weight: 600;
    opacity: 0.7;
  }
  .artifact-add-menu button.artifact-add-menu__row {
    display: flex;
    flex: none;
    align-items: center;
    gap: 7px;
    width: 100%;
    min-width: 0;
    height: 29px;
    padding: 0 7px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--fg);
    font-size: 12px;
    text-align: left;
    cursor: pointer;
    overflow: hidden;
  }
  .artifact-add-menu button.artifact-add-menu__row:hover {
    background: color-mix(in srgb, var(--fg) 7%, transparent);
  }
  .artifact-add-menu__row-icon {
    flex: none;
    width: 16px;
    height: 16px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--fg-mut);
  }
  .artifact-add-menu__row-title {
    flex: 1;
    min-width: 0;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .artifact-add-menu__row-meta {
    flex: none;
    max-width: 82px;
    font-size: 10.5px;
    color: var(--fg-mut);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .artifact-add-menu__empty {
    padding: 14px 8px;
    text-align: center;
    font-size: 11.5px;
    color: var(--fg-mut);
  }
  .artifact-add-menu__foot {
    flex: none;
    padding: 4px 6px;
    border-top: 1px solid var(--line);
  }
  .artifact-add-menu button.artifact-add-menu__clear {
    width: 100%;
    height: 28px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--bad);
    font-size: 12px;
    font-weight: 500;
    text-align: left;
    padding: 0 8px;
    cursor: pointer;
  }
  .artifact-add-menu button.artifact-add-menu__clear:hover {
    background: color-mix(in srgb, var(--bad) 10%, transparent);
  }
  .artifact-sort-wrap {
    margin-right: 4px;
  }
  .artifact-add-menu button {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 7px 9px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--fg);
    text-align: left;
    cursor: pointer;
  }
  .artifact-add-menu button:hover {
    background: var(--bg-alt);
  }
  .artifact-add-menu__icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border-radius: 6px;
    border: 1px solid var(--line);
    background: var(--bg-alt);
    color: var(--fg-mut);
    flex: none;
  }
  .artifact-add-menu__copy {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .artifact-add-menu__copy strong {
    font-size: 12.5px;
    font-weight: 550;
    line-height: 1.25;
  }
  .artifact-add-menu__copy span {
    font-size: 11px;
    color: var(--fg-mut);
    line-height: 1.25;
  }
  .artifact-add-menu__sep {
    border: 0;
    border-top: 1px solid var(--line);
    margin: 3px 4px;
  }
  .artifact-drawer__quick-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    padding: 0 8px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--fg-mut);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .artifact-drawer__quick-btn:hover:not(:disabled) {
    background: var(--bg);
    color: var(--fg);
  }
  .artifact-drawer__quick-btn:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .artifact-drawer__icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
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
  .artifact-add-btn:hover:not(:disabled) {
    border-color: var(--fg-mut);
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
  .artifact-picker__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 11.5px;
    font-weight: 600;
    color: var(--fg-mut);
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
  .artifact-drawer__scroll[data-empty="1"] {
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    padding: 20px;
    background-image: radial-gradient(circle, var(--line) 1px, transparent 1px);
    background-size: 20px 20px;
  }
  .canvas-empty {
    width: 100%;
    max-width: 360px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
  }
  .canvas-empty__grid {
    width: 100%;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }
  .canvas-starter {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
    padding: 14px;
    border-radius: 12px;
    border: 1px solid var(--line);
    background: var(--bg);
    color: var(--fg);
    text-align: left;
    cursor: pointer;
  }
  .canvas-starter:hover:not(:disabled) {
    border-color: var(--fg-mut);
  }
  .canvas-starter:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .canvas-starter__icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border-radius: 8px;
    border: 1px solid var(--line);
    background: var(--bg-alt);
    color: var(--fg);
    margin-bottom: 6px;
  }
  .canvas-starter__title {
    font-size: 13px;
    font-weight: 600;
    color: var(--fg);
    line-height: 1.25;
  }
  .canvas-starter__sub {
    font-size: 11.5px;
    color: var(--fg-mut);
    line-height: 1.3;
  }
  .artifact-board {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(var(--board-cols, 1), minmax(0, 1fr));
    grid-auto-rows: 42px;
    grid-auto-flow: dense;
    gap: 4px;
  }
  .artifact-board[data-board-cols="1"] {
    grid-auto-rows: auto;
    align-items: start;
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
  .artifact-card[data-card-status="waiting"] {
    border-color: var(--await, #d9a400);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--await, #d9a400) 45%, transparent);
  }
  .artifact-card[data-menu-open="1"] {
    overflow: visible;
    z-index: 30;
  }
  .artifact-card[data-collapsed="1"] {
    min-height: 42px;
    height: 42px;
    max-height: 42px;
    align-self: start;
  }
  .artifact-card[data-collapsed="1"][data-menu-open="1"] {
    overflow: visible;
    z-index: 30;
  }
  .artifact-board:not([data-board-cols="1"]) .artifact-card[data-collapsed="1"] .artifact-card__head {
    padding-right: 14px;
  }
  .artifact-card[data-collapsed="1"] .artifact-size-pill {
    top: 50%;
    bottom: auto;
    right: 14px;
    transform: translateY(-50%);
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
  .canvas-sort {
    display: flex;
    gap: 4px;
    margin-bottom: 10px;
  }
  .canvas-sort__btn {
    height: 36px;
    padding: 0 12px;
    border: 0;
    border-radius: 9px;
    background: transparent;
    color: var(--fg-mut);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .canvas-sort__btn[aria-pressed="true"] {
    background: var(--bg-alt);
    color: var(--fg);
    font-weight: 600;
    box-shadow: inset 0 0 0 1px var(--line);
  }
  .canvas-section__title {
    margin: 14px 4px 6px;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--fg-mut);
  }
  .canvas-section__title:first-of-type {
    margin-top: 4px;
  }
  .artifact-board--empty {
    display: none;
  }
  .artifact-card__head {
    display: flex;
    align-items: center;
    border-bottom: 1px solid var(--line);
    background: var(--bg-alt);
    flex: none;
    min-width: 0;
    height: 40px;
    min-height: 40px;
    padding: 0 4px 0 0;
    overflow: hidden;
    border-radius: 9px 9px 0 0;
  }
  .artifact-card[data-collapsed="1"] .artifact-card__head {
    border-bottom: 0;
    height: 40px;
    min-height: 40px;
    border-radius: 9px;
  }
  .artifact-card__main {
    flex: 1 1 0;
    min-width: 0;
    height: 40px;
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 0 4px 0 10px;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .artifact-card__name {
    font-size: 13px;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
    flex: 0 1 auto;
  }
  .artifact-card__tag {
    flex: none;
    font-size: 9.5px;
    font-weight: 600;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    line-height: 1.1;
    color: var(--fg-mut);
    background: color-mix(in srgb, var(--fg) 6%, transparent);
    padding: 2px 5px;
    border-radius: 5px;
  }
  .artifact-card__await-dot {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 999px;
    background: var(--await, #e0b000);
  }
  .artifact-card__check-icon {
    flex: none;
    color: var(--good);
  }
  .artifact-card__pin-mark {
    flex: none;
    color: var(--fg-mut);
    opacity: 0.85;
  }
  .artifact-card__engine-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
    margin-right: 2px;
  }
  .artifact-card__engine-select {
    appearance: none;
    -webkit-appearance: none;
    height: 22px;
    padding: 0 20px 0 7px;
    border-radius: 6px;
    border: 1px solid var(--line);
    background: color-mix(in srgb, var(--fg) 4%, transparent);
    color: var(--fg);
    font-size: 11px;
    font-weight: 600;
    line-height: 1;
    cursor: pointer;
  }
  .artifact-card__engine-select:hover {
    background: color-mix(in srgb, var(--fg) 8%, transparent);
  }
  .artifact-card__engine-caret {
    position: absolute;
    right: 6px;
    pointer-events: none;
    color: var(--fg-mut);
  }
  .artifact-card__actions {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 1px;
  }
  .artifact-card__ico,
  .artifact-card__more {
    flex: none;
    width: 30px;
    height: 30px;
    border-radius: 7px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    background: transparent;
    color: var(--fg-mut);
    cursor: pointer;
    transition: background 0.12s, color 0.12s;
  }
  .artifact-card__ico:hover,
  .artifact-card__ico.is-active,
  .artifact-card__more:hover,
  .artifact-card__more.is-open {
    color: var(--fg);
    background: color-mix(in srgb, var(--fg) 7%, transparent);
  }
  .artifact-card__menu {
    position: absolute;
    top: 38px;
    right: 6px;
    z-index: 40;
    width: 164px;
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding: 5px;
    border: 1px solid var(--line);
    border-radius: 11px;
    background: var(--bg);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.18), 0 1px 3px rgba(0, 0, 0, 0.08);
  }
  .artifact-card__menu button,
  .artifact-card__menu-link {
    width: 100%;
    height: 32px;
    padding: 0 8px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--fg);
    font: inherit;
    font-size: 12.5px;
    font-weight: 500;
    text-align: left;
    text-decoration: none;
    display: flex;
    align-items: center;
    gap: 9px;
    cursor: pointer;
  }
  .artifact-card__menu button svg,
  .artifact-card__menu-link svg {
    flex: none;
    opacity: 0.82;
  }
  .artifact-card__menu button:hover,
  .artifact-card__menu-link:hover {
    background: color-mix(in srgb, var(--fg) 7%, transparent);
  }
  .artifact-card__menu-sep {
    height: 1px;
    background: var(--line);
    margin: 4px 2px;
  }
  .artifact-card__menu-danger {
    color: var(--bad) !important;
  }
  .artifact-card__menu-danger:hover {
    background: color-mix(in srgb, var(--bad) 10%, transparent) !important;
  }
  .artifact-card__proof {
    padding: 8px 12px;
    border-bottom: 1px solid var(--line);
    background: var(--bg-alt);
    font-size: 12.5px;
    color: var(--fg);
  }
  .artifact-card__proof-lead {
    margin: 0 0 4px;
    font-weight: 600;
    color: var(--fg-mut);
  }
  .artifact-card__proof ul {
    margin: 0;
    padding-left: 16px;
    list-style: disc;
    display: grid;
    gap: 2px;
  }
  .canvas-earlier {
    width: 100%;
    min-height: 48px;
    margin: 8px 0 4px;
    padding: 0 14px;
    display: flex;
    align-items: center;
    gap: 8px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--bg-alt);
    color: var(--fg);
    font: inherit;
    font-size: 13.5px;
    font-weight: 600;
    text-align: left;
    cursor: pointer;
  }
  .canvas-earlier__count {
    flex: 1;
    font-weight: 400;
    color: var(--fg-mut);
  }
  .canvas-earlier__chev {
    transition: transform 160ms ease;
    color: var(--fg-mut);
  }
  .canvas-earlier__chev[data-open="1"] {
    transform: rotate(180deg);
  }
  .canvas-undo {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 10px;
    padding: 0 4px 0 12px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--bg-alt);
    font-size: 13px;
    color: var(--fg);
  }
  .canvas-undo span {
    flex: 1 1 0;
    min-width: 0;
  }
  .canvas-undo button {
    min-height: 40px;
    padding: 0 12px;
    border: 0;
    background: transparent;
    color: var(--brand);
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }
  @media (prefers-reduced-motion: reduce) {
    .canvas-earlier__chev {
      transition: none;
    }
  }
  .artifact-card__icon {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--fg-mut);
    flex: none;
  }
  .artifact-card__icon--mission[data-mission-tone="live"] {
    color: var(--good);
  }
  .artifact-card__icon--mission[data-mission-tone="warn"] {
    color: var(--warn);
  }
  .artifact-card__icon--mission[data-mission-tone="paused"] {
    color: color-mix(in srgb, var(--warn) 72%, var(--fg-mut));
  }
  .artifact-card__icon--mission[data-mission-tone="bad"] {
    color: var(--bad);
  }
  .artifact-card__icon--mission[data-mission-tone="done"] {
    color: var(--good);
  }
  .artifact-card__icon--mission[data-mission-tone="muted"] {
    color: var(--fg-mut);
  }
  .artifact-card__status-dot {
    position: absolute;
    top: -2px;
    right: -3px;
    width: 6px;
    height: 6px;
    border-radius: 999px;
    background: currentColor;
    box-shadow: 0 0 0 1.5px var(--bg-alt);
  }
  .artifact-card__status-dot[data-pulse="1"] {
    animation: mission-card-dot-pulse 1.8s ease-in-out infinite;
  }
  @keyframes mission-card-dot-pulse {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.45; transform: scale(0.82); }
  }
  @media (prefers-reduced-motion: reduce) {
    .artifact-card__status-dot[data-pulse="1"] {
      animation: none;
    }
  }
  .artifact-card__name {
    font-size: 12px;
    font-weight: 600;
    color: var(--fg);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
    flex: 1 1 0;
  }
  .artifact-card__kind {
    font-size: 11px;
    font-weight: 500;
    color: var(--fg-mut);
    padding: 1px 6px;
    border-radius: 6px;
    border: 1px solid var(--line);
    flex: 0 0 auto;
    white-space: nowrap;
  }
  .artifact-card__kind--mission[data-mission-tone="live"],
  .artifact-card__kind--mission[data-mission-tone="done"] {
    color: var(--good);
    border-color: color-mix(in srgb, var(--good) 38%, var(--line));
  }
  .artifact-card__kind--mission[data-mission-tone="warn"] {
    color: var(--warn);
    border-color: color-mix(in srgb, var(--warn) 44%, var(--line));
  }
  .artifact-card__kind--mission[data-mission-tone="paused"] {
    color: color-mix(in srgb, var(--warn) 72%, var(--fg-mut));
    border-color: color-mix(in srgb, var(--warn) 32%, var(--line));
  }
  .artifact-card__kind--mission[data-mission-tone="bad"] {
    color: var(--bad);
    border-color: color-mix(in srgb, var(--bad) 42%, var(--line));
  }
  .artifact-screen-picker {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 6px 8px;
    border-bottom: 1px solid var(--line);
    background: var(--bg-alt);
  }
  .artifact-screen-picker button {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 4px 7px;
    border: 1px solid transparent;
    border-radius: 6px;
    background: transparent;
    color: var(--fg);
    font-size: 11.5px;
    cursor: pointer;
    text-align: left;
  }
  .artifact-screen-picker button:hover {
    background: var(--bg);
    border-color: var(--line);
  }
  .artifact-card__body {
    flex: 1;
    min-height: 0;
    position: relative;
    overflow: auto;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior: contain;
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
  .artifact-browser {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    min-height: 0;
  }
  .artifact-browser__bar {
    flex: none;
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 5px 6px;
    border-bottom: 1px solid var(--line);
    background: var(--bg-alt);
  }
  .artifact-browser__btn {
    width: 24px;
    height: 24px;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--fg-mut);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex: none;
  }
  .artifact-browser__btn:hover:not(:disabled) {
    background: var(--bg);
    color: var(--fg);
  }
  .artifact-browser__btn:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .artifact-browser__live {
    flex: none;
    height: 24px;
    padding: 0 8px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: transparent;
    color: var(--fg);
    font-size: 11.5px;
    white-space: nowrap;
    cursor: pointer;
  }
  .artifact-browser__live:hover { background: var(--bg); }
  .artifact-page-picture {
    flex: 1;
    min-height: 0;
    overflow: auto;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
  }
  .artifact-page-picture img { display: block; width: 100%; height: auto; }
  .artifact-browser__form {
    flex: 1;
    min-width: 0;
  }
  .artifact-browser__url {
    width: 100%;
    height: 24px;
    padding: 0 8px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--bg);
    color: var(--fg);
    font-size: 11.5px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    outline: none;
  }
  .artifact-browser__url:focus {
    border-color: var(--fg-mut);
  }
  .artifact-browser__err {
    flex: none;
    padding: 4px 8px;
    font-size: 11px;
    color: var(--danger, #e5484d);
    border-bottom: 1px solid var(--line);
    background: var(--bg-alt);
  }
  .artifact-browser__err--choices {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .artifact-browser__err--choices > span { flex: 1 1 160px; }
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
    top: 4px;
    right: -1px;
    bottom: 14px;
    width: 8px;
    cursor: ew-resize;
    touch-action: none;
  }
  .bento-handle--right::after {
    content: "";
    position: absolute;
    top: 50%;
    right: 2px;
    width: 2px;
    height: 16px;
    transform: translateY(-50%);
    border-radius: 999px;
    background: var(--fg-mut);
    opacity: 0;
    transition: opacity 120ms ease, background 120ms ease;
  }
  .artifact-card:hover .bento-handle--right::after {
    opacity: 0.5;
  }
  .bento-handle--right:hover::after,
  .bento-handle--right:focus-visible::after,
  .artifact-card[data-resizing="1"] .bento-handle--right::after {
    opacity: 0.95;
    background: var(--brand);
  }
  .artifact-card[data-collapsed="1"] .bento-handle--right {
    top: 0;
    bottom: 0;
    right: -1px;
    width: 9px;
  }
  .artifact-card[data-collapsed="1"] .bento-handle--right::after {
    height: 14px;
    opacity: 0.4;
  }
  .artifact-card[data-collapsed="1"]:hover .bento-handle--right::after {
    opacity: 0.85;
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
    min-width: 0;
  }
  .artifact-fullscreen__head strong {
    font-size: 13px;
    flex: 1 1 0;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .artifact-fullscreen__body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior: contain;
  }
</style>
