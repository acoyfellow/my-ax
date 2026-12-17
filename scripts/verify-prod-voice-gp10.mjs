import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

function argValue(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : "";
}

function resolveAccessToken(baseUrl) {
  const fromEnv = (process.env.MYAX_VERIFY_TOKEN || "").trim();
  if (fromEnv) return fromEnv;
  try {
    return execFileSync("cloudflared", ["access", "token", `-app=${baseUrl}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

async function main() {
  const rawUrl = argValue("--url") || process.env.MYAX_VERIFY_URL || "";
  if (!rawUrl) {
    console.error("Usage: node scripts/verify-prod-voice-gp10.mjs --url https://your-host");
    process.exit(2);
  }
  const baseUrl = rawUrl.replace(/\/+$/, "");
  const origin = new URL(baseUrl).origin;
  const token = resolveAccessToken(baseUrl);
  if (!token) {
    console.error(`FAIL [GP-10]: No Cloudflare Access token available for ${baseUrl}.`);
    process.exit(1);
  }

  async function api(path, init = {}) {
    const headers = new Headers(init.headers || {});
    if (!headers.has("cf-access-token")) headers.set("cf-access-token", token);
    if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
    if (init.method && init.method !== "GET" && init.method !== "HEAD" && !headers.has("origin")) {
      headers.set("origin", origin);
    }
    const res = await fetch(`${baseUrl}${path}`, { ...init, headers, redirect: "follow" });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, text, json };
  }

  const probeTag = `gp10Voice_${Date.now()}`;
  let probeSessionId = "";

  try {
    const piModels = await api("/api/pi/models");
    assert.equal(piModels.status, 200, `GET /api/pi/models failed: ${piModels.status}`);
    const piIds = (piModels.json?.result?.models ?? []).map((m) => m.id);
    for (const expected of [
      "gpt-6.3-astra",
      "gpt-6.2-astra",
      "gpt-6.2-sol",
      "gpt-6.1-sol",
      "gpt-6.1-terra",
      "claude-opus-5-5",
      "claude-sonnet-5-5",
      "claude-haiku-5-5",
      "claude-fable-5-2",
      "gemini-4-argon",
      "gemini-4-carbon",
      "gemini-4-hydrogen",
      "gemini-4-neon",
    ]) {
      assert.ok(piIds.includes(expected), `${expected} missing from /api/pi/models`);
    }

    const ttsCatalog = await api("/api/voice/tts");
    assert.equal(ttsCatalog.status, 200, `GET /api/voice/tts failed: ${ttsCatalog.status}`);
    const ttsIds = (ttsCatalog.json?.result?.models ?? []).map((m) => m.id);
    assert.equal(ttsIds.length, 8, `Expected 8 TTS models, got ${ttsIds.length}`);
    for (const id of [
      "@cf/deepgram/aura-2-en",
      "openai/gpt-4o-mini-tts",
      "openai/tts-1",
      "gemini-4-live",
      "gemini-4-live-translate",
      "@cf/myshell-ai/melotts",
      "@cf/deepgram/aura-2-es",
      "@cf/deepgram/aura-1",
    ]) {
      assert.ok(ttsIds.includes(id), `${id} missing from /api/voice/tts`);
    }

    const created = await api("/api/sessions", {
      method: "POST",
      body: JSON.stringify({ title: probeTag }),
    });
    assert.ok(created.status === 200 || created.status === 201, `POST /api/sessions failed: ${created.status}`);
    probeSessionId = created.json?.result?.sessionId ?? created.json?.result?.session?.id ?? created.json?.result?.id ?? "";
    assert.ok(probeSessionId, `Missing session id in ${created.text.slice(0, 200)}`);

    const setTts = await api("/api/voice/tts", {
      method: "POST",
      body: JSON.stringify({
        sessionId: probeSessionId,
        model: "@cf/deepgram/aura-2-en",
        speaker: "luna",
      }),
    });
    assert.equal(setTts.status, 200, `POST /api/voice/tts failed: ${setTts.status}`);

    const setLayers = await api("/api/voice/layers", {
      method: "POST",
      body: JSON.stringify({
        sessionId: probeSessionId,
        layers: ["clef-2-router"],
      }),
    });
    assert.equal(setLayers.status, 200, `POST /api/voice/layers failed: ${setLayers.status}`);

    console.log(
      `PASS GP-10 Voice Phone Call & AI Gateway Catalog — pi_models=${piIds.length} astra63=ok tts_models=${ttsIds.length} clef2_layers=200`,
    );
  } finally {
    if (probeSessionId) {
      await api(`/api/sessions/${probeSessionId}`, { method: "DELETE" }).catch(() => {});
    }
  }

  const sessions = await api("/api/sessions");
  assert.equal(sessions.text.includes(probeTag), false, "Leftover GP-10 probe session found");
  console.log(`[verify-prod-voice-gp10] PASS against ${baseUrl}`);
}

main().catch((err) => {
  console.error(`[verify-prod-voice-gp10] FAILED: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
