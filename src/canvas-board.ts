import {
  BENTO_MAX_COLS,
  clampBentoSize,
  formatBentoSpec,
  parseBentoSpec,
  type BentoSize,
} from "./bento-tile-size";

export const SESSION_CANVAS_FRAME = "session.canvas";
export const MAX_CANVAS_CARDS = 24;
export const MAX_CANVAS_JSON_BYTES = 64 * 1024;

export type CanvasCardKind = "terminal" | "computer" | "browser" | "widget" | "app" | "mcp_app" | "embed";

export function isSafeEmbedUrl(url: string | undefined): url is string {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  try {
    const u = new URL(trimmed);
    return u.protocol === "https:";
  } catch {
    return false;
  }
}

export function isSafeMcpAppRenderUrl(url: string | undefined): url is string {
  return typeof url === "string" && /^\/api\/mcp-apps\/render\?/.test(url.trim());
}

export type CanvasCard = {
  readonly id: string;
  readonly kind: CanvasCardKind;
  readonly title: string;
  readonly size: BentoSize;
  readonly heightPx?: number;
  readonly collapsed?: boolean;
  readonly artifactId?: string;
  readonly computerId?: string;
  readonly recordingId?: string;
  readonly liveSessionId?: string;
  readonly url?: string;
  readonly screenshotSrc?: string;
};

export type CanvasBoardState = {
  readonly cards: readonly CanvasCard[];
};

export const EMPTY_CANVAS_BOARD: CanvasBoardState = { cards: [] };

export function defaultCanvasCardSize(kind: CanvasCardKind): BentoSize {
  if (kind === "widget") return { cols: 1, rows: 4, full: false };
  return { cols: 2, rows: 4, full: false };
}

function cleanString(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

function parseSizeInput(raw: unknown, fallback: BentoSize): BentoSize {
  if (typeof raw === "string") {
    const parsed = parseBentoSpec(raw);
    if (parsed) return clampBentoSize(parsed.cols, Math.max(2, parsed.rows), BENTO_MAX_COLS, Boolean(parsed.full));
  }
  if (raw && typeof raw === "object") {
    const obj = raw as { cols?: unknown; rows?: unknown; full?: unknown };
    const cols = Number(obj.cols ?? fallback.cols);
    const rows = Number(obj.rows ?? fallback.rows);
    if (Number.isFinite(cols) && Number.isFinite(rows)) {
      return clampBentoSize(cols, Math.max(2, rows), BENTO_MAX_COLS, Boolean(obj.full));
    }
  }
  return fallback;
}

export function sanitizeCanvasCard(raw: unknown): CanvasCard | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const id = cleanString(o.id, 128);
  const kind = o.kind;
  if (!id || (kind !== "terminal" && kind !== "computer" && kind !== "browser" && kind !== "widget" && kind !== "app" && kind !== "mcp_app" && kind !== "embed")) {
    return null;
  }
  const fallback = defaultCanvasCardSize(kind);
  const title = cleanString(o.title, 120) ?? kind;
  const artifactId = cleanString(o.artifactId, 128);
  const computerId = cleanString(o.computerId, 80);
  const recordingId = cleanString(o.recordingId, 128);
  const liveSessionId = cleanString(o.liveSessionId, 128);
  const rawUrl = cleanString(o.url, 2000);
  const url = kind === "mcp_app" ? (isSafeMcpAppRenderUrl(rawUrl) ? rawUrl : undefined) : kind === "embed" ? (isSafeEmbedUrl(rawUrl) ? rawUrl : undefined) : rawUrl;
  const screenshotSrc = cleanString(o.screenshotSrc, 2000);
  const heightPx = typeof o.heightPx === "number" && Number.isFinite(o.heightPx)
    ? Math.max(120, Math.round(o.heightPx))
    : undefined;
  return {
    id,
    kind,
    title,
    size: parseSizeInput(o.size, fallback),
    ...(heightPx !== undefined ? { heightPx } : {}),
    collapsed: Boolean(o.collapsed),
    ...(artifactId ? { artifactId } : {}),
    ...(computerId ? { computerId } : {}),
    ...(recordingId ? { recordingId } : {}),
    ...(liveSessionId ? { liveSessionId } : {}),
    ...(url ? { url } : {}),
    ...(screenshotSrc ? { screenshotSrc } : {}),
  };
}

export function sanitizeCanvasCards(raw: unknown): CanvasCard[] {
  if (!Array.isArray(raw)) return [];
  const out: CanvasCard[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_CANVAS_CARDS) break;
    const card = sanitizeCanvasCard(item);
    if (!card || seen.has(card.id)) continue;
    seen.add(card.id);
    out.push(card);
  }
  return out;
}

export function parseCanvasBoard(raw: string | null | undefined): CanvasBoardState {
  if (!raw) return EMPTY_CANVAS_BOARD;
  try {
    const parsed = JSON.parse(raw) as { cards?: unknown } | unknown[];
    const list = Array.isArray(parsed) ? parsed : parsed?.cards;
    return { cards: sanitizeCanvasCards(list) };
  } catch {
    return EMPTY_CANVAS_BOARD;
  }
}

export function serializeCanvasBoard(state: CanvasBoardState): { state: CanvasBoardState; json: string } {
  const cards = sanitizeCanvasCards(state.cards);
  const serialized = JSON.stringify({
    cards: cards.map((card) => ({
      ...card,
      size: formatBentoSpec(card.size),
    })),
  });
  if (serialized.length > MAX_CANVAS_JSON_BYTES) {
    throw new Error("Canvas board exceeds size limit");
  }
  return { state: { cards }, json: serialized };
}

export function nextTerminalCardId(cards: readonly CanvasCard[]): { id: string; title: string } {
  const used = new Set(cards.map((c) => c.id));
  let n = 1;
  while (used.has(`terminal:${n}`)) n += 1;
  return { id: `terminal:${n}`, title: `Terminal ${n}` };
}

export function addCanvasCard(state: CanvasBoardState, card: CanvasCard): CanvasBoardState {
  const clean = sanitizeCanvasCard(card);
  if (!clean) return state;
  const exists = state.cards.some((c) => c.id === clean.id);
  if (exists) {
    return {
      cards: state.cards.map((c) => (c.id === clean.id ? clean : c)),
    };
  }
  return {
    cards: [...state.cards, clean].slice(0, MAX_CANVAS_CARDS),
  };
}

export function findCanvasCardIndex(cards: readonly CanvasCard[], target: string): number {
  const needle = target.trim();
  if (!needle) return -1;
  const byId = cards.findIndex((c) => c.id === needle);
  if (byId >= 0) return byId;
  const lower = needle.toLowerCase();
  return cards.findIndex((c) => c.title.toLowerCase() === lower);
}

export function updateCanvasCard(
  state: CanvasBoardState,
  target: string,
  patch: { title?: unknown; size?: unknown; heightPx?: unknown; collapsed?: unknown },
): { state: CanvasBoardState; updated: CanvasCard | null } {
  const idx = findCanvasCardIndex(state.cards, target);
  if (idx < 0) return { state, updated: null };
  const current = state.cards[idx]!;
  const nextTitle = cleanString(patch.title, 120) ?? current.title;
  const nextSize = patch.size !== undefined ? parseSizeInput(patch.size, current.size) : current.size;
  const nextHeightPx =
    typeof patch.heightPx === "number" && Number.isFinite(patch.heightPx)
      ? Math.max(120, Math.round(patch.heightPx))
      : patch.heightPx === null
        ? undefined
        : current.heightPx;
  const nextCollapsed = typeof patch.collapsed === "boolean" ? patch.collapsed : current.collapsed;
  const updated: CanvasCard = {
    ...current,
    title: nextTitle,
    size: nextSize,
    ...(nextHeightPx !== undefined ? { heightPx: nextHeightPx } : {}),
    collapsed: nextCollapsed,
  };
  if (nextHeightPx === undefined && "heightPx" in updated) {
    delete (updated as { heightPx?: number }).heightPx;
  }
  const cards = state.cards.map((c, i) => (i === idx ? updated : c));
  return { state: { cards }, updated };
}

export function removeCanvasCard(
  state: CanvasBoardState,
  target: string,
): { state: CanvasBoardState; removed: CanvasCard | null } {
  const idx = findCanvasCardIndex(state.cards, target);
  if (idx < 0) return { state, removed: null };
  const removed = state.cards[idx]!;
  return {
    state: { cards: state.cards.filter((_, i) => i !== idx) },
    removed,
  };
}

export function reorderCanvasCards(state: CanvasBoardState, order: readonly string[]): CanvasBoardState {
  const byId = new Map(state.cards.map((c) => [c.id, c]));
  const next: CanvasCard[] = [];
  const placed = new Set<string>();
  for (const id of order) {
    const card = byId.get(id);
    if (card && !placed.has(card.id)) {
      next.push(card);
      placed.add(card.id);
    }
  }
  for (const card of state.cards) {
    if (!placed.has(card.id)) next.push(card);
  }
  return { cards: next };
}

export function closeAllCanvasCards(): CanvasBoardState {
  return EMPTY_CANVAS_BOARD;
}
