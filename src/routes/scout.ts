import type { Hono } from "hono";
import type { AppEnv } from "../app-env";
import type { ApiResponse } from "../types";
import { updateAttentionBody } from "../domain/Attention/Attention.store";
import { DEDUPE_WINDOW_MS, notifyOwner } from "../notify";
import { recordObserveEvent } from "../observe-events";
import { addScoutCount, buildScoutAttentionPayloads, parseScoutReport, withScoutCount, type ScoutAttentionPayload } from "../scout-report";

const REPEAT_WINDOW_MS = 24 * 60 * 60 * 1000;

// Adds to the alert already raised for this problem. A dismissed alert only absorbs
// repeats for as long as notifyOwner would suppress them, so a problem that keeps
// happening after that comes back as a new alert.
async function countOnExistingAlert(db: D1Database, email: string, payload: ScoutAttentionPayload): Promise<boolean> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const row = await db.prepare(
      `SELECT id, body FROM attention_items
       WHERE owner_email = ? AND dedupe_key = ? AND created_at >= datetime('now', CASE WHEN seen_at IS NULL THEN ? ELSE ? END)
       ORDER BY created_at DESC LIMIT 1`,
    ).bind(email, payload.dedupeKey, `-${REPEAT_WINDOW_MS / 1000} seconds`, `-${DEDUPE_WINDOW_MS / 1000} seconds`).first<{ id: string; body: string }>();
    if (!row) return false;
    if (await updateAttentionBody(db, email, row.id, row.body, addScoutCount(row.body, payload.count))) return true;
  }
  return true;
}

export function registerScoutRoutes(app: Hono<AppEnv>) {
  app.post("/api/scout/report", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = parseScoutReport(body);
    if (!parsed) {
      return c.json<ApiResponse>({
        ok: false,
        command: c.req.path,
        error: { code: "BAD_SCOUT_REPORT", message: "findings array with valid invariant ids is required" },
        next_actions: [],
      }, 400);
    }

    const email = c.get("identity").email.toLowerCase();
    const versionId = c.env.CF_VERSION_METADATA?.id ?? parsed.gitSha;
    const normalized = { ...parsed, gitSha: versionId };
    const payloads = buildScoutAttentionPayloads(normalized);

    let recorded = 0;
    for (const payload of payloads) {
      const repeated = await countOnExistingAlert(c.env.DB, email, payload);
      if (!repeated) await notifyOwner(c.env, email, {
        kind: "watch.fired",
        title: payload.title,
        body: withScoutCount(payload.body, payload.count),
        href: payload.href,
        dedupeKey: payload.dedupeKey,
        ...(payload.sessionId ? { sessionId: payload.sessionId } : {}),
      });
      await recordObserveEvent(c.env.DB, {
        ownerEmail: email,
        sessionId: payload.sessionId ?? null,
        kind: "step",
        name: `scout:${payload.title}`,
        outcome: "fail",
        message: withScoutCount(payload.body, payload.count),
      }).catch(() => {});
      recorded += 1;
    }

    return c.json<ApiResponse>({
      ok: true,
      command: c.req.path,
      result: { received: parsed.findings.length, recorded, versionId },
      next_actions: [],
    });
  });

  app.get("/api/scout/findings", async (c) => {
    const email = c.get("identity").email.toLowerCase();
    const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 25) || 25, 1), 100);
    const rows = await c.env.DB.prepare(
      `SELECT id, session_id, title, body, href, created_at, seen_at, dedupe_key
       FROM attention_items
       WHERE owner_email = ? AND dedupe_key LIKE 'scout:%'
       ORDER BY created_at DESC
       LIMIT ?`,
    ).bind(email, limit).all();

    return c.json<ApiResponse>({
      ok: true,
      command: c.req.path,
      result: { findings: rows.results ?? [] },
      next_actions: [],
    });
  });
}
