import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { readFileSync } from "node:fs";
import type { AppEnv } from "../app-env";
import { VOXL_COMMAND } from "../computer-browser";
import { computerPreviewSrc, screenContainerPath } from "../computer-id";
import { containScreen, SCREEN_RELEASE } from "../computer-screen-page";
import { registerComputerRoutes } from "./computers";

test("create_computer iframe URL loads the voxl screen page through the Worker", () => {
  assert.equal(computerPreviewSrc("desk"), "/api/computers/desk/screen/");
});

test("Hono routes the screen page, its assets and its socket to one handler", async () => {
  const app = new Hono();
  app.all("/api/computers/:id/screen", (c) => c.redirect(`${c.req.path}/`, 301));
  app.all("/api/computers/:id/screen/*", (c) => c.text("screen"));
  app.notFound((c) => c.json({ ok: false, error: { message: "Not found", code: "NOT_FOUND" } }, 404));

  for (const path of ["/", "/client.js", "/worker.js", "/ws"]) {
    const res = await app.request(`https://example.com/api/computers/desk/screen${path}`);
    assert.equal(res.status, 200, path);
  }
  const bare = await app.request("https://example.com/api/computers/desk/screen");
  assert.equal(bare.status, 301);
  assert.equal(bare.headers.get("location"), "/api/computers/desk/screen/");
  assert.equal((await app.request("https://example.com/api/computers/desk/missing")).status, 404);
});

test("computer routes register the screen proxy and no noVNC routes", () => {
  const source = readFileSync(new URL("./computers.ts", import.meta.url), "utf8");
  assert.match(source, /\/api\/computers\/:id\/screen\/\*/);
  assert.equal(source.includes("novnc"), false);
});

test("the screen socket and assets reach voxl at its own root paths", () => {
  const source = readFileSync(new URL("./computers.ts", import.meta.url), "utf8");
  assert.match(source, /sandbox\.wsConnect\(upstream, COMPUTER_SCREEN_PORT\)/);
  assert.match(source, /sandbox\.containerFetch\(upstream, COMPUTER_SCREEN_PORT\)/);
  const wsPath = screenContainerPath("/api/computers/desk/screen/ws", "desk");
  assert.equal(`http://localhost:6080${wsPath}?token=1`, "http://localhost:6080/ws?token=1");
});

const SCREEN = "https://example.com/api/computers/desk/screen";

function screenApp(answer: (request: Request) => Response) {
  const seen: Request[] = [];
  const reply = async (request: Request) => { seen.push(request); return answer(request); };
  const computer = { containerFetch: reply, fetch: reply };
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => { c.set("identity", { email: "alice@example.com", sub: "alice" }); await next(); });
  registerComputerRoutes(app);
  const env = { NAMED_COMPUTER: { idFromName: (name: string) => name, get: () => computer, getByName: () => computer } } as unknown as AppEnv["Bindings"];
  return { seen, get: (path: string, headers: Record<string, string> = {}) => app.request(`${SCREEN}${path}`, { headers }, env) };
}

test("a computer never receives the owner's login, over HTTP or the socket", async () => {
  const login = {
    cookie: "CF_Authorization=fake",
    authorization: "Bearer fake",
    "cf-access-jwt-assertion": "fake",
    "cf-access-client-secret": "fake",
    "cf-access-authenticated-user-email": "alice@example.com",
  };
  const screen = screenApp(() => Response.json({ entries: [] }));
  await screen.get("/files/list?path=", { ...login, range: "bytes=0-1" });
  await screen.get("/ws", { ...login, upgrade: "websocket", "sec-websocket-key": "k" });
  assert.equal(screen.seen.length, 2);
  for (const request of screen.seen) {
    for (const name of Object.keys(login)) assert.equal(request.headers.get(name), null, name);
  }
  assert.equal(screen.seen[0].headers.get("range"), "bytes=0-1");
  assert.equal(screen.seen[1].headers.get("upgrade"), "websocket");
  assert.equal(screen.seen[1].headers.get("sec-websocket-key"), "k");
});

test("what a computer serves cannot run as the owner or act on this origin", async () => {
  const screen = screenApp(() => new Response("<script>1</script>", { headers: { "content-type": "text/html", "set-cookie": "CF_Authorization=planted", "clear-site-data": '"*"' } }));
  const other = await screen.get("/other.html");
  assert.equal(other.status, 200);
  assert.equal(other.headers.get("content-security-policy"), "sandbox");
  assert.equal(other.headers.get("set-cookie"), null);
  assert.equal(other.headers.get("clear-site-data"), null);
  for (const path of ["/client.js", "/worker.js", "/audio.js", "/mic.js"]) {
    const swapped = await screen.get(path);
    assert.equal(swapped.status, 502, path);
    assert.match(swapped.headers.get("content-type") ?? "", /^text\/plain/);
    assert.doesNotMatch(await swapped.text(), /script>/);
  }
  assert.equal((await containScreen("/", new Response("<script>1</script>"))).status, 502);
});

test("the shipped screen files still run, and their pins match the image we build", async () => {
  const body = "shipped";
  const digest = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body))).toString("hex");
  SCREEN_RELEASE.files["/probe.js"] = { type: "text/javascript", sha256: digest };
  try {
    const response = await containScreen("/probe.js", new Response(body, { headers: { "set-cookie": "a=1" } }));
    assert.equal(response.status, 200);
    assert.equal(await response.text(), body);
    assert.equal(response.headers.get("content-type"), "text/javascript");
    assert.equal(response.headers.get("content-security-policy"), null);
    assert.equal(response.headers.get("set-cookie"), null);
  } finally {
    delete SCREEN_RELEASE.files["/probe.js"];
  }
  const image = readFileSync(new URL("../../Dockerfile.computer", import.meta.url), "utf8");
  assert.ok(image.includes(`ARG VOXL_VERSION=${SCREEN_RELEASE.voxl}\n`), "a new voxl needs new hashes in computer-screen-page.ts");
  assert.ok(image.includes(`esbuild@${SCREEN_RELEASE.esbuild}\n`), "a new esbuild needs new hashes in computer-screen-page.ts");
  assert.ok(VOXL_COMMAND.endsWith(`--title=${SCREEN_RELEASE.title}`));
});
