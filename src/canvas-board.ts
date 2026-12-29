import {
  BENTO_MAX_COLS,
  clampBentoSize,
  formatBentoSpec,
  parseBentoSpec,
  type BentoSize,
} from "./bento-tile-size";

export const SESSION_CANVAS_FRAME = "session.canvas";
export const ARTIFACT_UPDATED_FRAME = "artifact.updated";
export const PERSONAL_APP_UPDATED_FRAME = "personal_app.updated";
export const MAX_CANVAS_CARDS = 24;
export const MAX_CANVAS_JSON_BYTES = 64 * 1024;
export const CANVAS_EARLIER_AGE_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_PROOF_ITEMS = 6;

export type CanvasCardKind = "terminal" | "computer" | "browser" | "widget" | "app" | "mcp_app" | "embed";
export type CanvasCardStatus = "waiting" | "checked" | "done" | "plain";
export type CanvasSortMode = "newest" | "kind" | "status";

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
  readonly updatedAt?: string;
  readonly pinned?: boolean;
  readonly archived?: boolean;
  readonly status?: CanvasCardStatus;
  readonly statusText?: string;
  readonly proof?: readonly string[];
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

export function cleanIsoTimestamp(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 64) return undefined;
  // Normalize SQLite "YYYY-MM-DD HH:MM:SS" to ISO UTC when needed.
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(trimmed)
    ? `${trimmed.replace(" ", "T")}Z`
    : trimmed;
  const parsed = Date.parse(normalized);
  if (!Number.isFinite(parsed)) return undefined;
  return new Date(parsed).toISOString();
}

function cleanProof(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const item of value) {
    if (out.length >= MAX_PROOF_ITEMS) break;
    const text = cleanString(item, 160);
    if (text) out.push(text);
  }
  return out.length > 0 ? out : undefined;
}

function cleanStatus(value: unknown, proof: readonly string[] | undefined): CanvasCardStatus | undefined {
  if (value !== "waiting" && value !== "checked" && value !== "done" && value !== "plain") {
    return undefined;
  }
  // "checked" is only honored when at least one real check/proof line is attached.
  if (value === "checked" && (!proof || proof.length === 0)) {
    return "plain";
  }
  return value;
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
  const updatedAt = cleanIsoTimestamp(o.updatedAt);
  const pinned = o.pinned === true ? true : undefined;
  const archived = !pinned && o.archived === true ? true : undefined;
  const proof = cleanProof(o.proof);
  const rawStatus = cleanStatus(o.status, proof);
  const status = archived && rawStatus === "waiting" ? "plain" : rawStatus;
  const statusText = cleanString(o.statusText, 140);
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
    ...(updatedAt ? { updatedAt } : {}),
    ...(pinned ? { pinned } : {}),
    ...(archived ? { archived } : {}),
    ...(status && status !== "plain" ? { status } : {}),
    ...(statusText ? { statusText } : {}),
    ...(proof ? { proof } : {}),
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

function samePanelTarget(existing: CanvasCard, incoming: CanvasCard): boolean {
  if (existing.id === incoming.id) return true;
  if (existing.kind !== incoming.kind) return false;
  if (incoming.artifactId && existing.artifactId === incoming.artifactId) return true;
  if (incoming.url && existing.url === incoming.url && (incoming.kind === "app" || incoming.kind === "embed")) return true;
  return false;
}

function cardTimeMs(card: CanvasCard, fallbackDates?: Readonly<Record<string, string>>): number {
  const iso = card.updatedAt ?? fallbackDates?.[card.id];
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function pickEvictionIndex(cards: readonly CanvasCard[]): number {
  // Evict lowest-priority oldest card: archived first, then unpinned non-waiting, then oldest overall.
  let bestIdx = 0;
  let bestScore = Infinity;
  for (let i = 0; i < cards.length; i++) {
    const c = cards[i]!;
    const tier = c.archived ? 0 : c.pinned ? 2 : c.status === "waiting" ? 3 : 1;
    const time = cardTimeMs(c);
    // Lower tier and older timestamp (or earlier position) evicts first.
    const score = tier * 1e15 + (time > 0 ? time : i);
    if (score < bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export function addCanvasCardWithMeta(
  state: CanvasBoardState,
  card: CanvasCard,
  nowIso: string = new Date().toISOString(),
): { state: CanvasBoardState; card: CanvasCard; replaced: boolean; evicted?: CanvasCard } {
  const raw = sanitizeCanvasCard({ ...card, updatedAt: card.updatedAt ?? nowIso });
  if (!raw) return { state, card, replaced: false };

  const existingIdx = state.cards.findIndex((c) => samePanelTarget(c, raw));
  if (existingIdx >= 0) {
    const prev = state.cards[existingIdx]!;
    const merged = sanitizeCanvasCard({
      ...prev,
      ...raw,
      id: prev.id,
      // Updating an existing item must retain its outer shape (size, height, collapsed) and position
      // (order, pinned, archived, updatedAt sort anchor). Explicit layout edits go through updateCanvasCard.
      size: prev.size,
      heightPx: prev.heightPx,
      collapsed: prev.collapsed,
      pinned: prev.pinned,
      archived: card.archived === true ? true : undefined,
      updatedAt: prev.updatedAt ?? raw.updatedAt ?? nowIso,
    }) ?? prev;
    return {
      state: { cards: state.cards.map((c, i) => (i === existingIdx ? merged : c)) },
      card: merged,
      replaced: true,
    };
  }

  const nextCards = [...state.cards];
  let evicted: CanvasCard | undefined;
  if (nextCards.length >= MAX_CANVAS_CARDS) {
    const evictIdx = pickEvictionIndex(nextCards);
    evicted = nextCards.splice(evictIdx, 1)[0];
  }
  nextCards.push(raw);
  return {
    state: { cards: nextCards },
    card: raw,
    replaced: false,
    ...(evicted ? { evicted } : {}),
  };
}

export function addCanvasCard(state: CanvasBoardState, card: CanvasCard): CanvasBoardState {
  return addCanvasCardWithMeta(state, card).state;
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
  patch: {
    title?: unknown;
    size?: unknown;
    heightPx?: unknown;
    collapsed?: unknown;
    pinned?: unknown;
    archived?: unknown;
    status?: unknown;
    statusText?: unknown;
    proof?: unknown;
    updatedAt?: unknown;
  },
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
  const nextPinned = typeof patch.pinned === "boolean" ? (patch.pinned ? true : undefined) : current.pinned;
  const nextArchived =
    nextPinned
      ? undefined
      : typeof patch.archived === "boolean"
        ? (patch.archived ? true : undefined)
        : current.archived;
  const nextProof =
    patch.proof === null
      ? undefined
      : patch.proof !== undefined
        ? cleanProof(patch.proof)
        : current.proof;
  const requestedStatus =
    patch.status === null
      ? undefined
      : patch.status !== undefined
        ? cleanStatus(patch.status, nextProof)
        : cleanStatus(current.status, nextProof);
  const nextStatus = nextArchived && requestedStatus === "waiting" ? undefined : requestedStatus === "plain" ? undefined : requestedStatus;
  const nextStatusText =
    patch.statusText === null
      ? undefined
      : patch.statusText !== undefined
        ? cleanString(patch.statusText, 140)
        : nextArchived && current.status === "waiting"
          ? undefined
          : current.statusText;
  const nextUpdatedAt =
    patch.updatedAt !== undefined
      ? cleanIsoTimestamp(patch.updatedAt) ?? current.updatedAt
      : current.updatedAt;

  const updated: CanvasCard = {
    ...current,
    title: nextTitle,
    size: nextSize,
    collapsed: nextCollapsed,
    ...(nextHeightPx !== undefined ? { heightPx: nextHeightPx } : {}),
    ...(nextUpdatedAt ? { updatedAt: nextUpdatedAt } : {}),
    ...(nextPinned ? { pinned: true } : {}),
    ...(nextArchived ? { archived: true } : {}),
    ...(nextStatus ? { status: nextStatus } : {}),
    ...(nextStatusText ? { statusText: nextStatusText } : {}),
    ...(nextProof ? { proof: nextProof } : {}),
  };
  if (nextHeightPx === undefined && "heightPx" in updated) delete (updated as { heightPx?: number }).heightPx;
  if (!nextPinned && "pinned" in updated) delete (updated as { pinned?: boolean }).pinned;
  if (!nextArchived && "archived" in updated) delete (updated as { archived?: boolean }).archived;
  if (!nextStatus && "status" in updated) delete (updated as { status?: CanvasCardStatus }).status;
  if (!nextStatusText && "statusText" in updated) delete (updated as { statusText?: string }).statusText;
  if (!nextProof && "proof" in updated) delete (updated as { proof?: readonly string[] }).proof;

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

export function effectiveCanvasCardStatus(
  card: CanvasCard,
  missionStatus?: string | null,
): CanvasCardStatus {
  const ms = typeof missionStatus === "string" ? missionStatus.trim().toLowerCase() : "";
  if (card.status === "waiting" && !card.archived) return "waiting";
  if (ms === "waiting_decision" && !card.archived) return "waiting";
  if (card.status === "checked" && card.proof && card.proof.length > 0) return "checked";
  if (card.status === "done" || ms === "completed" || ms === "done") return "done";
  return "plain";
}

export function isCanvasCardEarlier(
  card: CanvasCard,
  nowMs: number,
  fallbackUpdatedAt?: string | null,
  missionStatus?: string | null,
): boolean {
  const status = effectiveCanvasCardStatus(card, missionStatus);
  if (status === "waiting") return false;
  if (card.pinned) return false;
  if (card.archived) return true;
  const iso = card.updatedAt ?? fallbackUpdatedAt ?? undefined;
  if (!iso) return false;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return false;
  return nowMs - ts > CANVAS_EARLIER_AGE_MS;
}

const STATUS_SORT_RANK: Record<CanvasCardStatus, number> = {
  waiting: 0,
  checked: 1,
  plain: 2,
  done: 3,
};

export function groupAndSortCanvasCards(
  cards: readonly CanvasCard[],
  sort: CanvasSortMode,
  nowMs: number,
  fallbackDates?: Readonly<Record<string, string>>,
  missionStatuses?: Readonly<Record<string, string>>,
): { waiting: CanvasCard[]; now: CanvasCard[]; earlier: CanvasCard[] } {
  const indexById = new Map(cards.map((c, i) => [c.id, i]));
  const cmp = (a: CanvasCard, b: CanvasCard): number => {
    if (sort === "kind") {
      const k = a.kind.localeCompare(b.kind);
      if (k !== 0) return k;
    } else if (sort === "status") {
      const sa = STATUS_SORT_RANK[effectiveCanvasCardStatus(a, missionStatuses?.[a.id])];
      const sb = STATUS_SORT_RANK[effectiveCanvasCardStatus(b, missionStatuses?.[b.id])];
      if (sa !== sb) return sa - sb;
    }
    const tb = cardTimeMs(b, fallbackDates);
    const ta = cardTimeMs(a, fallbackDates);
    if (tb !== ta) return tb - ta;
    return (indexById.get(a.id) ?? 0) - (indexById.get(b.id) ?? 0);
  };

  const waiting: CanvasCard[] = [];
  const now: CanvasCard[] = [];
  const earlier: CanvasCard[] = [];
  for (const card of cards) {
    const ms = missionStatuses?.[card.id];
    const eff = effectiveCanvasCardStatus(card, ms);
    if (eff === "waiting") {
      waiting.push(card);
    } else if (isCanvasCardEarlier(card, nowMs, fallbackDates?.[card.id], ms)) {
      earlier.push(card);
    } else {
      now.push(card);
    }
  }
  waiting.sort(cmp);
  now.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || cmp(a, b));
  earlier.sort(cmp);
  return { waiting, now, earlier };
}
