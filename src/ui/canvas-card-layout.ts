import { resolvedBentoCols, type BentoSize } from "../bento-tile-size";
import type { CanvasCard } from "../canvas-board";

export const CANVAS_ROW_TRACK_PX = 36;
export const CANVAS_ROW_GAP_PX = 8;
export const CANVAS_ROW_PITCH_PX = CANVAS_ROW_TRACK_PX + CANVAS_ROW_GAP_PX;
export const CANVAS_COLLAPSED_HEIGHT_PX = 60;
export const CANVAS_MIN_EXPANDED_HEIGHT_PX = 120;
export const CANVAS_APP_DEFAULT_ROW_SPAN = 12;

export interface CanvasCardLayout {
  gridColumn: string;
  gridRow: string;
  rowSpan: number;
  heightPx: number;
  reservedHeightPx: number;
  collapsed: boolean;
  style: string;
}

export function canvasTrackHeightPx(rowSpan: number): number {
  const span = Math.max(1, Math.trunc(rowSpan));
  return span * CANVAS_ROW_TRACK_PX + (span - 1) * CANVAS_ROW_GAP_PX;
}

export function canvasRowSpanForHeightPx(heightPx: number): number {
  const clamped = Math.max(CANVAS_MIN_EXPANDED_HEIGHT_PX, Math.round(heightPx));
  return Math.max(3, Math.ceil((clamped + CANVAS_ROW_GAP_PX) / CANVAS_ROW_PITCH_PX));
}

export function computeCanvasCardLayout(
  card: Pick<CanvasCard, "kind" | "size" | "collapsed" | "heightPx">,
  boardCols: number,
  effectiveSize: BentoSize = card.size,
  liveHeightPx?: number,
): CanvasCardLayout {
  const cols = Math.max(1, Math.trunc(boardCols));
  const clampedCols = resolvedBentoCols(effectiveSize, cols);
  const gridColumn = effectiveSize.full || cols === 1 ? "1 / -1" : `span ${clampedCols}`;

  if (card.collapsed) {
    const rowSpan = cols === 1 ? 1 : 2;
    const gridRow = cols === 1 ? "auto" : `span ${rowSpan}`;
    const reservedHeightPx = cols === 1 ? CANVAS_COLLAPSED_HEIGHT_PX : canvasTrackHeightPx(rowSpan);
    return {
      gridColumn,
      gridRow,
      rowSpan,
      heightPx: CANVAS_COLLAPSED_HEIGHT_PX,
      reservedHeightPx,
      collapsed: true,
      style: `grid-column: ${gridColumn}; grid-row: ${gridRow}; height: ${CANVAS_COLLAPSED_HEIGHT_PX}px; min-height: ${CANVAS_COLLAPSED_HEIGHT_PX}px; max-height: ${CANVAS_COLLAPSED_HEIGHT_PX}px; align-self: start;`,
    };
  }

  const explicitHeight = liveHeightPx ?? card.heightPx;
  if (typeof explicitHeight === "number" && Number.isFinite(explicitHeight)) {
    const heightPx = Math.max(CANVAS_MIN_EXPANDED_HEIGHT_PX, Math.round(explicitHeight));
    if (cols === 1) {
      return {
        gridColumn,
        gridRow: "auto",
        rowSpan: canvasRowSpanForHeightPx(heightPx),
        heightPx,
        reservedHeightPx: heightPx,
        collapsed: false,
        style: `grid-column: ${gridColumn}; grid-row: auto; height: ${heightPx}px; align-self: start;`,
      };
    }
    const rowSpan = canvasRowSpanForHeightPx(heightPx);
    const reservedHeightPx = canvasTrackHeightPx(rowSpan);
    return {
      gridColumn,
      gridRow: `span ${rowSpan}`,
      rowSpan,
      heightPx,
      reservedHeightPx,
      collapsed: false,
      style: `grid-column: ${gridColumn}; grid-row: span ${rowSpan}; height: ${heightPx}px; align-self: start;`,
    };
  }

  const baseSpan = Math.max(4, effectiveSize.rows * 2);
  const rowSpan = card.kind === "app" ? Math.max(baseSpan, CANVAS_APP_DEFAULT_ROW_SPAN) : baseSpan;
  const reservedHeightPx = canvasTrackHeightPx(rowSpan);
  if (cols === 1) {
    return {
      gridColumn,
      gridRow: "auto",
      rowSpan,
      heightPx: reservedHeightPx,
      reservedHeightPx,
      collapsed: false,
      style: `grid-column: ${gridColumn}; grid-row: auto; height: ${reservedHeightPx}px; align-self: start;`,
    };
  }
  return {
    gridColumn,
    gridRow: `span ${rowSpan}`,
    rowSpan,
    heightPx: reservedHeightPx,
    reservedHeightPx,
    collapsed: false,
    style: `grid-column: ${gridColumn}; grid-row: span ${rowSpan}; height: 100%;`,
  };
}
