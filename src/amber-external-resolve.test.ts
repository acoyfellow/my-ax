import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "./app-env";
import {
  amberDeskCardId,
  parseAmberExternalResolution,
  parseAmberWaitingAsk,
  reconcileExternalAmberProgram,
  resolveExternalAmberDecisions,
  surfaceAmberDecision,
} from "./amber-hitl";
import { sqliteD1 } from "./fsm/sqlite-d1";
import {
  createMission,
  getMissionWithTicks,
  recordMissionTickOutcome,
  startMission,
  tickMission,
  type MissionStatus,
  type MissionView,
} from "./missions";
import { mcpToolsExtension } from "./pi-engine/mcp-tools";
import { registerDecisionRoutes } from "./routes/decisions";
import { ownerDeskGet, ownerDeskUpsert } from "./routes/desk";
import type { Env } from "./types";

const MIGRATION_0055 = readFileSync(new URL("../migrations/0055_missions.sql", import.meta.url), "utf8");
const MIGRATION_0056 = readFileSync(new URL("../migrations/0056_missions_parent_session.sql", import.meta.url), "utf8");
const SPOCK_SPEC_PATH = fileURLToPath(new URL("../verify/spock/MissionLifecycle.spock", import.meta.url));
const OWNER = { email: "alice@example.com", sub: "alice" };

function createAmberExternalEnv() {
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
    CREATE TABLE IF NOT EXISTS owner_preferences (
      owner_email TEXT NOT NULL,
      preference_key TEXT NOT NULL,
      value_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (owner_email, preference_key)
    );
    ${MIGRATION_0055}
    ${MIGRATION_0056}
  `;
  const db = sqliteD1(schema);
  const uaStub = {
    async __unsafe_ensureInitialized() {
      return undefined;
    },
    async setName() {
      return undefined;
    },
    async broadcastDeskBoard() {
      return undefined;
    },
    async scheduleMissionAlarm() {
      return { id: "alarm-amber-test" };
    },
    async scheduleMissionWakeup() {
      return { id: "wake-amber-test" };
    },
    async cancelMissionAlarm() {
      return true;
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
  return { env };
}

function spockStatus(status: MissionStatus): string {
  switch (status) {
    case "draft": return "Draft";
    case "armed": return "Armed";
    case "running": return "Running";
    case "waiting_decision": return "WaitingDecision";
    case "verifying": return "Verifying";
    case "halted": return "Halted";
    case "done": return "Done";
  }
}

function spockState(m: MissionView) {
  return {
    status: spockStatus(m.status),
    contract_locked: Boolean(m.contractLocked),
    ticks_used: m.ticksUsed,
    alarm_active: Boolean(m.scheduleId || m.nextTickAt),
    decision_linked: m.status === "waiting_decision" || Boolean(m.lastDecisionId),
    proof_verified: m.status === "done",
  };
}

test("external amber_answer resolves linked decision, clears desk card, unlinks mission, and satisfies Spock trace", async () => {
  const { env } = createAmberExternalEnv();
  const trace: Array<{ action: string; state: Record<string, unknown> }> = [];

  const created = await createMission(env, OWNER.email, {
    title: "Amber External Resolution Mission",
    goal: "Unlink externally answered Amber decisions",
    gate: "No stale decision remains linked",
    proof: "echo ok",
    maxTicks: 3,
    parentSessionId: "parent-chat-t12",
  });
  trace.push({ action: "init", state: { ...spockState(created), status: "Draft", contract_locked: false } });
  trace.push({ action: "lock_contract", state: spockState(created) });

  const running = await startMission(env, OWNER.email, created.id, { scheduleAlarm: false });
  assert.ok(running.sessionId);
  trace.push({ action: "start", state: spockState(running) });

  const t1 = await tickMission(env, OWNER.email, created.id, "manual", { dispatchTurn: false });
  assert.equal(t1.ok, true);
  trace.push({ action: "tick", state: spockState(t1.mission) });

  const waitingPayload = JSON.stringify({
    id: "msn-f62-e2e-t12",
    outcome: {
      _tag: "Some",
      value: {
        _tag: "Waiting",
        call: {
          name: "ask",
          args: { question: "Approve final smoke?", options: ["yes", "no"] },
        },
      },
    },
  });
  const pendingAsk = parseAmberWaitingAsk("amber_start", waitingPayload);
  assert.ok(pendingAsk);

  const surfaced = await surfaceAmberDecision(env, OWNER, running.sessionId, pendingAsk);
  await ownerDeskUpsert(env, OWNER.email, {
    id: amberDeskCardId("msn-f62-e2e-t12"),
    title: "Amber: msn-f62-e2e-t12",
    body: "Approve final smoke?",
    href: surfaced.href,
    decisionHref: surfaced.href,
    status: "pending",
  });

  const waitingMission = await recordMissionTickOutcome(env, OWNER.email, created.id, {
    status: "waiting_decision",
    summary: "Waiting on Amber ask",
    decisionId: surfaced.decisionId,
  });
  assert.equal(waitingMission.lastDecisionId, surfaced.decisionId);
  trace.push({ action: "request_decision", state: spockState(waitingMission) });

  const mcpFinishedOutput = JSON.stringify({
    content: [
      {
        type: "text",
        text: JSON.stringify({
          id: "msn-f62-e2e-t12",
          outcome: { _tag: "Some", value: { _tag: "Finished", value: { a: "yes" } } },
        }),
      },
    ],
  });

  let hookCalled = false;
  const catalog = [
    {
      name: "amber__amber_answer",
      serverId: "srv-amber",
      toolName: "amber_answer",
      description: "Answer amber ask",
      inputSchema: { type: "object", properties: {} },
    },
  ];
  const ext = mcpToolsExtension(
    catalog,
    () => ({
      list: async () => catalog,
      call: async () => mcpFinishedOutput,
    }),
    {
      onToolResult: async (event) => {
        hookCalled = true;
        const extRes = parseAmberExternalResolution(event.toolName, event.rawResult, event.args);
        assert.ok(extRes);
        assert.equal(extRes.programId, "msn-f62-e2e-t12");
        assert.equal(extRes.outcome, "finished");
        const resolved = await resolveExternalAmberDecisions(env, OWNER.email, extRes, { scheduleAlarm: false });
        assert.deepEqual(resolved.resolvedDecisionIds, [surfaced.decisionId]);
        assert.deepEqual(resolved.unlinkedMissionIds, [created.id]);
        assert.equal(resolved.deskCleared, true);
        return JSON.stringify(resolved);
      },
    },
  );

  assert.equal(ext.tools?.length, 1);
  await ext.tools![0]!.execute(
    { idempotencyKey: "amber:msn-f62-e2e-t12:step:1:ask", answer: "\"yes\"" },
    { output: () => undefined } as never,
    {} as never,
  );
  assert.equal(hookCalled, true);

  const runRow = await env.DB.prepare("SELECT status FROM runs WHERE id = ?").bind(surfaced.decisionId).first<{ status: string }>();
  assert.equal(runRow?.status, "completed");

  const boardAfter = await ownerDeskGet(env, OWNER.email);
  assert.equal(boardAfter.cards.some((c) => c.id === amberDeskCardId("msn-f62-e2e-t12")), false);

  const after = await getMissionWithTicks(env, OWNER.email, created.id);
  assert.equal(after?.mission.status, "running");
  assert.equal(after?.mission.lastDecisionId, null);
  assert.equal(after?.pendingDecision, null);
  trace.push({ action: "resolve_decision_externally", state: spockState(after!.mission) });

  const which = spawnSync("which", ["spock"], { encoding: "utf8" });
  if (which.status === 0) {
    const jsonl = trace.map((step) => JSON.stringify(step)).join("\n") + "\n";
    const spockRes = spawnSync(
      "spock",
      ["trace", "--model", "bounded", "--require-all-fields", SPOCK_SPEC_PATH, "-"],
      { input: jsonl, encoding: "utf8" },
    );
    assert.equal(spockRes.status, 0, `spock trace failed:\n${spockRes.stdout}\n${spockRes.stderr}`);
  }
});

test("external amber kill, webhook /api/decisions/amber/resolve, and live amber_snapshot reconciliation all clear stale decisions", async () => {
  const { env } = createAmberExternalEnv();
  const created = await createMission(env, OWNER.email, {
    title: "Amber Kill & Webhook Mission",
    goal: "Resolve killed/webhook Amber programs cleanly",
    gate: "Decisions close and unlink",
    proof: "echo ok",
  });
  const running = await startMission(env, OWNER.email, created.id, { scheduleAlarm: false });
  assert.ok(running.sessionId);

  const surfacedKill = await surfaceAmberDecision(env, OWNER, running.sessionId, {
    programId: "prog-kill-1",
    callName: "change",
    question: "Approve destructive command?",
    options: ["Approve", "Deny"],
  });
  await ownerDeskUpsert(env, OWNER.email, {
    id: amberDeskCardId("prog-kill-1"),
    title: "Amber: prog-kill-1",
    body: "Approve destructive command?",
    href: surfacedKill.href,
    decisionHref: surfacedKill.href,
    status: "pending",
  });

  const killParsed = parseAmberExternalResolution("amber_kill", JSON.stringify({ ok: true }), { id: "prog-kill-1" });
  assert.ok(killParsed);
  assert.equal(killParsed.outcome, "killed");
  const killResolved = await resolveExternalAmberDecisions(env, OWNER.email, killParsed, { scheduleAlarm: false });
  assert.deepEqual(killResolved.resolvedDecisionIds, [surfacedKill.decisionId]);
  assert.deepEqual(killResolved.unlinkedMissionIds, [created.id]);
  const killRun = await env.DB.prepare("SELECT status FROM runs WHERE id = ?").bind(surfacedKill.decisionId).first<{ status: string }>();
  assert.equal(killRun?.status, "aborted");
  const afterKill = await getMissionWithTicks(env, OWNER.email, created.id);
  assert.equal(afterKill?.mission.lastDecisionId, null);
  assert.equal(afterKill?.pendingDecision, null);

  const surfacedHook = await surfaceAmberDecision(env, OWNER, running.sessionId, {
    programId: "prog-hook-2",
    callName: "ask",
    question: "Webhook resolve test?",
    options: ["yes", "no"],
  });
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("identity", OWNER);
    await next();
  });
  registerDecisionRoutes(app);

  const hookRes = await app.request(
    "/api/decisions/amber/resolve",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ programId: "prog-hook-2", status: "Finished", value: { a: "yes" } }),
    },
    env,
  );
  assert.equal(hookRes.status, 200);
  const hookJson = (await hookRes.json()) as { ok: boolean; result: { resolvedDecisionIds: string[]; unlinkedMissionIds: string[] } };
  assert.deepEqual(hookJson.result.resolvedDecisionIds, [surfacedHook.decisionId]);
  assert.deepEqual(hookJson.result.unlinkedMissionIds, [created.id]);

  const surfacedSnap = await surfaceAmberDecision(env, OWNER, running.sessionId, {
    programId: "prog-snap-3",
    callName: "ask",
    question: "Snapshot reconciliation test?",
    options: ["yes", "no"],
  });
  await recordMissionTickOutcome(env, OWNER.email, created.id, {
    status: "waiting_decision",
    summary: "Waiting for snapshot reconciliation",
    decisionId: surfacedSnap.decisionId,
  });

  const reconciled = await reconcileExternalAmberProgram(env, OWNER.email, "prog-snap-3", {
    connectorCallByName: async () =>
      JSON.stringify({ id: "prog-snap-3", outcome: { _tag: "Some", value: { _tag: "Finished", value: { a: "yes" } } } }),
  });
  assert.ok(reconciled);
  assert.deepEqual(reconciled.resolvedDecisionIds, [surfacedSnap.decisionId]);

  const ticked = await tickMission(env, OWNER.email, created.id, "alarm", { dispatchTurn: false });
  assert.equal(ticked.ok, true);
  assert.equal(ticked.watchdog, undefined);
  assert.equal(ticked.mission.status, "running");
  assert.equal(ticked.mission.lastDecisionId, null);
});
