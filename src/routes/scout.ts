import type { Hono } from "hono";
import type { AppEnv } from "../app-env";
import type { ApiResponse } from "../types";
import { notifyOwner } from "../notify";
import { recordObserveEvent } from "../observe-events";
import { buildScoutAttentionPayloads, parseScoutReport } from "../scout-report";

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
      await notifyOwner(c.env, email, {
        kind: "watch.fired",
        title: payload.title,
        body: payload.body,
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
        message: payload.body,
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
