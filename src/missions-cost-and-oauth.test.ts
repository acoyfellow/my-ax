import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Env } from "./types";
import {
  createMission,
  getMissionWithTicks,
  renderMissionBoardHtml,
  startMission,
  tickMission,
  verifyAndCompleteMission,
} from "./missions";
import { OAuthClientDO, makeOAuthClientStore } from "./oauth-store";

const OWNER = { email: "jordan@example.com", sub: "u_jordan" };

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

function createEnvWithSpans(): { env: Env; db: DatabaseSync } {
  const db = new DatabaseSync(":memory:");
  const migrationSql = readFileSync(join(process.cwd(), "migrations/0055_missions.sql"), "utf8");
  db.exec(migrationSql);
  db.exec(`
    CREATE TABLE IF NOT EXISTS pi_spans (
      span_id TEXT PRIMARY KEY,
      owner_email TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      started_ms INTEGER NOT NULL,
      cost_usd REAL
    );
  `);
  const env = { DB: createD1FromSqlite(db) } as unknown as Env;
  return { env, db };
}

test("missions roll up real pi_spans cost, enforce budget cap, and log foreground verification tick", async () => {
  const { env, db } = createEnvWithSpans();
  const mission = await createMission(env, OWNER.email, {
    title: "Cost Rollup Probe",
    goal: "Track real pi_spans spend",
    gate: "Board shows non-zero spend and tick",
    proof: "check pi_spans",
    budgetUsd: 0.05,
    maxTicks: 5,
    sessionId: "sess-cost-1",
  });
  await startMission(env, OWNER.email, mission.id, { scheduleAlarm: false });

  db.prepare(`INSERT INTO pi_spans (span_id, owner_email, chat_id, started_ms, cost_usd) VALUES (?, ?, ?, ?, ?)`).run(
    "sp_1",
    OWNER.email,
    "sess-cost-1",
    Date.now(),
    0.0042,
  );

  const mid = await getMissionWithTicks(env, OWNER.email, mission.id);
  assert.equal(mid?.mission.spentUsd, 0.0042);
  const html = renderMissionBoardHtml(mid!.mission, mid!.ticks);
  assert.ok(html.includes("$0.0042"));

  const done = await verifyAndCompleteMission(env, OWNER.email, mission.id, {
    passed: true,
    summary: "Verified with real receipts",
    proofOutput: "all checks green",
  });
  assert.equal(done.status, "done");
  assert.equal(done.ticksUsed, 1);
  assert.equal(done.spentUsd, 0.0042);

  const full = await getMissionWithTicks(env, OWNER.email, mission.id);
  assert.equal(full?.ticks.length, 1);
  assert.equal(full?.ticks[0]?.status, "verified");

  const over = await createMission(env, OWNER.email, {
    title: "Over Budget Mission",
    goal: "Enforce real spend cap",
    gate: "Halts at budget",
    proof: "cap",
    budgetUsd: 0.05,
    maxTicks: 5,
    sessionId: "sess-cost-2",
  });
  await startMission(env, OWNER.email, over.id, { scheduleAlarm: false });
  db.prepare(`INSERT INTO pi_spans (span_id, owner_email, chat_id, started_ms, cost_usd) VALUES (?, ?, ?, ?, ?)`).run(
    "sp_2",
    OWNER.email,
    "sess-cost-2",
    Date.now(),
    0.06,
  );
  const ticked = await tickMission(env, OWNER.email, over.id, "alarm", { dispatchTurn: false });
  assert.equal(ticked.halted, true);
  assert.equal(ticked.mission.status, "halted");
  assert.equal(ticked.mission.spentUsd, 0.06);
});

test("re-authorizing an OAuth connector clears stale failed health so the UI stops looping", async () => {
  const data = new Map<string, unknown>();
  const storage = {
    async get(key: string) { return data.get(key); },
    async put(key: string, value: unknown) { data.set(key, structuredClone(value)); },
    async delete(key: string) { return data.delete(key); },
    async list({ prefix = "" }: { prefix?: string } = {}) {
      return new Map([...data].filter(([key]) => key.startsWith(prefix)));
    },
  };
  const durable = Object.create(OAuthClientDO.prototype) as OAuthClientDO;
  Object.assign(durable, {
    ctx: { storage, id: { name: "user:jordan@example.com", toString: () => "id" } },
    env: { MASTER_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" },
  });
  const binding = {
    idFromName: (name: string) => name,
    get: () => ({ fetch: (url: string, init?: RequestInit) => durable.fetch(new Request(url, init)) }),
  } as unknown as Parameters<typeof makeOAuthClientStore>[0];
  const store = makeOAuthClientStore(binding, "https://app.example");

  await store.recordConnectorHealth(OWNER.email, "ax-mcp", {
    outcome: "failed",
    error: "upstream asked for a new sign-in",
    checkedAt: "2026-12-07T00:00:00.000Z",
  });
  assert.equal(data.has("health:ax-mcp"), true);

  const imported = await store.importToken(OWNER.email, "ax-mcp", {
    accessToken: "fresh-access-token",
    refreshToken: "fresh-refresh-token",
    expiresIn: 3600,
  });
  assert.equal(imported.ok, true);
  assert.equal(data.has("health:ax-mcp"), false);
});
