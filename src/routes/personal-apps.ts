import type { Context, Hono } from "hono";
import type { AppEnv } from "../app-env";
import type { ApiResponse } from "../types";
import {
  applyPersonalAppStateOps,
  deletePersonalApp,
  getPersonalApp,
  listPersonalApps,
  personalAppErrorStatus,
  personalAppIconSvg,
  personalAppPwaHtml,
  personalAppWebManifest,
  readPersonalAppKv,
  servePersonalAppLive,
  upsertPersonalApp,
  type PersonalAppStateOp,
} from "../personal-apps";
import { containLivePage, liveTabShell } from "../live-page";

function badRequest(c: Context<AppEnv>, code: string, message: string) {
  return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code, message }, next_actions: [] }, 400);
}

const FAILURE_CODES = { 413: "PERSONAL_APP_STORAGE_FULL", 500: "PERSONAL_APP_SERVER_ERROR", 503: "TEMPORARILY_UNAVAILABLE" } as const;

function failed(c: Context<AppEnv>, badRequestCode: string, error: unknown) {
  const status = personalAppErrorStatus(error);
  const message = error instanceof Error ? error.message : String(error);
  if (status === 400) return badRequest(c, badRequestCode, message);
  if (status !== 413) console.error("personal_app_failed", { path: c.req.path, status, err: message });
  if (status === 503) c.header("retry-after", "5");
  return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: FAILURE_CODES[status], message }, next_actions: [] }, status);
}

function notFound(c: Context<AppEnv>, slug: string) {
  return c.json<ApiResponse>(
    { ok: false, command: c.req.path, error: { code: "PERSONAL_APP_NOT_FOUND", message: `Personal app not found: ${slug}` }, next_actions: [] },
    404,
  );
}

export function registerPersonalAppRoutes(app: Hono<AppEnv>) {
  app.get("/api/personal-apps", async (c) => {
    const apps = await listPersonalApps(c.env.DB, c.get("identity").email);
    return c.json<ApiResponse>({ ok: true, command: "GET /api/personal-apps", result: { apps }, next_actions: [] });
  });

  app.post("/api/personal-apps", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      slug?: unknown;
      title?: unknown;
      description?: unknown;
      code?: unknown;
      files?: unknown;
      sourceSessionId?: unknown;
      seedData?: unknown;
    } | null;
    if (!body) return badRequest(c, "BAD_JSON", "JSON request body is required");
    const slug = typeof body.slug === "string" ? body.slug : "";
    const title = typeof body.title === "string" ? body.title : slug;
    const description = typeof body.description === "string" ? body.description : "";
    const files: Record<string, string> = {};
    if (body.files && typeof body.files === "object" && !Array.isArray(body.files)) {
      for (const [k, v] of Object.entries(body.files as Record<string, unknown>)) {
        if (typeof v === "string") files[k] = v;
      }
    }
    if (typeof body.code === "string" && body.code.trim()) {
      files["worker.js"] = body.code;
    }
    try {
      const saved = await upsertPersonalApp(c.env.DB, c.get("identity").email, {
        slug,
        title,
        description,
        files,
        sourceSessionId: typeof body.sourceSessionId === "string" ? body.sourceSessionId : null,
        seedData:
          body.seedData && typeof body.seedData === "object" && !Array.isArray(body.seedData)
            ? (body.seedData as Record<string, unknown>)
            : undefined,
      });
      return c.json<ApiResponse>({ ok: true, command: "POST /api/personal-apps", result: { app: saved }, next_actions: [] }, 201);
    } catch (error) {
      return failed(c, "PERSONAL_APP_INVALID", error);
    }
  });

  app.get("/api/personal-apps/:slug", async (c) => {
    const slug = c.req.param("slug");
    try {
      const record = await getPersonalApp(c.env.DB, c.get("identity").email, slug);
      if (!record) return notFound(c, slug);
      const kv = await readPersonalAppKv(c.env.DB, c.get("identity").email, slug);
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { app: record, kv }, next_actions: [] });
    } catch (error) {
      return failed(c, "BAD_SLUG", error);
    }
  });

  app.delete("/api/personal-apps/:slug", async (c) => {
    const slug = c.req.param("slug");
    try {
      const deleted = await deletePersonalApp(c.env.DB, c.get("identity").email, slug);
      if (!deleted) return notFound(c, slug);
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { deleted: true, slug }, next_actions: [] });
    } catch (error) {
      return failed(c, "BAD_SLUG", error);
    }
  });

  app.get("/api/personal-apps/:slug/kv", async (c) => {
    const slug = c.req.param("slug");
    try {
      const record = await getPersonalApp(c.env.DB, c.get("identity").email, slug);
      if (!record) return notFound(c, slug);
      const kv = await readPersonalAppKv(c.env.DB, c.get("identity").email, slug);
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { slug: record.slug, kv }, next_actions: [] });
    } catch (error) {
      return failed(c, "BAD_SLUG", error);
    }
  });

  app.put("/api/personal-apps/:slug/kv", async (c) => {
    const slug = c.req.param("slug");
    const body = (await c.req.json().catch(() => null)) as {
      entries?: Record<string, unknown>;
      deleteKeys?: string[];
    } | null;
    if (!body) return badRequest(c, "BAD_JSON", "JSON request body is required");
    try {
      const record = await getPersonalApp(c.env.DB, c.get("identity").email, slug);
      if (!record) return notFound(c, slug);
      const ops: PersonalAppStateOp[] = [];
      if (body.entries && typeof body.entries === "object" && !Array.isArray(body.entries)) {
        for (const [key, value] of Object.entries(body.entries)) {
          ops.push({ op: "put", key, value });
        }
      }
      if (Array.isArray(body.deleteKeys)) {
        for (const key of body.deleteKeys) {
          if (typeof key === "string") ops.push({ op: "del", key });
        }
      }
      const applied = await applyPersonalAppStateOps(c.env.DB, c.get("identity").email, slug, ops);
      const kv = await readPersonalAppKv(c.env.DB, c.get("identity").email, slug);
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { slug: record.slug, applied, kv }, next_actions: [] });
    } catch (error) {
      return failed(c, "KV_UPDATE_FAILED", error);
    }
  });

  app.get("/p/:slug/manifest.webmanifest", async (c) => {
    const slug = c.req.param("slug");
    try {
      const record = await getPersonalApp(c.env.DB, c.get("identity").email, slug);
      if (!record) return notFound(c, slug);
      const manifest = personalAppWebManifest({
        slug: record.slug,
        title: record.title,
        description: record.description,
        origin: new URL(c.req.url).origin,
      });
      return new Response(JSON.stringify(manifest), {
        status: 200,
        headers: {
          "Content-Type": "application/manifest+json; charset=utf-8",
          "Cache-Control": "private, no-store",
        },
      });
    } catch (error) {
      return personalAppErrorStatus(error) === 400 ? notFound(c, slug) : failed(c, "BAD_SLUG", error);
    }
  });

  app.get("/p/:slug/icon.svg", async (c) => {
    const slug = c.req.param("slug");
    try {
      const record = await getPersonalApp(c.env.DB, c.get("identity").email, slug);
      if (!record) return notFound(c, slug);
      return new Response(personalAppIconSvg(record.slug, record.title), {
        status: 200,
        headers: {
          "Content-Type": "image/svg+xml; charset=utf-8",
          "Cache-Control": "private, max-age=3600",
        },
      });
    } catch (error) {
      return personalAppErrorStatus(error) === 400 ? notFound(c, slug) : failed(c, "BAD_SLUG", error);
    }
  });

  const serveLive = async (c: Context<AppEnv>) => {
    const slug = c.req.param("slug") ?? "";
    try {
      const record = await getPersonalApp(c.env.DB, c.get("identity").email, slug);
      if (!record) return notFound(c, slug);
      const reqUrl = new URL(c.req.url);
      const marker = "/live";
      const idx = reqUrl.pathname.indexOf(marker);
      const subpath = idx >= 0 ? reqUrl.pathname.slice(idx + marker.length) || "/" : "/";
      const shell = liveTabShell(c.req.raw);
      if (shell) return shell;
      const res = await servePersonalAppLive({
        env: c.env,
        ownerEmail: c.get("identity").email,
        app: record,
        request: c.req.raw,
        subpath,
        origin: reqUrl.origin,
      });
      return containLivePage(c.req.raw, res);
    } catch (error) {
      return failed(c, "PERSONAL_APP_RUN_ERROR", error);
    }
  };

  app.all("/p/:slug/live", (c) => c.redirect(`${c.req.path}/`, 301));
  app.all("/p/:slug/live/*", serveLive);

  app.get("/p/:slug", async (c) => {
    const slug = c.req.param("slug");
    try {
      const record = await getPersonalApp(c.env.DB, c.get("identity").email, slug);
      if (!record) return notFound(c, slug);
      return new Response(personalAppPwaHtml({ slug: record.slug, title: record.title }), {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "private, no-store",
        },
      });
    } catch (error) {
      return personalAppErrorStatus(error) === 400 ? notFound(c, slug) : failed(c, "BAD_SLUG", error);
    }
  });
}
