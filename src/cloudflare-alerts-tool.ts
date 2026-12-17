import { addCanvasCard, defaultCanvasCardSize } from "./canvas-board";
import {
  fetchCloudflareAlertsSnapshot,
  investigateCloudflareAlert,
  resolveCloudflareAlertsAuth,
  syncCloudflareAlertsToAttention,
  type CloudflareAlertFeed,
  type CloudflareAlertSeverity,
} from "./cloudflare-alerts";
import type { ToolContext, ToolDef } from "./types";

async function pinAlertsBoardToCanvas(ctx: ToolContext): Promise<void> {
  const { readSessionCanvas, saveSessionCanvas } = await import("./canvas-tools");
  const current = await readSessionCanvas(ctx.env, ctx.identity, ctx.sessionId);
  const next = addCanvasCard(
    { cards: current?.cards ?? [] },
    {
      id: "cloudflare-alerts",
      kind: "app",
      title: "Cloudflare Alerts",
      url: "/alerts/board",
      size: defaultCanvasCardSize("app"),
    },
  );
  await saveSessionCanvas(ctx.env, ctx.identity, ctx.sessionId, next.cards, { open: true });
}

export const CLOUDFLARE_ALERTS_TOOL: ToolDef = {
  name: "cloudflare_alerts",
  description:
    "Pull Cloudflare Alerts & Issues (Notifications history, Workers Observability issues, Security Center insights), sync unseen alerts into Attention, pin the live /alerts/board card to the canvas, or open a read-only mode=coordinate triage chat for an alert. Actions: list, sync, investigate, pin.",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "sync", "investigate", "pin"] },
      title: { type: "string", description: "Alert title (for investigate)" },
      summary: { type: "string", description: "Alert summary (for investigate)" },
      source: { type: "string", description: "Worker, zone, or policy name (for investigate)" },
      alertType: { type: "string", description: "Cloudflare alert type (for investigate)" },
      feed: { type: "string", enum: ["alert_history", "workers_issues", "security_insights"] },
      severity: { type: "string", enum: ["critical", "high", "medium", "low", "info"] },
      resolveUrl: { type: "string", description: "Optional Cloudflare dashboard URL" },
      childModel: { type: "string", description: "Optional child model override for the triage chat" },
    },
    required: ["action"],
  },
  execute: async (args, ctx) => {
    const action = typeof args.action === "string" ? args.action : "";
    const email = ctx.identity.email.toLowerCase();
    const origin = ctx.workerOrigin || "https://my.ax.cloudflare.dev";

    if (action === "pin") {
      await pinAlertsBoardToCanvas(ctx);
      return JSON.stringify({ ok: true, pinned: true, url: "/alerts/board" });
    }

    if (action === "list" || action === "sync") {
      const auth = await resolveCloudflareAlertsAuth(ctx.env, email, origin);
      const snapshot = await fetchCloudflareAlertsSnapshot(auth);
      if (action === "sync") {
        const sync = await syncCloudflareAlertsToAttention(ctx.env.DB, email, snapshot);
        return JSON.stringify({ ok: true, snapshot, sync });
      }
      return JSON.stringify({ ok: true, snapshot });
    }

    if (action === "investigate") {
      const title = typeof args.title === "string" ? args.title.trim() : "";
      if (!title) return JSON.stringify({ ok: false, error: "title is required for investigate" });
      const feed = (args.feed === "workers_issues" || args.feed === "security_insights" ? args.feed : "alert_history") as CloudflareAlertFeed;
      const severity = (
        args.severity === "critical" || args.severity === "high" || args.severity === "low" || args.severity === "info"
          ? args.severity
          : "medium"
      ) as CloudflareAlertSeverity;
      const started = await investigateCloudflareAlert(ctx.env, ctx.identity, {
        feed,
        severity,
        title,
        summary: typeof args.summary === "string" && args.summary.trim() ? args.summary.trim() : title,
        source: typeof args.source === "string" && args.source.trim() ? args.source.trim() : "cloudflare",
        alertType: typeof args.alertType === "string" && args.alertType.trim() ? args.alertType.trim() : "alert",
        resolveUrl: typeof args.resolveUrl === "string" ? args.resolveUrl : null,
        parentSessionId: ctx.sessionId,
        childModel: typeof args.childModel === "string" ? args.childModel : null,
      });
      return JSON.stringify({ ok: true, ...started });
    }

    return JSON.stringify({ ok: false, error: `unknown action: ${action}` });
  },
};
