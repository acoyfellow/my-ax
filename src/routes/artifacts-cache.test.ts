import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { Hono } from "hono";
import { VERSION } from "svelte/compiler";
import type { AppEnv } from "../app-env";
import type { Env } from "../types";
import { registerArtifactRoutes } from "./artifacts";
import { ARTIFACT_SVELTE_STATIC_BASE, ARTIFACT_SVELTE_STATIC_IMPORT_MAP } from "../ui/artifact-svelte-runtime.generated";
import { resolveToolResultWidget } from "../ui/tool-result-widgets";

const ID = "123e4567-e89b-12d3-a456-426614174000";
const OWNER = "owner@example.com";
const HASH_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const HASH_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

function makeHarness(state: { sourceHash: string }) {
  let r2Reads = 0;
  const env = {
    USER_UPLOADS: {
      get: async () => {
        r2Reads += 1;
        return {
          json: async () => ({
            schema: "my-ax.svelte-artifact.v1",
            id: ID,
            kind: "svelte-widget",
            title: "Fast Widget",
            source: "<div>ok</div>",
            sourceHash: state.sourceHash,
            clientJs: `export default function W() { return "${state.sourceHash}"; }`,
            css: "",
            svelteVersion: VERSION,
            createdAt: "2026-01-01T00:00:00.000Z",
          }),
        };
      },
    },
    DB: {
      prepare: () => ({
        bind: () => ({
          first: async () => ({
            id: ID,
            owner_email: OWNER,
            session_id: "s",
            kind: "svelte-widget",
            title: "Fast Widget",
            storage_key: "artifacts/k.json",
            source_hash: state.sourceHash,
            created_at: "2026-01-01T00:00:00.000Z",
          }),
        }),
      }),
    },
  } as unknown as Env;

  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("identity", { email: OWNER, sub: "owner" });
    await next();
  });
  registerArtifactRoutes(app);

  return {
    request: (path: string, init?: RequestInit) => app.request(`https://my.ax.example.dev${path}`, init, env),
    r2ReadCount: () => r2Reads,
  };
}

test("versioned preview matching source_hash is immutable; stale or unversioned stays no-cache", async () => {
  const harness = makeHarness({ sourceHash: HASH_A });

  const matched = await harness.request(`/api/artifacts/${ID}/preview?v=${HASH_A}`);
  assert.equal(matched.status, 200);
  assert.equal(matched.headers.get("Cache-Control"), "private, max-age=31536000, immutable");
  assert.equal(matched.headers.get("ETag"), `"${HASH_A}"`);

  const stale = await harness.request(`/api/artifacts/${ID}/preview?v=${HASH_B}`);
  assert.equal(stale.status, 200);
  assert.equal(stale.headers.get("Cache-Control"), "private, no-cache");

  const unversioned = await harness.request(`/api/artifacts/${ID}/preview`);
  assert.equal(unversioned.status, 200);
  assert.equal(unversioned.headers.get("Cache-Control"), "private, no-cache");
});

test("304 Not Modified skips R2 object fetch completely", async () => {
  const state = { sourceHash: HASH_A };
  const harness = makeHarness(state);

  const hit = await harness.request(`/api/artifacts/${ID}/preview`, {
    headers: { "If-None-Match": `"${HASH_A}"` },
  });
  assert.equal(hit.status, 304);
  assert.equal(harness.r2ReadCount(), 0, "matching ETag must short-circuit before touching R2");

  state.sourceHash = HASH_B;
  const miss = await harness.request(`/api/artifacts/${ID}/preview`, {
    headers: { "If-None-Match": `"${HASH_A}"` },
  });
  assert.equal(miss.status, 200);
  assert.equal(harness.r2ReadCount(), 1, "changed hash must fetch updated bundle from R2");
});

test("standard and inline previews use compact static Svelte runtime URLs with strict CSP", async () => {
  const harness = makeHarness({ sourceHash: HASH_A });
  const res = await harness.request(`/api/artifacts/${ID}/preview?inline=1&v=${HASH_A}`);
  assert.equal(res.status, 200);
  const html = await res.text();
  const csp = res.headers.get("Content-Security-Policy") ?? "";

  assert.ok(html.length < 20_000, `preview HTML should be compact without inline base64 Svelte runtime, got ${html.length} bytes`);
  assert.doesNotMatch(html, /data:application\/javascript;base64,/);
  assert.ok(html.includes(`https://my.ax.example.dev${ARTIFACT_SVELTE_STATIC_BASE}/`), "import map must reference same-origin static Svelte runtime");
  assert.ok(csp.includes(`https://my.ax.example.dev${ARTIFACT_SVELTE_STATIC_BASE}/`), "CSP script-src must allow only the static Svelte runtime prefix");
  assert.match(csp, /connect-src 'none'/);
  assert.match(csp, /default-src 'none'/);

  const sharedTile = await harness.request(`/api/artifacts/${ID}/preview?tile=1&shared=1&v=${HASH_A}`);
  assert.equal(sharedTile.status, 200);
  assert.equal(sharedTile.headers.get("Cache-Control"), "private, max-age=31536000, immutable");
  const sharedCsp = sharedTile.headers.get("Content-Security-Policy") ?? "";
  assert.ok(sharedCsp.includes(`https://my.ax.example.dev${ARTIFACT_SVELTE_STATIC_BASE}/`));
});

test("every static Svelte runtime entry emitted by build exists under public/static/svelte-rt", () => {
  const entries = Object.entries(ARTIFACT_SVELTE_STATIC_IMPORT_MAP);
  assert.ok(entries.length >= 9, "all svelte runtime entrypoints must be mapped");
  const publicDir = resolve(new URL("../../public", import.meta.url).pathname);
  for (const [spec, urlPath] of entries) {
    assert.ok(urlPath.startsWith(`${ARTIFACT_SVELTE_STATIC_BASE}/`), `${spec} must stay under ${ARTIFACT_SVELTE_STATIC_BASE}`);
    const diskPath = resolve(publicDir, urlPath.slice(1));
    assert.ok(existsSync(diskPath), `missing built static runtime file for ${spec}: ${diskPath}`);
  }
});

test("tool-result-widgets appends validated ?v=sourceHash and rejects invalid query values", () => {
  const withHash = resolveToolResultWidget(
    { kind: "svelte-artifact", artifactId: ID, title: "Clock", src: `/api/artifacts/${ID}/preview`, sourceHash: HASH_A },
    "create_svelte_artifact",
  );
  assert.equal(withHash.kind, "svelte-artifact");
  if (withHash.kind === "svelte-artifact") {
    assert.equal(withHash.src, `/api/artifacts/${ID}/preview?v=${HASH_A}`);
  }

  const injected = resolveToolResultWidget(
    { kind: "svelte-artifact", artifactId: ID, title: "Bad", src: `/api/artifacts/${ID}/preview?v=not-hex&evil=1` },
    "create_svelte_artifact",
  );
  assert.notEqual(injected.kind, "svelte-artifact");
});

test("worker entrypoint serves immutable CORS static runtime while service worker stays fetch-free", () => {
  const sw = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");
  assert.doesNotMatch(sw, /addEventListener\("fetch"/);

  const entry = readFileSync(new URL("../index.tsx", import.meta.url), "utf8");
  assert.match(entry, /app\.get\("\/static\/svelte-rt\/\*"/);
  assert.match(entry, /Cache-Control", "public, max-age=31536000, immutable"/);
  assert.match(entry, /Access-Control-Allow-Origin", "\*"/);
});
