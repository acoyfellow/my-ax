import assert from "node:assert/strict";
import test from "node:test";
import {
  OPENAI_REALTIME_CALLS_URL,
  buildRealtimeSessionUpdate,
  exchangeRealtimeSdp,
  parseRealtimeAskRequest,
  parseRealtimeSdpRequest,
} from "./voice-realtime-server";

test("parseRealtimeSdpRequest allows only openai-realtime models and valid SDP", () => {
  const valid = parseRealtimeSdpRequest({
    sessionId: "sess-1",
    sdp: "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n",
    model: "openai/gpt-live-1.2",
    voice: "sage",
  });
  assert.deepEqual(valid, {
    sessionId: "sess-1",
    sdp: "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n",
    model: "openai/gpt-live-1.2",
    upstreamModel: "gpt-live-1.2",
    voice: "sage",
  });

  const mini = parseRealtimeSdpRequest({
    sessionId: "sess-1",
    sdp: "v=0\r\n",
    model: "openai/gpt-realtime-2.1-mini",
    voice: "unknown-voice",
  });
  assert.equal(mini?.upstreamModel, "gpt-realtime-2.1-mini");
  assert.equal(mini?.voice, "coral");

  assert.equal(parseRealtimeSdpRequest({ sessionId: "sess-1", sdp: "v=0\r\n", model: "@cf/deepgram/aura-2-en" }), null);
  assert.equal(parseRealtimeSdpRequest({ sessionId: "sess-1", sdp: "not-sdp", model: "openai/gpt-live-1.2" }), null);
  assert.equal(parseRealtimeSdpRequest({ sessionId: "", sdp: "v=0\r\n", model: "openai/gpt-live-1.2" }), null);
});

test("parseRealtimeAskRequest trims and bounds prompt", () => {
  assert.deepEqual(parseRealtimeAskRequest({ sessionId: "sess-1", prompt: "  check my jobs  " }), {
    sessionId: "sess-1",
    prompt: "check my jobs",
  });
  assert.equal(parseRealtimeAskRequest({ sessionId: "sess-1", prompt: "   " }), null);
  assert.equal(parseRealtimeAskRequest({ sessionId: "", prompt: "hi" }), null);
});

test("exchangeRealtimeSdp mints ephemeral secret and falls back to OpenAI direct calls endpoint on 404", async () => {
  const calls: Array<{ url: string; auth: string | null; access: string | null; contentType: string | null }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      auth: headers.get("authorization"),
      access: headers.get("cf-access-token"),
      contentType: headers.get("content-type"),
    });
    if (url.endsWith("/realtime/client_secrets")) {
      return Response.json({ value: "ek_test_123", expires_at: 1_900_000_000 });
    }
    if (url.startsWith("https://gw.example/openai/realtime/calls")) {
      return new Response("not found", { status: 404 });
    }
    if (url === OPENAI_REALTIME_CALLS_URL) {
      return new Response("v=0\r\ns=answer\r\n", { status: 201, headers: { "Content-Type": "application/sdp" } });
    }
    return new Response("unexpected", { status: 500 });
  };

  const result = await exchangeRealtimeSdp(
    { baseURL: "https://gw.example/openai", headers: { authorization: "Bearer gw-secret" } },
    { sdp: "v=0\r\ns=offer\r\n", model: "openai/gpt-live-1.2", upstreamModel: "gpt-live-1.2", voice: "coral" },
    fakeFetch,
  );

  assert.equal(result.answerSdp, "v=0\r\ns=answer\r\n");
  assert.equal(result.model, "openai/gpt-live-1.2");
  assert.equal(result.voice, "coral");
  assert.equal(result.expiresAt, 1_900_000_000);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, "https://gw.example/openai/realtime/client_secrets");
  assert.equal(calls[0].access, "gw-secret");
  assert.equal(calls[2].url, OPENAI_REALTIME_CALLS_URL);
  assert.equal(calls[2].auth, "Bearer ek_test_123");
  assert.equal(calls[2].contentType, "application/sdp");
});

test("buildRealtimeSessionUpdate wires ask_agent tool and voice", () => {
  const payload = buildRealtimeSessionUpdate("sage");
  assert.equal(payload.type, "session.update");
  assert.equal(payload.session.audio.output.voice, "sage");
  assert.equal(payload.session.tools[0].name, "ask_agent");
});
