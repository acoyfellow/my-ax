import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sqliteD1 } from "./fsm/sqlite-d1";
import {
  budgetExhaustedReason,
  buildMissionTickPrompt,
  createMission,
  lockMissionContract,
  renderMissionBoardHtml,
  scanDueMissions,
  startMission,
  tickMission,
  type MissionRow,
} from "./missions";
import type { Env } from "./types";

const MIGRATION_0055 = readFileSync(new URL("../migrations/0055_missions.sql", import.meta.url), "utf8");
const MIGRATION_0056 = readFileSync(new URL("../migrations/0056_missions_parent_session.sql", import.meta.url), "utf8");
const OWNER = "alice@example.com";

function makeDb() {
  return sqliteD1(`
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
}

test("budgetUsd and maxTicks are optional by default for durable missions, while explicit caps still halt", async () => {
  assert.equal(budgetExhaustedReason({ ticks_used: 9999, max_ticks: 0, spent_usd: 999.99, budget_usd: 0 }), null);
  assert.equal(budgetExhaustedReason({ ticks_used: 9999, max_ticks: null, spent_usd: 999.99, budget_usd: null }), null);
  assert.match(budgetExhaustedReason({ ticks_used: 5, max_ticks: 5, spent_usd: 0, budget_usd: 0 }) ?? "", /Tick budget/);
  assert.match(budgetExhaustedReason({ ticks_used: 1, max_ticks: 0, spent_usd: 12.5, budget_usd: 10 }) ?? "", /Cost budget/);

  const db = makeDb();
  const env = { DB: db as unknown as D1Database } as unknown as Env;
  const mission = await createMission(env, OWNER, {
    title: "Durable On-Call Daemon",
    goal: "Watch prod health forever",
    gate: "Owner halts or declares complete",
    proof: "healthcheck green",
  });
  assert.equal(mission.budgetUsd, null);
  assert.equal(mission.maxTicks, null);

  const capped = await lockMissionContract(env, OWNER, mission.id, { budgetUsd: 15, maxTicks: 50 });
  assert.equal(capped.budgetUsd, 15);
  assert.equal(capped.maxTicks, 50);

  const uncappedAgain = await lockMissionContract(env, OWNER, mission.id, { budgetUsd: null, maxTicks: null });
  assert.equal(uncappedAgain.budgetUsd, null);
  assert.equal(uncappedAgain.maxTicks, null);

  await startMission(env, OWNER, mission.id, { scheduleAlarm: false });
  await db.prepare(`UPDATE missions SET spent_usd = 125.0, ticks_used = 250 WHERE id = ?`).bind(mission.id).run();
  const tickRes = await tickMission(env, OWNER, mission.id, "manual", { dispatchTurn: false });
  assert.equal(tickRes.ok, true);
  assert.equal(tickRes.halted, undefined);
  assert.equal(tickRes.mission.status, "running");
  assert.equal(tickRes.mission.ticksUsed, 251);

  const row = await db.prepare(`SELECT * FROM missions WHERE id = ?`).bind(mission.id).first<MissionRow>();
  assert.ok(row);
  const prompt = buildMissionTickPrompt(row, 252, "alarm");
  assert.match(prompt, /252 \(durable\)/);
  assert.match(prompt, /no budget cap/);
});

test("missions live inside their originating chat thread instead of spawning a duplicate thread", async () => {
  const db = makeDb();
  const env = { DB: db as unknown as D1Database } as unknown as Env;
  const chatThreadId = "thread-owner-chat-1";

  const mission = await createMission(env, OWNER, {
    title: "In-Thread Mission",
    goal: "Run inside this chat",
    gate: "Done",
    proof: "green",
    parentSessionId: chatThreadId,
  });
  assert.equal(mission.sessionId, chatThreadId);
  assert.equal(mission.parentSessionId, chatThreadId);

  const started = await startMission(env, OWNER, mission.id, { scheduleAlarm: false });
  assert.equal(started.sessionId, chatThreadId);

  const sessions = await db.prepare(`SELECT id FROM sessions`).bind().all<{ id: string }>();
  assert.equal((sessions.results ?? []).length, 0);
});

test("board omits Open Thread and Refresh buttons, shows durable/no-cap state, and auto-syncs live", () => {
  const html = renderMissionBoardHtml(
    {
      id: "msn_board_live",
      title: "Live Durable Mission",
      northStar: "Stay alive",
      goal: "Continuous checks",
      gate: "All green",
      proof: "check",
      contractLocked: true,
      scope: [],
      status: "running",
      cadenceSecs: 180,
      maxTicks: null,
      ticksUsed: 7,
      budgetUsd: null,
      spentUsd: 1.42,
      sessionId: "thread-1",
      parentSessionId: "thread-1",
      scheduleId: "sch-1",
      lastDecisionId: null,
      decisionHref: null,
      lastReceipt: "All green",
      lastError: null,
      nextTickAt: new Date(Date.now() + 60_000).toISOString(),
      boardUrl: "/missions/msn_board_live/board",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      completedAt: null,
    },
    [],
  );

  assert.doesNotMatch(html, /Open Thread/);
  assert.doesNotMatch(html, />Refresh</);
  assert.match(html, /durable/);
  assert.match(html, /no cap/);
  assert.match(html, /Heartbeat · every 180s/);
  assert.match(html, /syncBoard/);
});

test("forced heartbeat re-arms dropped DO alarms and beats stalled active missions with null next_tick_at", async () => {
  const db = makeDb();
  const liveAlarms = new Set<string>();
  const wakeups: string[] = [];
  let seq = 0;

  const userAgentStub = {
    async __unsafe_ensureInitialized() {
      return undefined;
    },
    async setName() {
      return undefined;
    },
    async scheduleMissionAlarm(payload: { missionId: string; ownerEmail: string; cadenceSecs: number }) {
      seq += 1;
      const id = `alarm_${seq}`;
      liveAlarms.add(id);
      return { id };
    },
    async scheduleMissionWakeup(payload: { missionId: string; ownerEmail: string; delaySecs?: number }) {
      wakeups.push(payload.missionId);
      return { id: `wake_${wakeups.length}` };
    },
    async ensureMissionAlarm(payload: { missionId: string; ownerEmail: string; cadenceSecs: number; currentScheduleId?: string | null }) {
      if (payload.currentScheduleId && liveAlarms.has(payload.currentScheduleId)) {
        return { id: payload.currentScheduleId, rearmed: false };
      }
      seq += 1;
      const id = `alarm_${seq}`;
      liveAlarms.add(id);
      return { id, rearmed: true };
    },
    async cancelMissionAlarm(id: string) {
      return liveAlarms.delete(id);
    },
  };

  const env = {
    DB: db as unknown as D1Database,
    USER_AGENT: {
      idFromName: () => "ua-id",
      get: () => userAgentStub,
    },
  } as unknown as Env;

  const mission = await createMission(env, OWNER, {
    title: "Self-Healing Heartbeat Mission",
    goal: "Never go dark",
    gate: "Verified",
    proof: "green",
    parentSessionId: "thread-hb",
  });
  const started = await startMission(env, OWNER, mission.id);
  assert.equal(started.scheduleId, "alarm_1");
  assert.deepEqual(wakeups, [mission.id]);

  liveAlarms.clear();
  await db.prepare(`UPDATE missions SET next_tick_at = NULL WHERE id = ?`).bind(mission.id).run();

  const scan = await scanDueMissions(env);
  assert.equal(scan.checked, 1);
  assert.equal(scan.rearmed, 1);
  assert.equal(scan.ticked, 1);

  const healed = await db.prepare(`SELECT schedule_id, next_tick_at, ticks_used FROM missions WHERE id = ?`).bind(mission.id).first<{
    schedule_id: string | null;
    next_tick_at: string | null;
    ticks_used: number;
  }>();
  assert.equal(healed?.schedule_id, "alarm_2");
  assert.ok(healed?.next_tick_at);
  assert.equal(healed?.ticks_used, 1);
});
