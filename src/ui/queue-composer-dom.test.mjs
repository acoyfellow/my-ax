import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import sveltePlugin from "esbuild-svelte";
import { JSDOM, VirtualConsole } from "jsdom";
import { MessageQueue } from "../pi-engine/message-queue.ts";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const lazyPackages = {
  name: "lazy-packages",
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^@my-ax[/]/ }, ({ path }) => path === "@my-ax/store" ? { path: here("store.svelte.ts") } : { path, namespace: "lazy" });
    pluginBuild.onLoad({ filter: /.*/, namespace: "lazy" }, () => ({ contents: "export default {};" }));
  },
};
const bundle = await build({
  stdin: { contents: `import Chat from "./Chat.svelte"; import { mount, unmount } from "svelte"; window.__chat = { Chat, mount, unmount };`, resolveDir: here("."), loader: "ts" },
  bundle: true, format: "iife", platform: "browser", target: "es2022", conditions: ["browser"], write: false, logLevel: "silent",
  plugins: [lazyPackages, sveltePlugin({ compilerOptions: { generate: "client", dev: false, css: "injected" } })],
});

// The chat loads its code highlighters by a name only the served page can resolve.
const code = bundle.outputFiles[0].text.replace(/\bimport\(/g, "window.__lazyImport(");

const drawing = new Proxy(() => drawing, { get: (_target, key) => key === Symbol.toPrimitive ? () => 0 : drawing, set: () => true });

function openApp({ entries = [], look = null, query = "" } = {}) {
  const queues = new Map([A, B].map((id) => {
    const values = new Map();
    return [id, new MessageQueue({ get: (key) => values.get(key), put: (key, value) => values.set(key, structuredClone(value)) })];
  }));
  const busy = new Map([[A, true], [B, false]]);
  const entry = (id, role, text) => ({ id, kind: `pi.${role}`, model: [{ role, content: [{ type: "text", text }] }] });
  const snapshot = (id) => ({
    engine: "pi", busy: busy.get(id), model: "m", entries: [entry(1, "user", `question ${id[0]}`), entry(2, "assistant", `answer ${id[0]}`), ...(id === A ? entries : [])],
    partial: null, tools: [], queued: 0, entryTimes: { 1: Date.now(), 2: Date.now() }, olderCount: 0, messageQueue: queues.get(id).view(),
  });
  const pageErrors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error) => pageErrors.push(String(error)));
  const dom = new JSDOM("<!doctype html><body><main></main></body>", { url: `https://ax.test/?session=${A}${query}`, runScripts: "outside-only", pretendToBeVisual: true, virtualConsole });
  const w = dom.window;
  const sockets = new Map();
  const wire = [];
  w.WebSocket = class extends w.EventTarget {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    constructor(url) {
      super();
      this.readyState = 0;
      const id = [A, B].find((candidate) => String(url).includes(candidate));
      if (id) sockets.set(id, this);
      setTimeout(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.emit(new w.Event("open"));
        if (id) this.receive({ type: "pi_snapshot", view: snapshot(id) });
      }, 5);
    }
    emit(event) { if (this[`on${event.type}`]) this[`on${event.type}`](event); else this.dispatchEvent(event); }
    receive(frame) { if (this.readyState === 1) this.emit(new w.MessageEvent("message", { data: JSON.stringify(frame) })); }
    send(raw) { wire.push(JSON.parse(raw)); }
    close() { this.readyState = 3; }
  };
  const requests = [];
  const app = { refusal: null, stopStatus: 200, stopped: [] };
  w.fetch = async (input, init = {}) => {
    const url = new URL(String(input), w.location.href);
    const reply = (result, status = 200) => new Response(JSON.stringify({ ok: status < 400, result }), { status });
    const queued = url.pathname.match(/^\/api\/pi\/chats\/([^/]+)\/queue$/);
    if (queued) {
      const queue = queues.get(queued[1]);
      const body = JSON.parse(init.body);
      requests.push(`${init.method} ${queued[1][0]}`);
      if (init.method === "DELETE") return reply({ ...queue.remove(body.ids), queue: queue.view() });
      if (app.refusal) {
        await app.refusal;
        return reply(null, 422);
      }
      queue.add(body);
      return reply({ queue: queue.view() });
    }
    if (url.pathname.endsWith("/tools/stop")) {
      const { callIds } = JSON.parse(init.body);
      app.stopped.push([url.pathname.split("/")[4], ...callIds]);
      return reply({ tools: Object.fromEntries(callIds.map((id) => [id, "stopping"])) }, app.stopStatus);
    }
    const live = url.pathname.match(/^\/api\/pi\/chats\/([^/]+)\/live$/);
    if (live) return reply(snapshot(live[1]));
    if (url.pathname === "/api/commands/expand") return reply({ text: `${JSON.parse(init.body).text} (expanded)`, files: [], skill: { name: "plan" }, unresolved: [] });
    if (url.pathname === "/api/sessions") return reply({ sessions: [A, B].map((id) => ({ id, name: id[0], engine: "pi" })), nextCursor: null });
    return reply({});
  };
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  for (const name of ["ResizeObserver", "IntersectionObserver"]) w[name] = class { observe() {} unobserve() {} disconnect() {} };
  w.HTMLElement.prototype.scrollTo = () => {};
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.HTMLElement.prototype.animate = () => ({ finished: Promise.resolve(), cancel() {}, finish() {} });
  // Programs write what they are given with fillText.
  const drawn = [];
  const pen = new Proxy(drawing, { get: (target, key) => key === "fillText" ? (text) => { if (String(text).includes("|")) drawn.push(String(text)); } : target[key], set: () => true });
  w.HTMLCanvasElement.prototype.getContext = () => look ? pen : drawing;
  if (look) w.localStorage.setItem("my-ax-lock-aura-v1", JSON.stringify(look));
  w.structuredClone = structuredClone;
  w.Response = Response;
  w.TextEncoder = TextEncoder;
  w.TextDecoder = TextDecoder;
  if (!w.crypto.randomUUID) w.crypto.randomUUID = () => crypto.randomUUID();
  w.__lazyImport = async () => ({ default: {} });
  for (const id of [A, B]) w.localStorage.setItem(`my-ax-engine:${id}`, "pi");
  w.sessionStorage.setItem("my-ax-session-id", A);
  w.eval(code);
  const target = w.document.querySelector("main");
  const chat = w.__chat.mount(w.__chat.Chat, { target });
  const until = async (done, what) => {
    const limit = Date.now() + 5_000;
    while (!done()) {
      if (Date.now() > limit) throw new Error(`timed out: ${what}\n${target.textContent.replace(/\s+/g, " ").slice(-600)}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  const box = () => target.querySelector('textarea[aria-label="Message"]');
  return Object.assign(app, {
    w, queues, busy, drawn, wire, requests, until, target, box,
    pill: () => target.querySelector(".queued-message-row__text")?.textContent ?? "",
    type: (text) => { box().value = text; box().dispatchEvent(new w.Event("input", { bubbles: true })); },
    key: (key) => box().dispatchEvent(new w.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })),
    open: (id) => w.dispatchEvent(new w.CustomEvent("my-ax:switch-session", { detail: { id } })),
    receive: (id, frame) => sockets.get(id).receive(frame),
    submits: () => wire.filter((frame) => frame.type === "pi_submit"),
    close: async () => {
      await w.__chat.unmount(chat);
      w.close();
      assert.deepEqual(pageErrors, []);
    },
  });
}

test("queueing a message and leaving the chat hands it to the server, not the tab", { timeout: 30_000 }, async () => {
  const app = openApp();
  try {
    await app.until(() => app.target.textContent.includes("answer a") && app.box(), "chat A to load");
    app.type("do this next");
    app.key("Enter");
    app.open(B);
    await app.until(() => app.target.textContent.includes("answer b"), "chat B to load");
    assert.equal(app.pill(), "", "chat B does not show chat A's queue");
    assert.deepEqual(app.queues.get(A).view().items.map((item) => item.display), ["do this next"]);
    assert.equal(app.queues.get(B).size, 0);
    assert.equal(Object.keys(app.w.localStorage).some((key) => key.startsWith("my-ax-queue-unsaved:")), false);

    app.open(A);
    await app.until(() => app.pill() === "do this next", "the queued message to show again in chat A");
    await app.until(() => app.target.textContent.includes("answer a") && !app.target.textContent.includes("answer b"), "chat A's messages to return");

    app.queues.get(A).claim();
    app.queues.get(A).sent();
    app.receive(A, { type: "pi_queue", session: A, queue: app.queues.get(A).view() });
    await app.until(() => app.pill() === "", "the message to leave the queue once the server sends it");
    app.busy.set(A, false);
    app.receive(A, { type: "pi_events", events: [{ type: "run_end" }], entryTimes: {} });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(app.submits(), [], "the tab never sends queued messages itself");
  } finally {
    await app.close();
  }
});

test("queued messages can be edited and cleared", { timeout: 30_000 }, async () => {
  const app = openApp();
  try {
    await app.until(() => app.target.textContent.includes("answer a") && app.box(), "chat A to load");
    app.type("first");
    app.key("Enter");
    await app.until(() => app.pill() === "first", "first message to queue");
    app.type("/plan it");
    app.key("Enter");
    await app.until(() => app.queues.get(A).size === 2, "both messages to reach the server");
    assert.equal(app.pill(), "first\n\n/plan it");

    app.key("ArrowUp");
    await app.until(() => app.queues.get(A).size === 0, "the server to give both back");
    assert.equal(app.box().value, "first\n\n/plan it");
    assert.equal(app.pill(), "");

    app.type("third");
    app.key("Enter");
    await app.until(() => app.queues.get(A).size === 1, "third message to queue");
    app.target.querySelector('[aria-label="Clear queued message"]').click();
    await app.until(() => app.queues.get(A).size === 0 && app.pill() === "", "the queue to clear");
    assert.equal(app.box().value, "");
    assert.deepEqual(app.submits(), []);
  } finally {
    await app.close();
  }
});

test("editing a message the agent already took does not leave a copy in the composer", { timeout: 30_000 }, async () => {
  const app = openApp();
  try {
    await app.until(() => app.target.textContent.includes("answer a") && app.box(), "chat A to load");
    app.type("already gone");
    app.key("Enter");
    await app.until(() => app.queues.get(A).size === 1, "message to queue");
    app.queues.get(A).claim();
    app.key("ArrowUp");
    await app.until(() => app.requests.at(-1) === "DELETE a" && app.box().value === "", "the composer to empty again");
  } finally {
    await app.close();
  }
});

test("a message the server refuses goes back to the chat it was typed in", { timeout: 30_000 }, async () => {
  const app = openApp();
  try {
    await app.until(() => app.target.textContent.includes("answer a") && app.box(), "chat A to load");
    let refuse;
    app.refusal = new Promise((resolve) => { refuse = resolve; });
    app.type("keep this text");
    app.key("Enter");
    app.open(B);
    await app.until(() => app.target.textContent.includes("answer b"), "chat B to load");
    refuse();
    await app.until(() => app.w.localStorage.getItem(`my-ax-draft:${A}`)?.includes("keep this text"), "the text to be kept for chat A");
    assert.equal(app.box().value, "");
    app.open(A);
    await app.until(() => app.box().value === "keep this text", "the text to return to chat A's composer");
  } finally {
    await app.close();
  }
});

test("up arrow in an empty composer brings back the last message sent in this chat", { timeout: 30_000 }, async () => {
  const app = openApp();
  try {
    await app.until(() => app.target.textContent.includes("answer a") && app.box(), "chat A to load");
    app.type("half typed");
    app.key("ArrowUp");
    assert.equal(app.box().value, "half typed", "typed text is left alone");
    app.type("");
    app.key("ArrowUp");
    await app.until(() => app.box().value === "question a", "the last message to return");
    assert.deepEqual(app.requests, [], "nothing is taken from the queue");
    assert.deepEqual(app.submits(), [], "nothing is sent");

    app.type("");
    app.open(B);
    await app.until(() => app.target.textContent.includes("answer b") && !app.target.textContent.includes("answer a"), "chat B to load");
    app.key("ArrowUp");
    await app.until(() => app.box().value === "question b", "chat B's own last message");
  } finally {
    await app.close();
  }
});

const toolRound = (id, stopReason, ...names) => ({ id, kind: "pi.assistant", model: [{ role: "assistant", content: names.map((name) => ({ type: "toolCall", id: `call-${name}`, name, arguments: {} })), stopReason }] });

test("one running tool can be stopped from its row without opening it or ending the turn", { timeout: 30_000 }, async () => {
  const app = openApp({ entries: [toolRound(3, "toolUse", "exec", "web_search")] });
  try {
    const button = (row) => app.target.querySelector(`${row} > summary .step-row__stop`);
    const one = '[data-tool-id="call-exec"]';
    await app.until(() => button(one), "the tool row to offer Stop");
    assert.ok(button(".step-group__fold"), "the folded group offers Stop too");
    const wasOpen = app.target.querySelector(one).open;
    button(one).click();
    await app.until(() => button(one)?.disabled, "the button to answer at once");
    assert.equal(button(one).textContent, "Stopping");
    assert.equal(button('[data-tool-id="call-web_search"]').disabled, false);
    assert.equal(app.target.querySelector(one).open, wasOpen);
    await app.until(() => app.stopped.length === 1, "the server to be told");
    assert.deepEqual(app.stopped, [[A, "call-exec"]]);
    assert.equal(app.wire.some((frame) => frame.type === "pi_abort"), false);
    app.receive(A, { type: "pi_events", events: [{ type: "tool_execution_end", entry: { id: 4, kind: "pi.tool", model: [{ role: "toolResult", toolCallId: "call-exec", content: "The owner stopped exec", isError: true }] } }], entryTimes: {} });
    await app.until(() => !button(one), "Stop to go once the tool has ended");
    app.stopStatus = 503;
    button('[data-tool-id="call-web_search"]').click();
    await app.until(() => app.stopped.length === 2 && button('[data-tool-id="call-web_search"]')?.textContent === "Stop", "a failed stop to be offered again");
  } finally {
    await app.close();
  }
});

test("a tool left behind by a failed reply is not shown as running", { timeout: 30_000 }, async () => {
  const app = openApp({ entries: [toolRound(3, "error", "machinectl_call")] });
  try {
    const row = () => app.target.querySelector('[data-tool-id="call-machinectl_call"]');
    await app.until(row, "the tool row");
    assert.equal(row().dataset.state, "error");
    assert.equal(app.target.querySelector(".step-row__stop"), null);
    assert.match(row().textContent, /Didn't run/);
  } finally {
    await app.close();
  }
});

test("Cosmic programs are told what happens in the chat, from opening it to leaving it", { timeout: 30_000 }, async () => {
  const say = (who) => `for (const h of state.hooks) ctx.fillText("${who}|" + h.name + "|" + (h.tool || "") + (h.ok === false ? "failed" : ""), 0, 0);`;
  const app = openApp({ look: { mode: "pin", clefEnabled: false, program: say("box"), pageProgram: say("page") } });
  app.busy.set(A, false);
  const pages = () => app.w.document.querySelectorAll(".cosmic-page-layer").length;
  const got = (who) => app.drawn.filter((line) => line.startsWith(who + "|")).map((line) => line.slice(who.length + 1).replace(/[|]$/, ""));
  const both = (name) => app.until(() => ["box", "page"].every((who) => got(who).includes(name)), `${name} to reach both programs, got ${app.drawn}`);
  const events = (...list) => app.receive(A, { type: "pi_events", events: list, entryTimes: {} });
  try {
    await both("open");
    await new Promise((resolve) => setTimeout(resolve, 900));
    app.type("hello");
    app.key("Enter");
    await both("send");
    events({ type: "run_start" }, { type: "entry_appended", entry: { id: 3, kind: "pi.user", model: [{ role: "user", content: [{ type: "text", text: "hello" }] }] } }, { type: "message_start", message: { role: "assistant", content: [{ type: "text", text: "Looking" }] } });
    await both("reply-start");
    events({ type: "message_end", entry: toolRound(4, "toolUse", "exec") });
    await both("tool-start|exec");
    events({ type: "tool_execution_end", entry: { id: 5, kind: "pi.tool", model: [{ role: "toolResult", toolCallId: "call-exec", content: "no", isError: true }] } });
    await both("tool-end|execfailed");
    app.busy.set(A, false);
    events({ type: "run_end" });
    await both("reply-end");
    assert.deepEqual(got("page"), ["open", "send", "reply-start", "tool-start|exec", "tool-end|execfailed", "reply-end"]);
    assert.deepEqual(got("box"), got("page"));

    app.drawn.length = 0;
    app.open(B);
    await app.until(() => got("page").includes("close") && got("page").includes("open"), "the old page to say goodbye and the new one to open");
    assert.equal(pages(), 2);
    await app.until(() => pages() === 1, "the old page to go");
    assert.equal(got("page").filter((name) => name === "close").length, 1);
    assert.deepEqual(got("box"), ["open"]);
  } finally {
    await app.close();
  }
});

test("addresses inside code in a reply or a question are links", { timeout: 30_000 }, async () => {
  const say = (id, role, text) => ({ id, kind: `pi.${role}`, model: [{ role, content: [{ type: "text", text }] }] });
  const app = openApp({ entries: [
    say(3, "user", "is `https://ask.a.dev` up?"),
    say(4, "assistant", "**Live Worker:** `https://s0-spill.customer0.dev` (Version `3ef64fdb`)"),
  ] });
  try {
    const links = () => [...app.target.querySelectorAll("code > a[data-reply-link][target=_blank]")].map((a) => a.textContent);
    await app.until(() => links().length === 2, "both links");
    assert.deepEqual(links(), ["https://ask.a.dev", "https://s0-spill.customer0.dev"]);
  } finally {
    await app.close();
  }
});

test("a failed connector sign-in says why", { timeout: 30_000 }, async () => {
  const reason = "OAuth registration failed: https://auth.example/register returned HTTP 404.";
  const app = openApp({ query: `&${new URLSearchParams({ connector: "spore", result: "error", reason })}` });
  try {
    await app.until(() => app.target.querySelector(".msg-error .msg-body"), "the error");
    assert.equal(app.target.querySelector(".msg-error .msg-body").textContent, `Couldn't sign in to spore. ${reason} You can try again from Settings → Connectors.`);
    assert.equal(app.w.location.search.includes("reason"), false);
  } finally {
    await app.close();
  }
});
