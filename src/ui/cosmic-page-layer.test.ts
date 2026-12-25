import test from "node:test";
import assert from "node:assert/strict";
import { createCosmicPageLayer } from "./cosmic-page-layer";
import {
  DEFAULT_COSMIC_SIGNALS,
  deriveCosmicClassifiers,
  sanitizeCosmicHitZones,
  validateCosmicProgram,
} from "./cosmic-program-runner";
import {
  DEFAULT_ROOM_AURA_SETTINGS,
  sanitizeRoomAuraSettings,
} from "../aura-room-settings";

test("deriveCosmicClassifiers separates phase, risk, and momentum layers", () => {
  const idle = deriveCosmicClassifiers(DEFAULT_COSMIC_SIGNALS, { action: "ALLOW", energy: 0 });
  assert.equal(idle.phase, "idle");
  assert.equal(idle.risk, "low");
  assert.equal(idle.momentum, "neutral");

  const flagged = deriveCosmicClassifiers(
    { ...DEFAULT_COSMIC_SIGNALS, mood: "tool", activeTools: 2, running: true, errorCount: 1 },
    { action: "BLOCK_EXFIL", energy: 0.42 },
  );
  assert.equal(flagged.phase, "error");
  assert.equal(flagged.risk, "warden");
  assert.equal(flagged.momentum, "retry");
  assert.equal(flagged.wardenAction, "BLOCK_EXFIL");
  assert.equal(flagged.wardenEnergy, 0.42);
});

test("sanitizeCosmicHitZones clamps radii, skips offscreen/invalid entries, and caps at 32", () => {
  const raw: unknown[] = [
    { id: "hero-1", x: 100, y: 200, r: 24 },
    { id: "tiny", x: 50, y: 50, r: 1 },
    { id: "huge", x: 80, y: 80, r: 999 },
    { id: "offscreen", x: -500, y: 50, r: 20 },
    { id: "", x: 20, y: 20, r: 20 },
    null,
  ];
  for (let i = 0; i < 40; i++) raw.push({ id: `z-${i}`, x: 10 + i, y: 10, r: 16 });
  const out = sanitizeCosmicHitZones(raw, 400, 800);
  assert.equal(out.length, 32);
  assert.equal(out[0].id, "hero-1");
  assert.equal(out[1].r, 8);
  assert.equal(out[2].r, 88);
  assert.ok(!out.some((z) => z.id === "offscreen"));
});

test("sanitizeRoomAuraSettings persists pageProgram and pageProgramLabel independently from composer program", () => {
  const next = sanitizeRoomAuraSettings({
    program: "ctx.clearRect(0,0,1,1)",
    programLabel: "border-v1",
    pageProgram: "// page overlay",
    pageProgramLabel: "page-v1",
  }, DEFAULT_ROOM_AURA_SETTINGS);
  assert.equal(next.programLabel, "border-v1");
  assert.equal(next.pageProgram, "// page overlay");
  assert.equal(next.pageProgramLabel, "page-v1");

  const cleared = sanitizeRoomAuraSettings({ pageProgram: null, pageProgramLabel: null }, next);
  assert.equal(cleared.programLabel, "border-v1");
  assert.equal(cleared.pageProgram, null);
  assert.equal(cleared.pageProgramLabel, null);
});

test("rooms keep programs up to the shared 32,000 character limit", () => {
  const long = "//" + "x".repeat(31_998);
  assert.equal(validateCosmicProgram(long).ok, true);
  assert.equal(sanitizeRoomAuraSettings({ program: long, pageProgram: long }).pageProgram?.length, 32_000);
  assert.equal(validateCosmicProgram(long + "x").ok, false);
});

test("the page layer is never stretched when the keyboard slides it up", () => {
  const saved = { HTMLElement: globalThis.HTMLElement, document: globalThis.document, window: globalThis.window, raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame };
  const frames: Array<(now: number) => void> = [];
  const transforms: number[][] = [];
  const box = { left: 0, top: 0, width: 402, height: 874 };
  const ctx = new Proxy({}, { get: (_, key) => (key === "setTransform" ? (...m: number[]) => { transforms.push(m); } : () => {}) });
  const canvas = { style: {}, width: 0, height: 0, setAttribute() {}, getContext: () => ctx, getBoundingClientRect: () => box, remove() {} };
  const viewport = { width: 402, height: 874 };
  Object.assign(globalThis, {
    HTMLElement: class {},
    document: { hidden: false, body: { appendChild() {} }, createElement: () => canvas, addEventListener() {}, removeEventListener() {}, querySelector: () => null, querySelectorAll: () => [] },
    window: { visualViewport: viewport, innerWidth: 402, innerHeight: 874 },
    requestAnimationFrame: (task: (now: number) => void) => frames.push(task),
    cancelAnimationFrame() {},
  });
  try {
    const layer = createCosmicPageLayer();
    const draw = (now: number) => frames.splice(0).forEach((task) => task(now));
    layer.update({ program: "ctx.fillRect(0,0,1,1)", composerEl: null, signals: DEFAULT_COSMIC_SIGNALS, intensity: 1, bleed: 0, cornerK: 1, theme: "dark" });
    draw(1000);
    const check = () => {
      const [sx, , , sy, x, y] = transforms.at(-1)!;
      // One page pixel must cover one screen pixel both ways, wherever the layer sits.
      assert.ok(Math.abs((sx * box.width) / canvas.width - 1) < 0.01);
      assert.ok(Math.abs((sy * box.height) / canvas.height - 1) < 0.01);
      assert.ok(Math.abs(x + box.left * sx) < 0.01 && Math.abs(y + box.top * sy) < 0.01);
    };
    check();
    viewport.height = 495;
    box.top = -379;
    draw(1100);
    check();
    assert.equal(canvas.height, 874);
    layer.destroy();
  } finally {
    Object.assign(globalThis, { HTMLElement: saved.HTMLElement, document: saved.document, window: saved.window, requestAnimationFrame: saved.raf, cancelAnimationFrame: saved.caf });
  }
});
