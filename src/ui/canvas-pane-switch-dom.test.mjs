import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import sveltePlugin from "esbuild-svelte";
import { JSDOM } from "jsdom";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const lazyPackages = {
  name: "lazy-packages",
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^@my-ax[/]/ }, ({ path }) => path === "@my-ax/store" ? { path: here("store.svelte.ts") } : { path, namespace: "lazy" });
    pluginBuild.onLoad({ filter: /.*/, namespace: "lazy" }, () => ({ contents: "export default {};" }));
  },
};
const bundle = await build({
  stdin: {
    contents: `import Drawer from "./ArtifactDrawer.svelte"; import { sessionState } from "@my-ax/store"; import { flushSync, mount, unmount } from "svelte"; window.__app = { Drawer, sessionState, flushSync, mount, unmount };`,
    resolveDir: here("."), loader: "ts",
  },
  bundle: true, format: "iife", platform: "browser", target: "es2022", conditions: ["browser"], write: false, logLevel: "silent",
  plugins: [lazyPackages, sveltePlugin({ compilerOptions: { generate: "client", dev: false, css: "injected" } })],
});
const code = bundle.outputFiles[0].text.replace(/\bimport\(/g, "window.__lazyImport(");
const term = (n, collapsed) => ({ id: `terminal:${n}`, kind: "terminal", title: `Terminal ${n}`, size: "2x4", collapsed, createdAt: new Date().toISOString() });

async function openDrawer(cards, open = true) {
  const dom = new JSDOM("<!doctype html><body><main></main></body>", { url: "https://ax.test/", runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  const puts = [];
  w.fetch = async (input, init = {}) => {
    const { pathname } = new URL(String(input), w.location.href);
    if (init.method === "PUT" && pathname.endsWith("/canvas")) {
      const body = JSON.parse(init.body);
      puts.push(body.cards);
      return new Response(JSON.stringify({ ok: true, result: { cards: body.cards } }));
    }
    return new Response(JSON.stringify({ ok: true, result: pathname.endsWith("/canvas") ? { cards } : {} }));
  };
  w.Response = Response;
  w.CSS = { escape: (text) => text.replace(/[^\w-]/g, "\\$&") };
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  for (const name of ["ResizeObserver", "IntersectionObserver"]) w[name] = class { observe() {} unobserve() {} disconnect() {} };
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.WebSocket = class extends w.EventTarget { send() {} close() {} };
  w.EventSource = class extends w.EventTarget { close() {} };
  w.__lazyImport = async () => ({ default: {} });
  w.eval(code);
  const app = w.__app;
  app.sessionState.id = "chat";
  const drawer = app.mount(app.Drawer, { target: w.document.querySelector("main") });
  app.flushSync();
  if (open) w.dispatchEvent(new w.KeyboardEvent("keydown", { key: ".", code: "Period", ctrlKey: true, bubbles: true }));
  const until = async (done, what) => {
    const limit = Date.now() + 5_000;
    while (!done()) {
      if (Date.now() > limit) throw new Error(`timed out: ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  const tiles = () => [...w.document.querySelectorAll("li[data-card-id]")];
  await until(() => tiles().length === cards.length, "the board");
  return {
    w, puts, until, tiles,
    tile: (id) => tiles().find((el) => el.dataset.cardId === id),
    focused: () => w.document.activeElement?.closest("[data-card-id]")?.dataset.cardId ?? null,
    press: (code, key, init = {}, target = w.document.activeElement ?? w.document.body) => {
      const event = new w.KeyboardEvent("keydown", { code, key, ctrlKey: true, altKey: true, bubbles: true, cancelable: true, ...init });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    },
    close: async () => { await app.unmount(drawer); w.close(); },
  };
}

test("Ctrl+Alt+number unfolds that pane, focuses it and saves the board", async () => {
  const app = await openDrawer([term(1, true), term(2, true)]);
  try {
    const [first, second] = app.tiles().map((el) => el.dataset.cardId);
    assert.equal(app.press("Digit2", "2"), true);
    await app.until(() => app.focused() === second, "focus on the second pane");
    assert.equal(app.tile(second).dataset.collapsed, "0");
    assert.equal(app.tile(first).dataset.collapsed, "1");
    await app.until(() => app.puts.length > 0, "the save");
    assert.equal(app.puts.at(-1).find((card) => card.id === second).collapsed, false);
    assert.match(app.tile(second).querySelector(".artifact-card__main").title, /\(Ctrl\+Alt\+2\)$/);
    assert.equal(app.press("Digit9", "9"), false, "a pane that is not there leaves the key alone");
    assert.equal(app.press("Digit2", "2", { ctrlKey: false }), false);
  } finally { await app.close(); }
});

test("Ctrl+Alt+brackets go around, and a terminal never sees the keys", async () => {
  const app = await openDrawer([term(1, false), term(2, false)]);
  try {
    const ids = app.tiles().map((el) => el.dataset.cardId);
    const seen = [];
    const input = (id) => app.tile(id).querySelector(".cloudterm-input");
    await app.until(() => ids.every(input), "both terminals");
    for (const id of ids) app.tile(id).addEventListener("keydown", (event) => seen.push(event.code), true);
    input(ids[0]).focus();
    for (const [key, code, id] of [["]", "BracketRight", ids[1]], ["]", "BracketRight", ids[0]], ["[", "BracketLeft", ids[1]]]) {
      assert.equal(app.press(code, key), true);
      await app.until(() => app.w.document.activeElement === input(id), `focus on ${id}`);
    }
    assert.deepEqual(seen, []);
  } finally { await app.close(); }
});

test("the Bloodterm button opens one pane on the signed-in route, and reuses it", async () => {
  const app = await openDrawer([term(1, true)]);
  try {
    const button = app.w.document.querySelector('[data-canvas-quick="bloodterm"]');
    assert.deepEqual([...app.w.document.querySelectorAll("[data-canvas-quick]")].map((el) => el.dataset.canvasQuick), ["terminal", "browser", "bloodterm"]);
    button.click();
    await app.until(() => app.tile("bloodterm")?.querySelector("iframe"), "the pane");
    const frame = app.tile("bloodterm").querySelector("iframe");
    assert.equal(frame.getAttribute("src"), "/api/workspace/bloodterm/");
    assert.equal(frame.hasAttribute("sandbox"), false, "its socket needs this page's origin");
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(app.tiles().filter((el) => el.dataset.cardId === "bloodterm").length, 1);
    await app.until(() => app.puts.length > 0, "the save");
    assert.equal(app.puts.at(-1).filter((card) => card.id === "bloodterm").length, 1);
  } finally { await app.close(); }
});

test("keys pressed inside the Bloodterm pane still switch panes", async () => {
  const app = await openDrawer([term(1, true), { id: "bloodterm", kind: "embed", title: "Bloodterm", url: "/api/workspace/bloodterm/", size: "2x4", collapsed: false, createdAt: new Date().toISOString() }]);
  try {
    await app.until(() => app.tile("bloodterm").querySelector("iframe"), "the pane");
    const frame = app.tile("bloodterm").querySelector("iframe");
    const inside = frame.contentWindow;
    frame.dispatchEvent(new app.w.Event("load"));
    const place = app.tiles().findIndex((el) => el.dataset.cardId === "terminal:1") + 1;
    const event = new inside.KeyboardEvent("keydown", { code: `Digit${place}`, key: String(place), ctrlKey: true, altKey: true, bubbles: true, cancelable: true });
    inside.document.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    await app.until(() => app.focused() === "terminal:1", "focus on the terminal");
    assert.equal(app.tile("terminal:1").dataset.collapsed, "0");
  } finally { await app.close(); }
});

test("in full screen, the keys change which pane fills the screen", async () => {
  const app = await openDrawer([term(1, false), term(2, true)]);
  try {
    const [first, second] = app.tiles().map((el) => el.dataset.cardId);
    const title = () => app.w.document.querySelector(".artifact-fullscreen")?.textContent ?? "";
    app.tile(first).querySelector('[aria-label^="Full screen"]').click();
    await app.until(() => title().includes(first.replace("terminal:", "Terminal ")), "full screen");
    assert.equal(app.press("BracketRight", "]"), true);
    await app.until(() => title().includes(second.replace("terminal:", "Terminal ")), "the other pane");
  } finally { await app.close(); }
});

test("opening the drawer by number leaves the focus on that pane, though every terminal loads", async () => {
  for (const place of [0, 1, 2]) {
    const app = await openDrawer([term(1, false), term(2, false), term(3, false)], false);
    try {
      const ids = app.tiles().map((el) => el.dataset.cardId);
      app.press(`Digit${place + 1}`, String(place + 1));
      await app.until(() => ids.every((id) => app.tile(id).querySelector(".cloudterm-input")), "the terminals");
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal(app.focused(), ids[place]);
      assert.equal(app.w.document.activeElement.className, "cloudterm-input");
    } finally { await app.close(); }
  }
});
