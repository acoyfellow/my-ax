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
