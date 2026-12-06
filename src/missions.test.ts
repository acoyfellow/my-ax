import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "./app-env";
import {
  dcrRegistrationEndpoint,
  resolveUpstreamAuth,
  shouldAutoDcr,
  type Connector,
  type OAuthClientStore,
} from "./connectors";
import { sqliteD1 } from "./fsm/sqlite-d1";
import {
  budgetExhaustedReason,
  createMission,
  deleteMission,
  getMissionWithTicks,
  haltMission,
  listMissions,
  lockMissionContract,
  nextMissionStatus,
  recordMissionTickOutcome,
  renderMissionBoardHtml,
  startMission,
  tickMission,
  verifyAndCompleteMission,
} from "./missions";
import { registerMissionRoutes } from "./routes/missions";
import { resolveToolResultWidget } from "./ui/tool-result-widgets";
import type { Env } from "./types";

const MIGRATION_0055 = readFileSync(new URL("../migrations/0055_missions.sql", import.meta.url), "utf8");
const OWNER_A = { email: "alice@example.com", sub: "alice" };
const OWNER_B = { email: "bob@example.com", sub: "bob" };

function createMissionTestEnv() {
  const schema = `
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
  `;
  const db = sqliteD1(schema);
  const env = { DB: db as unknown as D1Database } as unknown as Env;
  return { db, env };
}

test("mission FSM enforces valid transitions and terminal done state", () => {
  assert.equal(nextMissionStatus("draft", "lock"), "armed");
  assert.equal(nextMissionStatus("draft", "start"), null);
  assert.equal(nextMissionStatus("armed", "start"), "running");
  assert.equal(nextMissionStatus("running", "request_decision"), "waiting_decision");
  assert.equal(nextMissionStatus("waiting_decision", "resume"), "running");
  assert.equal(nextMissionStatus("running", "verify_pass"), "done");
  assert.equal(nextMissionStatus("done", "start"), null);
  assert.equal(nextMissionStatus("done", "halt"), null);
  assert.equal(nextMissionStatus("done", "lock"), null);
});

test("mission budget and tick exhaustion guards fail closed", () => {
  assert.equal(budgetExhaustedReason({ ticks_used: 3, max_ticks: 10, spent_usd: 1.5, budget_usd: 5 }), null);
  assert.match(budgetExhaustedReason({ ticks_used: 10, max_ticks: 10, spent_usd: 1.5, budget_usd: 5 }) ?? "", /Tick budget/);
  assert.match(budgetExhaustedReason({ ticks_used: 3, max_ticks: 10, spent_usd: 5.0, budget_usd: 5 }) ?? "", /Cost budget/);
});

test("mission full D1 lifecycle, owner isolation, verification gate, and cleanup", async () => {
  const { env } = createMissionTestEnv();

  const draft = await createMission(env, OWNER_A.email, {
    title: "Ship Cloud Terraloop",
    northStar: "Move loops off laptop",
    cadenceSecs: 60,
    maxTicks: 2,
    budgetUsd: 2.5,
  });
  assert.equal(draft.status, "draft");

  await assert.rejects(() => startMission(env, OWNER_A.email, draft.id, { scheduleAlarm: false }), /Lock mission contract/);

  const armed = await lockMissionContract(env, OWNER_A.email, draft.id, {
    goal: "All checks pass live",
    gate: "10/10 golden paths pass",
    proof: "npm run verify:golden-paths",
    scope: ["/repo/my-ax"],
  });
  assert.equal(armed.status, "armed");
  assert.deepEqual(armed.scope, ["/repo/my-ax"]);

  assert.equal(await getMissionWithTicks(env, OWNER_B.email, draft.id), null);
  assert.equal((await listMissions(env, OWNER_B.email)).length, 0);

  const running = await startMission(env, OWNER_A.email, draft.id, { scheduleAlarm: false });
  assert.equal(running.status, "running");
  assert.ok(running.sessionId);

  const tick1 = await tickMission(env, OWNER_A.email, draft.id, "manual", { dispatchTurn: false });
  assert.equal(tick1.ok, true);
  assert.equal(tick1.mission.ticksUsed, 1);
  assert.equal(tick1.tick?.tickNumber, 1);

  const waiting = await recordMissionTickOutcome(env, OWNER_A.email, draft.id, {
    status: "waiting_decision",
    summary: "Need approval for prod deploy",
    costUsd: 0.4,
  });
  assert.equal(waiting.status, "waiting_decision");
  assert.equal(waiting.spentUsd, 0.4);

  const resumed = await startMission(env, OWNER_A.email, draft.id, { scheduleAlarm: false });
  assert.equal(resumed.status, "running");

  const tick2 = await tickMission(env, OWNER_A.email, draft.id, "alarm", { dispatchTurn: false });
  assert.equal(tick2.ok, true);
  assert.equal(tick2.mission.ticksUsed, 2);

  const tick3 = await tickMission(env, OWNER_A.email, draft.id, "alarm", { dispatchTurn: false });
  assert.equal(tick3.ok, false);
  assert.equal(tick3.halted, true);
  assert.equal(tick3.mission.status, "halted");

  await assert.rejects(
    () => verifyAndCompleteMission(env, OWNER_A.email, draft.id, { passed: true, summary: "done", proofOutput: "" }),
    /non-empty proofOutput/,
  );

  const done = await verifyAndCompleteMission(env, OWNER_A.email, draft.id, {
    passed: true,
    summary: "All 10 golden paths green",
    proofOutput: "PASS 10/10",
  });
  assert.equal(done.status, "done");
  assert.ok(done.completedAt);

  await assert.rejects(() => haltMission(env, OWNER_A.email, draft.id, "late"), /already done/);

  const full = await getMissionWithTicks(env, OWNER_A.email, draft.id);
  assert.equal(full?.ticks.length, 2);
  assert.equal(await deleteMission(env, OWNER_B.email, draft.id), false);
  assert.equal(await deleteMission(env, OWNER_A.email, draft.id), true);
  assert.equal(await getMissionWithTicks(env, OWNER_A.email, draft.id), null);
});

test("mission routes, board HTML XSS escaping, and inline widget projection", async () => {
  const { env } = createMissionTestEnv();
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("identity", OWNER_A);
    await next();
  });
  registerMissionRoutes(app);

  const createRes = await app.request(
    "/api/missions",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "Mission <script>alert(1)</script>",
        goal: "Ship safely",
        gate: "Tests pass",
        proof: "npm test",
      }),
    },
    env,
  );
  assert.equal(createRes.status, 201);
  const createdBody = (await createRes.json()) as { result: { mission: { id: string; boardUrl: string } } };
  const missionId = createdBody.result.mission.id;

  const boardRes = await app.request(createdBody.result.mission.boardUrl, {}, env);
  assert.equal(boardRes.status, 200);
  const html = await boardRes.text();
  assert.ok(!html.includes("<script>alert(1)</script>"));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));

  const widget = resolveToolResultWidget(JSON.stringify({ ok: true, kind: "mission", mission: createdBody.result.mission }));
  assert.equal(widget?.kind, "mission-card");
  if (widget?.kind === "mission-card") {
    assert.equal(widget.id, missionId);
    assert.equal(widget.boardUrl, `/missions/${missionId}/board`);
  }

  const htmlDirect = renderMissionBoardHtml(
    {
      id: "msn_test00001",
      title: "<b>Title</b>",
      northStar: "ns",
      goal: "g",
      gate: "gt",
      proof: "p",
      scope: ["<bad>"],
      status: "armed",
      cadenceSecs: 180,
      maxTicks: 10,
      ticksUsed: 0,
      budgetUsd: 5,
      spentUsd: 0,
      sessionId: null,
      scheduleId: null,
      lastDecisionId: null,
      lastReceipt: "",
      lastError: null,
      nextTickAt: null,
      boardUrl: "/missions/msn_test00001/board",
      createdAt: "2026-12-06T00:00:00.000Z",
      updatedAt: "2026-12-06T00:00:00.000Z",
      completedAt: null,
    },
    [],
  );
  assert.ok(!htmlDirect.includes("<b>Title</b>"));
  assert.ok(htmlDirect.includes("&lt;b&gt;Title&lt;/b&gt;"));
});

test("zero-auth open MCP connectors resolve empty headers without OAuth or DCR", async () => {
  const openConnector: Connector = {
    id: "amber",
    upstream: "https://amber.customer0.dev/mcp",
    description: "Amber durable scripts",
    shape: "mcp",
    auth: { kind: "none" },
  };
  assert.equal(shouldAutoDcr(openConnector), false);
  assert.equal(dcrRegistrationEndpoint(openConnector), null);

  let tokenLookupCalled = false;
  const stubStore = {
    async getValidAccessToken() {
      tokenLookupCalled = true;
      return null;
    },
  } as unknown as OAuthClientStore;

  const headers = await resolveUpstreamAuth(openConnector, OWNER_A, stubStore);
  assert.equal(tokenLookupCalled, false);
  assert.equal(headers.get("Authorization"), null);
});
