import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "./app-env";
import type { Env } from "./types";
import { renderMonogramIconPng } from "./pwa-icon-png";
import { buildOwnerPushPayload, DECLARATIVE_WEB_PUSH_MAGIC, MAX_PUSH_PAYLOAD_BYTES } from "./notify";
import {
  buildIosShortcutTemplates,
  buildScriptableWidgetSource,
  sanitizeCustomIosWidget,
  sessionPwaLauncherHtml,
  sessionPwaManifest,
  signIosWidgetToken,
  verifyIosWidgetToken,
} from "./ios-widgets";
import { registerIosWidgetRoutes, registerPublicIosWidgetRoutes } from "./routes/ios-widgets";
import { installIosEdgeSwipeBack, runViewTransition, shareNativeArtifact } from "./ui/ios-pwa";

function fakeDb() {
  const prefs = new Map<string, string>();
  const sessions = new Map<string, { id: string; owner_email: string; name: string; pinned: number; status: string; updated_at: string }>([
    ["sess-1", { id: "sess-1", owner_email: "owner@example.com", name: "Morning Pick", pinned: 1, status: "active", updated_at: "2026-11-10T12:00:00.000Z" }],
  ]);
  const missions = [
    { id: "mis-1", owner_email: "owner@example.com", title: "Ship Stage 1", status: "active", ticks_run: 3, session_id: "sess-1", updated_at: "2026-11-10T12:00:00.000Z" },
  ];
  const decisions = [
    { id: "dec-1", owner_email: "owner@example.com", question: "Approve deploy?", status: "pending", session_id: "sess-1", created_at: "2026-11-10T12:00:00.000Z" },
  ];

  const prepare = (sql: string) => ({
    bind: (...args: unknown[]) => ({
      first: async <T,>() => {
        if (sql.includes("FROM owner_preferences") && sql.includes("SELECT 1 AS present")) {
          const key = `${args[0]}::${args[1]}`;
          return (prefs.has(key) ? { present: 1 } : null) as T | null;
        }
        if (sql.includes("SELECT value_json FROM owner_preferences")) {
          const val = prefs.get(`${args[0]}::${args[1]}`);
          return (val !== undefined ? { value_json: val } : null) as T | null;
        }
        if (sql.includes("FROM pi_spans")) {
          return { total: 425000 } as T;
        }
        if (sql.includes("SELECT id, name FROM sessions")) {
          const row = sessions.get(String(args[0]));
          if (!row || row.owner_email !== String(args[1])) return null;
          return { id: row.id, name: row.name } as T;
        }
        return null;
      },
      all: async <T,>() => {
        if (sql.includes("FROM missions")) return { results: missions as unknown as T[] };
        if (sql.includes("FROM decisions")) return { results: decisions as unknown as T[] };
        if (sql.includes("FROM sessions")) return { results: [...sessions.values()] as unknown as T[] };
        return { results: [] as T[] };
      },
      run: async () => {
        if (sql.includes("INSERT INTO owner_preferences")) {
          prefs.set(`${args[0]}::${args[1]}`, String(args[2]));
          return { meta: { changes: 1 } };
        }
        if (sql.includes("DELETE FROM owner_preferences")) {
          const existed = prefs.delete(`${args[0]}::${args[1]}`);
          return { meta: { changes: existed ? 1 : 0 } };
        }
        return { meta: { changes: 0 } };
      },
    }),
  });

  return { DB: { prepare }, BRIDGE_JWT_SECRET: "test-widget-secret-123" } as unknown as Env;
}

test("renderMonogramIconPng produces a valid 180x180 RGBA PNG deterministically", () => {
  const pngA = renderMonogramIconPng("widget-1", "Morning Pick", 180);
  const pngB = renderMonogramIconPng("widget-1", "Morning Pick", 180);
  assert.deepEqual(pngA, pngB);
  assert.deepEqual([...pngA.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(pngA.buffer, pngA.byteOffset, pngA.byteLength);
  assert.equal(new TextDecoder().decode(pngA.subarray(12, 16)), "IHDR");
  assert.equal(view.getUint32(16, false), 180);
  assert.equal(view.getUint32(20, false), 180);
  assert.equal(pngA[24], 8);
  assert.equal(pngA[25], 6);
  assert.equal(new TextDecoder().decode(pngA.subarray(pngA.length - 8, pngA.length - 4)), "IEND");
});

test("buildOwnerPushPayload includes iOS 18.4+ Declarative Web Push fields within byte budget", () => {
  const { payload } = buildOwnerPushPayload(
    {
      kind: "job.complete",
      title: "Build finished",
      body: "All checks passed.",
      sessionId: "sess-123",
    },
    { destinationHref: "/?session=sess-123", attentionId: "att-1", unread: 3, progressTerminal: false },
  );
  assert.equal(payload.web_push, DECLARATIVE_WEB_PUSH_MAGIC);
  assert.ok(payload.notification);
  assert.equal(payload.notification.title, "Build finished");
  assert.equal(payload.notification.navigate, "/?action=attention&attentionId=att-1");
  assert.equal(payload.notification.app_badge, "3");
  assert.equal(payload.notification.mutable, true);
  assert.ok(new TextEncoder().encode(JSON.stringify(payload)).length <= MAX_PUSH_PAYLOAD_BYTES);
});

test("iOS widget HMAC tokens sign, verify, reject tampering, and revoke on version rotation", async () => {
  const env = fakeDb();
  const app = new Hono<AppEnv>();
  registerPublicIosWidgetRoutes(app);
  app.use("/api/*", async (c, next) => {
    c.set("identity", { email: "owner@example.com", sub: "owner" });
    await next();
  });
  app.use("/s/*", async (c, next) => {
    c.set("identity", { email: "owner@example.com", sub: "owner" });
    await next();
  });
  registerIosWidgetRoutes(app);

  const token = await signIosWidgetToken("test-widget-secret-123", "owner@example.com", 1);
  const verified = await verifyIosWidgetToken("test-widget-secret-123", token);
  assert.deepEqual(verified, { email: "owner@example.com", version: 1 });
  assert.equal(await verifyIosWidgetToken("test-widget-secret-123", `${token}x`), null);
  assert.equal(await verifyIosWidgetToken("wrong-secret", token), null);

  const unauth = await app.request("https://my.example.test/ios/widget-spec", undefined, env);
  assert.equal(unauth.status, 401);

  const okRes = await app.request(`https://my.example.test/ios/widget-spec?token=${encodeURIComponent(token)}`, undefined, env);
  assert.equal(okRes.status, 200);
  const specBody = (await okRes.json()) as { ok: boolean; result: { summary: { activeMissions: number; pendingDecisions: number; weekTokens: number } } };
  assert.equal(specBody.ok, true);
  assert.equal(specBody.result.summary.activeMissions, 1);
  assert.equal(specBody.result.summary.pendingDecisions, 1);
  assert.equal(specBody.result.summary.weekTokens, 425000);

  const customRes = await app.request(
    "https://my.example.test/api/ios/custom-widget",
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Deploy Radar",
        accent: "#f6821f",
        metrics: [{ label: "Latency", value: "12ms" }],
        rows: [{ title: "Prod healthy", detail: "10/10", href: "/?session=sess-1" }],
      }),
    },
    env,
  );
  assert.equal(customRes.status, 200);

  const afterCustom = await app.request(`https://my.example.test/ios/widget-spec?token=${encodeURIComponent(token)}`, undefined, env);
  const customBody = (await afterCustom.json()) as { result: { custom: { title: string; metrics: Array<{ label: string }> } | null } };
  assert.equal(customBody.result.custom?.title, "Deploy Radar");
  assert.equal(customBody.result.custom?.metrics[0]?.label, "Latency");

  const rotateRes = await app.request("https://my.example.test/api/ios/widget-token/rotate", { method: "POST" }, env);
  assert.equal(rotateRes.status, 200);
  const revokedRes = await app.request(`https://my.example.test/ios/widget-spec?token=${encodeURIComponent(token)}`, undefined, env);
  assert.equal(revokedRes.status, 401);

  const scriptRes = await app.request("https://my.example.test/api/ios/scriptable.js", undefined, env);
  assert.equal(scriptRes.status, 200);
  const script = await scriptRes.text();
  assert.match(script, /ListWidget/);
  assert.match(script, /\/ios\/widget-spec\?token=/);

  const shortcutsRes = await app.request("https://my.example.test/api/ios/shortcuts", undefined, env);
  assert.equal(shortcutsRes.status, 200);
  const shortcutsBody = (await shortcutsRes.json()) as { result: { shortcuts: unknown[]; tokenVersion: number } };
  assert.equal(shortcutsBody.result.tokenVersion, 2);
  assert.ok(shortcutsBody.result.shortcuts.length >= 4);

  const appHtmlRes = await app.request("https://my.example.test/s/sess-1/app", undefined, env);
  assert.equal(appHtmlRes.status, 200);
  const appHtml = await appHtmlRes.text();
  assert.match(appHtml, /apple-touch-icon" sizes="180x180" href="\/s\/sess-1\/icon\.png"/);
  assert.match(appHtml, /Morning Pick/);

  const iconRes = await app.request("https://my.example.test/s/sess-1/icon.png", undefined, env);
  assert.equal(iconRes.status, 200);
  assert.equal(iconRes.headers.get("Content-Type"), "image/png");
  const iconBytes = new Uint8Array(await iconRes.arrayBuffer());
  assert.deepEqual([...iconBytes.subarray(0, 4)], [137, 80, 78, 71]);

  const manifestRes = await app.request("https://my.example.test/s/sess-1/manifest.webmanifest", undefined, env);
  assert.equal(manifestRes.status, 200);
  const manifestJson = (await manifestRes.json()) as { start_url: string; icons: Array<{ src: string }> };
  assert.equal(manifestJson.start_url, "https://my.example.test/?session=sess-1");
  assert.ok(manifestJson.icons.some((i) => i.src.endsWith("/s/sess-1/icon.png")));
});

test("sanitizeCustomIosWidget rejects javascript: deep links and invalid accents", () => {
  const clean = sanitizeCustomIosWidget({
    title: "Status",
    accent: "red",
    deepLink: "javascript:alert(1)",
    rows: [{ title: "Safe", href: "/?session=1" }, { title: "Bad", href: "javascript:void(0)" }],
  });
  assert.ok(clean);
  assert.equal(clean.accent, undefined);
  assert.equal(clean.deepLink, undefined);
  assert.equal(clean.rows?.[0]?.href, "/?session=1");
  assert.equal(clean.rows?.[1]?.href, undefined);
});

test("scriptable and shortcuts builders produce non-empty valid templates", () => {
  const script = buildScriptableWidgetSource("https://my.example.test/", "tok-123");
  assert.match(script, /https:\/\/my\.example\.test\/ios\/widget-spec\?token=tok-123/);
  const shortcuts = buildIosShortcutTemplates("https://my.example.test/");
  assert.ok(shortcuts.some((s) => s.id === "share-sheet"));
  assert.ok(shortcuts.some((s) => s.id === "action-button-voice"));
  assert.match(sessionPwaLauncherHtml({ id: "s1", name: "Test <script>", origin: "https://my.example.test" }), /&lt;script&gt;/);
  assert.equal(sessionPwaManifest({ id: "s1", name: "Test", origin: "https://my.example.test" }).display, "standalone");
});

test("ios-pwa edge swipe back and view transition helpers work safely", async () => {
  const listeners = new Map<string, (e: unknown) => void>();
  const fakeWin = {
    addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type),
  } as unknown as Window;

  let swipes = 0;
  const stop = installIosEdgeSwipeBack(fakeWin, () => { swipes++; });
  listeners.get("touchstart")?.({ touches: [{ clientX: 12, clientY: 200 }] });
  listeners.get("touchend")?.({ changedTouches: [{ clientX: 110, clientY: 208 }] });
  assert.equal(swipes, 1);

  listeners.get("touchstart")?.({ touches: [{ clientX: 120, clientY: 200 }] });
  listeners.get("touchend")?.({ changedTouches: [{ clientX: 250, clientY: 205 }] });
  assert.equal(swipes, 1);

  stop();
  assert.equal(listeners.size, 0);

  let ran = 0;
  runViewTransition(() => { ran++; }, true);
  assert.equal(ran, 1);

  const outcome = await shareNativeArtifact({ title: "my · ax", url: "https://my.example.test" });
  assert.ok(["shared", "copied", "unsupported"].includes(outcome));
});
