import type { Hono } from "hono";
import type { AppEnv } from "../app-env";
import type { ApiResponse } from "../types";
import { resolveBridgeOrigin } from "../bridge-origin";
import {
  createMcpEventSubscription,
  deleteMcpEventSubscription,
  getMcpEventSubscription,
  isValidMcpEventSubId,
  listMcpEventSubscriptions,
  matchesMcpEventFilter,
  normalizeIncomingMcpEvent,
  verifyMcpEventWebhookAuth,
} from "../mcp-events";
import { deliverMcpEventInWorker } from "../mcp-events-delivery";

export function registerMcpEventWebhookRoute(app: Hono<AppEnv>) {
  app.post("/api/mcp-events/hook/:subId", async (c) => {
    const subId = c.req.param("subId");
    if (!isValidMcpEventSubId(subId)) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_SUB_ID", message: "Invalid subscription ID." }, next_actions: [] }, 400);
    }

    const masterSecret = c.env.BRIDGE_JWT_SECRET ?? "";
    const rawBody = await c.req.text();
    const authed = await verifyMcpEventWebhookAuth({
      masterSecret,
      subId,
      authHeader: c.req.header("authorization") ?? null,
      signatureHeader: c.req.header("x-mcp-event-signature") ?? c.req.header("x-signature-256") ?? null,
      rawBody,
    });
    if (!authed) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "UNAUTHORIZED", message: "Missing or invalid MCP event token/signature." }, next_actions: [] }, 401);
    }

    const sub = await getMcpEventSubscription(c.env.AUDIT_KV, subId);
    if (!sub) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "MCP event subscription not found or expired." }, next_actions: [] }, 404);
    }

    const normalized = normalizeIncomingMcpEvent(rawBody);
    if (!normalized.ok) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_EVENT", message: normalized.error }, next_actions: [] }, 400);
    }

    if (!matchesMcpEventFilter(sub.eventTypes, normalized.event.eventType)) {
      return c.json<ApiResponse>({
        ok: true,
        command: c.req.path,
        result: { accepted: false, filtered: true, eventType: normalized.event.eventType, subId },
        next_actions: [],
      });
    }

    const delivered = await deliverMcpEventInWorker(c.env, sub, normalized.event);

    return c.json<ApiResponse>({
      ok: true,
      command: c.req.path,
      result: {
        accepted: true,
        subId: delivered.subId,
        eventId: normalized.event.eventId,
        eventType: normalized.event.eventType,
        targetSessionId: delivered.targetSessionId,
        missionWoken: delivered.missionWoken,
        eventCount: delivered.eventCount,
      },
      next_actions: [],
    });
  });
}

export function registerMcpEventRoutes(app: Hono<AppEnv>) {
  app.get("/api/mcp-events/subscriptions", async (c) => {
    const email = c.get("identity").email.toLowerCase();
    const subscriptions = await listMcpEventSubscriptions(c.env.AUDIT_KV, email);
    const origin = resolveBridgeOrigin(c.env.BRIDGE_BASE_URL) ?? new URL(c.req.url).origin;
    return c.json<ApiResponse>({
      ok: true,
      command: c.req.path,
      result: {
        subscriptions: subscriptions.map((s) => ({
          ...s,
          webhookUrl: `${origin.replace(/\/$/, "")}/api/mcp-events/hook/${s.id}`,
        })),
      },
      next_actions: [],
    });
  });

  app.post("/api/mcp-events/subscriptions", async (c) => {
    const email = c.get("identity").email.toLowerCase();
    const body = await c.req
      .json<{
        label?: unknown;
        targetSessionId?: unknown;
        targetMissionId?: unknown;
        sourceServer?: unknown;
        eventTypes?: unknown;
        ttlSeconds?: unknown;
      }>()
      .catch(() => ({} as Record<string, unknown>));

    const targetSessionId = typeof body.targetSessionId === "string" ? body.targetSessionId.trim() : "";
    if (!targetSessionId) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_SESSION", message: "targetSessionId is required." }, next_actions: [] }, 400);
    }
    const owned = await c.env.DB.prepare("SELECT id FROM sessions WHERE id = ? AND owner_email = ?")
      .bind(targetSessionId, email)
      .first<{ id: string }>();
    if (!owned) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "SESSION_NOT_FOUND", message: "Target session not found." }, next_actions: [] }, 404);
    }

    const label = typeof body.label === "string" && body.label.trim() ? body.label.trim() : "mcp-event";
    const sourceServer = typeof body.sourceServer === "string" && body.sourceServer.trim() ? body.sourceServer.trim() : null;
    const targetMissionId = typeof body.targetMissionId === "string" && body.targetMissionId.trim() ? body.targetMissionId.trim() : null;
    const eventTypes = Array.isArray(body.eventTypes) ? body.eventTypes.map((x) => String(x)).filter(Boolean) : ["*"];
    const ttlSeconds = typeof body.ttlSeconds === "number" && Number.isFinite(body.ttlSeconds) ? body.ttlSeconds : undefined;
    const origin = resolveBridgeOrigin(c.env.BRIDGE_BASE_URL) ?? new URL(c.req.url).origin;

    const created = await createMcpEventSubscription({
      kv: c.env.AUDIT_KV,
      masterSecret: c.env.BRIDGE_JWT_SECRET ?? "",
      origin,
      ownerEmail: email,
      label,
      targetSessionId,
      targetMissionId,
      sourceServer,
      eventTypes,
      ttlSeconds,
    });

    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: created, next_actions: [] }, 201);
  });

  app.delete("/api/mcp-events/subscriptions/:subId", async (c) => {
    const email = c.get("identity").email.toLowerCase();
    const subId = c.req.param("subId");
    const removed = await deleteMcpEventSubscription(c.env.AUDIT_KV, email, subId);
    if (!removed) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "Subscription not found." }, next_actions: [] }, 404);
    }
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { deleted: true, subId }, next_actions: [] });
  });
}
