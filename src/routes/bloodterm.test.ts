import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../app-env";
import { BLOODTERM_PORT } from "../bloodterm";
import { BLOODTERM_RELEASE } from "../bloodterm-release.generated";
import { testDb } from "../domain/test-db";
import { requestOriginGuard } from "../request-origin-guard";
import { registerBloodtermRoutes, type BloodtermHost } from "./bloodterm";

const ROOT = "https://ax.test/api/workspace/bloodterm";
const LOGIN = { cookie: "CF_Authorization=fake", authorization: "Bearer fake", "cf-access-jwt-assertion": "fake", "cf-access-authenticated-user-email": "alice@example.com" };

function setup({ exits = [0], answer = () => Response.json({ ok: true }), env = {}, email = "alice@example.com" }: { exits?: number[]; answer?: (request: Request) => Response; env?: object; email?: string } = {}) {
  const log: string[] = [];
  const seen: Array<{ request: Request; port: number }> = [];
  const reply = (kind: string) => async (request: Request, port: number) => { log.push(kind); seen.push({ request, port }); return answer(request); };
  const host: BloodtermHost = {
    shell: async () => { log.push("shell"); const exitCode = exits.length > 1 ? exits.shift()! : exits[0]; return { stdout: "", stderr: exitCode ? "no <bun> here" : "", exitCode }; },
    write: async (path, content) => { log.push(`write ${Object.keys(JSON.parse(content)).length}`); assert.match(path, /^\/home\/user\/\.cache\/my-ax\/bloodterm\/bundle-[\w-]+\.json$/); },
    containerFetch: reply("http"),
    wsConnect: reply("ws"),
  };
  const app = new Hono<AppEnv>();
  app.use("*", requestOriginGuard(() => []));
  app.use("*", async (c, next) => { c.set("identity", { email, sub: "alice" }); await next(); });
  const owners: string[] = [];
  registerBloodtermRoutes(app, BLOODTERM_RELEASE, async (c) => { owners.push(c.get("identity").email); return host; });
  return { log, seen, owners, call: (path: string, init: RequestInit = {}) => app.request(`${ROOT}${path}`, init, env) };
}

test("the bare address gains its slash, which the page's relative links need", async () => {
  const answer = await setup().call("?a=1");
  assert.equal(answer.status, 302);
  assert.equal(answer.headers.get("location"), "/api/workspace/bloodterm/?a=1");
});

test("opening the page starts bloodterm in this owner's Sandbox, then serves the shipped page", async () => {
  const app = setup();
  const answer = await app.call("/");
  assert.equal(answer.status, 200);
  assert.equal(await answer.text(), BLOODTERM_RELEASE.files["public/index.html"]);
  assert.deepEqual([app.log, app.owners], [["shell"], ["alice@example.com"]]);
  const csp = answer.headers.get("content-security-policy") ?? "";
  assert.match(csp, /default-src 'none'; script-src 'self';/);
  assert.match(csp, /connect-src 'self' wss:\/\/ax\.test data:/);
  assert.match(csp, /frame-ancestors 'self'/);
  assert.equal(answer.headers.get("access-control-allow-origin"), null);
});

test("page files come from the Worker and never from the Sandbox", async () => {
  const app = setup();
  for (const [path, file, type] of [["/app.js", "public/app.js", "text/javascript"], ["/style.css", "public/style.css", "text/css"], ["/cosm2-parser.js", "public/cosm2-parser.js", "text/javascript"]]) {
    const answer = await app.call(path);
    assert.equal(await answer.text(), BLOODTERM_RELEASE.files[file]);
    assert.equal(answer.headers.get("content-type"), `${type}; charset=utf-8`);
  }
  assert.deepEqual(app.log, []);
});

test("the shipped page only uses relative addresses", () => {
  const { "public/index.html": html, "public/app.js": js, "public/style.css": css } = BLOODTERM_RELEASE.files;
  assert.doesNotMatch(html, /\b(?:src|href|action)=["']\//);
  assert.doesNotMatch(js, /(?:fetch|WebSocket|URL|import)\(\s*[`'"]\/|from\s+['"]\//);
  assert.doesNotMatch(css, /url\(\s*['"]?\/|@import/);
});

test("a Sandbox without this release gets it once, then starts it", async () => {
  const app = setup({ exits: [3, 0, 0] });
  assert.equal((await app.call("/")).status, 200);
  assert.deepEqual(app.log, ["shell", `write ${Object.keys(BLOODTERM_RELEASE.files).length}`, "shell", "shell"]);
});

test("a failed start says why, without letting the message run as markup", async () => {
  const page = await setup({ exits: [1] }).call("/");
  assert.equal(page.status, 502);
  assert.match(await page.text(), /no &lt;bun&gt; here/);
  assert.match(page.headers.get("content-security-policy") ?? "", /default-src 'none'/);
  const data = await setup({ exits: [1] }).call("/healthz");
  assert.equal(data.status, 502);
  assert.equal((await data.json() as { error: { code: string } }).error.code, "BLOODTERM_FAILED");
});

test("data calls reach bloodterm at its own root paths, without the owner's login", async () => {
  const app = setup();
  await app.call("/api/op?tab=abc", { method: "POST", body: '{"op":"view"}', headers: { ...LOGIN, origin: "https://ax.test" } });
  await app.call("/healthz", { headers: LOGIN });
  assert.deepEqual(app.log, ["shell", "http", "shell", "http"]);
  const [{ request, port }, health] = app.seen;
  assert.equal(port, BLOODTERM_PORT);
  assert.equal(request.url, `http://localhost:${BLOODTERM_PORT}/api/op?tab=abc`);
  assert.equal(await request.text(), '{"op":"view"}');
  assert.equal(health.request.url, `http://localhost:${BLOODTERM_PORT}/healthz`);
  for (const { request } of app.seen) for (const name of Object.keys(LOGIN)) assert.equal(request.headers.get(name), null, name);
});

const post = (body: unknown) => ({ method: "POST", body: JSON.stringify(body), headers: { origin: "https://ax.test" } });
const put = (body: unknown) => ({ ...post(body), method: "PUT" });

test("a blocked address gets a 403 before the Sandbox wakes; every other address goes through unchanged", async () => {
  const app = setup({ env: { BLOODTERM_BLOCKLIST: "evil.com,*.ads.example" } });
  for (const [url, host] of [["https://evil.com/x", "evil.com"], ["a.ads.example", "a.ads.example"], ["http://169.254.169.254/", "169.254.169.254"], ["localhost:8080", "localhost"]]) {
    for (const op of ["open", "go"]) {
      const answer = await app.call("/api/op?tab=abc", post({ op, id: 1, url }));
      assert.equal(answer.status, 403, url);
      assert.deepEqual(await answer.json(), { ok: false, error: `Blocked by Bloodterm blocklist: ${host}` });
    }
  }
  assert.deepEqual(app.log, []);
  const allowed = { op: "open", url: "https://my-ax.example.com/é" };
  assert.equal((await app.call("/api/op?tab=abc", post(allowed))).status, 200);
  assert.deepEqual(app.log, ["shell", "http"]);
  assert.equal(await app.seen[0].request.text(), JSON.stringify(allowed));
});

test("the owner changes the list at runtime, for themselves only, without waking the Sandbox", async () => {
  const env = { DB: testDb(), BLOODTERM_BLOCKLIST: "env.test,not a host" };
  const app = setup({ env });
  const list = async (answer: Response) => (await answer.json() as { hosts: string[] }).hosts;
  const visit = async (who: typeof app, url: string) => (await who.call("/api/op", post({ op: "open", url }))).status;
  assert.equal(await visit(app, "https://evil.com"), 200);
  const saved = await app.call("/blocklist", put({ hosts: ["Evil.com", "evil.com", "*.ads.example"] }));
  assert.equal(saved.status, 200);
  assert.deepEqual(await list(saved), ["evil.com", "*.ads.example"]);
  const shown = await (await app.call("/blocklist")).json() as Record<string, string[]>;
  assert.deepEqual([shown.hosts, shown.env, shown.envIgnored], [["evil.com", "*.ads.example"], ["env.test"], ["not a host"]]);
  assert.ok(shown.builtIn.includes("169.254.0.0/16"));
  assert.deepEqual([await visit(app, "https://evil.com"), await visit(app, "https://env.test")], [403, 403]);

  const bob = setup({ env, email: "bob@example.com" });
  assert.deepEqual(await list(await bob.call("/blocklist")), []);
  assert.deepEqual([await visit(bob, "https://evil.com"), await visit(bob, "https://env.test")], [200, 403]);

  assert.deepEqual(await list(await app.call("/blocklist", put({ hosts: [] }))), []);
  assert.deepEqual([await visit(app, "https://evil.com"), await visit(app, "http://10.0.0.1")], [200, 403]);
  assert.equal(app.log.filter((entry) => entry === "http").length, 2);
});

test("a bad list is refused whole, other sites cannot change it, and an unreadable one stops navigation", async () => {
  const env = { DB: testDb() };
  const app = setup({ env });
  await app.call("/blocklist", put({ hosts: ["evil.com"] }));
  for (const body of [null, {}, { hosts: "evil.com" }, { hosts: [1] }, { hosts: ["ok.test", "https://bad.test"] }, { hosts: Array.from({ length: 501 }, (_, i) => `h${i}.test`) }]) assert.equal((await app.call("/blocklist", put(body))).status, 400);
  assert.equal((await app.call("/blocklist", { ...put({ hosts: [] }), headers: { origin: "https://evil.test" } })).status, 403);
  assert.equal((await app.call("/blocklist", { method: "DELETE" })).status, 405);
  assert.deepEqual((await (await app.call("/blocklist")).json() as { hosts: string[] }).hosts, ["evil.com"]);
  assert.equal((await setup().call("/blocklist", put({ hosts: [] }))).status, 503);

  env.DB.exec("UPDATE owner_preferences SET value_json = 'broken'");
  assert.equal((await app.call("/api/op", post({ op: "open", url: "https://ok.test" }))).status, 502);
  assert.equal((await app.call("/blocklist")).status, 500);
  assert.deepEqual(app.log, []);
});

test("what the Sandbox answers cannot run here or act on this origin", async () => {
  const app = setup({ answer: () => new Response("<script>1</script>", { headers: { "content-type": "text/html", "set-cookie": "CF_Authorization=planted", "clear-site-data": '"*"', "access-control-allow-origin": "*" } }) });
  const answer = await app.call("/healthz");
  assert.equal(answer.headers.get("content-security-policy"), "sandbox");
  for (const name of ["set-cookie", "clear-site-data", "access-control-allow-origin"]) assert.equal(answer.headers.get(name), null, name);
});

test("the socket goes to bloodterm, stripped of the login; other sites and opaque pages are refused", async () => {
  const socket = { upgrade: "websocket", connection: "Upgrade", "sec-websocket-key": "k" };
  const app = setup();
  const refused = await app.call("/ws?tab=abc", { headers: { ...LOGIN, ...socket, origin: "https://ax.test" } });
  // Node has no WebSocket responses, so this answer counts as a refusal. The workerd run covers a real socket.
  assert.equal(refused.status, 502);
  assert.deepEqual(app.log, ["shell", "ws"]);
  const { request, port } = app.seen[0];
  assert.equal(port, BLOODTERM_PORT);
  assert.equal(request.url, `http://localhost:${BLOODTERM_PORT}/ws?tab=abc`);
  assert.equal(request.headers.get("upgrade"), "websocket");
  for (const name of Object.keys(LOGIN)) assert.equal(request.headers.get(name), null, name);

  for (const origin of ["https://evil.test", "null"]) {
    const other = setup();
    assert.equal((await other.call("/ws?tab=abc", { headers: { ...socket, origin } })).status, 403, origin);
    assert.deepEqual(other.log, []);
  }
  assert.equal((await setup().call("/ws")).status, 426);
});

test("every other address and method is refused before the Sandbox wakes", async () => {
  const app = setup();
  for (const [path, method, status] of [["/test-injection", "GET", 404], ["/server.mjs", "GET", 404], ["/__proto__", "GET", 404], ["/", "POST", 405], ["/app.js", "DELETE", 405], ["/api/op", "GET", 405], ["/healthz", "POST", 405]] as const) {
    assert.equal((await app.call(path, { method })).status, status, `${method} ${path}`);
  }
  assert.deepEqual(app.log, []);
});

test("index.tsx puts the route behind Access and on the owner's Sandbox", () => {
  const source = readFileSync(new URL("../index.tsx", import.meta.url), "utf8");
  const access = source.indexOf('app.use("/api/*", accessMiddleware())');
  const route = source.indexOf('registerBloodtermRoutes(app, BLOODTERM_RELEASE, (c) => workspaceFor(c.env, c.get("identity")))');
  assert.ok(access > 0 && route > access);
});
