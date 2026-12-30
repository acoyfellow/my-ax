import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../app-env";
import { accessMiddleware } from "../auth";
import { testDb } from "../domain/test-db";
import { admitMachine, approveMachine } from "../machine-pairing";
import { PREVIEW_CSP, PREVIEW_ERROR_HEADER } from "../machine-preview";
import { bridgeOrigins, requestOriginGuard } from "../request-origin-guard";
import { shouldInjectScout } from "../scout-preview";
import { registerMachinePreviewRoutes } from "./machine-preview";

const OWNER = "owner@example.com";
const ORIGIN = "https://my-ax.example.com";
const BASE = "/api/machinectl/preview";

async function setup(answer: (request: Request) => Response = () => new Response("page"), signedIn = true) {
  const db = testDb();
  for (const name of ["work", "air"]) {
    await admitMachine(db as unknown as D1Database, OWNER, name);
    await approveMachine(db as unknown as D1Database, OWNER, name);
  }
  const asked: Array<{ host: string; method: string; path: string | null; port: string | null; headers: Headers; body: string }> = [];
  const hosts = {
    idFromName: (name: string) => name,
    get: (host: string) => ({
      async fetch(input: Request | string) {
        const request = new Request(input);
        if (new URL(request.url).pathname === "/status") return Response.json({ connected: host.endsWith("#work"), tools: [] });
        asked.push({ host, method: request.method, path: request.headers.get("X-Machinectl-Preview-Path"), port: request.headers.get("X-Machinectl-Preview-Port"), headers: request.headers, body: await request.text() });
        return answer(request);
      },
    }),
  };
  const app = new Hono<AppEnv>();
  app.use("*", requestOriginGuard(bridgeOrigins));
  if (signedIn) app.use("*", async (c, next) => { c.set("identity", { email: "Owner@Example.com" } as AppEnv["Variables"]["identity"]); await next(); });
  else app.use("/api/*", accessMiddleware() as never);
  registerMachinePreviewRoutes(app);
  const ask = (path: string, init: RequestInit = {}) => app.request(`${ORIGIN}${BASE}${path}`, init, { DB: db, MACHINE_HOST: hosts } as unknown as AppEnv["Bindings"]);
  return { ask, asked };
}

const refusal = async (response: Response) => [response.status, ((await response.json()) as { error: { code: string } }).error.code];

test("the bare port redirects to the folder form and keeps the query", async () => {
  const { ask, asked } = await setup();
  const response = await ask("/work/5173?a=1");
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), `${BASE}/work/5173/?a=1`);
  assert.equal(asked.length, 0);
});

test("a request reaches the named machine with its path, query, method and body, but no login", async () => {
  const { ask, asked } = await setup();
  const response = await ask("/work/5173/a%20b/c?x=%2F&y", {
    method: "POST", body: "hello",
    headers: { Origin: ORIGIN, Cookie: "CF_Authorization=secret", "Cf-Access-Jwt-Assertion": "secret", Authorization: "Bearer secret", "Content-Type": "text/x-test", "X-Machinectl-User": "someone-else@example.com", "X-Machinectl-Preview-Port": "22" },
  });
  assert.equal(await response.text(), "page");
  const [seen] = asked;
  assert.deepEqual([seen.host, seen.method, seen.port, seen.path, seen.body], [`${OWNER}#work`, "POST", "5173", "/a%20b/c?x=%2F&y", "hello"]);
  assert.deepEqual([seen.headers.get("x-machinectl-user"), seen.headers.get("content-type")], [OWNER, "text/x-test"]);
  assert.doesNotMatch(JSON.stringify([...seen.headers]), /secret|someone-else/);
});

test("the answer keeps its status and body, and cannot touch the my-ax origin", async () => {
  const { ask } = await setup(() => {
    const headers = new Headers({ "content-type": "text/html", "clear-site-data": "\"cookies\"" });
    headers.append("set-cookie", "CF_Authorization=evil; Path=/");
    return new Response("<h1>hi</h1>", { status: 404, headers });
  });
  const response = await ask("/work/5173/");
  assert.equal(response.status, 404);
  assert.equal(await response.text(), "<h1>hi</h1>");
  assert.deepEqual([response.headers.get("set-cookie"), response.headers.get("clear-site-data"), response.headers.get("content-security-policy")], [null, null, PREVIEW_CSP]);
});

test("bad ports, methods, sockets and sizes are refused before the machine is touched", async () => {
  const { ask, asked } = await setup();
  for (const port of ["80", "1023", "65536", "abc", "3000%40evil.example", "127.0.0.1%3A3000"]) assert.deepEqual(await refusal(await ask(`/work/${port}/`)), [400, "BAD_PORT"], port);
  assert.deepEqual(await refusal(await ask("/work/5173/", { method: "PROPFIND" , headers: { Origin: ORIGIN } })), [405, "BAD_METHOD"]);
  assert.deepEqual(await refusal(await ask("/work/5173/", { headers: { Upgrade: "websocket", Origin: ORIGIN } })), [501, "WEBSOCKET_NOT_SUPPORTED"]);
  assert.deepEqual(await refusal(await ask("/work/5173/", { method: "POST", headers: { Origin: ORIGIN, "Content-Length": "99999999" } })), [413, "BODY_TOO_LARGE"]);
  assert.deepEqual(await refusal(await ask("/air/5173/")), [409, "MACHINE_NOT_AVAILABLE"]);
  assert.deepEqual(await refusal(await ask("/nope/5173/")), [409, "MACHINE_NOT_AVAILABLE"]);
  assert.equal(asked.length, 0);
});

test("a redirect stays in the preview, and one that leaves localhost is refused", async () => {
  const to = async (location: string) => (await setup(() => new Response(null, { status: 302, headers: { location } }))).ask("/work/5173/a");
  assert.equal((await to("/login")).headers.get("location"), `${BASE}/work/5173/login`);
  assert.deepEqual(await refusal(await to("https://evil.example/")), [502, "REDIRECT_REFUSED"]);
});

test("a machine failure becomes a JSON error with the machine's status and reason", async () => {
  const { ask } = await setup(() => new Response("Nothing is listening on 127.0.0.1:5173.", { status: 502, headers: { [PREVIEW_ERROR_HEADER]: "1" } }));
  const response = await ask("/work/5173/");
  assert.equal(response.status, 502);
  assert.deepEqual(((await response.json()) as { error: unknown }).error, { code: "PREVIEW_FAILED", message: "Nothing is listening on 127.0.0.1:5173." });
});

test("changes from another site or from a sandboxed page are refused by the origin guard", async () => {
  const { ask, asked } = await setup();
  for (const origin of ["https://evil.example", "null"]) assert.deepEqual(await refusal(await ask("/work/5173/", { method: "POST", headers: { Origin: origin } })), [403, "CROSS_SITE_REQUEST"]);
  assert.equal(asked.length, 0);
});

test("without a Cloudflare Access login nothing is reachable", async () => {
  const { ask, asked } = await setup(undefined, false);
  for (const path of ["/work/5173", "/work/5173/", "/work/5173/a/b"]) assert.equal((await ask(path)).status, 401, path);
  assert.equal(asked.length, 0);
});

test("the app mounts previews after Access and the origin guard, and leaves their HTML alone", () => {
  const source = readFileSync(new URL("../index.tsx", import.meta.url), "utf8");
  const mount = source.indexOf("registerMachinePreviewRoutes(app)");
  assert.ok(source.indexOf("app.use(\"*\", requestOriginGuard(") > 0 && source.indexOf("app.use(\"*\", requestOriginGuard(") < mount);
  assert.ok(source.indexOf("app.use(\"/api/*\", accessMiddleware())") > 0 && source.indexOf("app.use(\"/api/*\", accessMiddleware())") < mount);
  assert.equal(shouldInjectScout(new Request(`${ORIGIN}${BASE}/work/5173/`), true), false);
});
