import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classifyThreadNoise, NOISE_CIRCUIT_ID, NOISE_CIRCUIT_SPEC } from "./noise-circuit";

describe("noise-circuit-v1 (deterministic handwired circuit)", () => {
  it("folds child DONE + redundant echo reply + child idle heartbeat with full signal receipts", () => {
    const { byId, pulse } = classifyThreadNoise([
      {
        id: "m1",
        role: "user",
        content: "[message from child conversation machinectl-vphone (aa6550c3-2803-4504-9a74-125766a4c74e)]\nDONE: Added five opt-in vphone_* tools in commit 0c1b8a6 on feat/vphone-mcp (13/13 new and 69/69 existing tests pass).",
      },
      {
        id: "m2",
        role: "assistant",
        content: "machinectl-vphone (aa6550c3) — DONE (0c1b8a6 on feat/vphone-mcp): 5 opt-in vphone_* tools added, 13/13 new + 69/69 existing tests pass.",
      },
      {
        id: "m3",
        role: "user",
        content: "[Child idle: machinectl-vphone (aa6550c3-2803-4504-9a74-125766a4c74e)]\nAll child work is done for request req:aa6550c3.",
      },
      {
        id: "m4",
        role: "assistant",
        content: "machinectl-vphone (aa6550c3) is idle — commit 0c1b8a6 is ready on feat/vphone-mcp.",
      },
    ]);

    assert.equal(byId.m1.circuitId, NOISE_CIRCUIT_ID);
    assert.equal(byId.m1.collapsed, true);
    assert.equal(byId.m1.kind, "child_done");
    assert.equal(byId.m1.score, 1.5); // -1.5 + 3.0
    assert.ok(byId.m1.fired.some((s) => s.id === "f_child_done"));

    assert.equal(byId.m2.collapsed, true);
    assert.equal(byId.m2.kind, "echo_reply");
    assert.ok(byId.m2.fired.some((s) => s.id === "f_short_ack"));
    assert.ok(byId.m2.fired.some((s) => s.id === "f_echo_overlap"));

    assert.equal(byId.m3.collapsed, true);
    assert.equal(byId.m3.kind, "child_idle");
    assert.equal(byId.m3.score, 2.0); // -1.5 + 3.5

    assert.equal(byId.m4.collapsed, true);
    assert.equal(pulse.foldedCount, 4);
    assert.ok(pulse.latestRefs.includes("0c1b8a6"));
    assert.ok(pulse.latestRefs.includes("feat/vphone-mcp"));
  });

  it("never collapses a plain human turn", () => {
    const { byId } = classifyThreadNoise([
      { id: "h1", role: "user", content: "status check? a lot of noise above ^^" },
    ]);
    assert.equal(byId.h1.collapsed, false);
    assert.equal(byId.h1.kind, "human");
    assert.ok(byId.h1.vetoedBy.some((s) => s.id === "f_human_turn"));
    assert.ok(byId.h1.score < NOISE_CIRCUIT_SPEC.threshold);
  });

  it("vetoes collapse on failure/error signals and exposes the veto reason", () => {
    const { byId, pulse } = classifyThreadNoise([
      {
        id: "e1",
        role: "user",
        content: "[message from workspace 76d39c06-a933-4322-a974-634b8b548151]\nReferee update: cosmic 36432d1 FAILED and freezes after synced settles.",
      },
    ]);
    assert.equal(byId.e1.collapsed, false);
    assert.equal(byId.e1.hasExcitation, true);
    assert.ok(byId.e1.vetoedBy.some((s) => s.id === "f_error_or_fail"));
    assert.equal(pulse.vetoedCount, 1);
    assert.equal(pulse.alertCount, 1);
  });

  it("vetoes collapse on owner questions even right after a machine envelope", () => {
    const { byId, pulse } = classifyThreadNoise([
      {
        id: "c1",
        role: "user",
        content: "[message from child conversation vphone (aa6550c3)]\nDONE: Commit 0c1b8a6 ready on feat/vphone-mcp.",
      },
      {
        id: "a1",
        role: "assistant",
        content: "vphone (0c1b8a6 on feat/vphone-mcp) is ready. Want me to push it now?",
      },
    ]);
    assert.equal(byId.c1.collapsed, true);
    assert.equal(byId.a1.collapsed, false);
    assert.ok(byId.a1.vetoedBy.some((s) => s.id === "f_owner_question"));
    assert.ok(pulse.latestQuestion?.id === "a1");
  });

  it("vetoes collapse on assistant messages with tool/widget artifacts", () => {
    const { byId } = classifyThreadNoise([
      {
        id: "c1",
        role: "user",
        content: "[message from workspace 76d39c06]\nDONE: commit 1df67120 ready.",
      },
      {
        id: "a1",
        role: "assistant",
        content: "commit 1df67120 ready.",
        hasArtifacts: true,
      },
    ]);
    assert.equal(byId.a1.collapsed, false);
    assert.ok(byId.a1.vetoedBy.some((s) => s.id === "f_has_artifacts"));
  });
});
