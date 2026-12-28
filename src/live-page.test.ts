import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Hono } from "hono";
import { VERSION } from "svelte/compiler";
import type { AppEnv } from "./app-env";
import { defaultCanvasCardSize } from "./canvas-board";
import { sqliteD1 } from "./fsm/sqlite-d1";
import { containLivePage, LIVE_PAGE_CLIENT_JS, LIVE_PAGE_HOST_JS } from "./live-page";
import { buildMcpAppCsp } from "./mcp-apps";
import { upsertPersonalApp } from "./personal-apps";
import { registerArtifactRoutes } from "./routes/artifacts";
import { registerPersonalAppRoutes } from "./routes/personal-apps";
import { registerSporeRoutes } from "./routes/spore";
import { cardPopOutTarget } from "./ui/card-popout";
import type { Env } from "./types";

const OWNER = { email: "alice@example.com", sub: "alice" };
const SESSION = "9a0c7c1e-0000-4000-8000-000000000001";
const ARTIFACT = "123e4567-e89b-12d3-a456-426614174000";
const LOGIN = {
  cookie: "CF_Authorization=fake",
  authorization: "Bearer fake",
  "cf-access-jwt-assertion": "fake",
  "cf-access-authenticated-user-email": OWNER.email,
};
const migration = (name: string) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8");
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function appWith(worker: (request: Request) => Response, files: Record<string, string> = { "worker.js": "export default {}" }) {
  const d1 = sqliteD1(migration("0054_personal_apps.sql"));
  const db = d1 as unknown as D1Database;
  const env = {
    DB: {
      prepare: (sql: string) => sql.includes("FROM sessions")
        ? { bind: () => ({ first: async () => ({ id: SESSION }) }) }
        : sql.includes("FROM artifacts")
        ? { bind: () => ({ first: async () => ({ id: ARTIFACT, owner_email: OWNER.email, session_id: SESSION, kind: "svelte-widget", title: "W", storage_key: "artifacts/k.json", source_hash: "a", created_at: "2026-01-01T00:00:00.000Z" }) }) }
        : /spore/i.test(sql)
          ? { bind: () => ({ all: async () => ({ results: Object.entries(files).map(([path, content]) => ({ path, content })) }), first: async () => null, run: async () => ({}) }) }
          : db.prepare(sql),
    },
    LOADER: { get: () => ({ getEntrypoint: () => ({ fetch: async (request: Request) => worker(request) }) }) },
    USER_UPLOADS: {
      get: async () => ({ json: async () => ({ schema: "my-ax.svelte-artifact.v1", id: ARTIFACT, kind: "svelte-widget", title: "W", source: "<p/>", sourceHash: "a", clientJs: "export default 1", css: "", svelteVersion: VERSION, createdAt: "2026-01-01T00:00:00.000Z" }) }),
    },
  } as unknown as Env;
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => { c.set("identity", OWNER); await next(); });
  registerPersonalAppRoutes(app);
  registerSporeRoutes(app);
  registerArtifactRoutes(app);
  return { db, env, request: (path: string, init?: RequestInit) => app.request(path, init, env) };
}

function assertContained(response: Response) {
  const csp = response.headers.get("content-security-policy") ?? "";
  assert.match(csp, /(?:^|[;,] ?)sandbox allow-scripts/);
  assert.doesNotMatch(csp, /allow-same-origin|allow-top-navigation/);
}

const LIVE_PATHS = ["/p/tracker/live/", `/api/sessions/${SESSION}/live/`];

test("live pages are sandboxed on their own, and cannot set headers that act on this origin", async () => {
  const app = appWith(() => new Response("<!doctype html><html><head></head><body>hi</body></html>", {
    headers: { "content-type": "text/html", "set-cookie": "CF_Authorization=planted", "clear-site-data": '"*"', "x-mine": "1" },
  }));
  await upsertPersonalApp(app.db, OWNER.email, { slug: "tracker", title: "Tracker", files: { "worker.js": "export default {}" } });
  for (const path of LIVE_PATHS) {
    const response = await app.request(path, { headers: { "sec-fetch-dest": "iframe" } });
    assert.equal(response.status, 200);
    assertContained(response);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(response.headers.get("clear-site-data"), null);
    assert.equal(response.headers.get("x-mine"), "1");
    assert.ok((await response.text()).includes(LIVE_PAGE_CLIENT_JS));
  }
});

test("an agent's worker never sees the owner's login", async () => {
  const seen: Headers[] = [];
  const app = appWith((request) => { seen.push(request.headers); return Response.json({ ok: true }); });
  await upsertPersonalApp(app.db, OWNER.email, { slug: "tracker", title: "Tracker", files: { "worker.js": "export default {}" } });
  for (const path of LIVE_PATHS) {
    const response = await app.request(`${path}api/items`, { headers: { ...LOGIN, accept: "application/json", "sec-fetch-dest": "empty" } });
    assert.deepEqual(await response.json(), { ok: true });
  }
  assert.equal(seen.length, 2);
  for (const headers of seen) {
    for (const name of Object.keys(LOGIN)) assert.equal(headers.get(name), null, name);
    assert.equal(headers.get("accept"), "application/json");
  }
});

test("a live page opened in a tab arrives inside a trusted page with a sandboxed frame", async () => {
  const app = appWith(() => { throw new Error("the agent's code must not answer a tab"); });
  await upsertPersonalApp(app.db, OWNER.email, { slug: "tracker", title: "Tracker", files: { "worker.js": "export default {}" } });
  for (const path of LIVE_PATHS) {
    const html = await (await app.request(`${path}?a=1&b="><script>`, { headers: { "sec-fetch-dest": "document" } })).text();
    assert.match(html, new RegExp(`<iframe src="${path}[^"]*" title="App" sandbox="allow-scripts allow-forms" allowfullscreen`));
    assert.equal(html.match(/<script>/g)?.length, 1);
  }
  const shell = await (await app.request("/p/tracker")).text();
  assert.ok(shell.includes(LIVE_PAGE_HOST_JS));
  assert.doesNotMatch(shell, /allow-same-origin/);
  assert.match(shell, /sandbox="allow-scripts allow-forms" allowfullscreen/);
});

test("artifact previews and MCP app pages are sandboxed when opened on their own", async () => {
  assertContained(await appWith(() => new Response()).request(`/api/artifacts/${ARTIFACT}/preview`));
  assertContained(new Response(null, { headers: { "content-security-policy": buildMcpAppCsp() } }));
});

test("no frame gives a live app this origin", () => {
  const target = cardPopOutTarget({ id: "a", kind: "app", title: "A", url: "/p/tracker/live/", size: defaultCanvasCardSize("app") });
  assert.equal(target?.sandbox, "allow-scripts allow-forms");
  for (const file of ["ui/ArtifactDrawer.svelte", "ui/ToolResultWidget.svelte"]) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.match(source, /sandbox=\{LIVE_PAGE_SANDBOX\}\s+allowfullscreen/);
    assert.match(source, /installLivePageHost\(window\)/);
  }
});

/** The real script in the app's page and the real one around it, joined by a fake postMessage. */
function stage(frameSrc: string, respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const direct: string[] = [];
  const hostListeners: Array<(event: unknown) => void> = [];
  const pageListeners: Array<(event: unknown) => void> = [];
  const origin = "https://my-ax.example";
  const hostWindow = {
    addEventListener: (_: string, fn: (event: unknown) => void) => hostListeners.push(fn),
    postMessage: (data: unknown, target: string) => { assert.equal(target, origin); hostListeners.forEach((fn) => fn({ data, source: page, origin: "null" })); },
  };
  const page = {
    parent: hostWindow,
    addEventListener: (_: string, fn: (event: unknown) => void) => pageListeners.push(fn),
    postMessage: (data: unknown) => pageListeners.forEach((fn) => fn({ data, source: hostWindow, origin })),
    fetch: async (input: string, _init?: RequestInit) => { direct.push(String(input)); return new Response("direct"); },
  };
  new Function("window", "document", "location", "fetch", LIVE_PAGE_HOST_JS)(
    hostWindow,
    { querySelectorAll: () => [{ contentWindow: page, getAttribute: () => frameSrc }] },
    { origin },
    async (url: string, init: RequestInit) => { calls.push({ url, init }); return respond(url, init); },
  );
  new Function("window", "location", LIVE_PAGE_CLIENT_JS)(page, { href: `${origin}${frameSrc}` });
  return { page, calls, direct, origin, raw: (data: object, source: unknown = page) => hostListeners.forEach((fn) => fn({ data: { type: "my-ax:live-fetch", callId: "raw", method: "POST", headers: [], ...data }, source, origin: "null" })) };
}

test("a live app's own API calls still work, both ways", async () => {
  const s = stage("/p/tracker/live/", async (_url, init) => new Response(init.body as ArrayBuffer, { status: 201, headers: { "content-type": "application/json" } }));
  const response = await s.page.fetch(`${s.origin}/p/tracker/live/api/items?x=1`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"a":1}' });
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { a: 1 });
  assert.equal(s.calls[0].url, "/p/tracker/live/api/items?x=1");
  assert.equal(s.calls[0].init.redirect, "error");
  await s.page.fetch("https://elsewhere.example/data");
  assert.deepEqual(s.direct, ["https://elsewhere.example/data"]);
});

test("the page around a live app calls nothing but that app's own path", async () => {
  const s = stage("/p/tracker/live/", () => new Response("{}"));
  for (const url of [
    "/api/decisions/D/respond",
    "/p/other/live/api/items",
    "/p/tracker/live/../../../api/decisions/D/respond",
    "/p/tracker/live/%2e%2e/%2E%2E/%2e%2e/api/decisions/D/respond",
    "/p/tracker/live/..\\..\\..\\api\\decisions",
    "https://elsewhere.example/p/tracker/live/",
    "//elsewhere.example/p/tracker/live/",
    "/p/tracker",
  ]) s.raw({ url });
  s.raw({ url: "/p/tracker/live/api/items" }, { postMessage: () => {} });
  await settle();
  assert.deepEqual(s.calls, []);

  const widget = stage(`/api/artifacts/${ARTIFACT}/preview`, () => new Response("{}"));
  widget.raw({ url: "/p/tracker/live/api/items" });
  await settle();
  assert.deepEqual(widget.calls, []);
});

test("HTML a live app fetches for itself is passed through unchanged", async () => {
  const fragment = () => new Response("<li>one</li>", { headers: { "content-type": "text/html" } });
  const response = await containLivePage(new Request("https://my-ax.example/p/a/live/list", { headers: { "sec-fetch-dest": "empty" } }), fragment());
  assert.equal(await response.text(), "<li>one</li>");
  assertContained(response);
});
