import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  checkBudget,
  clampCadence,
  evidenceSha256,
  fromJobRow,
  fromMcpEventSubscription,
  fromMissionRow,
  isSha256Hex,
  makeBudget,
  makeReceipt,
  matchesEventFilter,
  newLoop,
  receiptFromJobRun,
  receiptFromMissionTick,
  replayLoop,
  stepLoop,
  toJobStatus,
  toMissionStatus,
  triggerAccepts,
  type LoopState,
} from "./loop-primitive";
import type { MissionRow, MissionStatus, MissionTickRow } from "./missions";
import { nextJobStatus } from "./fsm/job-status";
import { matchesMcpEventFilter } from "./mcp-events";

// missions.ts imports cloudflare:* at module load, so plain `tsx --test` cannot
// import it. These are verbatim copies of missions.ts@7f81853
// budgetExhaustedReason + TRANSITIONS; delete them once missions.ts delegates to
// loop-primitive (docs/loop-consolidation.md, PR D2).
function budgetExhaustedReason(m: { ticks_used: number; max_ticks: number | null; spent_usd: number; budget_usd: number | null }): string | null {
  if (typeof m.max_ticks === "number" && m.max_ticks > 0 && m.ticks_used >= m.max_ticks) return `Tick budget reached (${m.ticks_used}/${m.max_ticks} ticks)`;
  if (typeof m.budget_usd === "number" && m.budget_usd > 0 && m.spent_usd >= m.budget_usd) return `Cost budget reached ($${m.spent_usd.toFixed(2)}/$${m.budget_usd.toFixed(2)})`;
  return null;
}
const MISSION_TRANSITIONS: Record<MissionStatus, Partial<Record<string, MissionStatus>>> = {
  draft: { lock: "armed", halt: "halted" },
  armed: { lock: "armed", start: "running", halt: "halted" },
  running: { pause: "halted", halt: "halted", request_decision: "waiting_decision", begin_verify: "verifying", verify_pass: "done" },
  waiting_decision: { resume: "running", start: "running", halt: "halted" },
  verifying: { verify_pass: "done", verify_fail: "running", halt: "halted" },
  halted: { lock: "armed", resume: "running", start: "running" },
  done: {},
};
const nextMissionStatus = (from: MissionStatus, event: string): MissionStatus | null => MISSION_TRANSITIONS[from]?.[event] ?? null;

it("pinned mission copies still match missions.ts source", () => {
  const src = readFileSync(new URL("./missions.ts", import.meta.url), "utf8");
  assert.match(src, /Tick budget reached \(\$\{m\.ticks_used\}\/\$\{m\.max_ticks\} ticks\)/);
  assert.match(src, /draft: \{ lock: "armed", halt: "halted" \}/);
  assert.match(src, /verifying: \{\s*verify_pass: "done",\s*verify_fail: "running",\s*halt: "halted",?\s*\}/);
});

const T0 = "2026-01-01T00:00:00.000Z";
const at = (secs: number) => new Date(Date.parse(T0) + secs * 1000).toISOString();
const SHA = "a".repeat(64);

function job(maxTicks: number | null = 2): LoopState {
  return newLoop({ id: "job-1", kind: "job", trigger: { kind: "interval", everySecs: 60 }, budget: makeBudget({ maxTicks, cadenceSecs: 60 }) });
}

function mission(maxTicks: number | null = 3, maxUsd: number | null = 1): LoopState {
  return newLoop({ id: "msn_1", kind: "mission", trigger: { kind: "interval", everySecs: 180 }, budget: makeBudget({ maxTicks, maxUsd, cadenceSecs: 180 }) });
}

function receipt(loopId: string, tick: number, extra: Partial<Parameters<typeof makeReceipt>[0]> = {}) {
  return makeReceipt({ loopId, tick, source: "interval", status: "ok", startedAt: at(tick * 60), finishedAt: at(tick * 60 + 5), ...extra });
}

describe("LoopTrigger", () => {
  it("event filter matches mcp-events semantics exactly", () => {
    const cases: Array<[string[], string]> = [[[], "x"], [["*"], "deploy.failed"], [["deploy.*"], "deploy.failed"], [["deploy.*"], "worker.up"], [["PR.Comment"], "pr.comment"], [["a"], "b"]];
    for (const [filter, type] of cases) assert.equal(matchesEventFilter(filter, type), matchesMcpEventFilter(filter, type), `${filter} vs ${type}`);
  });

  it("manual always fires; event triggers only accept matching events", () => {
    const ev = { kind: "event", eventTypes: ["deploy.*"], source: null } as const;
    assert.equal(triggerAccepts(ev, { kind: "manual" }), true);
    assert.equal(triggerAccepts(ev, { kind: "event", eventType: "deploy.failed" }), true);
    assert.equal(triggerAccepts(ev, { kind: "event", eventType: "pr.opened" }), false);
    assert.equal(triggerAccepts(ev, { kind: "interval" }), false);
    assert.equal(triggerAccepts({ kind: "interval", everySecs: 60 }, { kind: "cron" }), true, "cron scan rescues missed alarms");
    assert.equal(triggerAccepts({ kind: "manual" }, { kind: "interval" }), false);
  });

  it("cadence clamps per kind", () => {
    assert.equal(clampCadence("job", 5), 60);
    assert.equal(clampCadence("mission", 5), 30);
    assert.equal(clampCadence("mission", 99999), 3600);
    assert.equal(clampCadence("job", Number.NaN, 120), 120);
  });
});

describe("LoopBudget (fail-closed)", () => {
  it("agrees with missions.budgetExhaustedReason on valid rows", () => {
    const rows = [
      { ticks_used: 0, max_ticks: 0, spent_usd: 0, budget_usd: 0 },
      { ticks_used: 3, max_ticks: 3, spent_usd: 0, budget_usd: 0 },
      { ticks_used: 1, max_ticks: 3, spent_usd: 5, budget_usd: 5 },
      { ticks_used: 1, max_ticks: 3, spent_usd: 4.99, budget_usd: 5 },
    ];
    for (const r of rows) {
      const v = checkBudget(makeBudget({ maxTicks: r.max_ticks, maxUsd: r.budget_usd, cadenceSecs: 180 }), { ticksUsed: r.ticks_used, spentUsd: r.spent_usd }, T0);
      assert.equal(v.ok ? null : v.reason, budgetExhaustedReason(r));
    }
  });

  it("treats malformed caps, usage, expiry and missing clock as exhausted", () => {
    const usage = { ticksUsed: 0, spentUsd: 0 };
    assert.equal(checkBudget({ maxTicks: 1.5, maxUsd: null, cadenceSecs: 60 }, usage, T0).ok, false);
    assert.equal(checkBudget({ maxTicks: null, maxUsd: Number.NaN, cadenceSecs: 60 }, usage, T0).ok, false);
    assert.equal(checkBudget({ maxTicks: null, maxUsd: null, cadenceSecs: 0 }, usage, T0).ok, false);
    assert.equal(checkBudget(makeBudget({ cadenceSecs: 60 }), { ticksUsed: -1, spentUsd: 0 }, T0).ok, false);
    assert.equal(checkBudget(makeBudget({ cadenceSecs: 60 }), { ticksUsed: 0, spentUsd: Number.POSITIVE_INFINITY }, T0).ok, false);
    assert.equal(checkBudget(makeBudget({ cadenceSecs: 60, expiresAt: "garbage" }), usage, T0).ok, false);
    assert.equal(checkBudget(makeBudget({ cadenceSecs: 60, expiresAt: at(10) }), usage, null).ok, false);
    assert.equal(checkBudget(makeBudget({ cadenceSecs: 60, expiresAt: at(10) }), usage, at(10)).ok, false);
    assert.equal(checkBudget(makeBudget({ cadenceSecs: 60, expiresAt: at(10) }), usage, at(9)).ok, true);
  });

  it("makeBudget collapses 0/null to unlimited and is frozen", () => {
    const b = makeBudget({ maxTicks: 0, maxUsd: null, cadenceSecs: 60 });
    assert.equal(b.maxTicks, null);
    assert.equal(b.maxUsd, null);
    assert.equal(Object.isFrozen(b), true);
  });
});

describe("LoopReceipt", () => {
  it("is immutable and derives durationMs", () => {
    const r = receipt("job-1", 1, { costUsd: 0.25, evidenceSha256: `sha256:${SHA.toUpperCase()}`, summary: "line1\nline2" });
    assert.equal(r.durationMs, 5000);
    assert.equal(r.evidenceSha256, SHA);
    assert.equal(r.summary, "line1 line2");
    assert.equal(Object.isFrozen(r), true);
    assert.throws(() => { (r as { status: string }).status = "failed"; });
  });

  it("refuses receipts that would lie", () => {
    assert.throws(() => receipt("job-1", 0));
    assert.throws(() => receipt("job-1", 1, { finishedAt: at(0) }), /precedes/);
    assert.throws(() => receipt("job-1", 1, { costUsd: -1 }));
    assert.throws(() => receipt("job-1", 1, { costUsd: Number.NaN }));
    assert.throws(() => receipt("job-1", 1, { evidenceSha256: "abc" }));
    assert.throws(() => receipt("job-1", 1, { status: "verified" }), /evidenceSha256/);
  });

  it("evidenceSha256 hashes text to 64 hex", async () => {
    const h = await evidenceSha256("hello");
    assert.equal(h, "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
    assert.equal(isSha256Hex(h), true);
  });
});

describe("stepLoop — jobs", () => {
  it("runs to exhaustion after maxTicks and cancels its schedule", () => {
    const { state, effects, rejected } = replayLoop(job(2), [
      { type: "start", at: T0 },
      { type: "fire", at: at(60), source: { kind: "interval" } },
      { type: "complete", receipt: receipt("job-1", 1) },
      { type: "fire", at: at(120), source: { kind: "interval" } },
      { type: "complete", receipt: receipt("job-1", 2) },
    ]);
    assert.equal(rejected, null);
    assert.equal(state.status, "exhausted");
    assert.equal(state.ticksUsed, 2);
    assert.equal(state.haltReason, "Tick budget reached (2/2 ticks)");
    assert.deepEqual(effects.filter((e) => e.type === "run_tick").map((e) => (e as { tick: number }).tick), [1, 2]);
    assert.equal(effects.at(-1)?.type, "notify");
    assert.ok(effects.some((e) => e.type === "cancel_schedule"));
    assert.equal(stepLoop(state, { type: "fire", at: at(180), source: { kind: "manual" } }).ok, false);
    assert.equal(toJobStatus(state), "exhausted");
  });

  it("schedules the next interval boundary on fire", () => {
    const started = stepLoop(job(), { type: "start", at: T0 });
    assert.equal(started.state.nextFireAt, at(60));
    const fired = stepLoop(started.state, { type: "fire", at: at(60), source: { kind: "interval" } });
    assert.equal(fired.state.nextFireAt, at(120));
  });

  it("never overlaps ticks and rejects mismatched receipts", () => {
    const s1 = replayLoop(job(null), [{ type: "start", at: T0 }, { type: "fire", at: at(60), source: { kind: "interval" } }]).state;
    assert.match((stepLoop(s1, { type: "fire", at: at(61), source: { kind: "manual" } }) as { rejected: string }).rejected, /in flight/);
    assert.equal(stepLoop(s1, { type: "complete", receipt: receipt("job-1", 2) }).ok, false);
    assert.equal(stepLoop(s1, { type: "complete", receipt: receipt("other", 1) }).ok, false);
  });

  it("pause/resume are idempotent-rejecting like fsm/job-status", () => {
    const active = stepLoop(job(), { type: "start", at: T0 }).state;
    const paused = stepLoop(active, { type: "pause" });
    assert.equal(paused.state.status, "paused");
    assert.equal(nextJobStatus("paused", "paused"), null);
    assert.equal(stepLoop(paused.state, { type: "pause" }).ok, false);
    assert.equal(stepLoop(paused.state, { type: "fire", at: at(60), source: { kind: "interval" } }).ok, false);
    assert.equal(stepLoop(paused.state, { type: "resume", at: at(10) }).state.status, "active");
  });

  it("an exhausted job cannot be configured back to life", () => {
    const exhausted = fromJobRow({ id: "job-1", status: "exhausted", cadence_secs: 60, max_runs: 2, run_count: 2, next_run_at: T0, last_error: null });
    const r = stepLoop(exhausted, { type: "configure", budget: makeBudget({ maxTicks: 5, cadenceSecs: 60 }), at: T0 });
    assert.equal(r.ok, false);
    assert.equal(nextJobStatus("exhausted", "resumed"), null);
  });

  it("failed ticks notify but keep the loop active", () => {
    const s = replayLoop(job(null), [{ type: "start", at: T0 }, { type: "fire", at: at(60), source: { kind: "interval" } }]).state;
    const done = stepLoop(s, { type: "complete", receipt: receipt("job-1", 1, { status: "failed", error: "boom" }) });
    assert.equal(done.state.status, "active");
    assert.equal(done.state.lastError, "boom");
    assert.ok(done.effects.some((e) => e.type === "notify" && e.reason === "failed"));
  });
});

describe("stepLoop — missions", () => {
  it("requires a locked contract before start", () => {
    assert.match((stepLoop(mission(), { type: "start", at: T0 }) as { rejected: string }).rejected, /contract/);
    const locked = stepLoop(mission(), { type: "lock" }).state;
    assert.equal(toMissionStatus(locked), "armed");
    assert.equal(stepLoop(locked, { type: "start", at: T0 }).state.status, "active");
  });

  it("halts on cost budget (fail-closed) after a tick's cost lands", () => {
    const s = replayLoop(mission(null, 1), [{ type: "lock" }, { type: "start", at: T0 }, { type: "fire", at: at(60), source: { kind: "interval" } }]).state;
    const r = stepLoop(s, { type: "complete", receipt: receipt("msn_1", 1, { costUsd: 1.2 }) });
    assert.equal(r.state.status, "exhausted");
    assert.equal(r.state.spentUsd, 1.2);
    assert.equal(toMissionStatus(r.state), "halted");
    assert.deepEqual(r.effects.map((e) => e.type), ["persist_receipt", "cancel_schedule", "notify"]);
  });

  it("raising a mission budget parks it paused; resume re-arms", () => {
    const s = replayLoop(mission(1, null), [{ type: "lock" }, { type: "start", at: T0 }, { type: "fire", at: at(60), source: { kind: "interval" } }, { type: "complete", receipt: receipt("msn_1", 1) }]).state;
    assert.equal(s.status, "exhausted");
    const raised = stepLoop(s, { type: "configure", budget: makeBudget({ maxTicks: 5, cadenceSecs: 180 }), at: at(100) });
    assert.equal(raised.state.status, "paused");
    assert.equal(stepLoop(raised.state, { type: "resume", at: at(101) }).state.status, "active");
  });

  it("waiting_decision blocks fires until resolved", () => {
    const s = replayLoop(mission(), [{ type: "lock" }, { type: "start", at: T0 }, { type: "fire", at: at(60), source: { kind: "interval" } }]).state;
    const waiting = stepLoop(s, { type: "complete", receipt: receipt("msn_1", 1, { status: "waiting_decision", summary: "approve?" }) });
    assert.equal(waiting.state.status, "waiting");
    assert.equal(toMissionStatus(waiting.state), "waiting_decision");
    assert.equal(stepLoop(waiting.state, { type: "fire", at: at(200), source: { kind: "interval" } }).ok, false);
    assert.equal(stepLoop(waiting.state, { type: "decision_resolved", at: at(201) }).state.status, "active");
  });

  it("completion requires a verified receipt with evidence", () => {
    const verifying = replayLoop(mission(), [{ type: "lock" }, { type: "start", at: T0 }, { type: "begin_verify" }]).state;
    const fake = receipt("msn_1", 1, { status: "ok" });
    assert.equal(stepLoop(verifying, { type: "verify", passed: true, receipt: fake }).ok, false);
    const real = receipt("msn_1", 1, { status: "verified", evidenceSha256: SHA });
    const done = stepLoop(verifying, { type: "verify", passed: true, receipt: real });
    assert.equal(done.state.status, "done");
    assert.equal(stepLoop(done.state, { type: "resume", at: at(1) }).ok, false);
    const failed = stepLoop(verifying, { type: "verify", passed: false, receipt: receipt("msn_1", 1, { status: "failed", error: "gate red" }) });
    assert.equal(failed.state.status, "active");
    assert.equal(failed.state.lastError, "gate red");
  });

  it("status mapping round-trips and agrees with nextMissionStatus on shared edges", () => {
    const base: MissionRow = { id: "msn_1", owner_email: "o", title: "t", north_star: "", goal: "g", gate: "g", proof: "p", scope_json: "[]", status: "running", cadence_secs: 180, max_ticks: 10, ticks_used: 2, budget_usd: 5, spent_usd: 1, session_id: null, schedule_id: null, last_decision_id: null, last_receipt: "", last_error: null, next_tick_at: at(180), created_at: T0, updated_at: T0, completed_at: null };
    for (const status of ["draft", "armed", "running", "waiting_decision", "verifying", "done"] as const) {
      assert.equal(toMissionStatus(fromMissionRow({ ...base, status })), status);
    }
    assert.equal(fromMissionRow({ ...base, status: "halted" }).status, "paused");
    assert.equal(fromMissionRow({ ...base, status: "halted", ticks_used: 10 }).status, "exhausted");
    const running = fromMissionRow(base);
    assert.equal(stepLoop(running, { type: "pause" }).ok, nextMissionStatus("running", "pause") !== null);
    assert.equal(stepLoop(running, { type: "begin_verify" }).ok, nextMissionStatus("running", "begin_verify") !== null);
    const draft = fromMissionRow({ ...base, status: "draft" });
    assert.equal(stepLoop(draft, { type: "start", at: T0 }).ok, nextMissionStatus("draft", "start") !== null);
  });
});

describe("stepLoop — watches", () => {
  it("fires only on matching events and expires fail-closed", () => {
    const sub = { id: "mev_0123456789abcdef", eventTypes: ["deploy.*"], sourceServer: "cf", eventCount: 0, expiresAt: at(3600) };
    const w = fromMcpEventSubscription(sub, T0);
    assert.equal(w.status, "active");
    assert.equal(stepLoop(w, { type: "fire", at: at(1), source: { kind: "event", eventType: "pr.opened" } }).ok, false);
    const fired = stepLoop(w, { type: "fire", at: at(1), source: { kind: "event", eventType: "deploy.failed" } });
    assert.equal(fired.ok, true);
    assert.equal(fired.state.nextFireAt, null);
    const late = stepLoop(w, { type: "fire", at: at(3600), source: { kind: "event", eventType: "deploy.failed" } });
    assert.equal(late.state.status, "exhausted");
    assert.equal(fromMcpEventSubscription(sub, at(4000)).status, "exhausted");
  });
});

describe("adapters", () => {
  it("fromJobRow / toJobStatus round-trip", () => {
    for (const status of ["active", "paused", "exhausted"] as const) {
      const s = fromJobRow({ id: "j", status, cadence_secs: 300, max_runs: 3, run_count: status === "exhausted" ? 3 : 1, next_run_at: T0, last_error: null });
      assert.equal(toJobStatus(s), status);
      assert.equal(s.trigger.kind, "interval");
      assert.equal(s.budget.maxTicks, 3);
    }
  });

  it("receiptFromMissionTick converts finished rows and picks up embedded sha", () => {
    const row: MissionTickRow = { id: "t1", mission_id: "msn_1", owner_email: "o", tick_number: 4, trigger: "cron", status: "verified", summary: "green", proof_output: `[receipt sha256=${SHA} verifier=test]\nok`, cost_usd: 0.1, started_at: "2026-01-01 00:00:00", finished_at: "2026-01-01 00:00:03" };
    const r = receiptFromMissionTick(row);
    assert.ok(r);
    assert.equal(r.durationMs, 3000);
    assert.equal(r.source, "cron");
    assert.equal(r.evidenceSha256, SHA);
    assert.equal(receiptFromMissionTick({ ...row, status: "running", finished_at: null }), null);
  });

  it("receiptFromJobRun maps error to failed", () => {
    const r = receiptFromJobRun({ jobId: "j", runCount: 2, startedAt: T0, ranAt: new Date(at(2)), error: "x" });
    assert.equal(r.status, "failed");
    assert.equal(r.durationMs, 2000);
  });
});

describe("lint", () => {
  it("loop-primitive.ts has zero rpc-audit (R1–R5) violations", async () => {
    type Audit = (files: string[], read: (p: string) => string, allow: unknown[]) => unknown[];
    const { audit } = (await import(new URL("../scripts/rpc-audit.mjs", import.meta.url).href)) as { audit: Audit };
    const path = new URL("./loop-primitive.ts", import.meta.url).pathname;
    const violations = audit([path], (p: string) => readFileSync(p, "utf8"), []);
    assert.deepEqual(violations, []);
  });
});
