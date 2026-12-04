import {
  BENTO_GAP_PX,
  BENTO_ROW_PX,
  clampBentoSize,
  resolvedBentoCols,
  snapBentoDrag,
  type BentoResizeAxis,
  type BentoSize,
} from "../bento-tile-size";

export type BentoResizeState =
  | { readonly phase: "idle" }
  | {
      readonly phase: "dragging";
      readonly sessionId: string;
      readonly pointerId: number;
      readonly axis: BentoResizeAxis;
      readonly startX: number;
      readonly startY: number;
      readonly startSize: BentoSize;
      readonly preview: BentoSize;
      readonly colWidth: number;
      readonly maxCols: number;
      readonly moved: boolean;
    };

export type BentoResizeEvent =
  | {
      readonly type: "start";
      readonly sessionId: string;
      readonly pointerId: number;
      readonly axis: BentoResizeAxis;
      readonly clientX: number;
      readonly clientY: number;
      readonly startSize: BentoSize;
      readonly colWidth: number;
      readonly maxCols: number;
    }
  | {
      readonly type: "move";
      readonly pointerId: number;
      readonly clientX: number;
      readonly clientY: number;
    }
  | {
      readonly type: "end";
      readonly pointerId: number;
    }
  | {
      readonly type: "cancel";
    };

export type BentoResizeEffect =
  | { readonly type: "commit"; readonly sessionId: string; readonly size: BentoSize }
  | { readonly type: "suppress_click" };

export type BentoResizeTransition = {
  readonly state: BentoResizeState;
  readonly effects: readonly BentoResizeEffect[];
};

export const INITIAL_BENTO_RESIZE_STATE: BentoResizeState = { phase: "idle" };

const DRAG_MOVE_THRESHOLD_PX = 4;

export function stepBentoResize(
  state: BentoResizeState,
  event: BentoResizeEvent,
  rowHeightPx = BENTO_ROW_PX,
  gapPx = BENTO_GAP_PX,
): BentoResizeTransition {
  if (event.type === "start") {
    const startCols = resolvedBentoCols(event.startSize, event.maxCols);
    const startSize = clampBentoSize(startCols, event.startSize.rows, event.maxCols, Boolean(event.startSize.full));
    return {
      state: {
        phase: "dragging",
        sessionId: event.sessionId,
        pointerId: event.pointerId,
        axis: event.axis,
        startX: event.clientX,
        startY: event.clientY,
        startSize,
        preview: startSize,
        colWidth: Math.max(40, event.colWidth),
        maxCols: Math.max(1, event.maxCols),
        moved: false,
      },
      effects: [],
    };
  }

  if (state.phase !== "dragging") {
    return { state, effects: [] };
  }

  if (event.type === "cancel") {
    return {
      state: INITIAL_BENTO_RESIZE_STATE,
      effects: state.moved ? [{ type: "suppress_click" }] : [],
    };
  }

  if (event.pointerId !== state.pointerId) {
    return { state, effects: [] };
  }

  if (event.type === "move") {
    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;
    const moved = state.moved || Math.hypot(dx, dy) >= DRAG_MOVE_THRESHOLD_PX;
    const preview = snapBentoDrag(
      state.startSize,
      dx,
      dy,
      state.colWidth,
      state.maxCols,
      state.axis,
      rowHeightPx,
      gapPx,
    );
    if (
      moved === state.moved &&
      preview.cols === state.preview.cols &&
      preview.rows === state.preview.rows &&
      Boolean(preview.full) === Boolean(state.preview.full)
    ) {
      return { state, effects: [] };
    }
    return {
      state: { ...state, moved, preview },
      effects: [],
    };
  }

  const changed =
    state.preview.cols !== state.startSize.cols ||
    state.preview.rows !== state.startSize.rows ||
    Boolean(state.preview.full) !== Boolean(state.startSize.full);
  const effects: BentoResizeEffect[] = [];
  if (state.moved || changed) effects.push({ type: "suppress_click" });
  if (changed) effects.push({ type: "commit", sessionId: state.sessionId, size: state.preview });
  return {
    state: INITIAL_BENTO_RESIZE_STATE,
    effects,
  };
}
