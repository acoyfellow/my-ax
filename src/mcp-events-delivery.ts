import type { AccessIdentity } from "./auth";
import type { Env } from "./types";
import { sessionControl } from "./session-control";
import { getUserAgent } from "./agent-stub";
import * as rpc from "./rpc/contract";
import { SESSION_SQL, sessionWrite, type SessionStoreDb } from "./domain/Session/Session.store";
import {
  deliverMcpEventToSubscription,
  dispatchOwnerMcpEvent,
  type McpEventDeliveryResult,
  type McpEventSubscription,
  type NormalizedMcpEvent,
} from "./mcp-events";

export async function deliverMcpEventInWorker(
  env: Env,
  sub: McpEventSubscription,
  event: NormalizedMcpEvent,
): Promise<McpEventDeliveryResult> {
  return await deliverMcpEventToSubscription({
    kv: env.AUDIT_KV,
    sub,
    event,
    deliverToSession: async (updated, wakeText, clientMsgId) => {
      const identity: AccessIdentity = {
        email: updated.ownerEmail,
        sub: `mcp-event:${updated.id}`,
      };
      const ctrl = await sessionControl(env, identity, updated.targetSessionId);
      await ctrl.inject(wakeText, clientMsgId);
      await sessionWrite(
        env.DB as unknown as SessionStoreDb,
        SESSION_SQL.S09_TOUCH,
        [updated.targetSessionId, updated.ownerEmail],
      ).catch(() => undefined);
    },
    wakeMission: async (targetMissionId, ownerEmail) => {
      await rpc.command(
        "UserAgent.wakeMission",
        async () => {
          const ua = await getUserAgent(env, ownerEmail);
          return ua.scheduleMissionWakeup({ missionId: targetMissionId, ownerEmail, delaySecs: 1 });
        },
        10_000,
      );
      return true;
    },
  });
}

export async function emitOwnerMcpEventInWorker(
  env: Partial<Env>,
  ownerEmail: string,
  event: NormalizedMcpEvent,
): Promise<{ matched: number; delivered: number }> {
  if (!env.AUDIT_KV || !env.DB || !ownerEmail || ownerEmail === "unknown") {
    return { matched: 0, delivered: 0 };
  }
  const fullEnv = env as Env;
  try {
    const outcome = await dispatchOwnerMcpEvent({
      kv: fullEnv.AUDIT_KV,
      ownerEmail,
      event,
      deliverToSession: async (updated, wakeText, clientMsgId) => {
        const identity: AccessIdentity = {
          email: updated.ownerEmail,
          sub: `mcp-event:${updated.id}`,
        };
        const ctrl = await sessionControl(fullEnv, identity, updated.targetSessionId);
        await ctrl.inject(wakeText, clientMsgId);
        await sessionWrite(
          fullEnv.DB as unknown as SessionStoreDb,
          SESSION_SQL.S09_TOUCH,
          [updated.targetSessionId, updated.ownerEmail],
        ).catch(() => undefined);
      },
      wakeMission: async (targetMissionId, owner) => {
        if (!fullEnv.USER_AGENT) return false;
        await rpc.command(
          "UserAgent.wakeMission",
          async () => {
            const ua = await getUserAgent(fullEnv, owner);
            return ua.scheduleMissionWakeup({ missionId: targetMissionId, ownerEmail: owner, delaySecs: 1 });
          },
          10_000,
        );
        return true;
      },
      onError: (sub, error) => {
        console.warn("mcp_event_delivery_failed", {
          subId: sub.id,
          eventType: event.eventType,
          targetSessionId: sub.targetSessionId,
          err: error instanceof Error ? error.message : String(error),
        });
      },
    });
    return { matched: outcome.matched, delivered: outcome.delivered };
  } catch (error) {
    console.warn("mcp_event_dispatch_failed", {
      ownerEmail,
      eventType: event.eventType,
      err: error instanceof Error ? error.message : String(error),
    });
    return { matched: 0, delivered: 0 };
  }
}
