import { resolveBridgeOrigin } from "./bridge-origin";
import {
  createMcpEventSubscription,
  deleteMcpEventSubscription,
  listMcpEventSubscriptions,
} from "./mcp-events";
import type { ToolContext, ToolDef } from "./types";

export const MCP_EVENTS_TOOL: ToolDef = {
  name: "mcp_events",
  description:
    "Manage native MCP Events (SEP-3415) webhook subscriptions that wake this thread or a Cloud Mission immediately when an external MCP server pushes an event (deploy failure, alert, PR comment, etc.). Actions: subscribe, list, unsubscribe.",
  parameters: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["subscribe", "list", "unsubscribe"],
        description: "Operation to perform.",
      },
      label: {
        type: "string",
        description: "Short human label for the subscription (for subscribe).",
      },
      sourceServer: {
        type: "string",
        description: "Optional MCP server name producing the events.",
      },
      eventTypes: {
        type: "array",
        items: { type: "string" },
        description: "Optional event type filters (e.g. ['deploy.failed', 'worker.*']) or ['*'] for all.",
      },
      missionId: {
        type: "string",
        description: "Optional Cloud Mission ID to wake immediately when an event arrives.",
      },
      ttlSeconds: {
        type: "number",
        description: "Subscription lifetime in seconds (default 7 days, max 30 days).",
      },
      subId: {
        type: "string",
        description: "Subscription ID to delete (for unsubscribe).",
      },
    },
    required: ["action"],
  },
  execute: async (args: Record<string, unknown>, ctx: ToolContext) => {
    const action = String(args.action ?? "");
    const email = ctx.identity.email.toLowerCase();
    const origin = resolveBridgeOrigin(ctx.env.BRIDGE_BASE_URL) ?? "";

    if (action === "list") {
      const subs = await listMcpEventSubscriptions(ctx.env.AUDIT_KV, email);
      return JSON.stringify({
        ok: true,
        subscriptions: subs.map((s) => ({
          ...s,
          webhookUrl: `${origin.replace(/\/$/, "")}/api/mcp-events/hook/${s.id}`,
        })),
      });
    }

    if (action === "unsubscribe") {
      const subId = typeof args.subId === "string" ? args.subId.trim() : "";
      const deleted = await deleteMcpEventSubscription(ctx.env.AUDIT_KV, email, subId);
      return JSON.stringify({ ok: deleted, subId, ...(deleted ? {} : { error: "Subscription not found." }) });
    }

    if (action === "subscribe") {
      const label = typeof args.label === "string" && args.label.trim() ? args.label.trim() : "mcp-event";
      const sourceServer = typeof args.sourceServer === "string" && args.sourceServer.trim() ? args.sourceServer.trim() : null;
      const missionId = typeof args.missionId === "string" && args.missionId.trim() ? args.missionId.trim() : null;
      const eventTypes = Array.isArray(args.eventTypes) ? args.eventTypes.map((x) => String(x)).filter(Boolean) : ["*"];
      const ttlSeconds = typeof args.ttlSeconds === "number" && Number.isFinite(args.ttlSeconds) ? args.ttlSeconds : undefined;
      const created = await createMcpEventSubscription({
        kv: ctx.env.AUDIT_KV,
        masterSecret: ctx.env.BRIDGE_JWT_SECRET ?? "",
        origin,
        ownerEmail: email,
        label,
        targetSessionId: ctx.sessionId,
        targetMissionId: missionId,
        sourceServer,
        eventTypes,
        ttlSeconds,
      });
      return JSON.stringify({
        ok: true,
        subscription: created.subscription,
        webhookUrl: created.webhookUrl,
        authHeader: `Bearer ${created.token}`,
        signatureHeader: "X-MCP-Event-Signature: sha256=<hmac-sha256(token, rawBody)>",
      });
    }

    return JSON.stringify({ ok: false, error: `Unsupported action: ${action}` });
  },
};
