import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addCanvasCard,
  closeAllCanvasCards,
  defaultCanvasCardSize,
  EMPTY_CANVAS_BOARD,
  nextTerminalCardId,
  parseCanvasBoard,
  removeCanvasCard,
  reorderCanvasCards,
  serializeCanvasBoard,
  updateCanvasCard,
} from "./canvas-board";

describe("canvas-board", () => {
  it("starts empty and only holds cards explicitly placed on the board", () => {
    assert.deepEqual(parseCanvasBoard(null), EMPTY_CANVAS_BOARD);
    assert.deepEqual(parseCanvasBoard(""), EMPTY_CANVAS_BOARD);
    assert.deepEqual(parseCanvasBoard("not-json"), EMPTY_CANVAS_BOARD);
  });

  it("adds, updates, reorders, closes by id or title, and closes all", () => {
    let board = EMPTY_CANVAS_BOARD;
    const t1 = nextTerminalCardId(board.cards);
    board = addCanvasCard(board, {
      id: t1.id,
      kind: "terminal",
      title: t1.title,
      size: defaultCanvasCardSize("terminal"),
    });
    board = addCanvasCard(board, {
      id: "computer:desk",
      kind: "computer",
      title: "desk",
      computerId: "desk",
      size: defaultCanvasCardSize("computer"),
    });
    board = addCanvasCard(board, {
      id: "widget:w1",
      kind: "widget",
      title: "Metrics",
      artifactId: "w1",
      size: defaultCanvasCardSize("widget"),
    });

    assert.deepEqual(
      board.cards.map((c) => c.id),
      ["terminal:1", "computer:desk", "widget:w1"],
    );

    const updated = updateCanvasCard(board, "Metrics", { size: "fullx5", collapsed: true, title: "Live Metrics" });
    assert.equal(updated.updated?.title, "Live Metrics");
    assert.deepEqual(updated.updated?.size, { cols: 4, rows: 5, full: true });
    assert.equal(updated.updated?.collapsed, true);
    board = updated.state;

    board = reorderCanvasCards(board, ["widget:w1", "terminal:1"]);
    assert.deepEqual(
      board.cards.map((c) => c.id),
      ["widget:w1", "terminal:1", "computer:desk"],
    );

    const { json } = serializeCanvasBoard(board);
    const roundtrip = parseCanvasBoard(json);
    assert.deepEqual(roundtrip.cards.map((c) => c.id), ["widget:w1", "terminal:1", "computer:desk"]);
    assert.equal(roundtrip.cards[0]?.collapsed, true);
    assert.equal(roundtrip.cards[0]?.size.full, true);

    const removedByTitle = removeCanvasCard(roundtrip, "desk");
    assert.equal(removedByTitle.removed?.id, "computer:desk");
    assert.deepEqual(removedByTitle.state.cards.map((c) => c.id), ["widget:w1", "terminal:1"]);

    const cleared = closeAllCanvasCards();
    assert.deepEqual(cleared.cards, []);
  });
});
