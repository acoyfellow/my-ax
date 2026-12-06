import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  artifactBoardColumnsForWidth,
  artifactDockReservation,
  clampArtifactPanelWidth,
  maxArtifactPanelWidth,
  parseArtifactPanelLayout,
} from "./artifact-drawer-layout";

describe("artifact-drawer-layout", () => {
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

  it("parses persisted layout safely", () => {
    assert.deepEqual(parseArtifactPanelLayout(null), { open: false, width: 420, maximized: false });
    assert.deepEqual(parseArtifactPanelLayout("not-json"), { open: false, width: 420, maximized: false });
    assert.deepEqual(parseArtifactPanelLayout(JSON.stringify({ open: true, width: 640, maximized: true })), {
      open: true,
      width: 640,
      maximized: true,
    });
  });
});
