import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "./app-env";
import { sqliteD1 } from "./fsm/sqlite-d1";
import {
  deletePersonalApp,
  getPersonalApp,
  listPersonalApps,
  normalizePersonalAppSlug,
  readPersonalAppKv,
  upsertPersonalApp,
} from "./personal-apps";
import { PERSONAL_APP_TOOL } from "./personal-apps-tool";
import { registerPersonalAppRoutes } from "./routes/personal-apps";
import { resolveToolResultWidget } from "./ui/tool-result-widgets";
import type { Env, ToolContext } from "./types";

const MIGRATION_0054 = readFileSync(new URL("../migrations/0054_personal_apps.sql", import.meta.url), "utf8");
const OWNER_A = { email: "alice@example.com", sub: "alice" };
const OWNER_B = { email: "bob@example.com", sub: "bob" };

function createStatefulTestDb() {
  const schema = `
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      owner_email TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT 'New chat',
      status TEXT NOT NULL DEFAULT 'active',
      canvas_json TEXT,
      updated_at TEXT NOT NULL
    );
    ${MIGRATION_0054}
  `;
  const d1 = sqliteD1(schema);
  return { db: d1 as unknown as D1Database, sqlite: d1.raw };
}

function createInProcessLoader() {
  return {
    get: (
      _id: string,
      factory: () => Promise<{
        mainModule: string;
        modules: Record<string, string | { js?: string; text?: string; json?: unknown }>;
        env?: Record<string, unknown>;
        globalOutbound: null;
      }>,
    ) => ({
      getEntrypoint: () => ({
        fetch: async (request: Request) => {
          const spec = await factory();
          assert.equal(spec.globalOutbound, null, "personal app isolate must run with globalOutbound: null");
          const rawSdk = spec.modules["myax:app"];
          assert.ok(rawSdk && typeof rawSdk === "object" && typeof rawSdk.js === "string", "virtual module myax:app must use explicit { js } descriptor for Cloudflare Worker Loader");
          const sdkSource = rawSdk.js;
          const workerSource = String(spec.modules["worker.js"] ?? "");
          const sdkUrl = `data:text/javascript;base64,${Buffer.from(sdkSource).toString("base64")}`;
          const rewrittenWorker = workerSource.replaceAll('"myax:app"', JSON.stringify(sdkUrl)).replaceAll("'myax:app'", JSON.stringify(sdkUrl));
          const workerUrl = `data:text/javascript;base64,${Buffer.from(rewrittenWorker).toString("base64")}`;
          const sdk = (await import(sdkUrl)) as {
            __initMyAxApp: (e: unknown) => void;
            __drainMyAxStateOps: () => unknown[];
            kv: unknown;
            db: unknown;
            html: unknown;
            json: unknown;
            meta: unknown;
          };
          const userMod = (await import(workerUrl)) as {
            default: { fetch: (req: Request, env: unknown) => Promise<Response> };
          };
          sdk.__initMyAxApp(spec.env);
          const response = await userMod.default.fetch(request, {
            kv: sdk.kv,
            db: sdk.db,
            html: sdk.html,
            json: sdk.json,
            meta: sdk.meta,
          });
          const ops = sdk.__drainMyAxStateOps();
          if (ops.length === 0) return response;
          const headers = new Headers(response.headers);
          headers.set("x-myax-app-state-ops", JSON.stringify(ops));
          return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
        },
      }),
    }),
  };
}

function createApp(db: D1Database, identity: { email: string; sub: string }) {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("identity", identity);
    await next();
  });
  registerPersonalAppRoutes(app);
  const env = { DB: db, LOADER: createInProcessLoader() } as unknown as Env;
  return (path: string, init?: RequestInit) => app.request(path, init, env);
}

test("normalizePersonalAppSlug normalizes safe slugs and rejects empty/invalid inputs", () => {
  assert.equal(normalizePersonalAppSlug("PR Radar 2026!"), "pr-radar-2026");
  assert.throws(() => normalizePersonalAppSlug("!!!"), /App slug must/);
});

test("personal app persists D1 state atomically across Worker requests, serves PWA manifest, and enforces owner isolation", async () => {
  const { db } = createStatefulTestDb();
  const reqA = createApp(db, OWNER_A);
  const reqB = createApp(db, OWNER_B);

  const workerCode = `
    import { db, html, json } from "myax:app";
    export default {
      async fetch(request) {
        const url = new URL(request.url);
        const tasks = db.collection("tasks");
        if (url.pathname === "/api/tasks" && request.method === "POST") {
          const body = await request.json();
          const created = await tasks.insert({ title: body.title, done: false });
          return json({ ok: true, task: created }, { status: 201 });
        }
        if (url.pathname === "/api/tasks") {
          return json({ ok: true, tasks: await tasks.list() });
        }
        return html("<!doctype html><html><head><title>Tasks</title></head><body><h1>Tasks</h1></body></html>");
      }
    };
  `;

  const createRes = await reqA("/api/personal-apps", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      slug: "task-board",
      title: "Task Board",
      description: "Persistent sprint board",
      code: workerCode,
      seedData: { banner: "v1" },
    }),
  });
  assert.equal(createRes.status, 201);

  const htmlRes = await reqA("/p/task-board/live/");
  assert.equal(htmlRes.status, 200);
  const htmlText = await htmlRes.text();
  assert.match(htmlText, /<base href="\/p\/task-board\/live\/">/);
  assert.equal(htmlRes.headers.get("x-myax-app-state-ops"), null);

  const postRes = await reqA("/p/task-board/live/api/tasks", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Ship Personal App OS" }),
  });
  assert.equal(postRes.status, 201);
  assert.equal(postRes.headers.get("x-myax-app-state-ops"), null);

  const listRes = await reqA("/p/task-board/live/api/tasks");
  assert.equal(listRes.status, 200);
  const listBody = (await listRes.json()) as { tasks: Array<{ title: string }> };
  assert.equal(listBody.tasks.length, 1);
  assert.equal(listBody.tasks[0]?.title, "Ship Personal App OS");

  const kvState = await readPersonalAppKv(db, OWNER_A.email, "task-board");
  assert.equal(kvState.banner, "v1");
  assert.ok(Array.isArray(kvState["col:tasks"]));

  const manifestRes = await reqA("/p/task-board/manifest.webmanifest");
  assert.equal(manifestRes.status, 200);
  const manifest = (await manifestRes.json()) as { display: string; start_url: string };
  assert.equal(manifest.display, "standalone");
  assert.match(manifest.start_url, /\/p\/task-board$/);

  const pwaRes = await reqA("/p/task-board");
  assert.equal(pwaRes.status, 200);
  assert.match(await pwaRes.text(), /\/p\/task-board\/live\//);

  assert.equal((await reqB("/p/task-board/live/")).status, 404);
  assert.equal((await reqB("/api/personal-apps/task-board")).status, 404);
  assert.equal(await getPersonalApp(db, OWNER_B.email, "task-board"), null);
  assert.equal((await listPersonalApps(db, OWNER_A.email)).length, 1);
  assert.equal(await deletePersonalApp(db, OWNER_B.email, "task-board"), false);
});

test("personal_app tool creates, steers KV, and resolves a safe inline widget", async () => {
  const { db, sqlite } = createStatefulTestDb();
  sqlite
    .prepare("INSERT INTO sessions (id, owner_email, title, status, updated_at) VALUES (?, ?, ?, ?, ?)")
    .run("sess-1", OWNER_A.email, "Build app", "active", new Date().toISOString());

  const ctx = {
    env: { DB: db } as unknown as Env,
    identity: OWNER_A,
    sessionId: "sess-1",
  } as unknown as ToolContext;

  const createdRaw = await PERSONAL_APP_TOOL.execute(
    {
      action: "create",
      slug: "habit-grid",
      title: "Habit Grid",
      description: "Daily tracker",
      files: { "index.html": "<!doctype html><html><body>hi</body></html>" },
      pinToCanvas: false,
    },
    ctx,
  );
  const created = JSON.parse(createdRaw) as Record<string, unknown>;
  assert.equal(created.kind, "personal-app");
  assert.equal(created.liveUrl, "/p/habit-grid/live/");
  assert.equal(created.pwaUrl, "/p/habit-grid");

  const widget = resolveToolResultWidget(createdRaw, "personal_app");
  assert.equal(widget?.kind, "personal-app");
  if (widget?.kind === "personal-app") {
    assert.equal(widget.slug, "habit-grid");
    assert.equal(widget.pwaUrl, "/p/habit-grid");
  }

  const rejected = resolveToolResultWidget(
    JSON.stringify({ kind: "personal-app", slug: "evil", title: "Evil", liveUrl: "https://evil.example/", pwaUrl: "/p/evil" }),
    "personal_app",
  );
  assert.equal(rejected.kind, "raw-text");
  assert.notEqual(rejected.kind, "personal-app");

  await PERSONAL_APP_TOOL.execute({ action: "kv_set", slug: "habit-grid", key: "streak", value: 14 }, ctx);
  const readBack = JSON.parse(
    await PERSONAL_APP_TOOL.execute({ action: "kv_get", slug: "habit-grid", key: "streak" }, ctx),
  ) as { value: number };
  assert.equal(readBack.value, 14);

  const saved = await upsertPersonalApp(db, OWNER_A.email, {
    slug: "habit-grid",
    title: "Habit Grid v2",
    files: { "index.html": "<!doctype html><html><body>v2</body></html>" },
  });
  assert.equal(saved.title, "Habit Grid v2");

  const indexSource = readFileSync(new URL("./index.tsx", import.meta.url), "utf8");
  assert.match(indexSource, /app\.use\("\/p\/\*",\s*accessMiddleware\(\)\)/);
});
