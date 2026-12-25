import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import sveltePlugin from "esbuild-svelte";
import { JSDOM } from "jsdom";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const bundle = await build({
  stdin: { contents: `import NavSheet from "./NavSheet.svelte"; import { mount } from "svelte"; window.__nav = { NavSheet, mount };`, resolveDir: here("."), loader: "ts" },
  bundle: true, format: "iife", platform: "browser", target: "es2022", conditions: ["browser"], write: false, logLevel: "silent",
  plugins: [sveltePlugin({ compilerOptions: { generate: "client", dev: false, css: "injected" } })],
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

async function open(props = {}) {
  const dom = new JSDOM("<!doctype html><body><header></header></body>", { url: "https://ax.test/", runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  let widen = () => {};
  w.matchMedia = () => ({ matches: true, addEventListener: (_type, listener) => { widen = listener; }, removeEventListener() {} });
  w.eval(bundle.outputFiles[0].text);
  const calls = [];
  w.addEventListener("my-ax:desk-open", () => calls.push(["desk", w.document.activeElement?.getAttribute("aria-label")]));
  w.__nav.mount(w.__nav.NavSheet, { target: w.document.querySelector("header"), props: { hasSession: true, hasAgentOverrides: false, onAgentSettings: () => calls.push(["agent"]), onSettings: () => calls.push(["settings"]), ...props } });
  await settle();
  // jsdom has no screen width, so show the button the way a phone does.
  w.document.querySelector(".appbar-more").style.display = "contents";
  const sheet = w.document.getElementById("nav-sheet");
  const more = w.document.querySelector('[aria-label="More"][aria-haspopup]');
  const rows = () => [...sheet.querySelectorAll("[data-nav-row]")];
  const isOpen = () => sheet.dataset.open === "1";
  const pointer = async (type, clientY, timeStamp) => {
    const event = new w.MouseEvent(type, { bubbles: true, button: 0, clientY });
    Object.defineProperties(event, { pointerId: { value: 1 }, timeStamp: { value: timeStamp } });
    sheet.querySelector(".nav-sheet__grab").dispatchEvent(event);
    await settle();
  };
  const press = async (key, more_ = {}) => { w.document.activeElement.dispatchEvent(new w.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more_ })); await settle(); };
  const tapMore = async () => { more.click(); await settle(); };
  return { w, sheet, more, rows, isOpen, pointer, press, tapMore, calls, widen: async () => { widen(); await settle(); } };
}

test("More opens the sheet and each row does its job, then focus is back on More", async () => {
  const app = await open();
  assert.equal(app.isOpen(), false);
  for (const [index, name] of [[0, "desk"], [1, "agent"], [2, "settings"]]) {
    await app.tapMore();
    assert.equal(app.isOpen(), true);
    assert.equal(app.w.document.activeElement, app.rows()[0]);
    app.rows()[index].click();
    await settle();
    assert.equal(app.isOpen(), false);
    assert.equal(app.calls.at(-1)[0], name);
    assert.equal(app.w.document.activeElement, app.more);
  }
  assert.equal(app.calls[0][1], "More", "the desk must see More as the place to return to");
});

test("a new chat has no agent settings row", async () => {
  const app = await open({ hasSession: false });
  assert.deepEqual(app.rows().map((row) => row.textContent.trim()), ["Desk", "Settings"]);
});

test("Escape, the scrim, another panel and a wider window all close it", async () => {
  const app = await open();
  const ways = [
    () => app.press("Escape"),
    async () => { app.w.document.querySelector(".nav-sheet-scrim").click(); await settle(); },
    async () => { app.w.dispatchEvent(new app.w.CustomEvent("my-ax:overlays-close", { detail: { except: "attention" } })); await settle(); },
    () => app.widen(),
  ];
  for (const way of ways) {
    await app.tapMore();
    assert.equal(app.isOpen(), true);
    await way();
    assert.equal(app.isOpen(), false);
  }
});

test("dragging follows the finger, a nudge settles back, a flick closes", async () => {
  const app = await open();
  await app.tapMore();
  await app.pointer("pointerdown", 500, 0);
  await app.pointer("pointermove", 530, 400);
  assert.equal(app.sheet.style.transform, "translateY(30px)");
  await app.pointer("pointerup", 530, 900);
  assert.equal(app.isOpen(), true);
  assert.equal(app.sheet.style.transform, "");
  await app.pointer("pointerdown", 500, 1000);
  await app.pointer("pointermove", 560, 1060);
  await app.pointer("pointerup", 560, 1070);
  assert.equal(app.isOpen(), false);
});

test("Tab stays inside the sheet", async () => {
  const app = await open();
  await app.tapMore();
  await app.press("Tab", { shiftKey: true });
  assert.equal(app.w.document.activeElement, app.rows().at(-1));
  await app.press("Tab");
  assert.equal(app.w.document.activeElement, app.rows()[0]);
});
