import assert from "node:assert/strict";
import test from "node:test";
import { BLOODTERM_PATH, bloodtermCard, isBloodtermCard } from "./bloodterm-card";
import { addCanvasCard, defaultCanvasCardSize, parseCanvasBoard, serializeCanvasBoard } from "./canvas-board";
import { cardPopOutTarget } from "./ui/card-popout";

test("the Bloodterm pane keeps its address when the board is saved and loaded", () => {
  const { json } = serializeCanvasBoard(addCanvasCard({ cards: [] }, bloodtermCard()));
  const [card] = parseCanvasBoard(json).cards;
  assert.ok(isBloodtermCard(card));
  assert.deepEqual(card.size, defaultCanvasCardSize("embed"));
});

test("Bloodterm opens in its own window through the same signed-in route", () => {
  assert.deepEqual(cardPopOutTarget(bloodtermCard()), { src: BLOODTERM_PATH, sandbox: null });
});
