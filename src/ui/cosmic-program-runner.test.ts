import assert from "node:assert/strict";
import test from "node:test";
import {
  COSMIC_PROGRAM_PRESETS,
  compileCosmicProgram,
  sampleCosmicPerimeter,
  validateCosmicProgram,
} from "./cosmic-program-runner";
import { sanitizeRoomAuraSettings } from "../aura-room-settings";

test("all built-in presets pass safety validation and compile cleanly", () => {
  for (const [name, src] of Object.entries(COSMIC_PROGRAM_PRESETS)) {
    const res = compileCosmicProgram(src);
    assert.equal(res.ok, true, `preset ${name} failed to compile: ${!res.ok ? res.error : ""}`);
  }
});

test("validateCosmicProgram blocks unsafe browser/network tokens", () => {
  assert.equal(validateCosmicProgram("fetch('https://evil.test')").ok, false);
  assert.equal(validateCosmicProgram("document.cookie").ok, false);
  assert.equal(validateCosmicProgram("localStorage.getItem('x')").ok, false);
  assert.equal(validateCosmicProgram("new Function('return 1')").ok, false);
  assert.equal(validateCosmicProgram("window.location.href = 'x'").ok, false);
});

test("sampleCosmicPerimeter produces unit normals and tangents for round and squircle corners", () => {
  for (const k of [1, 2]) {
    for (let i = 0; i < 16; i++) {
      const p = sampleCosmicPerimeter(20, 20, 240, 64, 24, k, i / 16);
      const nLen = Math.hypot(p.nx, p.ny);
      const tLen = Math.hypot(p.tx, p.ty);
      assert.ok(Math.abs(nLen - 1) < 0.01, `expected unit normal at k=${k}, u=${i/16}, got ${nLen}`);
      assert.ok(Math.abs(tLen - 1) < 0.01, `expected unit tangent at k=${k}, u=${i/16}, got ${tLen}`);
    }
  }
});

test("sanitizeRoomAuraSettings persists generative program, label, and cornerK and allows clearing", () => {
  const saved = sanitizeRoomAuraSettings({
    program: COSMIC_PROGRAM_PRESETS.swarm,
    programLabel: "swarm",
    cornerK: 2,
    bleed: 18,
  });
  assert.equal(saved.programLabel, "swarm");
  assert.equal(saved.cornerK, 2);
  assert.equal(saved.bleed, 18);
  assert.ok(saved.program && saved.program.length > 50);

  const cleared = sanitizeRoomAuraSettings({ program: null, programLabel: null }, saved);
  assert.equal(cleared.program, null);
  assert.equal(cleared.programLabel, null);
});

test("sanitizeRoomAuraSettings validates worldSlug and allows clearing", () => {
  const ok = sanitizeRoomAuraSettings({ worldSlug: "cosmic-evo" });
  assert.equal(ok.worldSlug, "cosmic-evo");
  const bad = sanitizeRoomAuraSettings({ worldSlug: "../evil/path" });
  assert.equal(bad.worldSlug, null);
  const cleared = sanitizeRoomAuraSettings({ worldSlug: null }, ok);
  assert.equal(cleared.worldSlug, null);
});
