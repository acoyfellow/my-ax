import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computeFlipDelta } from "./step-motion";
import { computePointerAnchorDelta } from "./scroll-follow";

describe("step-motion and pointer anchor", () => {
  it("computes bounded FLIP deltas and ignores sub-pixel or huge jumps", () => {
    assert.equal(computeFlipDelta(undefined, 120), 0);
    assert.equal(computeFlipDelta(120, 120.4), 0);
    assert.equal(computeFlipDelta(120, 154), -34);
    assert.equal(computeFlipDelta(200, 166), 34);
    assert.equal(computeFlipDelta(100, 700), 0);
  });

  it("computes pointer anchor scroll compensation cleanly", () => {
    assert.equal(computePointerAnchorDelta(null, 200), 0);
    assert.equal(computePointerAnchorDelta(200, null), 0);
    assert.equal(computePointerAnchorDelta(200, 200.2), 0);
    assert.equal(computePointerAnchorDelta(200, 236), 36);
    assert.equal(computePointerAnchorDelta(200, 164), -36);
  });
});
