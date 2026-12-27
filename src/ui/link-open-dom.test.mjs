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
    contents: `import Drawer from "./ArtifactDrawer.svelte"; import { sessionState } from "@my-ax/store"; import { handleReplyLinkClick } from "./link-open-client"; import { flushSync, mount, unmount } from "svelte"; window.__app = { Drawer, sessionState, handleReplyLinkClick, flushSync, mount, unmount };`,
    resolveDir: here("."), loader: "ts",
  },
  bundle: true, format: "iife", platform: "browser", target: "es2022", conditions: ["browser"], write: false, logLevel: "silent",
  plugins: [lazyPackages, sveltePlugin({ compilerOptions: { generate: "client", dev: false, css: "injected" } })],
});
const code = bundle.outputFiles[0].text.replace(/\bimport\(/g, "window.__lazyImport(");
const saved = { id: "terminal:1", kind: "terminal", title: "Terminal 1", size: "2x4", collapsed: true };

function openDrawer({ mode, board }) {
  const dom = new JSDOM(`<!doctype html><body><main></main><p><a data-reply-link href="https://a.dev/x"><code>link</code></a></p></body>`, { url: "https://ax.test/", runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  const calls = [];
  w.fetch = async (input, init = {}) => {
    const { pathname } = new URL(String(input), w.location.href);
    const body = init.body ? JSON.parse(init.body) : undefined;
    if (init.method) calls.push([init.method, pathname, body]);
    if (pathname.endsWith("/canvas")) return init.method === "PUT" ? new Response(JSON.stringify({ ok: true, result: { cards: body.cards } })) : board();
    if (pathname === "/api/browser/preview") return new Response(JSON.stringify({ ok: true, result: { dataUrl: `data:image/png;base64,${Buffer.from(body.url).toString("base64")}` } }));
    if (pathname.endsWith("/browser")) return new Response(JSON.stringify({ ok: true, result: { url: body.url } }));
    return new Response(JSON.stringify({ ok: true, result: {} }));
  };
  w.Response = Response;
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  for (const name of ["ResizeObserver", "IntersectionObserver"]) w[name] = class { observe() {} unobserve() {} disconnect() {} };
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.WebSocket = class extends w.EventTarget { send() {} close() {} };
  w.EventSource = class extends w.EventTarget { close() {} };
  w.__lazyImport = async () => ({ default: {} });
  w.localStorage.setItem("my-ax-link-open", mode);
  w.eval(code);
  const app = w.__app;
  app.sessionState.id = "chat";
  const drawer = app.mount(app.Drawer, { target: w.document.querySelector("main") });
  app.flushSync();
  w.document.addEventListener("click", (event) => app.handleReplyLinkClick(event, "chat"));
  const until = async (done, what) => {
    const limit = Date.now() + 5_000;
    while (!done()) {
      if (Date.now() > limit) throw new Error(`timed out: ${what} ${JSON.stringify(calls)}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  return {
    w, calls, until,
    /** True when the browser is left to follow the link itself. */
    click: (href, init = {}) => {
      const a = w.document.querySelector("a[data-reply-link]");
      a.href = href;
      let followed;
      w.addEventListener("click", (event) => { followed = !event.defaultPrevented; event.preventDefault(); }, { once: true });
      a.querySelector("code").dispatchEvent(new w.MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
      return followed;
    },
    puts: () => calls.filter(([method, path]) => method === "PUT" && path.endsWith("/canvas")).map(([, , body]) => body.cards),
    close: async () => { await app.unmount(drawer); w.close(); },
  };
}
const boardReply = (cards) => new Response(JSON.stringify({ ok: true, result: { cards } }));

test("Kitesurf links reuse one canvas card and keep the saved board", async () => {
  let release;
  const app = openDrawer({ mode: "kitesurf", board: () => new Promise((resolve) => { release = () => resolve(boardReply([saved])); }) });
  try {
    assert.equal(app.click("https://a.dev/x"), false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(app.puts(), [], "nothing is saved before the board has loaded");
    release();
    await app.until(() => app.puts().length === 1, "the card to save");
    assert.deepEqual(app.puts()[0].map((card) => card.id), ["terminal:1", "browser:kitesurf"]);
    await app.until(() => app.w.document.querySelector(".artifact-page-picture img"), "the picture");
    app.click("https://b.dev/y");
    await app.until(() => app.w.document.querySelector(".artifact-page-picture img")?.alt === "Picture of https://b.dev/y", "the second picture");
    assert.deepEqual(app.puts().at(-1).map((card) => [card.id, card.title]), [["terminal:1", "Terminal 1"], ["browser:kitesurf", "b.dev"]]);
    assert.equal(app.calls.filter(([, path]) => path === "/api/browser/preview").length, 2);
  } finally { await app.close(); }
});

test("container links open in one computer", async () => {
  const app = openDrawer({ mode: "container", board: () => boardReply([saved]) });
  try {
    const opened = () => app.calls.filter(([, path]) => path === "/api/computers/browser/browser").map(([, , body]) => body);
    assert.equal(app.click("https://a.dev/x"), false);
    await app.until(() => opened().length === 1, "the first page");
    app.click("https://b.dev/y");
    await app.until(() => opened().length === 2, "the second page");
    assert.deepEqual(opened(), [{ action: "open", url: "https://a.dev/x" }, { action: "open", url: "https://b.dev/y" }]);
    assert.deepEqual(app.puts().at(-1).map((card) => card.id), ["terminal:1", "browser:browser"]);
  } finally { await app.close(); }
});

test("a board that failed to load is never overwritten", async () => {
  const app = openDrawer({ mode: "kitesurf", board: () => new Response("{}", { status: 500 }) });
  try {
    app.click("https://a.dev/x");
    await app.until(() => app.w.document.querySelector(".artifact-page-picture img"), "the picture");
    assert.deepEqual(app.puts(), []);
  } finally { await app.close(); }
});

test("this-device links, modified clicks and My AX pages are left to the browser", async () => {
  const device = openDrawer({ mode: "device", board: () => boardReply([]) });
  try { assert.equal(device.click("https://a.dev/x"), true); } finally { await device.close(); }
  const app = openDrawer({ mode: "container", board: () => boardReply([]) });
  try {
    assert.equal(app.click("https://a.dev/x", { metaKey: true }), true);
    assert.equal(app.click("https://a.dev/x", { ctrlKey: true }), true);
    assert.equal(app.click("https://ax.test/p/thing"), true);
    assert.equal(app.click("http://localhost:3000/"), true);
    assert.deepEqual(app.calls.filter(([, path]) => path.startsWith("/api/computers")), []);
  } finally { await app.close(); }
});
