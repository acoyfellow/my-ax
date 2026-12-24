import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_ROOM_AURA_SETTINGS } from "../aura-room-settings";
import type { AuraSettings } from "./aura-settings";
import { composerProgramSource } from "./composer-lock-aura";
import { DEFAULT_LAYER_SOURCE, layerFeelings, layerInks, layerSeed, layerSignal } from "./cosmic-default-layer";
import { FEELINGS, FILL_NAMES, INKS, makeCosmic, USUAL } from "./cosmic-layer-engine.js";
import { DEFAULT_COSMIC_SIGNALS } from "./cosmic-program-runner";

const settings: AuraSettings = { ...DEFAULT_ROOM_AURA_SETTINGS, lastRead: null, lastReadBySession: {} };

test("a chat without its own look gets the built-in layers, and explicit choices still win", () => {
  assert.equal(composerProgramSource(settings, "composer"), DEFAULT_LAYER_SOURCE);
  assert.equal(composerProgramSource({ ...settings, program: "ctx.fill()" }, "composer"), "ctx.fill()");
  assert.equal(composerProgramSource({ ...settings, mode: "pin" }, "composer"), null);
  assert.equal(composerProgramSource({ ...settings, mode: "weird" }, "composer"), null);
  assert.equal(composerProgramSource({ ...settings, mode: "off", program: "x" }, "composer"), null);
  assert.equal(composerProgramSource(settings, "hitl"), null);
});

test("feelings come from Clef, fall back to an ordinary message, and lean with live work", () => {
  assert.deepEqual(layerFeelings(DEFAULT_COSMIC_SIGNALS), USUAL);
  const feelings = Object.fromEntries(FEELINGS.map((f) => [f, 0.9])) as never;
  assert.deepEqual(layerFeelings({ ...DEFAULT_COSMIC_SIGNALS, feelings }), FEELINGS.map(() => 0.9));
  const busy = layerFeelings({ ...DEFAULT_COSMIC_SIGNALS, streaming: true });
  assert.ok(busy[FEELINGS.indexOf("energy")] > USUAL[FEELINGS.indexOf("energy")]);
  assert.ok(layerFeelings({ ...DEFAULT_COSMIC_SIGNALS, feelings, streaming: true }).every((v) => v <= 1));
});

test("errors beat questions, and both keep a fixed look", () => {
  assert.equal(layerSignal(DEFAULT_COSMIC_SIGNALS), null);
  assert.equal(layerSignal({ ...DEFAULT_COSMIC_SIGNALS, pendingHitl: true }), "needs");
  assert.equal(layerSignal({ ...DEFAULT_COSMIC_SIGNALS, pendingHitl: true, mood: "error" }), "error");
});

test("chats differ from each other but one chat always looks the same", () => {
  const look = (id: string) => { const c = makeCosmic(layerSeed(id)); c.feel = [...USUAL]; c.step(0.01); return [c.fill, ...Object.values(c.lead ?? {})].join(); };
  assert.equal(look("chat-a"), look("chat-a"));
  const looks = new Set(Array.from({ length: 40 }, (_, i) => look(`chat-${i}`)));
  assert.ok(looks.size >= 35, `only ${looks.size} of 40 chats looked different`);
  assert.equal(FILL_NAMES.length, 20);
});

test("orange inks follow the accent; the rest of the palette stays", () => {
  assert.equal(layerInks("orange"), INKS);
  const blue = layerInks("blue");
  assert.deepEqual(blue[1], [76, 154, 255]);
  assert.deepEqual(blue.slice(2), INKS.slice(2));
});

test("reduced motion stops travel but still lets the look change", () => {
  const c = makeCosmic(7);
  c.still = true;
  c.feel = [...USUAL];
  c.step(0.01);
  const before = JSON.stringify((c.uniforms() as { edge: { ph0: number[] } }).edge.ph0);
  for (let i = 0; i < 60; i++) c.step(1 / 30);
  assert.equal(JSON.stringify((c.uniforms() as { edge: { ph0: number[] } }).edge.ph0), before);
});
