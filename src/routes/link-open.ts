// routes/link-open.ts: where this user's chat links open, on every device.
//
// GET  /api/preferences/link-open          -> { value }
// POST /api/preferences/link-open {value}  -> device | kitesurf | container

import type { Hono } from "hono";
import type { AppEnv } from "../app-env";
import type { ApiResponse } from "../types";
import { DEFAULT_LINK_OPEN_MODE, LINK_OPEN_MODES, LINK_OPEN_PREFERENCE_KEY, normalizeLinkOpenMode, type LinkOpenMode } from "../link-open";
import { putPreference, type PreferenceDb } from "../domain/OwnerPreference/OwnerPreference.store";

async function loadLinkOpenMode(db: Pick<D1Database, "prepare">, email: string): Promise<LinkOpenMode> {
  const row = await db.prepare("SELECT value_json FROM owner_preferences WHERE owner_email = ? AND preference_key = ?")
    .bind(email, LINK_OPEN_PREFERENCE_KEY).first<{ value_json: string }>();
  if (!row?.value_json) return DEFAULT_LINK_OPEN_MODE;
  try { return normalizeLinkOpenMode(JSON.parse(row.value_json)) ?? DEFAULT_LINK_OPEN_MODE; } catch { return DEFAULT_LINK_OPEN_MODE; }
}

export function registerLinkOpenRoutes(app: Hono<AppEnv>) {
  app.get("/api/preferences/link-open", async (c) => {
    const command = "GET /api/preferences/link-open";
    try {
      const value = await loadLinkOpenMode(c.env.DB, c.get("identity").email);
      return c.json<ApiResponse>({ ok: true, command, result: { value }, next_actions: [] });
    } catch (error) {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "DBError", message: error instanceof Error ? error.message : String(error) }, next_actions: [] }, 500);
    }
  });

  app.post("/api/preferences/link-open", async (c) => {
    const command = "POST /api/preferences/link-open";
    const body = await c.req.json<{ value?: unknown }>().catch(() => null);
    const value = normalizeLinkOpenMode(body?.value);
    if (!value) {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "INVALID_LINK_OPEN", message: `value must be one of: ${Object.keys(LINK_OPEN_MODES).join(", ")}` }, next_actions: [] }, 400);
    }
    try {
      await putPreference(c.env.DB as unknown as PreferenceDb, c.get("identity").email, LINK_OPEN_PREFERENCE_KEY, JSON.stringify(value), new Date().toISOString());
    } catch (error) {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "DBError", message: error instanceof Error ? error.message : String(error) }, next_actions: [] }, 500);
    }
    return c.json<ApiResponse>({ ok: true, command, result: { value }, next_actions: [] });
  });
}
