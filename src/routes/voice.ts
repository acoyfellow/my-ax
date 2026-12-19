import type { Hono } from "hono";
import type { AppEnv } from "../app-env";
import type { ApiResponse } from "../types";
import { ownerDeskGet, ownerDeskRemove, ownerDeskUpsert } from "./desk";
import { getAgentByName } from "agents";
import * as rpc from "../rpc/contract";
import { sanitizeLayerIds } from "../model-layers";
import { resolveOwnedVoiceTarget } from "../voice-session-ownership";
import { parseVoiceDeskRequest, planVoiceDeskAction } from "../voice-command";
import { gatewayConfig } from "../llm";
import { openPiChat } from "../pi-engine/routes";
import { exchangeRealtimeSdp, parseRealtimeAskRequest, parseRealtimeSdpRequest } from "../voice-realtime-server";
import { sanitizeVoiceTtsConfig, VOICE_TTS_MODELS } from "../voice-tts";

export function registerVoiceRoutes(app: Hono<AppEnv>) {
  app.post("/api/voice/layers", async (c) => {
    const command = "POST /api/voice/layers";
    const body = (await c.req.json().catch(() => null)) as { sessionId?: unknown; layers?: unknown } | null;
    if (!body || typeof body.sessionId !== "string" || !body.sessionId || !Array.isArray(body.layers)) {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "BAD_VOICE_LAYERS", message: "sessionId and layers are required" }, next_actions: [] }, 400);
    }
    const layers = sanitizeLayerIds(body.layers);
    try {
      const voiceName = await resolveOwnedVoiceTarget(c.env.DB, c.get("identity"), body.sessionId);
      await rpc.command("VoiceThinkAgent.setLayers", async () => (await getAgentByName(c.env.VoiceThinkAgent, voiceName)).setLayers(layers));
    } catch {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "NOT_FOUND", message: "Session not found or not owned" }, next_actions: [] }, 404);
    }
    return c.json<ApiResponse>({ ok: true, command, result: { layers }, next_actions: [] });
  });

  app.get("/api/voice/tts", async (c) => {
    const command = "GET /api/voice/tts";
    return c.json<ApiResponse>({ ok: true, command, result: { models: VOICE_TTS_MODELS }, next_actions: [] });
  });

  app.post("/api/voice/tts", async (c) => {
    const command = "POST /api/voice/tts";
    const body = (await c.req.json().catch(() => null)) as { sessionId?: unknown; model?: unknown; speaker?: unknown } | null;
    if (!body || typeof body.sessionId !== "string" || !body.sessionId) {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "BAD_VOICE_TTS", message: "sessionId is required" }, next_actions: [] }, 400);
    }
    const tts = sanitizeVoiceTtsConfig({ model: body.model, speaker: body.speaker });
    try {
      const voiceName = await resolveOwnedVoiceTarget(c.env.DB, c.get("identity"), body.sessionId);
      await rpc.command("VoiceThinkAgent.setTts", async () => (await getAgentByName(c.env.VoiceThinkAgent, voiceName)).setTts(tts));
    } catch {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "NOT_FOUND", message: "Session not found or not owned" }, next_actions: [] }, 404);
    }
    return c.json<ApiResponse>({ ok: true, command, result: { tts }, next_actions: [] });
  });

  app.post("/api/voice/desk", async (c) => {
    const command = "POST /api/voice/desk";
    const request = parseVoiceDeskRequest(await c.req.json().catch(() => null));
    if (!request) return c.json<ApiResponse>({ ok: false, command, error: { code: "BAD_VOICE_COMMAND", message: "kind must be approve or dismiss and card a number from 1 to 99" }, next_actions: [] }, 400);
    const email = c.get("identity").email;
    const board = await ownerDeskGet(c.env, email);
    const plan = planVoiceDeskAction(board, request.action, request.confirmed);
    if (!plan.ok) return c.json<ApiResponse>({ ok: false, command, error: { code: plan.code, message: plan.message }, next_actions: [] }, plan.code === "NOT_CONFIRMED" ? 428 : 409);
    const next = "remove" in plan.change
      ? await ownerDeskRemove(c.env, email, plan.cardId)
      : await ownerDeskUpsert(c.env, email, { ...board.cards.find((card) => card.id === plan.cardId), status: plan.change.status });
    return c.json<ApiResponse>({ ok: true, command, result: { board: next, receipt: { heard: request.heard, action: request.action, cardId: plan.cardId, title: plan.title } }, next_actions: [] });
  });

  app.post("/api/voice/realtime-sdp", async (c) => {
    const command = "POST /api/voice/realtime-sdp";
    const parsed = parseRealtimeSdpRequest(await c.req.json().catch(() => null));
    if (!parsed) {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "BAD_REALTIME_SDP", message: "sessionId, valid SDP offer, and a realtime voice model are required" }, next_actions: [] }, 400);
    }
    try {
      await resolveOwnedVoiceTarget(c.env.DB, c.get("identity"), parsed.sessionId);
    } catch {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "NOT_FOUND", message: "Session not found or not owned" }, next_actions: [] }, 404);
    }
    try {
      const gateway = gatewayConfig(c.env);
      const result = await exchangeRealtimeSdp(gateway, parsed);
      return c.json<ApiResponse>({ ok: true, command, result, next_actions: [] });
    } catch (error) {
      return c.json<ApiResponse>(
        { ok: false, command, error: { code: "REALTIME_SDP_FAILED", message: error instanceof Error ? error.message : String(error) }, next_actions: [] },
        502,
      );
    }
  });

  app.post("/api/voice/realtime-ask", async (c) => {
    const command = "POST /api/voice/realtime-ask";
    const parsed = parseRealtimeAskRequest(await c.req.json().catch(() => null));
    if (!parsed) {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "BAD_REALTIME_ASK", message: "sessionId and prompt are required" }, next_actions: [] }, 400);
    }
    const identity = c.get("identity");
    try {
      await resolveOwnedVoiceTarget(c.env.DB, identity, parsed.sessionId);
    } catch {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "NOT_FOUND", message: "Session not found or not owned" }, next_actions: [] }, 404);
    }
    try {
      const chat = await openPiChat(c.env, identity.email, parsed.sessionId);
      const submitted = await chat.submit(parsed.prompt);
      const outcome = await chat.wait(submitted.operationId);
      return c.json<ApiResponse>({
        ok: true,
        command,
        result: {
          status: outcome.status,
          text: outcome.text ?? outcome.reason ?? "Done.",
        },
        next_actions: [],
      });
    } catch (error) {
      return c.json<ApiResponse>(
        { ok: false, command, error: { code: "REALTIME_ASK_FAILED", message: error instanceof Error ? error.message : String(error) }, next_actions: [] },
        502,
      );
    }
  });
}
