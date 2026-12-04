import type { PinSize } from "./session-pin-size";

export const BENTO_MIN_COLS = 1;
export const BENTO_MAX_COLS = 4;
export const BENTO_MIN_ROWS = 1;
export const BENTO_MAX_ROWS = 6;
export const BENTO_ROW_PX = 64;
export const BENTO_GAP_PX = 6;

export type BentoSize = {
  readonly cols: number;
  readonly rows: number;
};

const LEGACY_TO_BENTO: Record<PinSize, BentoSize> = {
  small: { cols: 1, rows: 1 },
  medium: { cols: 2, rows: 1 },
  large: { cols: 2, rows: 2 },
  xlarge: { cols: 2, rows: 4 },
};

const BENTO_PATTERN = /^([1-4])x([1-6])$/;

export function clampBentoSize(cols: number, rows: number, maxCols = BENTO_MAX_COLS): BentoSize {
  const safeMaxCols = Math.max(BENTO_MIN_COLS, Math.min(BENTO_MAX_COLS, Math.round(maxCols)));
  return {
    cols: Math.max(BENTO_MIN_COLS, Math.min(safeMaxCols, Math.round(cols))),
    rows: Math.max(BENTO_MIN_ROWS, Math.min(BENTO_MAX_ROWS, Math.round(rows))),
  };
}

export function parseBentoSpec(value: unknown): BentoSize | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed in LEGACY_TO_BENTO) return LEGACY_TO_BENTO[trimmed as PinSize];
  const match = BENTO_PATTERN.exec(trimmed);
  if (!match) return null;
  return { cols: Number(match[1]), rows: Number(match[2]) };
}

export function bentoSizeOf(value: unknown): BentoSize {
  return parseBentoSpec(value) ?? LEGACY_TO_BENTO.small;
}

export function formatBentoSpec(size: BentoSize): string {
  const clamped = clampBentoSize(size.cols, size.rows);
  return `${clamped.cols}x${clamped.rows}`;
}

export function formatBentoLabel(size: BentoSize): string {
  const clamped = clampBentoSize(size.cols, size.rows);
  return `${clamped.cols} × ${clamped.rows}`;
}

export function bentoGridColumnsForWidth(sidebarWidthPx: number): number {
  if (!Number.isFinite(sidebarWidthPx) || sidebarWidthPx < 250) return 1;
  if (sidebarWidthPx < 420) return 2;
  if (sidebarWidthPx < 580) return 3;
  return 4;
}

export function legacyPinSizeForBento(size: BentoSize): PinSize {
  if (size.rows >= 4) return "xlarge";
  if (size.rows >= 2) return "large";
  if (size.cols >= 2) return "medium";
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
  const deltaCols = axis === "bottom" ? 0 : Math.round(dx / colStep);
  const deltaRows = axis === "right" ? 0 : Math.round(dy / rowStep);
  return clampBentoSize(start.cols + deltaCols, start.rows + deltaRows, maxCols);
}
