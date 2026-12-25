import assert from "node:assert/strict";
import { statSync } from "node:fs";
import test from "node:test";
import { MAX_PATCH_BYTES, MAX_WIRE_BYTES, createCosmAuraBridge } from "./vendor/cosm-aura-bridge.js";
import { mountLockAura, normalizeLockAuraState } from "./vendor/lock-aura.js";

const SAMPLE_WIRE = 'c[r[h "Deploy cosm-ui v0.4.2 to prod?";m Env prod];t "412 tests pass.";r[m #risk Risk Low;m #energy Energy 0.64];g #notify "Tell me" 1;r[b #approve Approve p;b #stop Stop d]]';

test("vendored cosm2-parser.js is exact 2,471 B hardened baseline", () => {
  assert.equal(statSync("src/ui/vendor/cosm2-parser.js").size, 2471);
  assert.equal(statSync("src/ui/vendor/cosm-emitters.js").size, 2015);
});

test("applySync + applyPatch update values monotonically and feed normalizeLockAuraState", () => {
  const updates: number[] = [];
  const bridge = createCosmAuraBridge({
    onUpdate: (s) => updates.push(s.cosm?.rev ?? -1),
  });
  const s0 = bridge.applySync({ rev: 1, wire: SAMPLE_WIRE, state: { intensity: 0.8, bleed: 14, hue: 28, tempo: 1.5 } });
  assert.equal(s0.ok, true);
  assert.equal(s0.state.cosm?.values.env, "prod");
  assert.equal(s0.state.cosm?.values.intensity, 0.8);

  const p1 = bridge.applyPatch({ rev: 2, patch: "set #energy value=0.92\nset #hue value=140" });
  assert.equal(p1.ok, true);
  assert.equal(p1.state.cosm?.values.energy, 0.92);
  assert.equal(p1.state.cosm?.values.hue, 140);
  assert.deepEqual(updates, [1, 2]);

  const norm = normalizeLockAuraState({ cosm: p1.state.cosm });
  assert.equal(norm.intensity, 0.8);
  assert.equal(norm.bleed, 14);
  assert.equal(norm.hue, 140);
  assert.equal(norm.tempo, 1.5);
});

test("bridge fails closed on stale rev, oversize frames, and prototype pollution", () => {
  const bridge = createCosmAuraBridge();
  assert.equal(bridge.applySync({ rev: 5, wire: SAMPLE_WIRE }).ok, true);

  assert.equal(bridge.applyPatch({ rev: 5, patch: "set #energy value=0.1" }).reason, "stale_rev");
  assert.equal(bridge.applyPatch({ rev: 4, patch: "set #energy value=0.1" }).reason, "stale_rev");
  assert.equal(bridge.applySync({ rev: 6, wire: "x".repeat(MAX_WIRE_BYTES + 1) }).reason, "oversize_wire");
  assert.equal(bridge.applyPatch({ rev: 6, patch: "set #a value=" + "x".repeat(MAX_PATCH_BYTES) }).reason, "oversize_patch");
  assert.equal(bridge.applyPatch({ rev: 6, patch: "set #__proto__ value=1" }).reason, "forbidden_key");
  assert.equal(bridge.applyPatch({ rev: 6, patch: "set #x constructor=1" }).reason, "forbidden_key");

  assert.equal(bridge.getState().cosm?.rev, 5);
  assert.equal(bridge.getStats().rejected, 6);
});

test("lock-aura takes hue and tempo without a COSM card and lets go of card values when it is removed", () => {
  const plain = normalizeLockAuraState({ mood: "idle", hue: 400, tempo: 9 });
  assert.equal(plain.hue, 40);
  assert.equal(plain.tempo, 4);
  const ctx = new Proxy({}, { get: () => () => ({ addColorStop() {} }), set: () => true });
  const canvas = { style: {}, getContext: () => ctx } as unknown as HTMLCanvasElement;
  const handle = mountLockAura(canvas, { mood: "idle", reducedMotion: true }, { offscreen: false });
  handle.setState({ cosm: { rev: 1, wire: "", ast: null, values: { intensity: 0.9 } } });
  assert.equal(handle.getState().intensity, 0.9);
  handle.setState({ cosm: { rev: 2, wire: "", ast: null, values: { intensity: 0.2 } } });
  assert.equal(handle.getState().intensity, 0.2);
  handle.destroy();
});
