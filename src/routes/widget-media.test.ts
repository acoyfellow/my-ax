import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { VERSION } from "svelte/compiler";
import type { AppEnv } from "../app-env";
import type { Env } from "../types";
import { registerArtifactRoutes } from "./artifacts";
import { registerUploadRoutes } from "./uploads";

const WIDGET = "a1619d50-efd4-48ef-b35c-1631e8a87f89";
const FILM = "4c510841-9338-4e64-a971-c65d6dce2fa1";
const OTHER = "4f25b0cb-e7fd-4c4e-be13-d450870e7b58";
const OWNER = "owner@example.com";

function app(email: string) {
  const manifest = {
    schema: "my-ax.svelte-artifact.v1", id: WIDGET, kind: "svelte-widget", title: "Gallery",
    source: `<script>const id = "${FILM}";</script><video src={"/api/artifacts/" + id}></video>`,
    sourceHash: "a", clientJs: "export default function W() {}", css: "", svelteVersion: VERSION, createdAt: "2026-01-01T00:00:00.000Z",
  };
  const stored = (key: string) => [FILM, OTHER].some((id) => key === `artifacts/${OWNER}/${id}.mp4`)
    ? { size: 4, body: "film", writeHttpMetadata: (headers: Headers) => headers.set("Content-Type", "video/mp4") } : null;
  const env = {
    USER_UPLOADS: { get: async (key: string) => (key === "k.json" ? { json: async () => manifest } : stored(key)), head: async (key: string) => stored(key) },
    DB: { prepare: () => ({ bind: (...args: unknown[]) => ({
      first: async () => (args.includes(OWNER) && args.includes(WIDGET)
        ? { id: WIDGET, owner_email: OWNER, session_id: "s", kind: "svelte-widget", title: "Gallery", storage_key: "k.json", source_hash: "a", created_at: "2026-01-01T00:00:00.000Z" }
        : null),
    }) }) },
  } as unknown as Env;
  const hono = new Hono<AppEnv>();
  hono.use("*", async (c, next) => { c.set("identity", { email, sub: "x" }); await next(); });
  registerArtifactRoutes(hono);
  registerUploadRoutes(hono);
  return (path: string) => hono.request(path, undefined, env);
}

test("a widget gets the film its own source names", async () => {
  const get = app(OWNER);
  const response = await get(`/api/artifacts/${WIDGET}/media/${FILM}`);
  assert.equal(response.status, 307);
  assert.equal(response.headers.get("Location"), `/api/artifacts/${FILM}`);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  const media = await get(response.headers.get("Location")!);
  assert.equal(media.status, 200);
  assert.equal(await media.text(), "film");
});

test("a film the widget does not name, another person's widget, and junk are refused", async () => {
  assert.equal((await app(OWNER)(`/api/artifacts/${WIDGET}/media/${OTHER}`)).status, 404);
  assert.equal((await app("other@example.com")(`/api/artifacts/${WIDGET}/media/${FILM}`)).status, 404);
  assert.equal((await app(OWNER)(`/api/artifacts/${WIDGET}/media/video`)).status, 404);
  assert.equal((await app(OWNER)(`/api/artifacts/${FILM}/media/${FILM}`)).status, 404);
});

test("widgets may show blob media and still have no network", async () => {
  const get = app(OWNER);
  for (const query of ["", "?inline=1&shared=1", "?tile=1&shared=1"]) {
    const csp = (await get(`/api/artifacts/${WIDGET}/preview${query}`)).headers.get("Content-Security-Policy") ?? "";
    assert.match(csp, /connect-src 'none'/);
    assert.match(csp, /media-src blob:;/);
    assert.match(csp, /img-src data: blob:;/);
    assert.match(csp, /default-src 'none'/);
  }
});
