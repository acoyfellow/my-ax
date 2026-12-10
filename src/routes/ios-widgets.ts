import type { Hono } from "hono";
import type { AppEnv } from "../app-env";
import type { ApiResponse, Env } from "../types";
import { deletePreference, putPreference, type PreferenceDb } from "../domain/OwnerPreference/OwnerPreference.store";
import { renderMonogramIconPng } from "../pwa-icon-png";
import {
  buildIosShortcutTemplates,
  buildScriptableWidgetSource,
  IOS_CUSTOM_WIDGET_PREF_KEY,
  IOS_WIDGET_TOKEN_VERSION_PREF_KEY,
  sanitizeCustomIosWidget,
  sessionPwaLauncherHtml,
  sessionPwaManifest,
  signIosWidgetToken,
  verifyIosWidgetToken,
  type IosCustomWidgetSpec,
  type IosWidgetSpec,
} from "../ios-widgets";

async function readPreferenceJson(db: Env["DB"], ownerEmail: string, key: string): Promise<string | null> {
  const row = await db
    .prepare("SELECT value_json FROM owner_preferences WHERE owner_email = ? AND preference_key = ?")
    .bind(ownerEmail, key)
    .first<{ value_json: string }>()
    .catch(() => null);
  return row?.value_json ?? null;
}

async function readTokenVersion(db: Env["DB"], ownerEmail: string): Promise<number> {
  const raw = await readPreferenceJson(db, ownerEmail, IOS_WIDGET_TOKEN_VERSION_PREF_KEY);
  if (!raw) return 1;
  try {
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === "number" && Number.isInteger(parsed.version) && parsed.version >= 1 ? parsed.version : 1;
  } catch {
    return 1;
  }
}

async function readCustomWidget(db: Env["DB"], ownerEmail: string): Promise<IosCustomWidgetSpec | null> {
  const raw = await readPreferenceJson(db, ownerEmail, IOS_CUSTOM_WIDGET_PREF_KEY);
  if (!raw) return null;
  try {
    return sanitizeCustomIosWidget(JSON.parse(raw));
  } catch {
    return null;
  }
}

async function resolveTokenSecret(env: Env): Promise<string> {
  return env.BRIDGE_JWT_SECRET?.trim() || "my-ax-local-widget-secret";
}

async function loadOwnerWidgetSpec(env: Env, ownerEmail: string, origin: string): Promise<IosWidgetSpec> {
  const normalized = ownerEmail.trim().toLowerCase();
  const weekAgoMs = Date.now() - 7 * 24 * 60 * 60 * 1000;

  const [missionsRes, decisionsRes, sessionsRes, tokensRow, custom] = await Promise.all([
    env.DB
      .prepare("SELECT id, title, status, ticks_run, session_id FROM missions WHERE owner_email = ? AND status IN ('active','running','paused') ORDER BY updated_at DESC LIMIT 6")
      .bind(normalized)
      .all<{ id: string; title: string; status: string; ticks_run: number | null; session_id: string | null }>()
      .catch(() => ({ results: [] })),
    env.DB
      .prepare("SELECT id, question, session_id FROM decisions WHERE owner_email = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 6")
      .bind(normalized)
      .all<{ id: string; question: string; session_id: string | null }>()
      .catch(() => ({ results: [] })),
    env.DB
      .prepare("SELECT id, name, pinned, updated_at FROM sessions WHERE owner_email = ? AND status = 'active' ORDER BY pinned DESC, updated_at DESC LIMIT 8")
      .bind(normalized)
      .all<{ id: string; name: string; pinned: number; updated_at: string }>()
      .catch(() => ({ results: [] })),
    env.DB
      .prepare("SELECT COALESCE(SUM(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens), 0) AS total FROM pi_spans WHERE owner_email = ? AND started_at >= ?")
      .bind(normalized, weekAgoMs)
      .first<{ total: number }>()
      .catch(() => ({ total: 0 })),
    readCustomWidget(env.DB, normalized),
  ]);

  const missions = (missionsRes.results ?? []).map((m) => ({
    id: m.id,
    title: m.title,
    status: m.status,
    ticks: Number(m.ticks_run ?? 0),
    href: m.session_id ? `/?session=${encodeURIComponent(m.session_id)}` : "/?action=attention",
  }));

  const decisions = (decisionsRes.results ?? []).map((d) => ({
    id: d.id,
    question: d.question,
    sessionId: d.session_id ?? null,
    href: d.session_id ? `/?session=${encodeURIComponent(d.session_id)}` : `/api/decisions/${encodeURIComponent(d.id)}`,
  }));

  const sessions = (sessionsRes.results ?? []).map((s) => ({
    id: s.id,
    name: s.name || "Untitled",
    pinned: Number(s.pinned ?? 0) === 1,
    updatedAt: s.updated_at,
    href: `/?session=${encodeURIComponent(s.id)}`,
  }));

  return {
    schema: "my-ax.ios-widget.v1",
    generatedAt: new Date().toISOString(),
    origin: origin.replace(/\/+$/, ""),
    headline: "my · ax",
    summary: {
      activeMissions: missions.filter((m) => m.status === "active" || m.status === "running").length,
      pendingDecisions: decisions.length,
      pinnedSessions: sessions.filter((s) => s.pinned).length,
      weekTokens: Number(tokensRow?.total ?? 0),
    },
    missions,
    decisions,
    sessions,
    custom,
  };
}

export function registerPublicIosWidgetRoutes(app: Hono<AppEnv>) {
  app.get("/ios/widget-spec", async (c) => {
    const bearer = c.req.header("authorization")?.replace(/^Bearer\s+/i, "").trim() ?? "";
    const token = bearer || c.req.query("token")?.trim() || "";
    const secret = await resolveTokenSecret(c.env);
    const verified = await verifyIosWidgetToken(secret, token);
    if (!verified) {
      return c.json<ApiResponse>(
        { ok: false, command: c.req.path, error: { code: "UNAUTHORIZED", message: "Valid widget token required." }, next_actions: [] },
        401,
      );
    }
    const currentVersion = await readTokenVersion(c.env.DB, verified.email);
    if (verified.version !== currentVersion) {
      return c.json<ApiResponse>(
        { ok: false, command: c.req.path, error: { code: "TOKEN_REVOKED", message: "Widget token was rotated." }, next_actions: [] },
        401,
      );
    }
    const origin = new URL(c.req.url).origin;
    const spec = await loadOwnerWidgetSpec(c.env, verified.email, origin);
    return c.json<ApiResponse>(
      { ok: true, command: c.req.path, result: spec, next_actions: [] },
      200,
      { "Cache-Control": "private, max-age=30" },
    );
  });
}

export function registerIosWidgetRoutes(app: Hono<AppEnv>) {
  app.get("/api/ios/widget-spec", async (c) => {
    const identity = c.get("identity");
    const origin = new URL(c.req.url).origin;
    const spec = await loadOwnerWidgetSpec(c.env, identity.email, origin);
    return c.json<ApiResponse>(
      { ok: true, command: c.req.path, result: spec, next_actions: [] },
      200,
      { "Cache-Control": "private, no-cache" },
    );
  });

  app.get("/api/ios/scriptable.js", async (c) => {
    const identity = c.get("identity");
    const email = identity.email.toLowerCase();
    const version = await readTokenVersion(c.env.DB, email);
    const secret = await resolveTokenSecret(c.env);
    const token = await signIosWidgetToken(secret, email, version);
    const origin = new URL(c.req.url).origin;
    const script = buildScriptableWidgetSource(origin, token);
    return c.body(script, 200, {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    });
  });

  app.get("/api/ios/shortcuts", async (c) => {
    const identity = c.get("identity");
    const email = identity.email.toLowerCase();
    const version = await readTokenVersion(c.env.DB, email);
    const secret = await resolveTokenSecret(c.env);
    const token = await signIosWidgetToken(secret, email, version);
    const origin = new URL(c.req.url).origin;
    const spec = await loadOwnerWidgetSpec(c.env, email, origin);
    return c.json<ApiResponse>(
      {
        ok: true,
        command: c.req.path,
        result: {
          widgetSpecUrl: `${origin}/ios/widget-spec?token=${encodeURIComponent(token)}`,
          scriptableUrl: `${origin}/api/ios/scriptable.js`,
          tokenVersion: version,
          shortcuts: buildIosShortcutTemplates(origin),
          preview: spec,
        },
        next_actions: [],
      },
      200,
      { "Cache-Control": "private, no-store" },
    );
  });

  app.post("/api/ios/widget-token/rotate", async (c) => {
    const email = c.get("identity").email.toLowerCase();
    const nextVersion = (await readTokenVersion(c.env.DB, email)) + 1;
    await putPreference(
      c.env.DB as unknown as PreferenceDb,
      email,
      IOS_WIDGET_TOKEN_VERSION_PREF_KEY,
      JSON.stringify({ version: nextVersion }),
      new Date().toISOString(),
    );
    const secret = await resolveTokenSecret(c.env);
    const token = await signIosWidgetToken(secret, email, nextVersion);
    const origin = new URL(c.req.url).origin;
    return c.json<ApiResponse>({
      ok: true,
      command: c.req.path,
      result: {
        tokenVersion: nextVersion,
        widgetSpecUrl: `${origin}/ios/widget-spec?token=${encodeURIComponent(token)}`,
      },
      next_actions: [],
    });
  });

  app.put("/api/ios/custom-widget", async (c) => {
    const email = c.get("identity").email.toLowerCase();
    const raw = await c.req.json<unknown>().catch(() => null);
    const clean = sanitizeCustomIosWidget(raw);
    if (!clean) {
      return c.json<ApiResponse>(
        { ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: "Custom widget requires a non-empty title." }, next_actions: [] },
        400,
      );
    }
    await putPreference(
      c.env.DB as unknown as PreferenceDb,
      email,
      IOS_CUSTOM_WIDGET_PREF_KEY,
      JSON.stringify(clean),
      new Date().toISOString(),
    );
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { custom: clean }, next_actions: [] });
  });

  app.delete("/api/ios/custom-widget", async (c) => {
    const email = c.get("identity").email.toLowerCase();
    await deletePreference(c.env.DB as unknown as PreferenceDb, email, IOS_CUSTOM_WIDGET_PREF_KEY);
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { cleared: true }, next_actions: [] });
  });

  app.get("/s/:id/icon.png", async (c) => {
    const id = c.req.param("id");
    const email = c.get("identity").email.toLowerCase();
    const row = await c.env.DB
      .prepare("SELECT id, name FROM sessions WHERE id = ? AND owner_email = ?")
      .bind(id, email)
      .first<{ id: string; name: string }>();
    if (!row) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "Session not found" }, next_actions: [] }, 404);
    }
    const png = renderMonogramIconPng(row.id, row.name || "Session", 180);
    return c.body(png.buffer as ArrayBuffer, 200, {
      "Content-Type": "image/png",
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    });
  });

  app.get("/s/:id/manifest.webmanifest", async (c) => {
    const id = c.req.param("id");
    const email = c.get("identity").email.toLowerCase();
    const row = await c.env.DB
      .prepare("SELECT id, name FROM sessions WHERE id = ? AND owner_email = ?")
      .bind(id, email)
      .first<{ id: string; name: string }>();
    if (!row) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "Session not found" }, next_actions: [] }, 404);
    }
    const origin = new URL(c.req.url).origin;
    return c.body(JSON.stringify(sessionPwaManifest({ id: row.id, name: row.name || "Session", origin })), 200, {
      "Content-Type": "application/manifest+json; charset=utf-8",
      "Cache-Control": "private, no-cache",
      "X-Content-Type-Options": "nosniff",
    });
  });

  app.get("/s/:id/app", async (c) => {
    const id = c.req.param("id");
    const email = c.get("identity").email.toLowerCase();
    const row = await c.env.DB
      .prepare("SELECT id, name FROM sessions WHERE id = ? AND owner_email = ?")
      .bind(id, email)
      .first<{ id: string; name: string }>();
    if (!row) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "Session not found" }, next_actions: [] }, 404);
    }
    const origin = new URL(c.req.url).origin;
    return c.html(sessionPwaLauncherHtml({ id: row.id, name: row.name || "Session", origin }), 200, {
      "Cache-Control": "private, no-cache",
      "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    });
  });
}
