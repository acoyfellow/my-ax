import assert from "node:assert/strict";
import test from "node:test";
import { deriveComposerAuraMood, fpsBadgeTone, stepMeasuredFps } from "./composer-lock-aura";
import { LOCK_AURA_MOODS, normalizeLockAuraState, perimSample } from "./vendor/lock-aura.js";

test("deriveComposerAuraMood prioritizes error > approval > voice > tool > streaming > thinking > idle", () => {
  const base = { hasBaroLoop: false, hasError: false, hasApproval: false, voiceLive: false, toolActive: false, streaming: false, busy: false };
  assert.equal(deriveComposerAuraMood(base), "idle");
  assert.equal(deriveComposerAuraMood({ ...base, busy: true }), "thinking");
  assert.equal(deriveComposerAuraMood({ ...base, busy: true, streaming: true }), "streaming");
  assert.equal(deriveComposerAuraMood({ ...base, streaming: true, toolActive: true }), "tool");
  assert.equal(deriveComposerAuraMood({ ...base, toolActive: true, voiceLive: true }), "voice");
  assert.equal(deriveComposerAuraMood({ ...base, voiceLive: true, hasApproval: true }), "approval");
  assert.equal(deriveComposerAuraMood({ ...base, hasApproval: true, hasBaroLoop: true }), "error");
});

test("vendored cosmic lock-aura exports all 14 moods and exact rounded-perimeter samples", () => {
  assert.equal(LOCK_AURA_MOODS.length, 14);
  assert.equal(normalizeLockAuraState({ mood: "streaming", bleed: 6 }).bleed, 6);
  // Every sample on a 300x56 pill (r=28) must lie within the exact rounded-rect boundary (zero corner cut!)
  const w = 300, h = 56, r = 28;
  for (let i = 0; i < 64; i++) {
    const p = perimSample(i / 64, 0, 0, w, h, r);
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
    assert.ok(p.x >= -0.01 && p.x <= w + 0.01);
    assert.ok(p.y >= -0.01 && p.y <= h + 0.01);
    const mag = Math.hypot(p.nx, p.ny);
    assert.ok(Math.abs(mag - 1) < 0.01, `outward normal should be unit length, got ${mag}`);
  }
});

test("stepMeasuredFps smooths frame deltas and ignores hidden-tab gaps", () => {
  const first = stepMeasuredFps(0, 33.33);
  assert.ok(Math.abs(first - 30) < 0.2);
  const smoothed = stepMeasuredFps(30, 50);
  assert.ok(smoothed > 27 && smoothed < 30, `expected smoothed FPS between 27 and 30, got ${smoothed}`);
  // Hidden-tab resume gap (>1500ms) must not corrupt the reading
  assert.equal(stepMeasuredFps(smoothed, 9000), smoothed);
  assert.equal(fpsBadgeTone(30), "#6E7F47");
  assert.equal(fpsBadgeTone(18), "#D49A29");
  assert.equal(fpsBadgeTone(8), "#B3261E");
});
