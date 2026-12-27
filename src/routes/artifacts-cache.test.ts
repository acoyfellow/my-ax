import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Hono } from "hono";
import { VERSION } from "svelte/compiler";
import type { AppEnv } from "../app-env";
import type { Env } from "../types";
import { registerArtifactRoutes } from "./artifacts";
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
  assert.equal(matched.headers.get("ETag"), `"${HASH_A}-r3"`);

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
    headers: { "If-None-Match": `"${HASH_A}-r3"` },
  });
  assert.equal(hit.status, 304);
  assert.equal(harness.r2ReadCount(), 0, "matching ETag must short-circuit before touching R2");

  state.sourceHash = HASH_B;
  const miss = await harness.request(`/api/artifacts/${ID}/preview`, {
    headers: { "If-None-Match": `"${HASH_A}-r3"` },
  });
  assert.equal(miss.status, 200);
  assert.equal(harness.r2ReadCount(), 1, "changed hash must fetch updated bundle from R2");
});

test("shared inline and tile previews omit the 190KB Svelte runtime and keep strict Access-safe CSP", async () => {
  const harness = makeHarness({ sourceHash: HASH_A });

  const standalone = await harness.request(`/api/artifacts/${ID}/preview?v=${HASH_A}`);
  assert.equal(standalone.status, 200);
  const standaloneHtml = await standalone.text();
  assert.ok(standaloneHtml.length > 100_000, "standalone new-tab preview remains self-contained");

  const sharedInline = await harness.request(`/api/artifacts/${ID}/preview?inline=1&shared=1&v=${HASH_A}`);
  assert.equal(sharedInline.status, 200);
  assert.equal(sharedInline.headers.get("Cache-Control"), "private, max-age=31536000, immutable");
  const html = await sharedInline.text();
  const csp = sharedInline.headers.get("Content-Security-Policy") ?? "";

  assert.ok(html.length < 20_000, `shared inline preview should omit the Svelte runtime, got ${html.length} bytes`);
  assert.doesNotMatch(html, /data:application\/javascript;base64,/);
  assert.match(html, /my-ax:widget-need-runtime/);
  assert.match(html, /my-ax:widget-runtime/);
  assert.match(csp, /script-src 'unsafe-inline' data:;/);
  assert.match(csp, /connect-src 'none'/);
  assert.match(csp, /default-src 'none'/);

  const sharedTile = await harness.request(`/api/artifacts/${ID}/preview?tile=1&shared=1&v=${HASH_A}`);
  assert.equal(sharedTile.status, 200);
  assert.equal(sharedTile.headers.get("Cache-Control"), "private, max-age=31536000, immutable");
  const tileHtml = await sharedTile.text();
  assert.ok(tileHtml.length < 20_000);
  assert.match(tileHtml, /my-ax:tile-need-runtime/);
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

test("in-app widget surfaces wire shared=1 and the single host runtime responder", () => {
  const host = readFileSync(new URL("../ui/widget-runtime-host.ts", import.meta.url), "utf8");
  assert.match(host, /my-ax:widget-need-runtime/);
  assert.match(host, /my-ax:widget-runtime/);
  assert.match(host, /isLiveChildIframe/);

  const betaApp = readFileSync(new URL("../ui/BetaApp.svelte", import.meta.url), "utf8");
  assert.match(betaApp, /installWidgetRuntimeHost/);

  const toolWidget = readFileSync(new URL("../ui/ToolResultWidget.svelte", import.meta.url), "utf8");
  assert.match(toolWidget, /inline=1&shared=1/);

  const drawer = readFileSync(new URL("../ui/ArtifactDrawer.svelte", import.meta.url), "utf8");
  assert.match(drawer, /inline=1&shared=1/);

  const sw = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");
  assert.doesNotMatch(sw, /addEventListener\("fetch"/);
});
