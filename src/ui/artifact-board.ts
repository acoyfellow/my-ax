import {
  BENTO_ROW_PX,
  clampBentoSize,
  formatBentoSpec,
  parseBentoSpec,
  type BentoSize,
} from "../bento-tile-size";

export const ARTIFACT_PANEL_DEFAULT_WIDTH = 420;
export const ARTIFACT_PANEL_MIN_WIDTH = 300;
export const ARTIFACT_PANEL_MAX_RATIO = 0.95;
export const ARTIFACT_CONVERSATION_MIN_WIDTH = 360;
export const ARTIFACT_DOCK_BREAKPOINT = 1040;
export const ARTIFACT_PANEL_LAYOUT_KEY = "my-ax-artifacts-panel";
export const ARTIFACT_BOARD_KEY_PREFIX = "my-ax-artifact-board:v1:";
export const ARTIFACT_ROW_PX = BENTO_ROW_PX;

export type ArtifactPanelLayout = {
  open: boolean;
  width: number;
  maximized: boolean;
};

export const DEFAULT_ARTIFACT_PANEL_LAYOUT: ArtifactPanelLayout = {
  open: false,
  width: ARTIFACT_PANEL_DEFAULT_WIDTH,
  maximized: false,
};

export type ArtifactCardKind = "terminal" | "computer" | "browser" | "widget";

export type ArtifactCard = {
  readonly id: string;
  readonly kind: ArtifactCardKind;
  readonly title: string;
  readonly source: "session" | "manual";
  readonly artifactId?: string;
  readonly computerId?: string;
  readonly recordingId?: string;
  readonly url?: string;
  readonly screenshotSrc?: string;
  readonly size: BentoSize;
  readonly collapsed?: boolean;
};

export type SavedArtifactBoard = {
  order: string[];
  sizes: Record<string, string>;
  collapsed: string[];
  hidden: string[];
  manual: ArtifactCard[];
};

export type SessionArtifactsPayload = {
  artifacts: ReadonlyArray<{ id: string; kind: string; title: string; created_at?: string; updated_at?: string }>;
  recordings: ReadonlyArray<{ id: string; created_at?: string }>;
};

export function emptySavedBoard(): SavedArtifactBoard {
  return { order: [], sizes: {}, collapsed: [], hidden: [], manual: [] };
}

export function defaultSizeForKind(kind: ArtifactCardKind): BentoSize {
  if (kind === "widget") return { cols: 1, rows: 4, full: false };
  return { cols: 2, rows: 4, full: false };
}

export function artifactBoardColumnsForWidth(panelWidthPx: number): number {
  if (!Number.isFinite(panelWidthPx) || panelWidthPx < 520) return 1;
  if (panelWidthPx < 780) return 2;
  if (panelWidthPx < 1100) return 3;
  return 4;
}

export function canDockArtifactPanel(viewportWidth: number): boolean {
  return viewportWidth >= ARTIFACT_DOCK_BREAKPOINT;
}

export function maxArtifactPanelWidth(viewportWidth: number): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return ARTIFACT_PANEL_DEFAULT_WIDTH;
  return Math.max(ARTIFACT_PANEL_MIN_WIDTH, Math.round(viewportWidth * ARTIFACT_PANEL_MAX_RATIO));
}

export function clampArtifactPanelWidth(requested: number, viewportWidth: number): number {
  const maxWidth = maxArtifactPanelWidth(viewportWidth);
  return Math.round(Math.min(Math.max(requested, ARTIFACT_PANEL_MIN_WIDTH), maxWidth));
}

export function artifactDockReservation(panelWidth: number, viewportWidth: number, leftDockWidth = 0): number {
  const available = Math.max(0, viewportWidth - ARTIFACT_CONVERSATION_MIN_WIDTH - Math.max(0, leftDockWidth));
  return Math.round(Math.min(Math.max(0, panelWidth), available));
}

export function parseArtifactPanelLayout(raw: string | null): ArtifactPanelLayout {
  if (!raw) return DEFAULT_ARTIFACT_PANEL_LAYOUT;
  try {
    const parsed = JSON.parse(raw) as Partial<ArtifactPanelLayout>;
    return {
      open: typeof parsed.open === "boolean" ? parsed.open : DEFAULT_ARTIFACT_PANEL_LAYOUT.open,
      width:
        typeof parsed.width === "number" && Number.isFinite(parsed.width)
          ? parsed.width
          : DEFAULT_ARTIFACT_PANEL_LAYOUT.width,
      maximized: typeof parsed.maximized === "boolean" ? parsed.maximized : DEFAULT_ARTIFACT_PANEL_LAYOUT.maximized,
    };
  } catch {
    return DEFAULT_ARTIFACT_PANEL_LAYOUT;
  }
}

export function boardStorageKey(sessionId: string): string {
  return `${ARTIFACT_BOARD_KEY_PREFIX}${sessionId}`;
}

function sanitizeCard(raw: unknown): ArtifactCard | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const id = typeof o.id === "string" ? o.id.trim() : "";
  const kind = o.kind;
  if (!id || (kind !== "terminal" && kind !== "computer" && kind !== "browser" && kind !== "widget")) {
    return null;
  }
  const title = typeof o.title === "string" && o.title.trim() ? o.title.trim() : kind;
  const fallback = defaultSizeForKind(kind);
  const parsedSize =
    typeof o.size === "string"
      ? parseBentoSpec(o.size)
      : o.size && typeof o.size === "object"
        ? clampBentoSize(
            Number((o.size as BentoSize).cols ?? fallback.cols),
            Number((o.size as BentoSize).rows ?? fallback.rows),
            3,
            Boolean((o.size as BentoSize).full),
          )
        : null;
  return {
    id,
    kind,
    title,
    source: o.source === "session" ? "session" : "manual",
    artifactId: typeof o.artifactId === "string" ? o.artifactId : undefined,
    computerId: typeof o.computerId === "string" ? o.computerId : undefined,
    recordingId: typeof o.recordingId === "string" ? o.recordingId : undefined,
    url: typeof o.url === "string" ? o.url : undefined,
    screenshotSrc: typeof o.screenshotSrc === "string" ? o.screenshotSrc : undefined,
    size: parsedSize ?? fallback,
    collapsed: Boolean(o.collapsed),
  };
}

export function parseSavedBoard(raw: string | null): SavedArtifactBoard {
  if (!raw) return emptySavedBoard();
  try {
    const parsed = JSON.parse(raw) as Partial<SavedArtifactBoard>;
    const manual = Array.isArray(parsed.manual)
      ? parsed.manual.map(sanitizeCard).filter((c): c is ArtifactCard => c !== null)
      : [];
    const sizes: Record<string, string> = {};
    if (parsed.sizes && typeof parsed.sizes === "object") {
      for (const [k, v] of Object.entries(parsed.sizes)) {
        if (typeof v === "string" && parseBentoSpec(v)) sizes[k] = v;
      }
    }
    return {
      order: Array.isArray(parsed.order) ? parsed.order.filter((x): x is string => typeof x === "string") : [],
      sizes,
      collapsed: Array.isArray(parsed.collapsed) ? parsed.collapsed.filter((x): x is string => typeof x === "string") : [],
      hidden: Array.isArray(parsed.hidden) ? parsed.hidden.filter((x): x is string => typeof x === "string") : [],
      manual,
    };
  } catch {
    return emptySavedBoard();
  }
}

export function cardsFromSessionPayload(payload: SessionArtifactsPayload): ArtifactCard[] {
  const out: ArtifactCard[] = [];
  for (const row of payload.artifacts ?? []) {
    if (row.kind !== "svelte") continue;
    out.push({
      id: `widget:${row.id}`,
      kind: "widget",
      title: row.title || "Widget",
      source: "session",
      artifactId: row.id,
      size: defaultSizeForKind("widget"),
    });
  }
  for (const rec of payload.recordings ?? []) {
    out.push({
      id: `browser:${rec.id}`,
      kind: "browser",
      title: "Browser replay",
      source: "session",
      recordingId: rec.id,
      size: defaultSizeForKind("browser"),
    });
  }
  return out;
}

export function reconcileArtifactBoard(
  discovered: ReadonlyArray<ArtifactCard>,
  saved: SavedArtifactBoard,
): ArtifactCard[] {
  const hiddenSet = new Set(saved.hidden);
  const collapsedSet = new Set(saved.collapsed);
  const byId = new Map<string, ArtifactCard>();

  for (const card of discovered) {
    if (hiddenSet.has(card.id)) continue;
    byId.set(card.id, card);
  }
  for (const card of saved.manual) {
    if (hiddenSet.has(card.id)) continue;
    if (!byId.has(card.id)) byId.set(card.id, card);
  }

  const orderedIds: string[] = [];
  const seen = new Set<string>();
  for (const id of saved.order) {
    if (byId.has(id) && !seen.has(id)) {
      orderedIds.push(id);
      seen.add(id);
    }
  }
  const freshIds: string[] = [];
  for (const id of byId.keys()) {
    if (!seen.has(id)) {
      freshIds.push(id);
      seen.add(id);
    }
  }

  return [...freshIds, ...orderedIds].map((id) => {
    const base = byId.get(id)!;
    const savedSize = saved.sizes[id] ? parseBentoSpec(saved.sizes[id]) : null;
    return {
      ...base,
      size: savedSize ?? base.size,
      collapsed: collapsedSet.has(id),
    };
  });
}

export function reorderArtifactCards(
  cards: ReadonlyArray<ArtifactCard>,
  fromId: string,
  toId: string,
): ArtifactCard[] {
  if (fromId === toId) return [...cards];
  const fromIdx = cards.findIndex((c) => c.id === fromId);
  const toIdx = cards.findIndex((c) => c.id === toId);
  if (fromIdx < 0 || toIdx < 0) return [...cards];
  const next = [...cards];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  return next;
}

export function withCardSize(saved: SavedArtifactBoard, cardId: string, size: BentoSize): SavedArtifactBoard {
  return {
    ...saved,
    sizes: {
      ...saved.sizes,
      [cardId]: formatBentoSpec(size),
    },
  };
}

export function withCardAdded(saved: SavedArtifactBoard, card: ArtifactCard): SavedArtifactBoard {
  const hidden = saved.hidden.filter((id) => id !== card.id);
  const manual = saved.manual.some((c) => c.id === card.id)
    ? saved.manual.map((c) => (c.id === card.id ? card : c))
    : [card, ...saved.manual];
  const order = [card.id, ...saved.order.filter((id) => id !== card.id)];
  return { ...saved, hidden, manual, order };
}

export function withCardRemoved(saved: SavedArtifactBoard, card: ArtifactCard): SavedArtifactBoard {
  const manual = saved.manual.filter((c) => c.id !== card.id);
  const order = saved.order.filter((id) => id !== card.id);
  const collapsed = saved.collapsed.filter((id) => id !== card.id);
  const hidden =
    card.source === "session" && !saved.hidden.includes(card.id)
      ? [...saved.hidden, card.id]
      : saved.hidden;
  return { ...saved, manual, order, collapsed, hidden };
}

export function withCardCollapsedToggled(saved: SavedArtifactBoard, cardId: string): SavedArtifactBoard {
  const has = saved.collapsed.includes(cardId);
  return {
    ...saved,
    collapsed: has ? saved.collapsed.filter((id) => id !== cardId) : [...saved.collapsed, cardId],
  };
}

export function withOrderSaved(saved: SavedArtifactBoard, cards: ReadonlyArray<ArtifactCard>): SavedArtifactBoard {
  return {
    ...saved,
    order: cards.map((c) => c.id),
  };
}
