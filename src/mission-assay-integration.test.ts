import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "./app-env";
import { buildAssaySandboxEnv, mintAssayRelayToken, verifyAssayRelayToken } from "./assay-relay";
import { ASSAY_EXPECTED_TOOLS, ASSAY_RETIRED_TOOLS, isTransientMcpDisconnectError } from "./connector-agent";
import { sqliteD1 } from "./fsm/sqlite-d1";
import {
  buildMissionTickPrompt,
  createMission,
  evaluateMissionProofReceipt,
  parseMissionProofReceipt,
  startMission,
  verifyAndCompleteMission,
  type MissionRow,
} from "./missions";
import { registerAssayRelayRoutes } from "./routes/assay-relay";
import { PUBLIC_SYSTEM } from "./system-prompt";
import type { Env } from "./types";

const DOCKERFILE = readFileSync(new URL("../Dockerfile", import.meta.url), "utf8");
const MIGRATION_0055 = readFileSync(new URL("../migrations/0055_missions.sql", import.meta.url), "utf8");
const MIGRATION_0056 = readFileSync(new URL("../migrations/0056_missions_parent_session.sql", import.meta.url), "utf8");
const OWNER = { email: "alice@example.com", sub: "alice" };

test("Sandbox Dockerfile installs git + bubblewrap cleanly and bootstraps bun/assay into /home/user/.local", () => {
  assert.match(DOCKERFILE, /\bgit\s+bubblewrap\b/);
  assert.match(DOCKERFILE, /ENV BUN_INSTALL=\/home\/user\/\.local/);
  assert.match(DOCKERFILE, /\/usr\/local\/bin\/myax-ensure-assay/);
  assert.match(DOCKERFILE, /command -v git.*command -v bwrap.*command -v bun/);
});

test("assay relay tokens sign, verify, expire, and proxy metered requests without exposing raw host secrets", async () => {
  const secret = "test-assay-relay-signing-secret-0123456789";
  const now = 1_750_000_000_000;
  const token = await mintAssayRelayToken(secret, OWNER.email, { ttlSecs: 300, missionId: "msn_demo1", nowMs: now });
  assert.match(token, /^mar1\./);

  const valid = await verifyAssayRelayToken(secret, token, now + 60_000);
  assert.equal(valid?.sub, OWNER.email);
  assert.equal(valid?.missionId, "msn_demo1");
  assert.equal(valid?.scope, "assay-relay");

  assert.equal(await verifyAssayRelayToken(secret, token, now + 301_000), null);
  assert.equal(await verifyAssayRelayToken("wrong-secret-0123456789abcdef", token, now + 10_000), null);
  assert.equal(await verifyAssayRelayToken(secret, `${token}tampered`, now + 10_000), null);

  const sandboxEnv = await buildAssaySandboxEnv(
    { BRIDGE_JWT_SECRET: secret, BRIDGE_BASE_URL: "https://my.example.com/" } as unknown as Partial<Env>,
    OWNER.email,
    { missionId: "msn_demo1" },
  );
  assert.equal(sandboxEnv.ASSAY_UPSTREAM_URL, "https://my.example.com/api/assay/relay");
  assert.ok(sandboxEnv.ASSAY_RELAY_TOKEN?.startsWith("mar1."));

  const app = new Hono<AppEnv>();
  registerAssayRelayRoutes(app);

  const dataPoints: unknown[] = [];
  const env = {
    BRIDGE_JWT_SECRET: secret,
    BRIDGE_BASE_URL: "https://my.example.com",
    LLM_GATEWAY_URL: "https://gateway.example.com",
    LLM_GATEWAY_TOKEN: "secret-host-gateway-token",
    LLM_GATEWAY_AUTH_HEADER: "x-gateway-auth",
    USAGE: {
      writeDataPoint(dp: unknown) {
        dataPoints.push(dp);
      },
    },
  } as unknown as Env;

  const unauthRes = await app.request("/api/assay/relay/v1/messages", { method: "POST", body: "{}" }, env);
  assert.equal(unauthRes.status, 401);

  const badPathToken = await mintAssayRelayToken(secret, OWNER.email, { ttlSecs: 300 });
  const badPathRes = await app.request(
    "/api/assay/relay/v1/admin",
    {
      method: "POST",
      headers: { Authorization: `Bearer ${badPathToken}` },
      body: "{}",
    },
    env,
  );
  assert.equal(badPathRes.status, 404);

  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedAuth = "";
  let capturedRelayHeader: string | null = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    capturedUrl = String(input);
    const headers = new Headers(init?.headers);
    capturedAuth = headers.get("x-gateway-auth") ?? "";
    capturedRelayHeader = headers.get("authorization");
    return new Response(JSON.stringify({ id: "msg_1", content: [{ type: "text", text: "ok" }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const okRes = await app.request(
      "/api/assay/relay/v1/messages",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${badPathToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ model: "claude-sonnet", messages: [] }),
      },
      env,
    );
    assert.equal(okRes.status, 200);
    assert.equal(capturedUrl, "https://gateway.example.com/v1/messages");
    assert.equal(capturedAuth, "secret-host-gateway-token");
    assert.equal(capturedRelayHeader, null);
    assert.equal(dataPoints.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("system prompt, mission tick prompt, connector reconnect, and assay proof receipts enforce Mode A vs Mode B cleanly", async () => {
  assert.match(PUBLIC_SYSTEM, /Missions, Spores & Assay/);
  assert.match(PUBLIC_SYSTEM, /Never run the assay CLI inside a Spore cell/);
  assert.match(PUBLIC_SYSTEM, /Mode A/);
  assert.match(PUBLIC_SYSTEM, /Mode B/);
  assert.match(PUBLIC_SYSTEM, /assay_dispatch_spore/);

  const dummyRow = {
    id: "msn_mode_test",
    owner_email: OWNER.email,
    title: "Mode Routing Check",
    north_star: "Verify Mode A vs Mode B",
    goal: "Route work cleanly",
    gate: "Assay receipt verified",
    proof: "assay_dispatch_spore",
    scope_json: "[]",
    status: "running",
    cadence_secs: 180,
    max_ticks: 10,
    ticks_used: 1,
    budget_usd: 5,
    spent_usd: 0,
    session_id: "sess-1",
    parent_session_id: "parent-1",
    schedule_id: "sch-1",
    last_decision_id: null,
    last_receipt: "",
    last_error: null,
    next_tick_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    completed_at: null,
  } as MissionRow;
  const tickPrompt = buildMissionTickPrompt(dummyRow, 2, "alarm");
  assert.match(tickPrompt, /NEVER run assay CLI inside a Spore cell/);
  assert.match(tickPrompt, /Mode A/);
  assert.match(tickPrompt, /Mode B/);
  assert.match(tickPrompt, /assay_lessons_match/);
  assert.match(tickPrompt, /chainDigest/);

  assert.deepEqual([...ASSAY_EXPECTED_TOOLS], [
    "assay_start",
    "assay_status",
    "assay_warden_check",
    "assay_lessons_match",
    "assay_dispatch_spore",
  ]);
  assert.equal(ASSAY_RETIRED_TOOLS.includes("accrete_run"), true);
  assert.equal(isTransientMcpDisconnectError(new Error("Streamable HTTP 404: Session not found for Mcp-Session-Id")), true);
  assert.equal(isTransientMcpDisconnectError(new Error("Invalid session")), true);

  const proofText = JSON.stringify({ winner: "spore-b", passed: true });
  const sha = createHash("sha256").update(proofText).digest("hex");
  const chainDigest = "a1b2c3d4e5f6071899aabbccddeeff00";

  const parsedReceipt = parseMissionProofReceipt({
    verifier: "assay",
    exitCode: 0,
    evidenceSha256: sha,
    chainDigest,
    kilnClean: true,
  });
  const okEval = await evaluateMissionProofReceipt(proofText, parsedReceipt);
  assert.equal(okEval.ok, true);
  assert.match(okEval.formattedOutput, /verifier=assay/);
  assert.match(okEval.formattedOutput, /chain=a1b2c3d4e5f60718/);
  assert.match(okEval.formattedOutput, /kiln=clean/);

  const badChain = await evaluateMissionProofReceipt(proofText, {
    verifier: "assay",
    exitCode: 0,
    chainDigest: "not-a-hex-digest",
  });
  assert.equal(badChain.ok, false);
  assert.match(badChain.reason ?? "", /chainDigest/);

  const badKiln = await evaluateMissionProofReceipt(proofText, {
    verifier: "assay",
    exitCode: 0,
    evidenceSha256: sha,
    kilnClean: false,
  });
  assert.equal(badKiln.ok, false);
  assert.match(badKiln.reason ?? "", /Kiln/);

  const db = sqliteD1(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      owner_email TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT 'New chat',
      status TEXT NOT NULL DEFAULT 'active',
      pinned INTEGER NOT NULL DEFAULT 0,
      amber INTEGER NOT NULL DEFAULT 0,
      pin_size TEXT NOT NULL DEFAULT 'small',
      engine TEXT NOT NULL DEFAULT 'pi',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    ${MIGRATION_0055}
    ${MIGRATION_0056}
  `);
  const env = { DB: db as unknown as D1Database } as unknown as Env;
  const mission = await createMission(env, OWNER.email, {
    title: "Mode A E2E Receipt Mission",
    goal: "Grade 2 candidate Spores via assay_dispatch_spore",
    gate: "Assay receipt verifies",
    proof: "assay_dispatch_spore",
  });
  await startMission(env, OWNER.email, mission.id, { scheduleAlarm: false });
  const done = await verifyAndCompleteMission(env, OWNER.email, mission.id, {
    passed: true,
    summary: "Promoted winning Spore diff via Assay",
    proofOutput: proofText,
    receipt: parsedReceipt,
  });
  assert.equal(done.status, "done");
});
