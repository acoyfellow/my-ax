import assert from "node:assert/strict";
import test from "node:test";
import type { CanvasCard } from "../canvas-board";
import { isMacPlatform, paneAfterMove, paneKeyLabel, paneMoveForKey, panesOnScreen } from "./canvas-pane-switch";

const key = (code: string, typed: string, more = {}) => ({ code, key: typed, ctrlKey: true, altKey: true, metaKey: false, shiftKey: false, repeat: false, isComposing: false, ...more });
const cards = (...ids: string[]) => ids.map((id) => ({ id }) as CanvasCard);

test("Ctrl+Alt with 1 to 9 jumps, with [ and ] cycles", () => {
  for (let n = 1; n <= 9; n++) assert.deepEqual(paneMoveForKey(key(`Digit${n}`, String(n)), false), { kind: "jump", index: n - 1 });
  assert.deepEqual(paneMoveForKey(key("BracketLeft", "["), false), { kind: "cycle", step: -1 });
  assert.deepEqual(paneMoveForKey(key("BracketRight", "]"), false), { kind: "cycle", step: 1 });
  assert.equal(paneMoveForKey(key("Digit0", "0"), false), null);
  assert.equal(paneMoveForKey(key("KeyA", "a"), false), null);
});

test("combinations the browser, macOS or typing already use are left alone", () => {
  const taken = {
    "Alt+1, tabs on Linux and ¡ on a Mac": { ctrlKey: false },
    "Ctrl+1, tabs": { altKey: false },
    "Command+1, tabs on a Mac": { ctrlKey: false, altKey: false, metaKey: true },
    "Command+Shift+4, screenshot": { ctrlKey: false, altKey: false, metaKey: true, shiftKey: true },
    "Ctrl+Alt+Shift": { shiftKey: true },
    "Ctrl+Alt+Command+8, invert colors": { metaKey: true },
    "composing text": { isComposing: true },
  };
  for (const [name, more] of Object.entries(taken)) {
    for (const mac of [true, false]) assert.equal(paneMoveForKey(key("Digit4", "4", more), mac), null, name);
  }
});

test("AltGr characters still type on Windows and Linux", () => {
  assert.equal(paneMoveForKey(key("Digit7", "{"), false), null);
  assert.equal(paneMoveForKey(key("Digit8", "["), false), null);
  assert.equal(paneMoveForKey(key("Digit2", "@"), false), null);
});

test("on a Mac, Option changes the character but not the pane", () => {
  assert.deepEqual(paneMoveForKey(key("Digit1", "¡"), true), { kind: "jump", index: 0 });
  assert.deepEqual(paneMoveForKey(key("BracketLeft", "“"), true), { kind: "cycle", step: -1 });
});

test("holding the key cycles on but does not repeat a jump", () => {
  assert.equal(paneMoveForKey(key("Digit1", "1", { repeat: true }), false), null);
  assert.deepEqual(paneMoveForKey(key("BracketRight", "]", { repeat: true }), false), { kind: "cycle", step: 1 });
});

test("panes are counted in screen order, without a folded Earlier shelf", () => {
  const groups = { waiting: cards("w"), now: cards("a", "b"), earlier: cards("old") };
  assert.deepEqual(panesOnScreen(groups, false), ["w", "a", "b"]);
  assert.deepEqual(panesOnScreen(groups, true), ["w", "a", "b", "old"]);
});

test("moves land on the right pane, wrap around, and ignore panes that are not there", () => {
  const ids = ["a", "b", "c"];
  assert.equal(paneAfterMove(ids, "a", { kind: "jump", index: 2 }), "c");
  assert.equal(paneAfterMove(ids, "a", { kind: "jump", index: 3 }), null);
  assert.equal(paneAfterMove(ids, "c", { kind: "cycle", step: 1 }), "a");
  assert.equal(paneAfterMove(ids, "a", { kind: "cycle", step: -1 }), "c");
  assert.equal(paneAfterMove(ids, null, { kind: "cycle", step: 1 }), "a");
  assert.equal(paneAfterMove(ids, "closed", { kind: "cycle", step: -1 }), "c");
  assert.equal(paneAfterMove([], null, { kind: "cycle", step: 1 }), null);
});

test("labels name the keys of the platform, for the first nine panes", () => {
  assert.equal(isMacPlatform("MacIntel"), true);
  assert.equal(isMacPlatform("Linux x86_64"), false);
  assert.equal(paneKeyLabel(0, true), "⌃⌥1");
  assert.equal(paneKeyLabel(8, false), "Ctrl+Alt+9");
  assert.equal(paneKeyLabel(9, false), null);
  assert.equal(paneKeyLabel(-1, false), null);
});
