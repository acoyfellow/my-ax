import type { Hono } from "hono";
import type { AppEnv } from "../app-env";
import type { ApiResponse } from "../types";
import {
  fetchCloudflareAlertsSnapshot,
  investigateCloudflareAlert,
  renderCloudflareAlertsBoardHtml,
  resolveCloudflareAlertsAuth,
  syncCloudflareAlertsToAttention,
  type CloudflareAlertFeed,
  type CloudflareAlertSeverity,
} from "../cloudflare-alerts";

function isFeed(value: unknown): value is CloudflareAlertFeed {
  return value === "alert_history" || value === "workers_issues" || value === "security_insights";
}

function isSeverity(value: unknown): value is CloudflareAlertSeverity {
  return value === "critical" || value === "high" || value === "medium" || value === "low" || value === "info";
}

function boardCsp(nonce: string): string {
  return `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'`;
}

export function registerCloudflareAlertsRoutes(app: Hono<AppEnv>) {
  app.get("/api/cloudflare/alerts", async (c) => {
    const email = c.get("identity").email;
    const origin = new URL(c.req.url).origin;
    const auth = await resolveCloudflareAlertsAuth(c.env, email, origin);
    const snapshot = await fetchCloudflareAlertsSnapshot(auth);
    const shouldSync = c.req.query("sync") === "1";
    const sync = shouldSync ? await syncCloudflareAlertsToAttention(c.env.DB, email, snapshot) : null;
    return c.json<ApiResponse>({
      ok: true,
      command: "GET /api/cloudflare/alerts",
      result: { ...snapshot, ...(sync ? { sync } : {}) },
      next_actions: [
        { command: "POST /api/cloudflare/alerts/sync", description: "Sync unseen Cloudflare alerts to Attention" },
        { command: "GET /alerts/board", description: "Open Cloudflare Alerts board" },
      ],
    });
  });

  app.post("/api/cloudflare/alerts/sync", async (c) => {
    const email = c.get("identity").email;
    const origin = new URL(c.req.url).origin;
    const auth = await resolveCloudflareAlertsAuth(c.env, email, origin);
    const snapshot = await fetchCloudflareAlertsSnapshot(auth);
    const sync = await syncCloudflareAlertsToAttention(c.env.DB, email, snapshot);
    return c.json<ApiResponse>({
      ok: true,
      command: "POST /api/cloudflare/alerts/sync",
      result: sync,
      next_actions: [],
    });
  });

  app.post("/api/cloudflare/alerts/investigate", async (c) => {
    const identity = c.get("identity");
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const summary = typeof body.summary === "string" ? body.summary.trim() : title;
    const source = typeof body.source === "string" ? body.source.trim() : "cloudflare";
    const alertType = typeof body.alertType === "string" ? body.alertType.trim() : "alert";
    const feed: CloudflareAlertFeed = isFeed(body.feed) ? body.feed : "alert_history";
    const severity: CloudflareAlertSeverity = isSeverity(body.severity) ? body.severity : "medium";
    if (!title) {
      return c.json<ApiResponse>(
        { ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: "title is required" }, next_actions: [] },
        400,
      );
    }
    const dryRun = body.dryRun === true;
    const result = await investigateCloudflareAlert(
      c.env,
      identity,
      {
        id: typeof body.id === "string" ? body.id : undefined,
        feed,
        severity,
        title,
        summary,
        source,
        alertType,
        count: typeof body.count === "number" ? body.count : undefined,
        timestamp: typeof body.timestamp === "string" ? body.timestamp : undefined,
        resolveUrl: typeof body.resolveUrl === "string" ? body.resolveUrl : null,
        parentSessionId: typeof body.parentSessionId === "string" ? body.parentSessionId : null,
        childModel: typeof body.childModel === "string" ? body.childModel : null,
      },
      dryRun ? { inject: async () => undefined } : {},
    );
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result, next_actions: [] }, 201);
  });

  app.get("/alerts/board", async (c) => {
    const email = c.get("identity").email;
    const origin = new URL(c.req.url).origin;
    const auth = await resolveCloudflareAlertsAuth(c.env, email, origin);
    const snapshot = await fetchCloudflareAlertsSnapshot(auth);
    const nonce = crypto.randomUUID().replace(/-/g, "");
    return c.html(renderCloudflareAlertsBoardHtml(snapshot, nonce), 200, {
      "Content-Security-Policy": boardCsp(nonce),
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-cache, must-revalidate",
    });
  });
}
