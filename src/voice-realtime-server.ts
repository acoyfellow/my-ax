import { openaiGatewayBaseUrl, openaiGatewayHeaders } from "./pi-engine/gateway-models";
import { findVoiceTtsModel, isRealtimeVoiceModel, sanitizeVoiceTtsConfig, type VoiceTtsGatewayConfig } from "./voice-tts";
export { buildRealtimeSessionUpdate } from "./voice-realtime-session";

export const OPENAI_REALTIME_CALLS_URL = "https://api.openai.com/v1/realtime/calls";
const MAX_SDP_BYTES = 64 * 1024;
const MAX_PROMPT_CHARS = 16_000;

export type RealtimeSdpRequest = {
  sessionId: string;
  sdp: string;
  model: string;
  upstreamModel: string;
  voice: string;
};

export type RealtimeAskRequest = {
  sessionId: string;
  prompt: string;
};

export type RealtimeSdpResult = {
  answerSdp: string;
  model: string;
  voice: string;
  expiresAt: number | null;
};

export function parseRealtimeSdpRequest(raw: unknown): RealtimeSdpRequest | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as { sessionId?: unknown; sdp?: unknown; model?: unknown; voice?: unknown };
  const sessionId = typeof record.sessionId === "string" ? record.sessionId.trim() : "";
  const sdp = typeof record.sdp === "string" ? record.sdp : "";
  const requestedModel = typeof record.model === "string" ? record.model.trim() : "";
  if (!sessionId || !sdp || sdp.length > MAX_SDP_BYTES || !sdp.startsWith("v=0")) return null;
  if (!isRealtimeVoiceModel(requestedModel)) return null;
  const option = findVoiceTtsModel(requestedModel);
  if (!option?.upstreamModel) return null;
  const sanitized = sanitizeVoiceTtsConfig({ model: option.id, speaker: record.voice });
  return {
    sessionId,
    sdp,
    model: sanitized.model,
    upstreamModel: option.upstreamModel,
    voice: sanitized.speaker,
  };
}

export function parseRealtimeAskRequest(raw: unknown): RealtimeAskRequest | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as { sessionId?: unknown; prompt?: unknown };
  const sessionId = typeof record.sessionId === "string" ? record.sessionId.trim() : "";
  const prompt = typeof record.prompt === "string" ? record.prompt.trim() : "";
  if (!sessionId || !prompt || prompt.length > MAX_PROMPT_CHARS) return null;
  return { sessionId, prompt };
}

function extractEphemeralSecret(payload: unknown): { value: string; expiresAt: number | null } | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as {
    value?: unknown;
    expires_at?: unknown;
    client_secret?: { value?: unknown; expires_at?: unknown };
  };
  const direct = typeof record.value === "string" ? record.value.trim() : "";
  if (direct) {
    return {
      value: direct,
      expiresAt: typeof record.expires_at === "number" ? record.expires_at : null,
    };
  }
  const nested = typeof record.client_secret?.value === "string" ? record.client_secret.value.trim() : "";
  if (nested) {
    return {
      value: nested,
      expiresAt: typeof record.client_secret?.expires_at === "number" ? record.client_secret.expires_at : null,
    };
  }
  return null;
}

export async function exchangeRealtimeSdp(
  gateway: VoiceTtsGatewayConfig,
  params: Pick<RealtimeSdpRequest, "sdp" | "model" | "upstreamModel" | "voice">,
  fetchFn: typeof fetch = fetch,
): Promise<RealtimeSdpResult> {
  const baseUrl = openaiGatewayBaseUrl(gateway.baseURL);
  const authHeaders = openaiGatewayHeaders(gateway.headers);
  const secretRes = await fetchFn(`${baseUrl}/realtime/client_secrets`, {
    method: "POST",
    headers: {
      ...authHeaders,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      session: {
        type: "realtime",
        model: params.upstreamModel,
        audio: { output: { voice: params.voice } },
      },
    }),
  });
  if (!secretRes.ok) {
    const detail = (await secretRes.text().catch(() => "")).slice(0, 240);
    throw new Error(`Realtime secret failed (HTTP ${secretRes.status})${detail ? `: ${detail}` : ""}`);
  }
  const secretPayload = await secretRes.json().catch(() => null);
  const secret = extractEphemeralSecret(secretPayload);
  if (!secret) {
    throw new Error("Realtime secret response did not include an ephemeral token");
  }

  const gatewayCallsUrl = `${baseUrl}/realtime/calls`;
  let sdpRes = await fetchFn(gatewayCallsUrl, {
    method: "POST",
    headers: {
      ...authHeaders,
      Authorization: `Bearer ${secret.value}`,
      "Content-Type": "application/sdp",
    },
    body: params.sdp,
  });

  if (sdpRes.status === 404 || sdpRes.status === 405 || sdpRes.status === 501) {
    sdpRes = await fetchFn(OPENAI_REALTIME_CALLS_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret.value}`,
        "Content-Type": "application/sdp",
      },
      body: params.sdp,
    });
  }

  if (!sdpRes.ok) {
    const detail = (await sdpRes.text().catch(() => "")).slice(0, 240);
    throw new Error(`Realtime SDP exchange failed (HTTP ${sdpRes.status})${detail ? `: ${detail}` : ""}`);
  }

  const answerSdp = await sdpRes.text();
  if (!answerSdp.trim().startsWith("v=0")) {
    throw new Error("Realtime SDP answer was empty or invalid");
  }

  return {
    answerSdp,
    model: params.model,
    voice: params.voice,
    expiresAt: secret.expiresAt,
  };
}
