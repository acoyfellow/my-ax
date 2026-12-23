import type { PinSize } from "./session-pin-size";

export const BENTO_MIN_COLS = 1;
export const BENTO_MAX_COLS = 8;
export const BENTO_MIN_ROWS = 1;
export const BENTO_MAX_ROWS = 48;
export const BENTO_ROW_PX = 72;
export const BENTO_GAP_PX = 6;

export type BentoSize = {
  readonly cols: number;
  readonly rows: number;
  readonly full?: boolean;
};

const LEGACY_TO_BENTO: Record<PinSize, BentoSize> = {
  small: { cols: 1, rows: 1, full: false },
  medium: { cols: 2, rows: 1, full: true },
  large: { cols: 2, rows: 2, full: true },
  xlarge: { cols: 2, rows: 3, full: true },
};

const BENTO_PATTERN = /^(full|[1-8])x([1-9]|[1-3][0-9]|4[0-8])$/;

export function clampBentoSize(
  cols: number,
  rows: number,
  maxCols = BENTO_MAX_COLS,
  full = false,
): BentoSize {
  const safeMaxCols = Math.max(BENTO_MIN_COLS, Math.min(BENTO_MAX_COLS, Math.round(maxCols)));
  const clampedCols = Math.max(BENTO_MIN_COLS, Math.min(safeMaxCols, Math.round(cols)));
  const clampedRows = Math.max(BENTO_MIN_ROWS, Math.min(BENTO_MAX_ROWS, Math.round(rows)));
  return {
    cols: full ? safeMaxCols : clampedCols,
    rows: clampedRows,
    full: full || (safeMaxCols > 1 && clampedCols >= safeMaxCols),
  };
}

export function parseBentoSpec(value: unknown): BentoSize | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed in LEGACY_TO_BENTO) return LEGACY_TO_BENTO[trimmed as PinSize];
  const match = BENTO_PATTERN.exec(trimmed);
  if (!match) return null;
  if (match[1] === "full") {
    return { cols: BENTO_MAX_COLS, rows: Number(match[2]), full: true };
  }
  return { cols: Number(match[1]), rows: Number(match[2]), full: false };
}

export function bentoSizeOf(value: unknown): BentoSize {
  return parseBentoSpec(value) ?? LEGACY_TO_BENTO.small;
}

export function resolvedBentoCols(size: BentoSize, gridCols: number): number {
  const safeGrid = Math.max(BENTO_MIN_COLS, Math.min(BENTO_MAX_COLS, Math.round(gridCols)));
  if (size.full) return safeGrid;
  return Math.max(BENTO_MIN_COLS, Math.min(safeGrid, Math.round(size.cols)));
}

export function formatBentoSpec(size: BentoSize): string {
  const rows = Math.max(BENTO_MIN_ROWS, Math.min(BENTO_MAX_ROWS, Math.round(size.rows)));
  if (size.full) return `fullx${rows}`;
  const cols = Math.max(BENTO_MIN_COLS, Math.min(BENTO_MAX_COLS, Math.round(size.cols)));
  return `${cols}x${rows}`;
}

export function formatBentoLabel(size: BentoSize, gridCols?: number): string {
  const rows = Math.max(BENTO_MIN_ROWS, Math.min(BENTO_MAX_ROWS, Math.round(size.rows)));
  if (size.full) return `Full × ${rows}`;
  const cols = gridCols ? resolvedBentoCols(size, gridCols) : Math.max(BENTO_MIN_COLS, Math.min(BENTO_MAX_COLS, Math.round(size.cols)));
  return `${cols} × ${rows}`;
}

export function bentoGridColumnsForWidth(sidebarWidthPx: number): number {
  if (!Number.isFinite(sidebarWidthPx) || sidebarWidthPx < 250) return 1;
  if (sidebarWidthPx < 500) return 2;
  if (sidebarWidthPx < 640) return 3;
  return 4;
}

export function legacyPinSizeForBento(size: BentoSize): PinSize {
  if (size.rows >= 3) return "xlarge";
  if (size.rows >= 2) return "large";
  if (size.full || size.cols >= 2) return "medium";
  return "small";
}

export type BentoResizeAxis = "both" | "right" | "bottom";

export function snapBentoDrag(
  start: BentoSize,
  dx: number,
  dy: number,
  colWidthPx: number,
  maxCols: number,
  axis: BentoResizeAxis = "both",
  rowHeightPx = BENTO_ROW_PX,
  gapPx = BENTO_GAP_PX,
): BentoSize {
  const colStep = Math.max(40, colWidthPx + gapPx);
  const rowStep = Math.max(32, rowHeightPx + gapPx);
  const startCols = resolvedBentoCols(start, maxCols);
  const deltaCols = axis === "bottom" ? 0 : Math.round(dx / colStep);
  const deltaRows = axis === "right" ? 0 : Math.round(dy / rowStep);
  const nextCols = Math.max(BENTO_MIN_COLS, Math.min(maxCols, startCols + deltaCols));
  const nextFull = axis === "bottom" ? Boolean(start.full) : maxCols > 1 && nextCols >= maxCols;
  return clampBentoSize(nextCols, start.rows + deltaRows, maxCols, nextFull);
}
