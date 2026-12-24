// routes/accent.ts: per-user accent colour.
//
// GET  /api/preferences/accent          -> { value }
// POST /api/preferences/accent {value}  -> preset name or #rrggbb
//
// D1 (owner_preferences) is the source of truth so it follows the user across
// devices. The cookie is only a fallback when D1 is slow during page render.

import type { Context, Hono } from "hono";
import type { AppEnv } from "../app-env";
import type { ApiResponse } from "../types";
import { ACCENT_PREFERENCE_KEY, ACCENT_PRESETS, DEFAULT_ACCENT, normalizeAccent } from "../accent";
import { putPreference, type PreferenceDb } from "../domain/OwnerPreference/OwnerPreference.store";

const RENDER_BUDGET_MS = 150;
const TWO_YEARS_SECS = 60 * 60 * 24 * 365 * 2;

export async function loadAccent(db: Pick<D1Database, "prepare">, email: string): Promise<string> {
  const row = await db.prepare("SELECT value_json FROM owner_preferences WHERE owner_email = ? AND preference_key = ?")
    .bind(email, ACCENT_PREFERENCE_KEY).first<{ value_json: string }>();
  if (!row?.value_json) return DEFAULT_ACCENT;
  try { return normalizeAccent(JSON.parse(row.value_json)) ?? DEFAULT_ACCENT; } catch { return DEFAULT_ACCENT; }
}

export function readAccentCookie(header: string | undefined): string {
  const match = /(?:^|;\s*)myax-accent=([^;]+)/.exec(header ?? "");
  if (!match) return DEFAULT_ACCENT;
  try { return normalizeAccent(decodeURIComponent(match[1])) ?? DEFAULT_ACCENT; } catch { return DEFAULT_ACCENT; }
}

/** Accent for server rendering. Never throws and never holds up the page. */
export async function accentForRender(c: Context<AppEnv>): Promise<string> {
  const fallback = readAccentCookie(c.req.header("cookie"));
  const email = c.get("identity")?.email;
  if (!email || !c.env.DB) return fallback;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<string>((resolve) => { timer = setTimeout(() => resolve(fallback), RENDER_BUDGET_MS); });
  try {
    return await Promise.race([loadAccent(c.env.DB, email).catch(() => fallback), budget]);
  } finally {
    clearTimeout(timer);
  }
}

export function registerAccentRoutes(app: Hono<AppEnv>) {
  app.get("/api/preferences/accent", async (c) => {
    const command = "GET /api/preferences/accent";
    try {
      const value = await loadAccent(c.env.DB, c.get("identity").email);
      return c.json<ApiResponse>({ ok: true, command, result: { value }, next_actions: [] });
    } catch (error) {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "DBError", message: error instanceof Error ? error.message : String(error) }, next_actions: [] }, 500);
    }
  });

  app.post("/api/preferences/accent", async (c) => {
    const command = "POST /api/preferences/accent";
    const body = await c.req.json<{ value?: unknown }>().catch(() => null);
    const value = normalizeAccent(body?.value);
    if (!value) {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "INVALID_ACCENT", message: `value must be #rrggbb or one of: ${Object.keys(ACCENT_PRESETS).join(", ")}` }, next_actions: [] }, 400);
    }
    try {
      await putPreference(c.env.DB as unknown as PreferenceDb, c.get("identity").email, ACCENT_PREFERENCE_KEY, JSON.stringify(value), new Date().toISOString());
    } catch (error) {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "DBError", message: error instanceof Error ? error.message : String(error) }, next_actions: [] }, 500);
    }
    c.header("Set-Cookie", `myax-accent=${encodeURIComponent(value)}; Path=/; Max-Age=${TWO_YEARS_SECS}; SameSite=Lax`);
    return c.json<ApiResponse>({ ok: true, command, result: { value }, next_actions: [] });
  });
}
