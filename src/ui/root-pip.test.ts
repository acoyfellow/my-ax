import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { APP_PIP_OPTIONS, APP_PIP_SIZE, copiedStyles, documentPip, mirroredAttributes } from "./root-pip";
import { DOCK_BREAKPOINT } from "./side-panel-layout";

test("pop-out is offered only where Document Picture-in-Picture exists", () => {
  assert.equal(documentPip({}), null);
  assert.equal(documentPip(null), null);
  assert.equal(documentPip({ documentPictureInPicture: {} }), null);
  const api = { requestWindow: async () => ({}) as Window, window: null };
  assert.equal(documentPip({ documentPictureInPicture: api }), api);
});

test("readable sheets are inlined and cross-origin sheets are linked", () => {
  const blocked = { href: "https://cdn.example/x.css", get cssRules(): ArrayLike<{ cssText: string }> { throw new Error("SecurityError"); } };
  const copies = copiedStyles([{ href: null, cssRules: [{ cssText: ".a{}" }, { cssText: ".b{}" }] }, blocked]);
  assert.deepEqual(copies, [{ kind: "inline", css: ".a{}\n.b{}" }, { kind: "link", href: "https://cdn.example/x.css" }]);
});

test("the theme on the page root carries into the pop-out", () => {
  const attrs: Record<string, string> = { class: "dark", "data-theme": "dark", id: "x" };
  assert.deepEqual(mirroredAttributes({ getAttribute: (name) => attrs[name] ?? null }), [["class", "dark"], ["data-theme", "dark"]]);
});

test("the pop-out hides the browser's back-to-tab button", () => {
  assert.equal(APP_PIP_OPTIONS.disallowReturnToOpener, true);
  assert.equal(APP_PIP_OPTIONS.width, APP_PIP_SIZE.width);
});

test("the pop-out keeps the entire app including sidebar and portaled overlays", () => {
  assert.ok(APP_PIP_SIZE.width >= DOCK_BREAKPOINT, "default PiP width should fit the docked sidebar");
  const popOut = readFileSync(new URL("./AppPopOut.svelte", import.meta.url), "utf8");
  assert.doesNotMatch(popOut, /#sessions-panel[^\n]*display:\s*none/);
  assert.doesNotMatch(popOut, /Toggle conversations sidebar[^\n]*display:\s*none/);
  assert.match(popOut, /movePortalsToDocument\(opened\.document\)/);
  assert.match(popOut, /movePortalsToDocument\(document\)/);
  assert.match(popOut, /observePipMirrors\(opened\)/);
});
