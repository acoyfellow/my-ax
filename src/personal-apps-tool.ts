import { addCanvasCard, defaultCanvasCardSize } from "./canvas-board";
import {
  applyPersonalAppStateOps,
  deletePersonalApp,
  getPersonalApp,
  listPersonalApps,
  readPersonalAppKv,
  upsertPersonalApp,
} from "./personal-apps";
import { preflightPersonalApp, preflightSummary } from "./tsrs-preflight";
import type { ToolContext, ToolDef } from "./types";

async function pinAppCardToCanvas(
  ctx: ToolContext,
  app: { slug: string; title: string; liveUrl: string },
): Promise<void> {
  const { readSessionCanvas, saveSessionCanvas } = await import("./canvas-tools");
  const current = await readSessionCanvas(ctx.env, ctx.identity, ctx.sessionId);
  const next = addCanvasCard(
    { cards: current?.cards ?? [] },
    {
      id: `papp:${app.slug}`,
      kind: "app",
      title: app.title,
      url: app.liveUrl,
      size: defaultCanvasCardSize("app"),
      updatedAt: new Date().toISOString(),
    },
  );
  await saveSessionCanvas(ctx.env, ctx.identity, ctx.sessionId, next.cards, { open: true });
}

export const PERSONAL_APP_TOOL: ToolDef = {
  name: "personal_app",
  description:
    "Create, update, inspect, steer, pin, or delete permanent full-stack Personal Apps hosted inside My AX via Cloudflare Worker Loader (zero containers, ~15ms execution, atomic D1 persistent storage, installable standalone PWA at /p/<slug>). Use this when the owner asks for a real persistent app, tracker, dashboard, triage board, or interactive tool that should save state across reloads and stay installable on their phone/desktop. Write `worker.js` importing `{ kv, db, html, json, meta } from \"myax:app\"` (`db.collection('items')` gives list/get/insert/update/remove; `kv` gives get/put/delete/list/all; `html(...)` injects `<base href>` so client `fetch('./api/...')` hits your app's Worker routes cleanly). The page runs sandboxed: call your routes with `fetch` (not XMLHttpRequest, EventSource or form posts), put scripts and styles inline, and keep state in `kv`/`db`, because localStorage and cookies are unavailable. Actions: create, update, list, get, delete, kv_get, kv_set, kv_list, pin.",
  parameters: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["create", "update", "list", "get", "delete", "kv_get", "kv_set", "kv_list", "pin"],
      },
      slug: {
        type: "string",
        description: "Permanent URL slug (lowercase letters, digits, hyphens), e.g. 'pr-radar' or 'workout-tracker'.",
      },
      title: {
        type: "string",
        description: "Human-readable app title.",
      },
      description: {
        type: "string",
        description: "Short description of what the app does.",
      },
      code: {
        type: "string",
        description: "Shorthand for single-file full-stack worker.js source (imports from 'myax:app').",
      },
      files: {
        type: "object",
        description: "Map of relative file paths to string contents (e.g. { 'worker.js': '...', 'styles.css': '...' }).",
      },
      seedData: {
        type: "object",
        description: "Optional initial KV entries to seed into persistent D1 storage on create/update.",
      },
      key: {
        type: "string",
        description: "KV key for kv_get or kv_set.",
      },
      value: {
        description: "JSON value for kv_set (pass null with deleteKey: true to remove).",
      },
      deleteKey: {
        type: "boolean",
        description: "When true with kv_set, deletes `key` from persistent storage.",
      },
      pinToCanvas: {
        type: "boolean",
        description: "Pin the live app to the current conversation's right-hand Canvas (defaults to true on create/update/pin).",
      },
    },
    required: ["action"],
  },
  async execute(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const action = String(args.action ?? "").trim();
    const email = ctx.identity.email;

    if (action === "list") {
      const apps = await listPersonalApps(ctx.env.DB, email);
      return JSON.stringify({ ok: true, count: apps.length, apps });
    }

    const slug = typeof args.slug === "string" ? args.slug.trim() : "";
    if (!slug) {
      return JSON.stringify({ ok: false, error: "slug is required" });
    }

    if (action === "get") {
      const app = await getPersonalApp(ctx.env.DB, email, slug);
      if (!app) return JSON.stringify({ ok: false, error: `Personal app not found: ${slug}` });
      const kv = await readPersonalAppKv(ctx.env.DB, email, slug);
      return JSON.stringify({ ok: true, app, kvKeys: Object.keys(kv) });
    }

    if (action === "delete") {
      const deleted = await deletePersonalApp(ctx.env.DB, email, slug);
      return JSON.stringify({ ok: deleted, slug, deleted });
    }

    if (action === "kv_list") {
      const app = await getPersonalApp(ctx.env.DB, email, slug);
      if (!app) return JSON.stringify({ ok: false, error: `Personal app not found: ${slug}` });
      const kv = await readPersonalAppKv(ctx.env.DB, email, slug);
      return JSON.stringify({ ok: true, slug: app.slug, keys: Object.keys(kv), kv });
    }

    if (action === "kv_get") {
      const key = typeof args.key === "string" ? args.key.trim() : "";
      if (!key) return JSON.stringify({ ok: false, error: "key is required for kv_get" });
      const kv = await readPersonalAppKv(ctx.env.DB, email, slug);
      return JSON.stringify({ ok: true, slug, key, value: Object.prototype.hasOwnProperty.call(kv, key) ? kv[key] : null });
    }

    if (action === "kv_set") {
      const app = await getPersonalApp(ctx.env.DB, email, slug);
      if (!app) return JSON.stringify({ ok: false, error: `Personal app not found: ${slug}` });
      const key = typeof args.key === "string" ? args.key.trim() : "";
      if (!key) return JSON.stringify({ ok: false, error: "key is required for kv_set" });
      await applyPersonalAppStateOps(ctx.env.DB, email, slug, [
        args.deleteKey ? { op: "del", key } : { op: "put", key, value: args.value },
      ]);
      const { broadcastPersonalAppUpdated } = await import("./canvas-tools");
      await broadcastPersonalAppUpdated(ctx.env, email, app.slug);
      const kv = await readPersonalAppKv(ctx.env.DB, email, slug);
      return JSON.stringify({ ok: true, slug: app.slug, key, deleted: Boolean(args.deleteKey), kvCount: Object.keys(kv).length });
    }

    if (action === "pin") {
      const app = await getPersonalApp(ctx.env.DB, email, slug);
      if (!app) return JSON.stringify({ ok: false, error: `Personal app not found: ${slug}` });
      await pinAppCardToCanvas(ctx, app);
      return JSON.stringify({
        kind: "personal-app",
        ok: true,
        slug: app.slug,
        title: app.title,
        description: app.description,
        liveUrl: app.liveUrl,
        pwaUrl: app.pwaUrl,
        entryMode: app.entryMode,
        pinnedToCanvas: true,
      });
    }

    if (action === "create" || action === "update") {
      const existing = action === "update" ? await getPersonalApp(ctx.env.DB, email, slug) : null;
      const files: Record<string, string> = existing ? { ...existing.files } : {};
      if (args.files && typeof args.files === "object" && !Array.isArray(args.files)) {
        for (const [path, content] of Object.entries(args.files as Record<string, unknown>)) {
          if (typeof content === "string") files[path] = content;
        }
      }
      if (typeof args.code === "string" && args.code.trim()) {
        files["worker.js"] = args.code;
      }
      // Gated tsrs type-check before the worker module is saved/loaded
      // (TSRS_PREFLIGHT, default off, fail-open).
      const preflight = await preflightPersonalApp(files, ctx.env);
      const preflightReport = preflightSummary(preflight);
      if (preflight.blocked) {
        return JSON.stringify({
          ok: false,
          slug,
          error: `Personal app was not saved: tsrs preflight found ${preflight.errorCount} TypeScript error(s). Fix them and retry.`,
          preflight: preflightReport,
        });
      }
      const title =
        typeof args.title === "string" && args.title.trim()
          ? args.title.trim()
          : existing?.title || slug;
      const description =
        typeof args.description === "string"
          ? args.description
          : existing?.description || "";
      const saved = await upsertPersonalApp(ctx.env.DB, email, {
        slug,
        title,
        description,
        files,
        sourceSessionId: ctx.sessionId,
        seedData:
          args.seedData && typeof args.seedData === "object" && !Array.isArray(args.seedData)
            ? (args.seedData as Record<string, unknown>)
            : undefined,
      });

      const pin = args.pinToCanvas !== false;
      if (pin) {
        await pinAppCardToCanvas(ctx, saved);
      }
      const { broadcastPersonalAppUpdated } = await import("./canvas-tools");
      await broadcastPersonalAppUpdated(ctx.env, email, saved.slug);

      const kv = await readPersonalAppKv(ctx.env.DB, email, saved.slug);
      return JSON.stringify({
        kind: "personal-app",
        ok: true,
        slug: saved.slug,
        title: saved.title,
        description: saved.description,
        liveUrl: saved.liveUrl,
        pwaUrl: saved.pwaUrl,
        entryMode: saved.entryMode,
        fileCount: saved.fileCount,
        kvKeys: Object.keys(kv),
        pinnedToCanvas: pin,
        ...(preflightReport ? { preflight: preflightReport } : {}),
      });
    }

    return JSON.stringify({ ok: false, error: `Unknown personal_app action: ${action}` });
  },
};
