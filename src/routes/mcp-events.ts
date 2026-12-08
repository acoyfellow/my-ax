import type { Hono } from "hono";
import type { AppEnv } from "../app-env";
import type { ApiResponse } from "../types";
import type { AccessIdentity } from "../auth";
import { sessionControl } from "../session-control";
import { getUserAgent } from "../agent-stub";
import * as rpc from "../rpc/contract";
import { SESSION_SQL, sessionWrite, type SessionStoreDb } from "../domain/Session/Session.store";
import { resolveBridgeOrigin } from "../bridge-origin";
import {
  createMcpEventSubscription,
  deleteMcpEventSubscription,
  formatMcpEventWakeMessage,
  getMcpEventSubscription,
  isValidMcpEventSubId,
  listMcpEventSubscriptions,
  matchesMcpEventFilter,
  normalizeIncomingMcpEvent,
  touchMcpEventSubscription,
  verifyMcpEventWebhookAuth,
} from "../mcp-events";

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

    const updated = await touchMcpEventSubscription(c.env.AUDIT_KV, sub);
    const identity: AccessIdentity = {
      email: sub.ownerEmail,
      sub: `mcp-event:${sub.id}`,
      name: sub.ownerEmail,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 300,
    };

    const wakeText = formatMcpEventWakeMessage(updated, normalized.event);
    const ctrl = await sessionControl(c.env, identity, sub.targetSessionId);
    await ctrl.inject(wakeText, `mcp-event:${sub.id}:${normalized.event.eventId}`);
    await sessionWrite(c.env.DB as unknown as SessionStoreDb, SESSION_SQL.S09_TOUCH, [sub.targetSessionId, sub.ownerEmail]).catch(() => undefined);

    let missionWoken = false;
    if (sub.targetMissionId) {
      const targetMissionId = sub.targetMissionId;
      try {
        await rpc.command("UserAgent.wakeMission", async () => {
          const ua = await getUserAgent(c.env, sub.ownerEmail);
          return ua.scheduleMissionWakeup(targetMissionId, 1);
        }, 10_000);
        missionWoken = true;
      } catch {}
    }

    return c.json<ApiResponse>({
      ok: true,
      command: c.req.path,
      result: {
        accepted: true,
        subId: sub.id,
        eventId: normalized.event.eventId,
        eventType: normalized.event.eventType,
        targetSessionId: sub.targetSessionId,
        missionWoken,
        eventCount: updated.eventCount,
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
