import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "./app-env";
import { sqliteD1 } from "./fsm/sqlite-d1";
import {
  applyPersonalAppStateOps,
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
  // D1 runs one batch at a time; the in-memory stand-in would interleave them.
  const runBatch = d1.batch;
  let last: Promise<unknown> = Promise.resolve();
  d1.batch = (statements) => {
    const next = last.then(() => runBatch(statements));
    last = next.catch(() => undefined);
    return next;
  };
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
          // Measured on workerd: Latin-1 strings cost 1 byte per character, and one
          // character outside Latin-1 makes the whole string cost 2.
          const envBytes = Object.values(spec.env ?? {}).reduce<number>((sum, value) => sum + String(value).length * (/[^\u0000-\u00ff]/.test(String(value)) ? 2 : 1), 0);
          if (envBytes > 1_048_576) throw new Error(`Dynamic Worker env size (${envBytes} bytes) exceeds the maximum allowed size of 1048576 bytes.`);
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
          // workerd carries UTF-8 in header values; Node only takes Latin-1, so escape here.
          headers.set("x-myax-app-state-ops", JSON.stringify(ops).replace(/[^\u0000-\u007f]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`));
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

const STORE_APP = `
  import { kv, json, html } from "myax:app";
  export default {
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/api/save") {
        const body = await request.json().catch(() => null);
        if (!body) return json({ ok: false }, { status: 400 });
        for (const [key, value] of Object.entries(body)) await kv.put(key, value);
        return json({ ok: true });
      }
      if (url.pathname === "/api/drop") { await kv.delete(url.searchParams.get("key")); return json({ ok: true }); }
      return html("<h1>" + (await kv.list()).length + "</h1>");
    }
  };
`;
const OVERLOADED = "D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.";

async function storeApp() {
  const { db, sqlite } = createStatefulTestDb();
  await upsertPersonalApp(db, OWNER_A.email, { slug: "store", title: "Store", files: { "worker.js": STORE_APP } });
  const save = (request: ReturnType<typeof createApp>, body: unknown) => request("/p/store/live/api/save", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { db, sqlite, save, request: createApp(db, OWNER_A) };
}

function breaking(db: D1Database, pattern: RegExp, message: string, times = Infinity): D1Database {
  let left = times;
  const real = db as unknown as { prepare(sql: string): Record<string, unknown>; batch(statements: unknown[]): Promise<unknown> };
  const wrap = (sql: string, statement: Record<string, unknown>): Record<string, unknown> => {
    const guard = (name: string) => async () => {
      if (pattern.test(sql) && left-- > 0) throw new Error(message);
      return (statement[name] as () => Promise<unknown>)();
    };
    return { run: guard("run"), first: guard("first"), all: guard("all"), bind: (...values: unknown[]) => wrap(sql, (statement.bind as (...v: unknown[]) => Record<string, unknown>)(...values)) };
  };
  return { prepare: (sql: string) => wrap(sql, real.prepare(sql)), batch: (statements: unknown[]) => real.batch(statements) } as unknown as D1Database;
}

test("a personal app answers 503 for database overload and 500 for other server errors, wherever they happen", async () => {
  const { db, save } = await storeApp();
  for (const pattern of [/FROM personal_apps/, /SELECT .*FROM personal_app_kv/, /INSERT INTO personal_app_kv/]) {
    const busy = await save(createApp(breaking(db, pattern, OVERLOADED), OWNER_A), { a: 1 });
    assert.equal(busy.status, 503, `${pattern}: ${await busy.clone().text()}`);
    assert.ok(busy.headers.get("retry-after"));
    const broken = await save(createApp(breaking(db, pattern, "D1_ERROR: no such column: nope"), OWNER_A), { a: 1 });
    assert.equal(broken.status, 500, String(pattern));
  }
  assert.deepEqual(await readPersonalAppKv(db, OWNER_A.email, "store"), {});
});

test("a short overload while loading an app is retried and the save goes through", async () => {
  const { db, save } = await storeApp();
  assert.equal((await save(createApp(breaking(db, /FROM personal_apps/, OVERLOADED, 1), OWNER_A), { a: 1 })).status, 200);
  assert.deepEqual(await readPersonalAppKv(db, OWNER_A.email, "store"), { a: 1 });
});

test("real bad requests keep 400 and a missing app keeps 404, but overload is never shown as missing", async () => {
  const { db, request } = await storeApp();
  assert.equal((await request("/p/%21%21/live/")).status, 400);
  assert.equal((await request("/p/store/live/api/save", { method: "POST", body: "not json" })).status, 400);
  assert.equal((await request("/api/personal-apps", { method: "POST", body: JSON.stringify({ slug: "x", files: {} }) })).status, 400);
  assert.equal((await request("/p/nope/live/")).status, 404);
  const busy = createApp(breaking(db, /personal_apps/, OVERLOADED), OWNER_A);
  for (const path of ["/p/store", "/p/store/manifest.webmanifest", "/p/store/icon.svg", "/api/personal-apps/store", "/api/personal-apps/store/kv"]) assert.equal((await busy(path)).status, 503, path);
});

test("a write that would overfill an app is refused whole, says so plainly, and the app keeps working", async () => {
  const { db, save, request } = await storeApp();
  const chunk = "x".repeat(240_000);
  assert.equal((await save(request, { a: chunk, b: chunk, c: chunk, d: chunk })).status, 200);
  const refused = await save(request, { small: 1, e: chunk });
  assert.equal(refused.status, 413);
  assert.match(((await refused.json()) as { error: string }).error, /saved data is full.*Nothing was saved/);
  assert.deepEqual(Object.keys(await readPersonalAppKv(db, OWNER_A.email, "store")), ["a", "b", "c", "d"]);
  assert.equal((await request("/p/store/live/")).status, 200);
  assert.equal((await save(request, { a: "short" })).status, 200);
  assert.equal((await save(request, { e: chunk })).status, 200);
});

test("key names, escaping and wide characters all count, and an app at the limit still opens", async () => {
  const fills: Array<[string, (i: number) => [string, string]]> = [
    ["key names", (i) => [`${String(i).padStart(3, "0")}${"\"".repeat(190)}`, "v".repeat(9_000)]],
    ["escaping", (i) => [`k${i}`, "\u0001\n\"".repeat(4_000)]],
    ["emoji", (i) => [`k${i}`, `${"a".repeat(30_000)}\u{1F600}`]],
    ["wide text", (i) => [`k${i}`, "\u6f22".repeat(10_000)]],
  ];
  for (const [name, entry] of fills) {
    const { db, request } = await storeApp();
    let refused = false;
    for (let i = 0; i < 400 && !refused; i++) {
      const [key, value] = entry(i);
      await applyPersonalAppStateOps(db, OWNER_A.email, "store", [{ op: "put", key, value }]).catch((error: Error) => { refused = true; assert.match(error.message, /saved data is full/); });
    }
    assert.ok(refused, `${name} never hit the limit`);
    const page = await request("/p/store/live/");
    assert.equal(page.status, 200, `${name}: ${await page.text()}`);
  }
});

test("one emoji does not halve the room an app has, and the app reads it back unchanged", async () => {
  const { db, save, request } = await storeApp();
  const big = "x".repeat(200_000);
  assert.equal((await save(request, { a: big, b: big, c: big, note: "hi \u{1F600} \u6f22" })).status, 200);
  assert.equal((await request("/p/store/live/")).status, 200);
  assert.equal((await readPersonalAppKv(db, OWNER_A.email, "store")).note, "hi \u{1F600} \u6f22");
});

test("an app that is already too big says why and can be shrunk", async () => {
  const { db, sqlite, request } = await storeApp();
  for (let i = 0; i < 6; i++) sqlite.prepare("INSERT INTO personal_app_kv (owner_email, app_slug, key, value_json, updated_at) VALUES (?, 'store', ?, ?, '2026-01-01')").run(OWNER_A.email, `k${i}`, JSON.stringify("x".repeat(200_000)));
  const stuck = await request("/p/store/live/");
  assert.equal(stuck.status, 507);
  assert.match(await stuck.text(), /too much saved data to start/);
  const put = (body: unknown) => request("/api/personal-apps/store/kv", { method: "PUT", body: JSON.stringify(body) });
  assert.equal((await put({ entries: { extra: "x".repeat(1_000) } })).status, 413);
  assert.equal((await put({ entries: { k0: "x" } })).status, 200);
  assert.equal((await put({ deleteKeys: ["k1"] })).status, 200);
  assert.equal((await request("/p/store/live/")).status, 200);
  assert.equal(Object.keys(await readPersonalAppKv(db, OWNER_A.email, "store")).length, 5);
});

test("two writes at once cannot overfill an app together", async () => {
  const { db, request } = await storeApp();
  const chunk = "x".repeat(200_000);
  await applyPersonalAppStateOps(db, OWNER_A.email, "store", ["a", "b", "c", "d"].map((key) => ({ op: "put", key, value: chunk })));
  const results = await Promise.allSettled(["e", "f", "g"].map((key) => applyPersonalAppStateOps(db, OWNER_A.email, "store", [{ op: "put", key, value: "y".repeat(150_000) }])));
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal((await request("/p/store/live/")).status, 200);
});

test("a refused starter-data write leaves the existing app untouched", async () => {
  const { db } = await storeApp();
  const seedData = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`k${i}`, "x".repeat(200_000)]));
  await assert.rejects(() => upsertPersonalApp(db, OWNER_A.email, { slug: "store", title: "New title", files: { "worker.js": "broken" }, seedData }), /saved data is full/);
  assert.equal((await getPersonalApp(db, OWNER_A.email, "store"))?.title, "Store");
});
