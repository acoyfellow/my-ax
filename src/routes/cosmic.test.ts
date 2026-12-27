import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { Hono } from "hono";
import type { AppEnv } from "../app-env";
import { COSMIC_LIB_SOURCE } from "../cosmic/vendor";
import { COSMIC_APP_SOURCE } from "../cosmic/app";
import { COSMIC_PATH, COSMIC_TITLE, COSMIC_WIRED_APIS, cosmicInlineScript, jsonForScript, registerCosmicRoutes, renderCosmicShell } from "./cosmic";

function cosmicApp() {
  const app = new Hono<AppEnv>();
  registerCosmicRoutes(app);
  return app;
}
// Minimal env shapes for accessMiddleware; the route reads nothing else from bindings.
const PROD_ENV = { CF_ACCESS_AUD: "aud-tag", CF_ACCESS_ISS: "https://team.cloudflareaccess.com" } as unknown as AppEnv["Bindings"];
const DEV_ENV = { ENVIRONMENT: "dev", CF_ACCESS_AUD: "", DEV_USER_EMAIL: "Owner@Example.com", MINIFLARE: "1" } as unknown as AppEnv["Bindings"];

function inlineScripts(html: string): Array<{ attrs: string; body: string }> {
  return [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)].map((m) => ({ attrs: m[1] ?? "", body: m[2] ?? "" }));
}

test("GET /cosmic without a Cloudflare Access JWT is rejected with 401 and never renders the shell", async () => {
  const res = await cosmicApp().request("https://ax.example.com/cosmic", {}, PROD_ENV);
  assert.equal(res.status, 401);
  const body = await res.text();
  assert.doesNotMatch(body, /cosmic OS/);
  assert.match(body, /NoAccessJwt/);
});

test("GET /cosmic with a forged/invalid Access JWT is rejected", async () => {
  const res = await cosmicApp().request("https://ax.example.com/cosmic", { headers: { "Cf-Access-Jwt-Assertion": "not.a.jwt" } }, PROD_ENV);
  assert.equal(res.status, 401);
  assert.doesNotMatch(await res.text(), /cosmic OS/);
});

test("dev email bypass does not open /cosmic on a non-loopback host", async () => {
  const res = await cosmicApp().request("https://ax.example.com/cosmic", {}, { DEV_USER_EMAIL: "owner@example.com" } as unknown as AppEnv["Bindings"]);
  assert.equal(res.status, 401);
});

test("authenticated GET /cosmic returns the cosmic shell with strict headers", async () => {
  const res = await cosmicApp().request("http://localhost/cosmic", {}, DEV_ENV);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /text\/html/);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const csp = res.headers.get("content-security-policy") ?? "";
  const html = await res.text();
  assert.ok(html.includes(COSMIC_TITLE), "title");
  assert.equal(COSMIC_TITLE, "my-ax · cosmic OS 0.1");
  assert.ok(html.includes("[hidden]{display:none!important}"));
  assert.ok(html.includes("overflow-x:clip"));
  assert.ok(html.includes("#141312") && html.includes("#faf9f7") && html.includes("#f38020"), "Customer0 palette");
  assert.match(html, /<canvas id="stage"/);
  assert.match(html, /<textarea id="composer"/);
  assert.ok(html.includes("owner@example.com"), "identity email (lowercased by Access middleware) is in the boot payload");
  // CSP nonce must match the executable inline script, and nothing else may execute.
  const nonce = /script-src 'nonce-([A-Za-z0-9]+)'/.exec(csp)?.[1];
  assert.ok(nonce, "csp nonce");
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /connect-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  const scripts = inlineScripts(html);
  const exec = scripts.filter((s) => !/type="application\/json"/.test(s.attrs));
  assert.equal(exec.length, 1);
  assert.ok(exec[0]!.attrs.includes(`nonce="${nonce}"`));
  assert.equal(exec[0]!.body, cosmicInlineScript());
});

test("non-GET methods on /cosmic are still behind Access", async () => {
  const res = await cosmicApp().request("https://ax.example.com/cosmic", { method: "POST" }, PROD_ENV);
  assert.equal(res.status, 401);
});

test("inline cosmic script parses with zero syntax errors", () => {
  const html = renderCosmicShell({ email: "owner@example.com", nonce: "abc123" });
  const [exec] = inlineScripts(html).filter((s) => !/application\/json/.test(s.attrs));
  assert.ok(exec);
  assert.doesNotThrow(() => new vm.Script(exec.body, { filename: "cosmic-inline.js" }));
  assert.doesNotThrow(() => new vm.Script(COSMIC_LIB_SOURCE, { filename: "cosmic-vendor.js" }));
  assert.doesNotThrow(() => new vm.Script(`(function(){${COSMIC_APP_SOURCE}\n})`, { filename: "cosmic-app.js" }));
  assert.ok(!cosmicInlineScript().includes("</script"), "no premature script close");
  for (const marker of ["window.__cosmicDiag", "solveLayout(", "row(", "col(", "createPromoter(", "createCosmic(", "Float32Array"]) {
    assert.ok(cosmicInlineScript().includes(marker), marker);
  }
  for (const view of ["CHAT", "FLEET", "DESK", "BOARD"]) assert.ok(COSMIC_APP_SOURCE.includes(`'${view}'`), view);
});

test("boot JSON payload is valid and cannot break out of its script element", () => {
  const evil = "x</script><script>alert(1)</script>@example.com";
  const html = renderCosmicShell({ email: evil, nonce: "n0nce", theme: "light" });
  assert.equal((html.match(/<\/script>/g) ?? []).length, 2, "only the two real closers");
  const boot = /<script type="application\/json" id="cosmic-boot">([\s\S]*?)<\/script>/.exec(html)?.[1];
  assert.ok(boot);
  const parsed = JSON.parse(boot) as { email: string; theme: string; apis: string[] };
  assert.equal(parsed.email, evil);
  assert.equal(parsed.theme, "light");
  assert.deepEqual(parsed.apis, [...COSMIC_WIRED_APIS]);
  assert.equal(jsonForScript("a\u2028b"), '"a\\u2028b"');
});

test("vendored cosmic solveLayout solves row/col trees into pixel rects", () => {
  const ctx: Record<string, unknown> = {};
  vm.runInNewContext(`${COSMIC_LIB_SOURCE}
    this.out = solveLayout(col({ pad: 10, gap: 10, h: 300 }, row({ h: 40, gap: 8 }, { id: 'a', w: 100 }, { id: 'b', grow: 1 }), { id: 'c', grow: 1 }), { x: 0, y: 0, w: 400, h: 300 });
    this.stacked = solveLayout(row({ gap: 10, stackBelow: 500 }, { id: 'l', h: 20 }, { id: 'r', h: 30 }), { x: 0, y: 0, w: 400 });`, ctx);
  const out = ctx.out as { byId: Record<string, { x: number; y: number; w: number; h: number }> };
  const box = (r: { x: number; y: number; w: number; h: number }) => ({ x: r.x, y: r.y, w: r.w, h: r.h });
  assert.deepEqual(box(out.byId.a!), { x: 10, y: 10, w: 100, h: 40 });
  assert.deepEqual(box(out.byId.b!), { x: 118, y: 10, w: 272, h: 40 });
  assert.deepEqual(box(out.byId.c!), { x: 10, y: 60, w: 380, h: 230 });
  const stacked = ctx.stacked as { byId: Record<string, { x: number; y: number }> };
  assert.equal(stacked.byId.r!.x, 0);
  assert.equal(stacked.byId.r!.y, 30);
});

test("client only calls existing owner-scoped my-ax APIs", () => {
  for (const path of ["/api/sessions?limit=60", "/entries?order=desc&limit=80", "/inject", "'/api/desk'", "'/api/jobs'", "/engine", "'/api/pi/chats/'"]) {
    assert.ok(COSMIC_APP_SOURCE.includes(path), path);
  }
  assert.ok(!/innerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/.test(COSMIC_APP_SOURCE), "no HTML/code injection sinks");
});

test("index.tsx mounts registerCosmicRoutes on the main app", () => {
  const index = readFileSync(new URL("../index.tsx", import.meta.url), "utf8");
  assert.match(index, /import \{ registerCosmicRoutes \} from "\.\/routes\/cosmic";/);
  assert.match(index, /registerCosmicRoutes\(app\);/);
  assert.equal(COSMIC_PATH, "/cosmic");
});
