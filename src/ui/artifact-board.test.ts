import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  artifactBoardColumnsForWidth,
  artifactDockReservation,
  cardsFromSessionPayload,
  clampArtifactPanelWidth,
  defaultSizeForKind,
  emptySavedBoard,
  maxArtifactPanelWidth,
  parseSavedBoard,
  reconcileArtifactBoard,
  reorderArtifactCards,
  withCardAdded,
  withCardCollapsedToggled,
  withCardRemoved,
  withCardSize,
  withOrderSaved,
  type ArtifactCard,
} from "./artifact-board";

describe("artifact-board", () => {
  it("maps drawer widths to readable kanban columns", () => {
    assert.equal(artifactBoardColumnsForWidth(360), 1);
    assert.equal(artifactBoardColumnsForWidth(519), 1);
    assert.equal(artifactBoardColumnsForWidth(520), 2);
    assert.equal(artifactBoardColumnsForWidth(779), 2);
    assert.equal(artifactBoardColumnsForWidth(780), 3);
    assert.equal(artifactBoardColumnsForWidth(1099), 3);
    assert.equal(artifactBoardColumnsForWidth(1100), 4);
  });

  it("clamps right drawer width up to 95% of viewport and reserves safe chat space", () => {
    assert.equal(maxArtifactPanelWidth(1600), 1520);
    assert.equal(clampArtifactPanelWidth(420, 1440), 420);
    assert.equal(clampArtifactPanelWidth(1500, 1440), 1368);
    assert.equal(clampArtifactPanelWidth(180, 1440), 300);
    assert.equal(clampArtifactPanelWidth(2500, 2000), 1900);
    assert.equal(artifactDockReservation(420, 1440, 300), 420);
    assert.equal(artifactDockReservation(1368, 1440, 300), 780);
  });

  it("reconciles discovered session artifacts with manual cards, order, sizes, and hidden list", () => {
    const discovered = cardsFromSessionPayload({
      artifacts: [
        { id: "art-1", kind: "svelte", title: "Live Chart" },
        { id: "img-1", kind: "image", title: "Ignored raster" },
      ],
      recordings: [{ id: "rec-9" }],
    });
    assert.equal(discovered.length, 2);

    const terminal: ArtifactCard = {
      id: "terminal:1",
      kind: "terminal",
      title: "Terminal 1",
      source: "manual",
      size: defaultSizeForKind("terminal"),
    };

    let saved = emptySavedBoard();
    saved = withCardAdded(saved, terminal);
    saved = withCardSize(saved, "widget:art-1", { cols: 1, rows: 2, full: false });
    saved = withCardCollapsedToggled(saved, "browser:rec-9");

    const board = reconcileArtifactBoard(discovered, saved);
    assert.deepEqual(
      board.map((c) => c.id),
      ["widget:art-1", "browser:rec-9", "terminal:1"],
    );
    assert.deepEqual(board[0]?.size, { cols: 1, rows: 2, full: false });
    assert.equal(board[1]?.collapsed, true);
    assert.equal(board[2]?.kind, "terminal");

    const reordered = reorderArtifactCards(board, "terminal:1", "widget:art-1");
    saved = withOrderSaved(saved, reordered);
    assert.deepEqual(
      reconcileArtifactBoard(discovered, saved).map((c) => c.id),
      ["terminal:1", "widget:art-1", "browser:rec-9"],
    );

    saved = withCardRemoved(saved, board[1]!);
    assert.deepEqual(
      reconcileArtifactBoard(discovered, saved).map((c) => c.id),
      ["terminal:1", "widget:art-1"],
    );
    assert.deepEqual(saved.hidden, ["browser:rec-9"]);

    const restored = parseSavedBoard(JSON.stringify(saved));
    assert.deepEqual(
      reconcileArtifactBoard(discovered, restored).map((c) => c.id),
      ["terminal:1", "widget:art-1"],
    );
  });

  it("keeps browser replay iframes unsandboxed so rrweb module import and Access cookies work, while sandboxing widgets", () => {
    const drawer = readFileSync(new URL("./ArtifactDrawer.svelte", import.meta.url), "utf8");
    const browserIdx = drawer.indexOf("/browser/replay/");
    assert.ok(browserIdx > 0);
    const browserTag = drawer.slice(drawer.lastIndexOf("<iframe", browserIdx), drawer.indexOf("</iframe>", browserIdx));
    assert.doesNotMatch(browserTag, /\bsandbox=/);

    const widgetIdx = drawer.indexOf("/api/artifacts/");
    assert.ok(widgetIdx > 0);
    const widgetTag = drawer.slice(drawer.lastIndexOf("<iframe", widgetIdx), drawer.indexOf("</iframe>", widgetIdx));
    assert.match(widgetTag, /sandbox="allow-scripts"/);
  });
});
