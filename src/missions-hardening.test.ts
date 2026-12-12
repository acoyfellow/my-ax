import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { sqliteD1 } from "./fsm/sqlite-d1";
import {
  createMission,
  evaluateMissionProofReceipt,
  haltMission,
  lockMissionContract,
  recordMissionTickOutcome,
  startMission,
  tickMission,
  verifyAndCompleteMission,
  type MissionStatus,
  type MissionView,
} from "./missions";
import { MISSION_TOOL } from "./missions-tool";
import type { Env, ToolContext } from "./types";

const MIGRATION_0055 = readFileSync(new URL("../migrations/0055_missions.sql", import.meta.url), "utf8");
const SPOCK_SPEC_PATH = fileURLToPath(new URL("../verify/spock/MissionLifecycle.spock", import.meta.url));
const OWNER = { email: "alice@example.com", sub: "alice" };

function createTestEnv(): Env {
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
    CREATE TABLE IF NOT EXISTS session_canvas (
      session_id TEXT PRIMARY KEY,
      owner_email TEXT NOT NULL,
      cards_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    ${MIGRATION_0055}
  `;
  const db = sqliteD1(schema);
  return { DB: db as unknown as D1Database } as unknown as Env;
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

function spockStateFromMission(
  m: MissionView,
  opts: { alarmActive?: boolean; decisionLinked?: boolean; proofVerified?: boolean; hasStarted?: boolean } = {},
) {
  const hasStarted =
    opts.hasStarted ??
    (m.ticksUsed > 0 ||
      m.status === "running" ||
      m.status === "waiting_decision" ||
      m.status === "verifying" ||
      m.status === "done");
  return {
    status: spockStatus(m.status),
    contract_locked: Boolean(m.contractLocked),
    has_started: hasStarted,
    ticks_used: m.ticksUsed,
    spent_units: Math.round(m.spentUsd * 100),
    alarm_active: opts.alarmActive ?? Boolean(m.scheduleId || m.nextTickAt),
    decision_linked: opts.decisionLinked ?? (m.status === "waiting_decision" || Boolean(m.lastDecisionId)),
    proof_verified: opts.proofVerified ?? m.status === "done",
  };
}

test("action=lock preserves stored goal/gate/proof when omitted", async () => {
  const env = createTestEnv();
  const created = await createMission(env, OWNER.email, {
    title: "Track 1 Hardening",
    goal: "Missions and MCP reconnect hardened",
    gate: "spock + semguard + unit tests green",
    proof: "npm run check && spock test verify/spock/MissionLifecycle.spock",
    cadenceSecs: 120,
    maxTicks: 10,
    budgetUsd: 4,
  });
  assert.equal(created.status, "armed");
  assert.equal(created.contractLocked, true);

  const relocked = await lockMissionContract(env, OWNER.email, created.id, { cadenceSecs: 90 });
  assert.equal(relocked.status, "armed");
  assert.equal(relocked.goal, created.goal);
  assert.equal(relocked.gate, created.gate);
  assert.equal(relocked.proof, created.proof);
  assert.equal(relocked.cadenceSecs, 90);

  const ctx = {
    env,
    identity: OWNER,
    sessionId: "sess-lock",
    notifyOwner: async () => undefined,
  } as unknown as ToolContext;
  const toolRaw = await MISSION_TOOL.execute({ action: "lock", id: created.id }, ctx);
  const toolParsed = JSON.parse(toolRaw) as { ok: boolean; action?: string; mission?: MissionView };
  assert.equal(toolParsed.ok, true);
  assert.equal(toolParsed.action, "locked");
  assert.equal(toolParsed.mission?.goal, created.goal);
  assert.equal(toolParsed.mission?.gate, created.gate);
  assert.equal(toolParsed.mission?.proof, created.proof);
});

test("verify_complete rejects draft/armed missions and enforces machine proof receipts", async () => {
  const env = createTestEnv();
  const created = await createMission(env, OWNER.email, {
    title: "Receipt Gate Check",
    goal: "All checks pass",
    gate: "Exit 0 with matching SHA-256",
    proof: "npm test",
    maxTicks: 3,
  });

  await assert.rejects(
    () => verifyAndCompleteMission(env, OWNER.email, created.id, { passed: true, summary: "skip", proofOutput: "ok" }),
    /start the mission first/,
  );

  await startMission(env, OWNER.email, created.id, { scheduleAlarm: false });

  await assert.rejects(
    () =>
      verifyAndCompleteMission(env, OWNER.email, created.id, {
        passed: true,
        summary: "bad exit",
        proofOutput: "1 failing",
        receipt: { verifier: "command", exitCode: 1 },
      }),
    /non-zero exitCode/,
  );

  await assert.rejects(
    () =>
      verifyAndCompleteMission(env, OWNER.email, created.id, {
        passed: true,
        summary: "bad hash",
        proofOutput: "PASS 12/12",
        receipt: { verifier: "test", exitCode: 0, evidenceSha256: "0000000000000000" },
      }),
    /evidenceSha256 does not match/,
  );

  await assert.rejects(
    () =>
      verifyAndCompleteMission(env, OWNER.email, created.id, {
        passed: true,
        summary: "failed check",
        proofOutput: "spock failed",
        receipt: {
          verifier: "spock",
          checks: [
            { name: "bounded", passed: true },
            { name: "unbounded_proof", passed: false },
          ],
        },
      }),
    /Proof check failed: unbounded_proof/,
  );

  const proofOutput = "4 models: 4 passed, 0 failed";
  const digest = createHash("sha256").update(proofOutput).digest("hex");
  const evalOk = await evaluateMissionProofReceipt(proofOutput, {
    verifier: "spock",
    command: "spock test verify/spock/MissionLifecycle.spock",
    exitCode: 0,
    evidenceSha256: digest,
    checks: [
      { name: "bounded", passed: true },
      { name: "unbounded_proof", passed: true },
    ],
  });
  assert.equal(evalOk.ok, true);
  assert.match(evalOk.formattedOutput, /\[receipt sha256=[0-9a-f]{16} verifier=spock exit=0 checks=2\/2/);

  const done = await verifyAndCompleteMission(env, OWNER.email, created.id, {
    passed: true,
    summary: "All spock obligations proved",
    proofOutput,
    receipt: {
      verifier: "spock",
      command: "spock test verify/spock/MissionLifecycle.spock",
      exitCode: 0,
      evidenceSha256: digest,
      checks: [
        { name: "bounded", passed: true },
        { name: "unbounded_proof", passed: true },
      ],
    },
  });
  assert.equal(done.status, "done");
  assert.ok(done.completedAt);
});

test("live Mission D1 execution trace conforms to verify/spock/MissionLifecycle.spock", async () => {
  const env = createTestEnv();
  const trace: Array<{ action: string; state: Record<string, unknown> }> = [];

  const draft = await createMission(env, OWNER.email, {
    title: "Spock Trace Verification",
    maxTicks: 3,
    budgetUsd: 5,
  });
  trace.push({ action: "init", state: spockStateFromMission(draft) });

  const armed = await lockMissionContract(env, OWNER.email, draft.id, {
    goal: "Trace passes",
    gate: "spock trace exit 0",
    proof: "spock trace",
  });
  trace.push({ action: "lock_contract", state: spockStateFromMission(armed) });

  const running1 = await startMission(env, OWNER.email, draft.id, { scheduleAlarm: false });
  trace.push({ action: "start", state: spockStateFromMission(running1) });

  const t1 = await tickMission(env, OWNER.email, draft.id, "manual", { dispatchTurn: false });
  assert.equal(t1.ok, true);
  trace.push({ action: "tick", state: spockStateFromMission(t1.mission) });

  const waiting = await recordMissionTickOutcome(env, OWNER.email, draft.id, {
    status: "waiting_decision",
    summary: "Owner decision required",
  });
  trace.push({ action: "request_decision", state: spockStateFromMission(waiting) });

  const running2 = await startMission(env, OWNER.email, draft.id, { scheduleAlarm: false });
  trace.push({ action: "resume_from_decision", state: spockStateFromMission(running2) });

  const t2 = await tickMission(env, OWNER.email, draft.id, "alarm", { dispatchTurn: false });
  assert.equal(t2.ok, true);
  trace.push({ action: "tick", state: spockStateFromMission(t2.mission) });

  const halted1 = await haltMission(env, OWNER.email, draft.id, "Owner paused");
  trace.push({ action: "halt", state: spockStateFromMission(halted1) });

  const running3 = await startMission(env, OWNER.email, draft.id, { scheduleAlarm: false });
  trace.push({ action: "resume_from_halt", state: spockStateFromMission(running3) });

  const t3 = await tickMission(env, OWNER.email, draft.id, "alarm", { dispatchTurn: false });
  assert.equal(t3.ok, true);
  trace.push({ action: "tick", state: spockStateFromMission(t3.mission) });

  const t4 = await tickMission(env, OWNER.email, draft.id, "alarm", { dispatchTurn: false });
  assert.equal(t4.halted, true);
  trace.push({ action: "budget_exhaust", state: spockStateFromMission(t4.mission) });

  const proofText = "all checks passed";
  const done = await verifyAndCompleteMission(env, OWNER.email, draft.id, {
    passed: true,
    summary: "Gate satisfied",
    proofOutput: proofText,
    receipt: {
      verifier: "command",
      exitCode: 0,
      evidenceSha256: createHash("sha256").update(proofText).digest("hex"),
    },
  });
  trace.push({ action: "verify_pass", state: spockStateFromMission(done) });

  const jsonl = trace.map((step) => JSON.stringify(step)).join("\n") + "\n";
  const which = spawnSync("which", ["spock"], { encoding: "utf8" });
  if (which.status !== 0) {
    assert.equal(trace.length, 12);
    return;
  }

  const res = spawnSync(
    "spock",
    ["trace", SPOCK_SPEC_PATH, "--model", "bounded", "--require-all-fields", "-"],
    { input: jsonl, encoding: "utf8" },
  );
  assert.equal(res.status, 0, `spock trace failed:\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
});
