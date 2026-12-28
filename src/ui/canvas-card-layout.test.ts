import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CANVAS_APP_DEFAULT_ROW_SPAN,
  CANVAS_COLLAPSED_HEIGHT_PX,
  canvasTrackHeightPx,
  computeCanvasCardLayout,
} from "./canvas-card-layout";
import type { CanvasCardKind } from "../canvas-board";

const DRAWER_SOURCE = readFileSync(new URL("./ArtifactDrawer.svelte", import.meta.url), "utf8");

test("collapsed canvas cards shrink to exact 60px header height and never overflow reserved tracks for every kind and column count", () => {
  const kinds: CanvasCardKind[] = ["app", "widget", "browser", "computer", "terminal"];
  for (const kind of kinds) {
    for (const boardCols of [1, 2, 3, 4, 6, 8]) {
      const layout = computeCanvasCardLayout(
        {
          kind,
          size: { cols: 2, rows: 5, full: kind === "app" },
          collapsed: true,
          heightPx: 740,
        },
        boardCols,
      );
      assert.equal(layout.collapsed, true);
      assert.equal(layout.rowSpan, boardCols === 1 ? 1 : 2);
      assert.equal(layout.heightPx, CANVAS_COLLAPSED_HEIGHT_PX);
      assert.ok(layout.reservedHeightPx >= layout.heightPx);
      assert.match(layout.style, /height: 60px;/);
      assert.match(layout.style, /max-height: 60px;/);
      assert.equal(layout.gridRow, boardCols === 1 ? "auto" : "span 2");
    }
  }
});

test("expanded cards never exceed their reserved grid track height across any column count or freeform height", () => {
  const heights = [120, 185, 317, 520, 680, 950];
  for (const boardCols of [1, 2, 3, 4, 6, 8]) {
    for (const heightPx of heights) {
      const layout = computeCanvasCardLayout(
        {
          kind: "widget",
          size: { cols: 1, rows: 3, full: false },
          collapsed: false,
          heightPx,
        },
        boardCols,
      );
      assert.equal(layout.heightPx, heightPx);
      assert.ok(
        layout.reservedHeightPx >= layout.heightPx,
        `card height ${layout.heightPx}px overflowed reserved grid tracks ${layout.reservedHeightPx}px at cols=${boardCols}`,
      );
      if (boardCols >= 2) {
        assert.match(layout.gridRow, /^span \d+$/);
        assert.doesNotMatch(layout.style, /grid-row: auto;/);
      }
    }
  }
});

test("expanded app cards reserve 520px inside grid tracks instead of overflowing via CSS min-height", () => {
  for (const boardCols of [1, 2, 3]) {
    const layout = computeCanvasCardLayout(
      {
        kind: "app",
        size: { cols: 2, rows: 3, full: true },
        collapsed: false,
      },
      boardCols,
    );
    assert.equal(layout.rowSpan, CANVAS_APP_DEFAULT_ROW_SPAN);
    assert.equal(layout.reservedHeightPx, canvasTrackHeightPx(CANVAS_APP_DEFAULT_ROW_SPAN));
    assert.equal(layout.reservedHeightPx, 520);
  }
});

test("ArtifactDrawer removes overflowing app min-height rule and uses commitCards cleanly", () => {
  assert.doesNotMatch(DRAWER_SOURCE, /min-height:\s*520px/);
  assert.doesNotMatch(DRAWER_SOURCE, /\bpersistCards\(/);
  assert.match(DRAWER_SOURCE, /computeCanvasCardLayout/);
  assert.match(DRAWER_SOURCE, /\.artifact-board\[data-board-cols="1"\]/);
  assert.match(DRAWER_SOURCE, /\.artifact-card\[data-collapsed="1"\]/);
});

test("collapsed canvas cards keep horizontal right-edge resize handle mounted and preserve rows", () => {
  assert.match(DRAWER_SOURCE, /if \(card\.collapsed && axis !== "right"\) return;/);
  assert.match(DRAWER_SOURCE, /data-collapsed-handle=\{card\.collapsed \? "1" : "0"\}/);
  assert.match(DRAWER_SOURCE, /const widthOnly = dragAxis === "right" \|\| Boolean\(prevCard\?\.collapsed\);/);
  const expandedEnd = DRAWER_SOURCE.indexOf("bento-handle--corner");
  const rightHandle = DRAWER_SOURCE.indexOf("data-collapsed-handle=");
  assert.ok(expandedEnd > 0 && rightHandle > expandedEnd, "right handle must render outside expanded-only block");
});
