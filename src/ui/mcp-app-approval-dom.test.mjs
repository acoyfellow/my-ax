import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import sveltePlugin from "esbuild-svelte";
import { JSDOM } from "jsdom";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const bundle = await build({
  stdin: { contents: `import Widget from "./McpAppWidget.svelte"; import { mount } from "svelte"; window.__app = { Widget, mount };`, resolveDir: here("."), loader: "ts" },
  bundle: true, format: "iife", platform: "browser", target: "es2022", conditions: ["browser"], write: false, logLevel: "silent",
  alias: { "@my-ax/store": here("store.svelte.ts") },
  plugins: [sveltePlugin({ compilerOptions: { generate: "client", dev: false, css: "injected" } })],
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

async function open() {
  const dom = new JSDOM("<!doctype html><body></body>", { url: "https://ax.test/?session=chat-1", runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  const sent = [];
  const opened = [];
  w.open = (url) => { opened.push(url); };
  w.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    sent.push({ url, body });
    if (url !== "/api/mcp-apps/call" || body.approvalId) return Response.json({ ok: true, result: { done: true } });
    return Response.json({ ok: true, result: { requiresApproval: true, approvalId: `id-${body.params.name}` } }, { status: 409 });
  };
  w.eval(bundle.outputFiles[0].text);
  w.__app.mount(w.__app.Widget, { target: w.document.body, props: { server: "mail", toolName: "inbox", resourceUri: "ui://x", title: "Mail", renderUrl: "/render" } });
  await settle();
  const frame = w.document.querySelector("iframe").contentWindow;
  const replies = [];
  frame.postMessage = (message) => replies.push(message);
  const ask = (id, method, params) => w.dispatchEvent(new w.MessageEvent("message", { source: frame, data: { jsonrpc: "2.0", id, method, params } }));
  const card = () => w.document.querySelector("[data-mcp-app-approval]")?.textContent ?? "";
  const tap = async (label) => { [...w.document.querySelectorAll("[data-mcp-app-approval] button")].find((button) => button.textContent === label).click(); await settle(); };
  return { w, sent, opened, replies, ask, card, tap };
}

const requests = {
  "tools/call": [{ name: "send", arguments: { to: "ann@example.com" } }, { name: "wipe", arguments: { box: "all" } }],
  "ui/message": [{ text: "first message" }, { text: "other message" }],
  "ui/open-link": [{ url: "https://first.example/" }, { url: "https://other.example/" }],
};
const did = (app) => ({ calls: app.sent.filter(({ url, body }) => !url.endsWith("/call") || body.approvalId), opened: app.opened });
const expected = {
  "tools/call": { calls: [{ url: "/api/mcp-apps/call", body: { server: "mail", method: "tools/call", params: requests["tools/call"][0], approvalId: "id-send", sessionId: "chat-1" } }], opened: [] },
  "ui/message": { calls: [{ url: "/api/sessions/chat-1/inject", body: { content: "first message" } }], opened: [] },
  "ui/open-link": { calls: [], opened: ["https://first.example/"] },
};

for (const [first, [shown]] of Object.entries(requests)) {
  for (const [second, [, swapped]] of Object.entries(requests)) {
    test(`${second} cannot replace a waiting ${first}`, async () => {
      const app = await open();
      app.ask(1, first, shown);
      await settle();
      const before = app.card();
      assert.ok(before);
      app.ask(2, second, swapped);
      await settle();
      assert.equal(app.card(), before);
      assert.equal(app.replies.find((reply) => reply.id === 2)?.error?.code, -32002);
      await app.tap("Allow once");
      assert.deepEqual(did(app), expected[first]);
      assert.equal(app.card(), "");
    });
  }
}

test("two calls sent at once: one is shown, the other refused, and the one shown is the one sent", async () => {
  const app = await open();
  for (const [index, params] of requests["tools/call"].entries()) app.ask(index + 1, "tools/call", params);
  await settle();
  assert.match(app.card(), /send/);
  assert.doesNotMatch(app.card(), /wipe/);
  await app.tap("Allow once");
  assert.deepEqual(did(app), expected["tools/call"]);
});

test("the card shows the whole request", async () => {
  const app = await open();
  app.ask(1, "tools/call", requests["tools/call"][0]);
  await settle();
  assert.match(app.card(), /ann@example\.com/);
  await app.tap("Deny");
  assert.equal(app.replies.find((reply) => reply.id === 1).error.code, -32001);
  app.ask(2, "ui/message", { text: `${"a ".repeat(200)}the end` });
  await settle();
  assert.match(app.card(), /the end/);
});

test("changing chats does not move a waiting request to the new one", async () => {
  for (const kind of ["tools/call", "ui/message"]) {
    const app = await open();
    app.ask(1, kind, requests[kind][0]);
    await settle();
    app.w.history.replaceState(null, "", "/?session=chat-2");
    await app.tap("Allow once");
    assert.deepEqual(did(app), expected[kind]);
  }
});
