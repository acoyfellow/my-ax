import assert from "node:assert/strict";
import test from "node:test";
import { effectiveAuraBleed, normalizeAuraSettings, resolveAuraState } from "./aura-settings";

test("effectiveAuraBleed clamps cleanly on narrow mobile viewports", () => {
  assert.equal(effectiveAuraBleed(12, 390), 6);
  assert.equal(effectiveAuraBleed(12, 640), 8);
  assert.equal(effectiveAuraBleed(12, 1440), 12);
  assert.equal(effectiveAuraBleed(1, 390), 2);
});

test("resolveAuraState respects auto/pin/off and Clef-2 readings", () => {
  const base = normalizeAuraSettings({
    mode: "auto",
    clefEnabled: true,
    intensity: 0.7,
    lastRead: { mood: "synced", label: "synced", confidence: 0.9, model: "clef-2", ms: 118, at: 1 },
  });
  // At rest -> uses Clef-2 reading
  assert.equal(resolveAuraState(base, "idle").mood, "synced");
  // Hard live state always overrides Clef-2!
  assert.equal(resolveAuraState(base, "error").mood, "error");
  assert.equal(resolveAuraState(base, "approval").mood, "approval");
  // Pin overrides everything
  assert.equal(resolveAuraState({ ...base, mode: "pin", pinnedMood: "dvd" }, "error").mood, "dvd");
  // Off collapses to static idle
  const off = resolveAuraState({ ...base, mode: "off" }, "streaming");
  assert.equal(off.reducedMotion, true);
  assert.equal(off.mood, "idle");
});
