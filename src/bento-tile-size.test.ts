import test from "node:test";
import assert from "node:assert/strict";
import {
  bentoGridColumnsForWidth,
  bentoSizeOf,
  formatBentoSpec,
  legacyPinSizeForBento,
  parseBentoSpec,
  snapBentoDrag,
} from "./bento-tile-size";
import { parsePinSizeValue } from "./session-pin-size";

test("bento size parser supports both legacy presets and CxR grid specs", () => {
  assert.deepEqual(bentoSizeOf(null), { cols: 1, rows: 1 });
  assert.deepEqual(bentoSizeOf("small"), { cols: 1, rows: 1 });
  assert.deepEqual(bentoSizeOf("medium"), { cols: 2, rows: 1 });
  assert.deepEqual(bentoSizeOf("large"), { cols: 2, rows: 2 });
  assert.deepEqual(bentoSizeOf("xlarge"), { cols: 2, rows: 3 });
  assert.deepEqual(parseBentoSpec("1x3"), { cols: 1, rows: 3 });
  assert.deepEqual(parseBentoSpec("3x2"), { cols: 3, rows: 2 });
  assert.deepEqual(parseBentoSpec("4x6"), { cols: 4, rows: 6 });
  assert.equal(parseBentoSpec("5x2"), null);
  assert.equal(parseBentoSpec("0x1"), null);
  assert.equal(parsePinSizeValue("2x3"), "2x3");
  assert.equal(parsePinSizeValue("xlarge"), "xlarge");
  assert.equal(parsePinSizeValue("huge"), null);
});

test("bento drag snapping respects axes, cell steps, and column bounds", () => {
  assert.deepEqual(snapBentoDrag({ cols: 1, rows: 1 }, 130, 75, 120, 2, "both"), { cols: 2, rows: 2 });
  assert.deepEqual(snapBentoDrag({ cols: 1, rows: 1 }, 130, 150, 120, 2, "right"), { cols: 2, rows: 1 });
  assert.deepEqual(snapBentoDrag({ cols: 2, rows: 2 }, -140, 145, 120, 2, "bottom"), { cols: 2, rows: 4 });
  assert.deepEqual(snapBentoDrag({ cols: 2, rows: 2 }, 400, 500, 120, 3, "both"), { cols: 3, rows: 6 });
  assert.equal(formatBentoSpec({ cols: 3, rows: 2 }), "3x2");
  assert.equal(legacyPinSizeForBento({ cols: 1, rows: 3 }), "xlarge");
  assert.equal(legacyPinSizeForBento({ cols: 1, rows: 2 }), "large");
  assert.equal(bentoGridColumnsForWidth(220), 1);
  assert.equal(bentoGridColumnsForWidth(300), 2);
  assert.equal(bentoGridColumnsForWidth(480), 3);
  assert.equal(bentoGridColumnsForWidth(640), 4);
});
