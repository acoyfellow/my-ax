import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  createMission,
  getMissionWithTicks,
  haltMission,
  listMissions,
  lockMissionContract,
  recordMissionTickOutcome,
  startMission,
  tickMission,
} from "./missions";
import type { Env } from "./types";

const OWNER = "jordan@example.com";

function createD1FromSqlite(db: DatabaseSync): D1Database {
  const wrap = (sql: string, params: unknown[] = []) => ({
    bind: (...next: unknown[]) => wrap(sql, next),
    async first<T = Record<string, unknown>>() {
      const row = db.prepare(sql).get(...(params as [])) as T | undefined;
      return row ?? null;
    },
    async all<T = Record<string, unknown>>() {
      const results = db.prepare(sql).all(...(params as [])) as T[];
      return { results, success: true, meta: {} };
    },
    async run() {
      const info = db.prepare(sql).run(...(params as []));
      return { success: true, meta: { changes: Number(info.changes ?? 0) } };
    },
  });
  return {
    prepare: (sql: string) => wrap(sql),
    async batch(stmts: Array<{ run(): Promise<unknown> }>) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  } as unknown as D1Database;
}

function createMissionSpanEnv(includeBaselineMigration = true): { env: Env; db: DatabaseSync } {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(join(process.cwd(), "migrations/0055_missions.sql"), "utf8"));
  db.exec(readFileSync(join(process.cwd(), "migrations/0056_missions_parent_session.sql"), "utf8"));
  if (includeBaselineMigration) {
    db.exec(readFileSync(join(process.cwd(), "migrations/0057_missions_baseline_spend.sql"), "utf8"));
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS pi_spans (
      span_id TEXT PRIMARY KEY,
      owner_email TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      started_ms INTEGER NOT NULL,
      cost_usd REAL
    );
  `);
  return { env: { DB: createD1FromSqlite(db) } as unknown as Env, db };
}

function insertSpan(db: DatabaseSync, id: string, chatId: string, startedMs: number, costUsd: number): void {
  db.prepare(
    `INSERT INTO pi_spans (span_id, owner_email, chat_id, started_ms, cost_usd) VALUES (?, ?, ?, ?, ?)`,
  ).run(id, OWNER, chatId, startedMs, costUsd);
}

test("new mission inside pre-existing expensive chat starts at $0.00 spend and tracks only incremental post-start spend", async () => {
  const { env, db } = createMissionSpanEnv(true);
  const sharedChatId = "sess-existing-chat";
  const now = Date.now();

  insertSpan(db, "sp_hist_1", sharedChatId, now - 3_600_000, 6.25);
  insertSpan(db, "sp_hist_2", sharedChatId, now - 10_000, 2.2329);

  const created = await createMission(env, OWNER, {
    title: "Shared Chat Mission",
    goal: "Complete work inside existing thread",
    gate: "All tests pass",
    proof: "npm test",
    budgetUsd: 5.0,
    maxTicks: 10,
    sessionId: sharedChatId,
    parentSessionId: sharedChatId,
  });
  assert.equal(created.status, "armed");
  assert.equal(created.spentUsd, 0);
  assert.equal(created.ticksUsed, 0);

  const listedBeforeStart = await listMissions(env, OWNER);
  assert.equal(listedBeforeStart[0]?.spentUsd, 0);

  const fetchedBeforeStart = await getMissionWithTicks(env, OWNER, created.id);
  assert.equal(fetchedBeforeStart?.mission.spentUsd, 0);

  const started = await startMission(env, OWNER, created.id, { scheduleAlarm: false });
  assert.equal(started.status, "running");
  assert.equal(started.ticksUsed, 0);
  assert.equal(started.spentUsd, 0);

  insertSpan(db, "sp_post_1", sharedChatId, Date.now() + 5, 1.25);
  const afterFirstSpan = await getMissionWithTicks(env, OWNER, created.id);
  assert.equal(afterFirstSpan?.mission.spentUsd, 1.25);

  const tickOk = await tickMission(env, OWNER, created.id, "alarm", { dispatchTurn: false });
  assert.equal(tickOk.ok, true);
  assert.equal(tickOk.mission.spentUsd, 1.25);
  assert.equal(tickOk.mission.ticksUsed, 1);

  insertSpan(db, "sp_post_2", sharedChatId, Date.now() + 10, 4.0);
  const tickHalted = await tickMission(env, OWNER, created.id, "alarm", { dispatchTurn: false });
  assert.equal(tickHalted.halted, true);
  assert.equal(tickHalted.mission.status, "halted");
  assert.equal(tickHalted.mission.spentUsd, 5.25);
  assert.match(tickHalted.reason ?? "", /Cost budget reached \(\$5\.25\/\$5\.00\)/);
});

test("draft-to-start chat turns and pre-fix polluted armed rows reset cleanly on first start, while restarted missions keep real spend", async () => {
  const { env, db } = createMissionSpanEnv(true);
  const chatId = "sess-draft-flow";

  insertSpan(db, "sp_old", chatId, Date.now() - 5000, 8.4829);

  const draft = await createMission(env, OWNER, {
    title: "Draft Then Start",
    budgetUsd: 5.0,
    maxTicks: 10,
    sessionId: chatId,
    parentSessionId: chatId,
  });
  assert.equal(draft.status, "draft");

  insertSpan(db, "sp_pre_start_discussion", chatId, Date.now(), 3.0);

  await lockMissionContract(env, OWNER, draft.id, {
    goal: "Ship fix",
    gate: "CI green",
    proof: "npm run check",
  });

  db.prepare(`UPDATE missions SET spent_usd = 8.4829 WHERE id = ?`).run(draft.id);

  const started = await startMission(env, OWNER, draft.id, { scheduleAlarm: false });
  assert.equal(started.status, "running");
  assert.equal(started.spentUsd, 0);

  insertSpan(db, "sp_real_work", chatId, Date.now() + 5, 2.5);
  const mid = await getMissionWithTicks(env, OWNER, draft.id);
  assert.equal(mid?.mission.spentUsd, 2.5);

  await haltMission(env, OWNER, draft.id, "Manual pause");
  await lockMissionContract(env, OWNER, draft.id, {
    goal: "Ship fix v2",
    gate: "CI green",
    proof: "npm run check",
  });

  const restarted = await startMission(env, OWNER, draft.id, { scheduleAlarm: false });
  assert.equal(restarted.status, "running");
  assert.equal(restarted.spentUsd, 2.5);

  insertSpan(db, "sp_more_work", chatId, Date.now() + 10, 3.0);
  const afterCap = await tickMission(env, OWNER, draft.id, "alarm", { dispatchTurn: false });
  assert.equal(afterCap.halted, true);
  assert.equal(afterCap.mission.spentUsd, 5.5);
});

test("legacy DB without baseline migration still excludes historical chat spans and uncapped missions do not halt on tick outcome", async () => {
  const { env, db } = createMissionSpanEnv(false);
  const chatId = "sess-legacy-db";

  insertSpan(db, "sp_legacy_old", chatId, Date.now() - 60_000, 9.99);

  const uncapped = await createMission(env, OWNER, {
    title: "Uncapped Legacy DB",
    goal: "Run durably",
    gate: "Done",
    proof: "ok",
    budgetUsd: null,
    maxTicks: null,
    sessionId: chatId,
    parentSessionId: chatId,
  });
  const started = await startMission(env, OWNER, uncapped.id, { scheduleAlarm: false });
  assert.equal(started.status, "running");
  assert.equal(started.spentUsd, 0);

  insertSpan(db, "sp_legacy_new", chatId, Date.now() + 5, 0.45);
  const afterOutcome = await recordMissionTickOutcome(env, OWNER, uncapped.id, {
    status: "ok",
    summary: "Progress made",
  });
  assert.equal(afterOutcome.status, "running");
  assert.equal(afterOutcome.spentUsd, 0.45);
});

test("multiple missions sharing one session isolate spend to their own tick windows and ignore unrelated chat turns", async () => {
  const { env, db } = createMissionSpanEnv(true);
  const sharedChatId = "sess-shared-two-missions";

  const mA = await createMission(env, OWNER, {
    title: "Mission A",
    goal: "Goal A",
    gate: "Gate A",
    proof: "echo A",
    budgetUsd: 5.0,
    maxTicks: 10,
    sessionId: sharedChatId,
    parentSessionId: sharedChatId,
  });
  const mB = await createMission(env, OWNER, {
    title: "Mission B",
    goal: "Goal B",
    gate: "Gate B",
    proof: "echo B",
    budgetUsd: 5.0,
    maxTicks: 10,
    sessionId: sharedChatId,
    parentSessionId: sharedChatId,
  });

  await startMission(env, OWNER, mA.id, { scheduleAlarm: false });
  await startMission(env, OWNER, mB.id, { scheduleAlarm: false });

  const baseMs = Date.now() + 1000;
  // Mission A tick window: [baseMs + 100, baseMs + 500]
  db.prepare(
    `INSERT INTO mission_ticks (id, mission_id, owner_email, tick_number, trigger, status, summary, proof_output, cost_usd, started_at, finished_at)
     VALUES (?, ?, ?, 1, 'alarm', 'ok', 'A tick 1', '', 0.0, ?, ?)`,
  ).run("mtk_a1", mA.id, OWNER, new Date(baseMs + 100).toISOString(), new Date(baseMs + 500).toISOString());

  // Mission B tick window: [baseMs + 1000, baseMs + 1500]
  db.prepare(
    `INSERT INTO mission_ticks (id, mission_id, owner_email, tick_number, trigger, status, summary, proof_output, cost_usd, started_at, finished_at)
     VALUES (?, ?, ?, 1, 'alarm', 'ok', 'B tick 1', '', 0.0, ?, ?)`,
  ).run("mtk_b1", mB.id, OWNER, new Date(baseMs + 1000).toISOString(), new Date(baseMs + 1500).toISOString());

  // Span during Mission A tick
  insertSpan(db, "sp_a", sharedChatId, baseMs + 250, 1.1);
  // Unrelated normal chat span between A and B
  insertSpan(db, "sp_chat", sharedChatId, baseMs + 750, 9.99);
  // Span during Mission B tick
  insertSpan(db, "sp_b", sharedChatId, baseMs + 1250, 2.4);

  const list = await listMissions(env, OWNER);
  const viewA = list.find((m) => m.id === mA.id);
  const viewB = list.find((m) => m.id === mB.id);
  assert.equal(viewA?.spentUsd, 1.1);
  assert.equal(viewB?.spentUsd, 2.4);
});

test("done and halted missions freeze spend and never inflate from later session spans", async () => {
  const { env, db } = createMissionSpanEnv(true);
  const chatId = "sess-frozen-spend";

  const m = await createMission(env, OWNER, {
    title: "Frozen After Halt",
    goal: "Goal",
    gate: "Gate",
    proof: "echo ok",
    budgetUsd: 5.0,
    maxTicks: 10,
    sessionId: chatId,
    parentSessionId: chatId,
  });
  await startMission(env, OWNER, m.id, { scheduleAlarm: false });

  insertSpan(db, "sp_active", chatId, Date.now() + 5, 0.75);
  const active = await getMissionWithTicks(env, OWNER, m.id);
  assert.equal(active?.mission.spentUsd, 0.75);

  await haltMission(env, OWNER, m.id, "Done for now");

  // Later unrelated chat spend in the same thread must NOT inflate the halted mission
  insertSpan(db, "sp_after_halt", chatId, Date.now() + 50, 42.5);
  const afterHalt = await getMissionWithTicks(env, OWNER, m.id);
  assert.equal(afterHalt?.mission.spentUsd, 0.75);

  const listed = await listMissions(env, OWNER);
  assert.equal(listed.find((x) => x.id === m.id)?.spentUsd, 0.75);
});

test("previously double-counted halted shared-session missions self-heal downward to real tick-window spend", async () => {
  const { env, db } = createMissionSpanEnv(true);
  const sharedChatId = "sess-polluted-shared";

  const m1 = await createMission(env, OWNER, {
    title: "Polluted M1",
    goal: "G1",
    gate: "T1",
    proof: "echo 1",
    budgetUsd: null,
    maxTicks: null,
    sessionId: sharedChatId,
    parentSessionId: sharedChatId,
  });
  const m2 = await createMission(env, OWNER, {
    title: "Polluted M2",
    goal: "G2",
    gate: "T2",
    proof: "echo 2",
    budgetUsd: null,
    maxTicks: null,
    sessionId: sharedChatId,
    parentSessionId: sharedChatId,
  });
  await startMission(env, OWNER, m1.id, { scheduleAlarm: false });
  await startMission(env, OWNER, m2.id, { scheduleAlarm: false });

  const baseMs = Date.now() + 1000;
  db.prepare(
    `INSERT INTO mission_ticks (id, mission_id, owner_email, tick_number, trigger, status, summary, proof_output, cost_usd, started_at, finished_at)
     VALUES (?, ?, ?, 1, 'alarm', 'ok', 'M1 tick', '', 0.0, ?, ?)`,
  ).run("mtk_p1", m1.id, OWNER, new Date(baseMs + 100).toISOString(), new Date(baseMs + 400).toISOString());
  db.prepare(
    `INSERT INTO mission_ticks (id, mission_id, owner_email, tick_number, trigger, status, summary, proof_output, cost_usd, started_at, finished_at)
     VALUES (?, ?, ?, 1, 'alarm', 'ok', 'M2 tick', '', 0.0, ?, ?)`,
  ).run("mtk_p2", m2.id, OWNER, new Date(baseMs + 800).toISOString(), new Date(baseMs + 1200).toISOString());

  insertSpan(db, "sp_p1", sharedChatId, baseMs + 200, 3.25);
  insertSpan(db, "sp_p2", sharedChatId, baseMs + 950, 0.85);
  insertSpan(db, "sp_noise", sharedChatId, baseMs + 600, 155.89);

  await haltMission(env, OWNER, m1.id, "halted");
  await haltMission(env, OWNER, m2.id, "halted");

  // Simulate pre-fix polluted D1 rows where both showed $159.9917
  db.prepare(`UPDATE missions SET spent_usd = 159.9917 WHERE id IN (?, ?)`).run(m1.id, m2.id);

  const list = await listMissions(env, OWNER);
  assert.equal(list.find((x) => x.id === m1.id)?.spentUsd, 3.25);
  assert.equal(list.find((x) => x.id === m2.id)?.spentUsd, 0.85);
});
