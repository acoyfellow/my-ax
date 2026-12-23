import test from "node:test";
import assert from "node:assert/strict";
import {
  bentoGridColumnsForWidth,
  bentoSizeOf,
  formatBentoLabel,
  formatBentoSpec,
  legacyPinSizeForBento,
  parseBentoSpec,
  resolvedBentoCols,
  snapBentoDrag,
} from "./bento-tile-size";
import { parsePinSizeValue } from "./session-pin-size";

test("bento size parser supports legacy full-width presets and CxR / fullxR grid specs", () => {
  assert.deepEqual(bentoSizeOf(null), { cols: 1, rows: 1, full: false });
  assert.deepEqual(bentoSizeOf("small"), { cols: 1, rows: 1, full: false });
  assert.deepEqual(bentoSizeOf("medium"), { cols: 2, rows: 1, full: true });
  assert.deepEqual(bentoSizeOf("large"), { cols: 2, rows: 2, full: true });
  assert.deepEqual(bentoSizeOf("xlarge"), { cols: 2, rows: 3, full: true });
  assert.deepEqual(parseBentoSpec("1x3"), { cols: 1, rows: 3, full: false });
  assert.deepEqual(parseBentoSpec("3x2"), { cols: 3, rows: 2, full: false });
  assert.deepEqual(parseBentoSpec("fullx3"), { cols: 8, rows: 3, full: true });
  assert.deepEqual(parseBentoSpec("5x2"), { cols: 5, rows: 2, full: false });
  assert.deepEqual(parseBentoSpec("8x48"), { cols: 8, rows: 48, full: false });
  assert.equal(parseBentoSpec("9x2"), null);
  assert.equal(parseBentoSpec("2x49"), null);
  assert.equal(parseBentoSpec("0x1"), null);
  assert.equal(parsePinSizeValue("2x3"), "2x3");
  assert.equal(parsePinSizeValue("fullx3"), "fullx3");
  assert.equal(parsePinSizeValue("xlarge"), "xlarge");
  assert.equal(parsePinSizeValue("huge"), null);
});

test("full-width tiles stay 100% wide as the sidebar grows from 2 to 3 or 4 columns", () => {
  const xlarge = bentoSizeOf("xlarge");
  assert.equal(resolvedBentoCols(xlarge, 2), 2);
  assert.equal(resolvedBentoCols(xlarge, 3), 3);
  assert.equal(resolvedBentoCols(xlarge, 4), 4);
  assert.equal(formatBentoSpec(xlarge), "fullx3");
  assert.equal(formatBentoLabel(xlarge), "Full × 3");
});

test("bento drag snapping respects axes, full-width edge snapping, and column breakpoints", () => {
  assert.deepEqual(snapBentoDrag({ cols: 1, rows: 1, full: false }, 130, 80, 120, 2, "both"), { cols: 2, rows: 2, full: true });
  assert.deepEqual(snapBentoDrag({ cols: 1, rows: 1, full: false }, 130, 160, 120, 2, "right"), { cols: 2, rows: 1, full: true });
  assert.deepEqual(snapBentoDrag({ cols: 2, rows: 2, full: true }, -140, 155, 120, 2, "bottom"), { cols: 2, rows: 4, full: true });
  assert.deepEqual(snapBentoDrag({ cols: 3, rows: 2, full: true }, -140, 0, 120, 3, "right"), { cols: 2, rows: 2, full: false });
  assert.equal(formatBentoSpec({ cols: 2, rows: 2, full: false }), "2x2");
  assert.equal(legacyPinSizeForBento({ cols: 1, rows: 3, full: false }), "xlarge");
  assert.equal(legacyPinSizeForBento({ cols: 1, rows: 2, full: false }), "large");
  assert.equal(bentoGridColumnsForWidth(220), 1);
  assert.equal(bentoGridColumnsForWidth(300), 2);
  assert.equal(bentoGridColumnsForWidth(460), 2);
  assert.equal(bentoGridColumnsForWidth(520), 3);
  assert.equal(bentoGridColumnsForWidth(650), 4);
});
