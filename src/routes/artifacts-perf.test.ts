import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Hono } from "hono";
import { VERSION } from "svelte/compiler";
import type { AppEnv } from "../app-env";
import type { Env } from "../types";
import { registerArtifactRoutes } from "./artifacts";

const ID = "123e4567-e89b-12d3-a456-426614174000";
const OWNER = "owner@example.com";

function appWithArtifact() {
  const manifest = {
    schema: "my-ax.svelte-artifact.v1",
    id: ID,
    kind: "svelte-widget",
    title: "Tile",
    source: "<div>hi</div>",
    sourceHash: "h1",
    clientJs: 'export default function Tile() { return "ok"; }',
    css: "",
    svelteVersion: VERSION,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const env = {
    USER_UPLOADS: { get: async () => ({ json: async () => manifest }) },
    DB: {
      prepare: () => ({
        bind: () => ({
          first: async () => ({
            id: ID,
            owner_email: OWNER,
            session_id: "s",
            kind: "svelte-widget",
            title: "Tile",
            storage_key: "artifacts/k.json",
            source_hash: "h1",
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
  return (path: string) => app.request(path, {}, env);
}

test("artifact preview CSP omits deprecated navigate-to while keeping strict directives", async () => {
  const res = await appWithArtifact()(`/api/artifacts/${ID}/preview`);
  assert.equal(res.status, 200);
  const csp = res.headers.get("Content-Security-Policy") ?? "";
  assert.doesNotMatch(csp, /navigate-to/i);
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /connect-src 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /base-uri 'none'/);
  assert.match(csp, /form-action 'none'/);
});

test("shared tile preview omits the inline Svelte runtime and requests it from the host", async () => {
  const request = appWithArtifact();
  const full = await (await request(`/api/artifacts/${ID}/preview?tile=1`)).text();
  const shared = await (await request(`/api/artifacts/${ID}/preview?tile=1&shared=1`)).text();
  assert.ok(full.length > 100_000, "standalone tile preview remains self-contained");
  assert.ok(shared.length < 20_000, `shared tile preview should be compact, got ${shared.length} bytes`);
  assert.match(shared, /my-ax:tile-need-runtime/);
  assert.match(shared, /my-ax:tile-runtime/);
});

test("browser replay embeds are click-to-load and BetaApp/Chat lazy-load heavy closed panels", () => {
  const widget = readFileSync(new URL("../ui/ToolResultWidget.svelte", import.meta.url), "utf8");
  assert.match(widget, /data-load-browser-replay/);
  assert.match(widget, /#if replayLoaded/);

  const tileFrame = readFileSync(new URL("../ui/TilePanelFrame.svelte", import.meta.url), "utf8");
  assert.match(tileFrame, /loading="lazy"/);
  assert.match(tileFrame, /preview\?tile=1&shared=1/);
  assert.match(tileFrame, /IntersectionObserver/);

  const betaApp = readFileSync(new URL("../ui/BetaApp.svelte", import.meta.url), "utf8");
  assert.doesNotMatch(betaApp, /^  import Settings from "\.\/Settings\.svelte"/m);
  assert.doesNotMatch(betaApp, /^  import Connectors from "\.\/Connectors\.svelte"/m);
  assert.doesNotMatch(betaApp, /^  import ArtifactDrawer from "\.\/ArtifactDrawer\.svelte"/m);

  const chat = readFileSync(new URL("../ui/Chat.svelte", import.meta.url), "utf8");
  assert.doesNotMatch(chat, /^  import Terminal from "\.\/Terminal\.svelte"/m);
  assert.doesNotMatch(chat, /^  import AgentSettingsModal from "\.\/AgentSettingsModal\.svelte"/m);
  assert.doesNotMatch(chat, /^  import CommandPalette from "\.\/CommandPalette\.svelte"/m);
  assert.doesNotMatch(chat, /^  import \{ VoiceClient \} from "@cloudflare\/voice\/client"/m);
});
