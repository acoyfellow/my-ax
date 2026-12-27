import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { Hono } from "hono";
import { linkOpenModeFor, normalizeLinkOpenMode } from "../link-open";
import { registerLinkOpenRoutes } from "../routes/link-open";
import { findUrls, linkCodeUrls } from "./reply-links";
import { hardenLinks } from "./safe-markdown";
import { renderUserMarkdown } from "./user-message-markdown";
import { purifierFor } from "./safe-markdown";

const links = (text: string) => findUrls(text).map(({ start, end, href }) => [text.slice(start, end), href]);

test("addresses in code become links and everything around them stays put", () => {
  const { window } = new JSDOM("<main></main>");
  const main = window.document.querySelector("main")!;
  const markdown = [
    "- **Live Worker:** `https://s0-spill.customer0.dev` (Version `3ef64fdb`), verified `/status.json` and `/mcp`",
    "- **Spore:** `https://spore.customer0.dev/acoyfellow/s0-spill.git` (`main`)",
    "- **Index:** `customer0.dev`, plain https://customer0.dev/spikes.json.",
    "- **Prototype:** `/p/s0-spill` and [`https://a.dev`](https://b.dev)",
    "```\ncurl https://a.dev/x?q=1&r=2 https://b.dev\n```",
  ].join("\n");
  main.innerHTML = renderUserMarkdown(markdown, purifierFor(window as any));
  const before = main.textContent;
  linkCodeUrls(main as any);
  linkCodeUrls(main as any);
  hardenLinks(main as any);
  assert.equal(main.textContent, before);
  assert.deepEqual([...main.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href"), a.hasAttribute("data-reply-link"), a.getAttribute("target")]), [
    ["https://s0-spill.customer0.dev", "https://s0-spill.customer0.dev/", true, "_blank"],
    ["https://spore.customer0.dev/acoyfellow/s0-spill.git", "https://spore.customer0.dev/acoyfellow/s0-spill.git", true, "_blank"],
    ["https://customer0.dev/spikes.json", "https://customer0.dev/spikes.json", true, "_blank"],
    ["/p/s0-spill", "/p/s0-spill", false, "_blank"],
    ["https://a.dev", "https://b.dev", true, "_blank"],
    ["https://a.dev/x?q=1&r=2", "https://a.dev/x?q=1&r=2", true, "_blank"],
    ["https://b.dev", "https://b.dev/", true, "_blank"],
  ]);
});

test("punctuation around an address is not part of it", () => {
  assert.deepEqual(links("see (https://a.dev/b), 'https://c.dev/d' or https://en.wikipedia.org/wiki/Rust_(language)."), [
    ["https://a.dev/b", "https://a.dev/b"],
    ["https://c.dev/d", "https://c.dev/d"],
    ["https://en.wikipedia.org/wiki/Rust_(language)", "https://en.wikipedia.org/wiki/Rust_(language)"],
  ]);
  assert.deepEqual(links("https://a.dev\u2014live"), [["https://a.dev", "https://a.dev/"]]);
  assert.deepEqual(links("www.a.dev and http://localhost:3000/x"), [["www.a.dev", "https://www.a.dev/"], ["http://localhost:3000/x", "http://localhost:3000/x"]]);
});

test("templates, wildcards, cut-off and look-alike text are left alone", () => {
  for (const text of [
    "https://${host}/x", "https://a.dev/${id}", "https://a.dev/$ID", "https://a.dev/<slug>", "https://a.dev/{id}", "https://*.a.dev", "https://a.dev/*",
    "https://a.dev/abc...", "https://a.dev/abc\u2026", "https://user:pass@a.dev", "https://", "https://nothost", "xhttps://a.dev",
    "index.ts", "customer0.dev", "/status.json", "/p/", "src/p/foo", "javascript:alert(1)", "acoyfellow/customer0",
  ]) assert.deepEqual(links(text), [], text);
});

test("an address split by highlighting is not linked in part", () => {
  const { document } = new JSDOM("<code>x https://a.dev/<span>b</span></code>").window;
  linkCodeUrls(document);
  assert.equal(document.querySelector("a"), null);
});

test("My AX pages and private addresses always open on this device", () => {
  const app = "https://my.ax.example";
  assert.equal(linkOpenModeFor("https://a.dev/", app, "container"), "container");
  assert.equal(linkOpenModeFor("https://my.ax.example/p/x", app, "container"), "device");
  assert.equal(linkOpenModeFor("http://localhost:3000/", app, "kitesurf"), "device");
  assert.equal(linkOpenModeFor("https://a.dev/", app, "device"), "device");
  assert.equal(normalizeLinkOpenMode("toString"), null);
});

test("the choice is saved per user", async () => {
  const rows = new Map<string, string>();
  const DB = { prepare: (sql: string) => ({ bind: (...args: unknown[]) => ({
    first: async () => {
      const value = rows.get(`${args[0]}|${args[1]}`);
      return value === undefined ? null : sql.includes("present") ? { present: 1 } : { value_json: value };
    },
    run: async () => { rows.set(`${args[0]}|${args[1]}`, String(args[2])); return {}; },
  }) }) };
  const app = new Hono<any>();
  app.use("*", async (c, next) => { c.set("identity", { email: c.req.header("x-user") ?? "a@example.com" }); await next(); });
  registerLinkOpenRoutes(app);
  const request = (init?: RequestInit) => app.request("/api/preferences/link-open", init, { DB });
  const value = async (init?: RequestInit) => ((await (await request(init)).json()) as any).result.value;
  assert.equal(await value(), "device");
  assert.equal((await request({ method: "POST", body: JSON.stringify({ value: "container" }) })).status, 200);
  assert.equal((await request({ method: "POST", body: JSON.stringify({ value: "popup" }) })).status, 400);
  assert.equal(await value(), "container");
  assert.equal(await value({ headers: { "x-user": "b@example.com" } }), "device");
});
