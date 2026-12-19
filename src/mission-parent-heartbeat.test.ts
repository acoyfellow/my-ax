import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "./app-env";
import { sqliteD1 } from "./fsm/sqlite-d1";
import {
  createMission,
  getMissionWithTicks,
  haltMission,
  missionWatchdogCadenceSecs,
  recordMissionTickOutcome,
  renderMissionBoardHtml,
  startMission,
  tickMission,
  verifyAndCompleteMission,
} from "./missions";
import { registerDecisionRoutes } from "./routes/decisions";
import { surfaceAmberDecision } from "./amber-hitl";
import { ASK_USER_TOOL } from "./tools";
import type { Env, ToolContext } from "./types";

const MIGRATION_0055 = readFileSync(new URL("../migrations/0055_missions.sql", import.meta.url), "utf8");
const MIGRATION_0056 = readFileSync(new URL("../migrations/0056_missions_parent_session.sql", import.meta.url), "utf8");
const OWNER = { email: "alice@example.com", sub: "alice" };

function createFullMissionEnv() {
  const schema = `
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      owner_email TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT 'New chat',
      name TEXT NOT NULL DEFAULT 'New chat',
      status TEXT NOT NULL DEFAULT 'active',
      pinned INTEGER NOT NULL DEFAULT 0,
      amber INTEGER NOT NULL DEFAULT 0,
      pin_size TEXT NOT NULL DEFAULT 'small',
      engine TEXT NOT NULL DEFAULT 'pi',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY,
      owner_email TEXT NOT NULL,
      session_id TEXT,
      status TEXT NOT NULL,
      title TEXT NOT NULL,
      task_summary TEXT NOT NULL DEFAULT '',
      bounds_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      dismissed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS run_events (
      run_id TEXT NOT NULL,
      event_id TEXT PRIMARY KEY,
      owner_email TEXT NOT NULL,
      ts TEXT NOT NULL,
      actor_json TEXT NOT NULL,
      type TEXT NOT NULL,
      data_json TEXT NOT NULL,
      evidence_json TEXT
    );
    CREATE TABLE IF NOT EXISTS attention_items (
      id TEXT PRIMARY KEY,
      owner_email TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      href TEXT NOT NULL DEFAULT '/',
      session_id TEXT,
      notification_tag TEXT,
      dedupe_key TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      seen_at TEXT
    );
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id TEXT PRIMARY KEY,
      owner_email TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      subscription_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS desk_board (
      owner_email TEXT PRIMARY KEY,
      board_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    ${MIGRATION_0055}
    ${MIGRATION_0056}
  `;
  const db = sqliteD1(schema);

  const scheduledAlarms: Array<{ id: string; cadenceSecs: number; missionId: string }> = [];
  const cancelledAlarms: string[] = [];
  const deskUpserts: unknown[] = [];

  const uaStub = {
    async __unsafe_ensureInitialized() {
      return undefined;
    },
    async setName() {
      return undefined;
    },
    async scheduleMissionAlarm(payload: { missionId: string; ownerEmail: string; cadenceSecs: number }) {
      const id = `sched_${scheduledAlarms.length + 1}_${payload.cadenceSecs}s`;
      scheduledAlarms.push({ id, cadenceSecs: payload.cadenceSecs, missionId: payload.missionId });
      return { id };
    },
    async cancelMissionAlarm(scheduleId: string) {
      cancelledAlarms.push(scheduleId);
      return true;
    },
    async announceDeskBoard(board: unknown) {
      deskUpserts.push(board);
    },
    async announceAttention() {
      return undefined;
    },
  };

  const env = {
    DB: db as unknown as D1Database,
    BRIDGE_BASE_URL: "https://my.example.com",
    USER_AGENT: {
      idFromName: () => ({ toString: () => "ua-alice" }),
      get: () => uaStub,
    },
  } as unknown as Env;

  return { env, scheduledAlarms, cancelledAlarms, deskUpserts };
}

test("mission waiting_decision routes to parentSessionId (never Desk), keeps watchdog DO alarm alive, and auto-resumes after answer", async () => {
  const { env, scheduledAlarms, cancelledAlarms, deskUpserts } = createFullMissionEnv();
  const parentSessionId = "parent-chat-origin-001";

  const created = await createMission(env, OWNER.email, {
    title: "Parent Chat Mission",
    goal: "Keep owner updated in originating chat",
    gate: "Owner answers and watchdog works",
    proof: "echo ok",
    cadenceSecs: 180,
    parentSessionId,
  });
  assert.equal(created.parentSessionId, parentSessionId);

  const running = await startMission(env, OWNER.email, created.id, { scheduleAlarm: true });
  assert.equal(running.status, "running");
  assert.equal(running.parentSessionId, parentSessionId);
  assert.ok(running.sessionId);
  assert.equal(running.sessionId, parentSessionId);
  assert.equal(scheduledAlarms.length, 1);
  assert.equal(scheduledAlarms[0]?.cadenceSecs, 180);

  const askCtx = {
    env,
    identity: OWNER,
    sessionId: running.sessionId,
    notifyOwner: async () => undefined,
  } as unknown as ToolContext;

  const askRes = JSON.parse(
    await ASK_USER_TOOL.execute(
      { question: "Proceed with Track 2 deploy?", options: ["Approve", "Hold"] },
      askCtx,
    ),
  ) as { ok: boolean; decisionId: string };
  assert.equal(askRes.ok, true);

  const waiting = await recordMissionTickOutcome(env, OWNER.email, created.id, {
    status: "waiting_decision",
    summary: "Waiting for Track 2 approval",
    decisionId: askRes.decisionId,
  });

  assert.equal(waiting.status, "waiting_decision");
  assert.equal(waiting.lastDecisionId, askRes.decisionId);
  assert.equal(
    waiting.decisionHref,
    `/?session=${encodeURIComponent(parentSessionId)}&decision=${encodeURIComponent(askRes.decisionId)}`,
  );

  const expectedWatchdogSecs = missionWatchdogCadenceSecs(180);
  assert.equal(expectedWatchdogSecs, 600);
  assert.equal(scheduledAlarms.length, 2);
  assert.equal(scheduledAlarms[1]?.cadenceSecs, expectedWatchdogSecs);
  assert.equal(waiting.scheduleId, scheduledAlarms[1]?.id);
  assert.ok(waiting.nextTickAt, "waiting_decision must keep nextTickAt alive for watchdog");
  assert.ok(cancelledAlarms.includes(scheduledAlarms[0]!.id));

  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("identity", OWNER);
    await next();
  });
  registerDecisionRoutes(app);

  const pendingRes = await app.request(
    `/api/decisions/pending?sessionId=${encodeURIComponent(parentSessionId)}`,
    {},
    env,
  );
  assert.equal(pendingRes.status, 200);
  const pendingJson = (await pendingRes.json()) as {
    ok: boolean;
    result: {
      decision: {
        id: string;
        href: string;
        inline?: boolean;
        options?: string[];
        missionId?: string | null;
      } | null;
    };
  };
  assert.equal(pendingJson.result.decision?.id, askRes.decisionId);
  assert.equal(pendingJson.result.decision?.inline, true);
  assert.deepEqual(pendingJson.result.decision?.options, ["Approve", "Hold"]);
  assert.equal(pendingJson.result.decision?.missionId, created.id);
  assert.equal(
    pendingJson.result.decision?.href,
    `/?session=${encodeURIComponent(parentSessionId)}&decision=${encodeURIComponent(askRes.decisionId)}`,
  );

  const boardData = await getMissionWithTicks(env, OWNER.email, created.id);
  assert.equal(boardData?.pendingDecision?.href, waiting.decisionHref);
  const html = renderMissionBoardHtml(boardData!.mission, boardData!.ticks, boardData!.pendingDecision);
  assert.match(html, /data-answer-decision-cta="1"/);
  assert.match(html, new RegExp(parentSessionId));

  const attentionRow = await env.DB.prepare(
    `SELECT kind, href, session_id FROM attention_items WHERE owner_email = ? ORDER BY created_at DESC LIMIT 1`,
  ).bind(OWNER.email).first<{ kind: string; href: string; session_id: string }>();
  assert.equal(attentionRow?.kind, "job.needs_input");
  assert.equal(attentionRow?.session_id, parentSessionId);
  assert.equal(attentionRow?.href, waiting.decisionHref);
  assert.equal(deskUpserts.length, 0);

  const watchdogTick = await tickMission(env, OWNER.email, created.id, "alarm", { dispatchTurn: false });
  assert.equal(watchdogTick.ok, true);
  assert.equal(watchdogTick.watchdog, true);
  assert.equal(watchdogTick.mission.status, "waiting_decision");
  assert.equal(watchdogTick.mission.ticksUsed, waiting.ticksUsed);
  assert.ok(watchdogTick.mission.scheduleId, "watchdog tick must preserve live alarm");

  await env.DB.prepare("UPDATE runs SET status = 'completed' WHERE id = ?").bind(askRes.decisionId).run();
  const resumedTick = await tickMission(env, OWNER.email, created.id, "alarm", { dispatchTurn: false });
  assert.equal(resumedTick.ok, true);
  assert.equal(resumedTick.mission.status, "running");
  assert.equal(resumedTick.mission.ticksUsed, waiting.ticksUsed + 1);

  const amberDecision = await surfaceAmberDecision(env, OWNER, running.sessionId, {
    programId: "prog-mission-no-desk",
    callName: "ask",
    question: "Approve amber step?",
    options: ["Yes", "No"],
  });
  assert.ok(amberDecision.decisionId);
  assert.equal(deskUpserts.length, 0, "Mission Amber decisions must never upsert to Desk");

  const done = await verifyAndCompleteMission(env, OWNER.email, created.id, {
    passed: true,
    summary: "All checks green",
    proofOutput: "10/10 PASS",
    receipt: { verifier: "test", exitCode: 0 },
  });
  assert.equal(done.status, "done");
  assert.equal(done.scheduleId, null);

  const doneAttention = await env.DB.prepare(
    `SELECT kind, href, session_id FROM attention_items WHERE owner_email = ? AND dedupe_key = ? LIMIT 1`,
  ).bind(OWNER.email, `mission:done:${created.id}`).first<{ kind: string; href: string; session_id: string }>();
  assert.equal(doneAttention?.kind, "job.complete");
  assert.equal(doneAttention?.session_id, parentSessionId);
  assert.equal(doneAttention?.href, `/?session=${encodeURIComponent(parentSessionId)}`);
});

test("halting a mission notifies parentSessionId", async () => {
  const { env } = createFullMissionEnv();
  const parentSessionId = "parent-chat-halt-002";
  const created = await createMission(env, OWNER.email, {
    title: "Halt Routing Mission",
    goal: "Test halt routing",
    gate: "Halts cleanly",
    proof: "echo ok",
    parentSessionId,
  });
  await startMission(env, OWNER.email, created.id, { scheduleAlarm: false });
  const halted = await haltMission(env, OWNER.email, created.id, "Budget cap reached", { notify: true });
  assert.equal(halted.status, "halted");
  assert.equal(halted.scheduleId, null);

  const haltAttention = await env.DB.prepare(
    `SELECT kind, href, session_id FROM attention_items WHERE owner_email = ? AND dedupe_key = ? LIMIT 1`,
  ).bind(OWNER.email, `mission:halt:${created.id}:0`).first<{ kind: string; href: string; session_id: string }>();
  assert.equal(haltAttention?.kind, "job.complete");
  assert.equal(haltAttention?.session_id, parentSessionId);
  assert.equal(haltAttention?.href, `/?session=${encodeURIComponent(parentSessionId)}`);
});
