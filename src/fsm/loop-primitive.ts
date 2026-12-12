// Canonical Loop primitive (Slice D).
//
// Jobs (recurring prompts), Missions (contract-gated autonomous loops) and
// Watches (MCP event subscriptions) all share one core: something triggers a
// tick, a budget decides whether the tick may run, the tick produces a
// receipt, and a small status machine moves forward. Today that core is
// re-implemented in jobs.ts, fsm/job-status.ts, domain/Job/*, missions.ts and
// mcp-events.ts with three different status vocabularies and three different
// budget rules. This module is the single pure model they converge on.
//
// Everything here is pure and synchronous except `evidenceSha256`: no D1, no
// Durable Objects, no timers. Side effects are returned as `LoopEffect`s for the
// caller (a DO alarm handler, a route, the cron scan) to execute.
//
// See docs/loop-consolidation.md for the follow-up deletion manifest.

import type { JobRow } from "../jobs";
import type { MissionRow, MissionStatus, MissionTickRow, MissionTickStatus } from "../missions";
import type { McpEventSubscription } from "../mcp-events";

// ---------------------------------------------------------------------------
// Trigger
// ---------------------------------------------------------------------------

export type LoopKind = "job" | "mission" | "watch";

export type LoopTrigger =
  | { readonly kind: "interval"; readonly everySecs: number }
  | { readonly kind: "cron"; readonly expr: string }
  | { readonly kind: "event"; readonly eventTypes: readonly string[]; readonly source: string | null }
  | { readonly kind: "manual" };

/** What actually caused one tick. `manual` is always allowed alongside any configured trigger. */
export type LoopFireSource =
  | { readonly kind: "interval" }
  | { readonly kind: "cron" }
  | { readonly kind: "event"; readonly eventType: string }
  | { readonly kind: "manual" };

/** Same semantics as mcp-events.matchesMcpEventFilter: empty or "*" = all, "a.*" = prefix, else exact. */
export function matchesEventFilter(eventTypes: readonly string[], incomingType: string): boolean {
  if (eventTypes.length === 0) return true;
  const norm = incomingType.trim().toLowerCase();
  for (const pattern of eventTypes) {
    const p = pattern.trim().toLowerCase();
    if (!p || p === "*") return true;
    if (p.endsWith(".*") && norm.startsWith(p.slice(0, -1))) return true;
    if (p === norm) return true;
  }
  return false;
}

/** Whether a fire source is compatible with the loop's configured trigger. */
export function triggerAccepts(trigger: LoopTrigger, source: LoopFireSource): boolean {
  if (source.kind === "manual") return true;
  if (source.kind === "interval") return trigger.kind === "interval";
  if (source.kind === "cron") return trigger.kind === "cron" || trigger.kind === "interval"; // cron scan rescues missed interval alarms
  return trigger.kind === "event" && matchesEventFilter(trigger.eventTypes, source.eventType);
}

// ---------------------------------------------------------------------------
// Budget
// ---------------------------------------------------------------------------

export interface LoopBudget {
  /** null = unlimited ticks. */
  readonly maxTicks: number | null;
  /** null = no dollar cap. */
  readonly maxUsd: number | null;
  /** Seconds between interval fires (also the heartbeat for event/cron loops). */
  readonly cadenceSecs: number;
  /** Optional absolute expiry (watch TTL). null = never. */
  readonly expiresAt?: string | null;
}

/** Per-kind cadence bounds, preserved verbatim from jobs.ts and missions.ts. */
export const CADENCE_BOUNDS: Readonly<Record<LoopKind, { min: number; max: number }>> = {
  job: { min: 60, max: 60 * 60 * 24 * 30 },
  mission: { min: 30, max: 3600 },
  watch: { min: 60, max: 60 * 60 * 24 * 30 },
};

export function clampCadence(kind: LoopKind, value: unknown, fallback = 180): number {
  const { min, max } = CADENCE_BOUNDS[kind];
  const n = typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : fallback;
  return Math.max(min, Math.min(max, n));
}

/** 0 / null / undefined collapse to null (unlimited), matching missions' "0 means no cap". */
function capOrNull(value: number | null | undefined): number | null {
  return typeof value === "number" && value > 0 ? value : null;
}

export function makeBudget(input: { maxTicks?: number | null; maxUsd?: number | null; cadenceSecs: number; expiresAt?: string | null }): LoopBudget {
  return Object.freeze({
    maxTicks: capOrNull(input.maxTicks),
    maxUsd: capOrNull(input.maxUsd),
    cadenceSecs: input.cadenceSecs,
    expiresAt: input.expiresAt ?? null,
  });
}

export type BudgetVerdict = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/**
 * Fail-closed budget gate. Anything we cannot prove is within budget is
 * treated as exhausted: malformed caps, non-finite spend, negative counters,
 * unparseable expiry, or a missing clock.
 */
export function checkBudget(budget: LoopBudget, usage: { ticksUsed: number; spentUsd: number }, now: string | null): BudgetVerdict {
  const { maxTicks, maxUsd, cadenceSecs, expiresAt } = budget;
  if (maxTicks !== null && (!Number.isInteger(maxTicks) || maxTicks < 1)) return { ok: false, reason: `invalid budget: maxTicks=${String(maxTicks)}` };
  if (maxUsd !== null && (!Number.isFinite(maxUsd) || maxUsd <= 0)) return { ok: false, reason: `invalid budget: maxUsd=${String(maxUsd)}` };
  if (!Number.isFinite(cadenceSecs) || cadenceSecs <= 0) return { ok: false, reason: `invalid budget: cadenceSecs=${String(cadenceSecs)}` };
  if (!Number.isInteger(usage.ticksUsed) || usage.ticksUsed < 0) return { ok: false, reason: `invalid usage: ticksUsed=${String(usage.ticksUsed)}` };
  if (!Number.isFinite(usage.spentUsd) || usage.spentUsd < 0) return { ok: false, reason: `invalid usage: spentUsd=${String(usage.spentUsd)}` };
  if (maxTicks !== null && usage.ticksUsed >= maxTicks) return { ok: false, reason: `Tick budget reached (${usage.ticksUsed}/${maxTicks} ticks)` };
  if (maxUsd !== null && usage.spentUsd >= maxUsd) return { ok: false, reason: `Cost budget reached ($${usage.spentUsd.toFixed(2)}/$${maxUsd.toFixed(2)})` };
  if (expiresAt) {
    const exp = Date.parse(expiresAt);
    const at = now === null ? Number.NaN : Date.parse(now);
    if (!Number.isFinite(exp) || !Number.isFinite(at)) return { ok: false, reason: "invalid expiry or clock" };
    if (at >= exp) return { ok: false, reason: `Expired at ${expiresAt}` };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Receipt
// ---------------------------------------------------------------------------

export type LoopReceiptStatus = "ok" | "failed" | "waiting_decision" | "verified" | "halted";

export interface LoopReceipt {
  readonly loopId: string;
  readonly tick: number;
  readonly source: LoopFireSource["kind"];
  readonly status: LoopReceiptStatus;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly durationMs: number;
  readonly costUsd: number;
  /** Lowercase 64-hex SHA-256 of the evidence (proof output, transcript slice), or null. */
  readonly evidenceSha256: string | null;
  readonly summary: string;
  readonly error: string | null;
}

const SHA256_HEX = /^[0-9a-f]{64}$/;
const MAX_SUMMARY = 500;

export function isSha256Hex(value: unknown): value is string {
  return typeof value === "string" && SHA256_HEX.test(value);
}

/** SHA-256 hex of evidence text via WebCrypto (Workers + Node 22). */
export async function evidenceSha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface MakeReceiptInput {
  loopId: string;
  tick: number;
  source: LoopFireSource["kind"];
  status: LoopReceiptStatus;
  startedAt: string;
  finishedAt: string;
  costUsd?: number;
  evidenceSha256?: string | null;
  summary?: string;
  error?: string | null;
}

/** Build a frozen, validated receipt. Throws on anything that would make the receipt lie. */
export function makeReceipt(input: MakeReceiptInput): LoopReceipt {
  if (!input.loopId) throw new Error("receipt requires loopId");
  if (!Number.isInteger(input.tick) || input.tick < 1) throw new Error(`receipt tick must be a positive integer, got ${input.tick}`);
  const started = Date.parse(input.startedAt);
  const finished = Date.parse(input.finishedAt);
  if (!Number.isFinite(started) || !Number.isFinite(finished)) throw new Error("receipt requires ISO startedAt/finishedAt");
  if (finished < started) throw new Error("receipt finishedAt precedes startedAt");
  const costUsd = input.costUsd ?? 0;
  if (!Number.isFinite(costUsd) || costUsd < 0) throw new Error(`receipt costUsd must be a finite non-negative number, got ${costUsd}`);
  const sha = input.evidenceSha256 ? input.evidenceSha256.trim().toLowerCase().replace(/^sha256:/, "") : null;
  if (sha !== null && !SHA256_HEX.test(sha)) throw new Error("receipt evidenceSha256 must be 64 hex chars");
  if (input.status === "verified" && sha === null) throw new Error("a verified receipt requires evidenceSha256");
  return Object.freeze({
    loopId: input.loopId,
    tick: input.tick,
    source: input.source,
    status: input.status,
    startedAt: new Date(started).toISOString(),
    finishedAt: new Date(finished).toISOString(),
    durationMs: finished - started,
    costUsd,
    evidenceSha256: sha,
    summary: (input.summary ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, MAX_SUMMARY),
    error: input.error ? input.error.replace(/[\r\n]+/g, " ").trim().slice(0, MAX_SUMMARY) : null,
  });
}

// ---------------------------------------------------------------------------
// State + transitions
// ---------------------------------------------------------------------------

/**
 * Unified status vocabulary.
 *  idle      job: n/a            mission: draft/armed    watch: n/a
 *  active    job: active         mission: running        watch: live
 *  waiting   -                   mission: waiting_decision
 *  verifying -                   mission: verifying
 *  paused    job: paused         mission: halted (manual)
 *  exhausted job: exhausted      mission: halted (budget) watch: expired
 *  done      -                   mission: done
 */
export type LoopStatus = "idle" | "active" | "waiting" | "verifying" | "paused" | "exhausted" | "done";

export interface LoopState {
  readonly id: string;
  readonly kind: LoopKind;
  readonly status: LoopStatus;
  readonly trigger: LoopTrigger;
  readonly budget: LoopBudget;
  readonly ticksUsed: number;
  readonly spentUsd: number;
  /** Tick number currently running, or null. Prevents overlapping ticks. */
  readonly inFlight: { readonly tick: number; readonly source: LoopFireSource["kind"]; readonly startedAt: string } | null;
  readonly nextFireAt: string | null;
  readonly lastReceipt: LoopReceipt | null;
  readonly lastError: string | null;
  readonly haltReason: string | null;
  /** Mission-only: goal/gate/proof contract locked. Jobs and watches are always "locked". */
  readonly contractLocked: boolean;
}

export type LoopEvent =
  | { readonly type: "lock" }
  | { readonly type: "start"; readonly at: string }
  | { readonly type: "pause"; readonly reason?: string }
  | { readonly type: "resume"; readonly at: string }
  | { readonly type: "fire"; readonly at: string; readonly source: LoopFireSource }
  | { readonly type: "complete"; readonly receipt: LoopReceipt }
  | { readonly type: "request_decision" }
  | { readonly type: "decision_resolved"; readonly at: string }
  | { readonly type: "begin_verify" }
  | { readonly type: "verify"; readonly passed: boolean; readonly receipt: LoopReceipt }
  | { readonly type: "configure"; readonly budget: LoopBudget; readonly trigger?: LoopTrigger; readonly at: string };

export type LoopEffect =
  | { readonly type: "schedule"; readonly at: string | null; readonly trigger: LoopTrigger }
  | { readonly type: "cancel_schedule" }
  | { readonly type: "run_tick"; readonly tick: number; readonly source: LoopFireSource["kind"] }
  | { readonly type: "persist_receipt"; readonly receipt: LoopReceipt }
  | { readonly type: "notify"; readonly reason: "exhausted" | "failed" | "decision" | "done"; readonly detail: string };

export type LoopStep =
  | { readonly ok: true; readonly state: LoopState; readonly effects: readonly LoopEffect[] }
  | { readonly ok: false; readonly state: LoopState; readonly effects: readonly []; readonly rejected: string };

function reject(state: LoopState, rejected: string): LoopStep {
  return { ok: false, state, effects: [], rejected };
}

function accept(state: LoopState, effects: LoopEffect[] = []): LoopStep {
  return { ok: true, state: Object.freeze(state), effects: Object.freeze(effects) as readonly LoopEffect[] };
}

/** Next interval boundary; null for cron/event/manual (the external scheduler owns those). */
export function nextFireAfter(trigger: LoopTrigger, budget: LoopBudget, at: string): string | null {
  if (trigger.kind !== "interval") return null;
  const base = Date.parse(at);
  if (!Number.isFinite(base)) return null;
  return new Date(base + trigger.everySecs * 1000).toISOString();
}

function armed(state: LoopState, at: string, extra: Partial<LoopState> = {}): LoopStep {
  const next = { ...state, ...extra, status: "active" as const, nextFireAt: nextFireAfter(state.trigger, state.budget, at) };
  return accept(next, [{ type: "schedule", at: next.nextFireAt, trigger: next.trigger }]);
}

function exhaust(state: LoopState, reason: string, extraEffects: LoopEffect[] = []): LoopStep {
  return accept({ ...state, status: "exhausted", inFlight: null, nextFireAt: null, haltReason: reason }, [
    ...extraEffects,
    { type: "cancel_schedule" },
    { type: "notify", reason: "exhausted", detail: reason },
  ]);
}

/**
 * The single pure transition function. Never throws for a well-formed event;
 * an illegal event returns `{ ok: false, rejected }` with the state unchanged.
 */
export function stepLoop(state: LoopState, event: LoopEvent): LoopStep {
  if (state.status === "done") return reject(state, "loop is done");
  switch (event.type) {
    case "lock": {
      if (state.kind !== "mission") return reject(state, "only missions have a lockable contract");
      if (state.status !== "idle" && state.status !== "paused") return reject(state, `cannot lock while ${state.status}`);
      return accept({ ...state, contractLocked: true });
    }
    case "start": {
      if (state.status !== "idle") return reject(state, `cannot start while ${state.status}`);
      if (!state.contractLocked) return reject(state, "contract not locked");
      const budget = checkBudget(state.budget, state, event.at);
      if (!budget.ok) return exhaust(state, budget.reason);
      return armed(state, event.at, { haltReason: null });
    }
    case "pause": {
      if (state.status === "exhausted") return reject(state, "loop is exhausted");
      if (state.status === "paused" || state.status === "idle") return reject(state, `cannot pause while ${state.status}`);
      return accept({ ...state, status: "paused", nextFireAt: null, haltReason: event.reason ?? "paused" }, [{ type: "cancel_schedule" }]);
    }
    case "resume": {
      if (state.status !== "paused") return reject(state, `cannot resume while ${state.status}`);
      const budget = checkBudget(state.budget, state, event.at);
      if (!budget.ok) return exhaust(state, budget.reason);
      return armed(state, event.at, { haltReason: null });
    }
    case "fire": {
      if (state.status !== "active") return reject(state, `cannot fire while ${state.status}`);
      if (state.inFlight) return reject(state, `tick ${state.inFlight.tick} still in flight`);
      if (!triggerAccepts(state.trigger, event.source)) return reject(state, `trigger ${state.trigger.kind} does not accept ${event.source.kind}`);
      const budget = checkBudget(state.budget, state, event.at);
      if (!budget.ok) return exhaust(state, budget.reason);
      const tick = state.ticksUsed + 1;
      return accept(
        { ...state, ticksUsed: tick, inFlight: { tick, source: event.source.kind, startedAt: event.at }, nextFireAt: nextFireAfter(state.trigger, state.budget, event.at) },
        [{ type: "run_tick", tick, source: event.source.kind }],
      );
    }
    case "complete": {
      const r = event.receipt;
      if (!state.inFlight) return reject(state, "no tick in flight");
      if (r.loopId !== state.id) return reject(state, `receipt for ${r.loopId}, not ${state.id}`);
      if (r.tick !== state.inFlight.tick) return reject(state, `receipt tick ${r.tick} does not match in-flight tick ${state.inFlight.tick}`);
      if (r.status === "verified") return reject(state, "use the verify event for verified receipts");
      const spentUsd = state.spentUsd + r.costUsd;
      const base: LoopState = { ...state, spentUsd, inFlight: null, lastReceipt: r, lastError: r.error };
      const persisted: LoopEffect = { type: "persist_receipt", receipt: r };
      if (state.status === "paused") return accept(base, [persisted]); // paused mid-tick: record, stay paused
      if (r.status === "halted") return accept({ ...base, status: "paused", nextFireAt: null, haltReason: r.summary || "halted by tick" }, [persisted, { type: "cancel_schedule" }]);
      if (r.status === "waiting_decision") return accept({ ...base, status: "waiting" }, [persisted, { type: "notify", reason: "decision", detail: r.summary }]);
      const budget = checkBudget(state.budget, { ticksUsed: base.ticksUsed, spentUsd }, r.finishedAt);
      if (!budget.ok) return exhaust(base, budget.reason, [persisted]);
      const effects: LoopEffect[] = [persisted];
      if (r.status === "failed") effects.push({ type: "notify", reason: "failed", detail: r.error ?? r.summary });
      return accept(base, effects);
    }
    case "request_decision": {
      if (state.kind !== "mission") return reject(state, "only missions wait on decisions");
      if (state.status !== "active") return reject(state, `cannot wait while ${state.status}`);
      return accept({ ...state, status: "waiting" });
    }
    case "decision_resolved": {
      if (state.status !== "waiting") return reject(state, `cannot resolve decision while ${state.status}`);
      const budget = checkBudget(state.budget, state, event.at);
      if (!budget.ok) return exhaust(state, budget.reason);
      return armed(state, event.at);
    }
    case "begin_verify": {
      if (state.kind !== "mission") return reject(state, "only missions have a proof gate");
      if (state.status !== "active") return reject(state, `cannot verify while ${state.status}`);
      if (state.inFlight) return reject(state, `tick ${state.inFlight.tick} still in flight`);
      return accept({ ...state, status: "verifying" });
    }
    case "verify": {
      if (state.status !== "verifying") return reject(state, `cannot record verification while ${state.status}`);
      const r = event.receipt;
      if (r.loopId !== state.id) return reject(state, `receipt for ${r.loopId}, not ${state.id}`);
      const persisted: LoopEffect = { type: "persist_receipt", receipt: r };
      if (event.passed) {
        // Fail closed: "passed" without verified evidence is not completion.
        if (r.status !== "verified" || !isSha256Hex(r.evidenceSha256)) return reject(state, "verify passed requires a verified receipt with evidenceSha256");
        return accept({ ...state, status: "done", nextFireAt: null, lastReceipt: r, lastError: null, spentUsd: state.spentUsd + r.costUsd }, [
          persisted,
          { type: "cancel_schedule" },
          { type: "notify", reason: "done", detail: r.summary },
        ]);
      }
      const spentUsd = state.spentUsd + r.costUsd;
      const base = { ...state, spentUsd, lastReceipt: r, lastError: r.error ?? "verification failed" };
      const budget = checkBudget(state.budget, { ticksUsed: state.ticksUsed, spentUsd }, r.finishedAt);
      if (!budget.ok) return exhaust(base, budget.reason, [persisted]);
      return accept({ ...base, status: "active" }, [persisted]);
    }
    case "configure": {
      const trigger = event.trigger ?? state.trigger;
      const next: LoopState = { ...state, budget: event.budget, trigger };
      const budget = checkBudget(event.budget, state, event.at);
      if (state.status === "exhausted") {
        if (!budget.ok) return accept(next); // still exhausted under the new budget
        // Jobs: an exhausted job cannot be edited back to life (fsm/job-status.saveJobEdit).
        if (state.kind === "job") return reject(state, "an exhausted job cannot be edited back to life");
        // Missions/watches: raising the budget parks the loop; an explicit resume re-arms it.
        return accept({ ...next, status: "paused", haltReason: "budget raised; resume to continue" });
      }
      if (!budget.ok && (state.status === "active" || state.status === "waiting" || state.status === "verifying")) return exhaust(next, budget.reason);
      if (state.status === "active") return armed(next, event.at);
      return accept(next);
    }
  }
}

/** Fold a sequence of events, stopping at the first rejection. */
export function replayLoop(initial: LoopState, events: readonly LoopEvent[]): { state: LoopState; effects: LoopEffect[]; rejected: string | null } {
  let state = initial;
  const effects: LoopEffect[] = [];
  for (const event of events) {
    const step = stepLoop(state, event);
    if (!step.ok) return { state, effects, rejected: step.rejected };
    state = step.state;
    effects.push(...step.effects);
  }
  return { state, effects, rejected: null };
}

export function newLoop(input: { id: string; kind: LoopKind; trigger: LoopTrigger; budget: LoopBudget; contractLocked?: boolean }): LoopState {
  return Object.freeze({
    id: input.id,
    kind: input.kind,
    status: "idle",
    trigger: input.trigger,
    budget: input.budget,
    ticksUsed: 0,
    spentUsd: 0,
    inFlight: null,
    nextFireAt: null,
    lastReceipt: null,
    lastError: null,
    haltReason: null,
    contractLocked: input.contractLocked ?? input.kind !== "mission",
  });
}

// ---------------------------------------------------------------------------
// Adapters from today's shapes (read-only; no behavior change yet)
// ---------------------------------------------------------------------------

export function fromJobRow(row: Pick<JobRow, "id" | "status" | "cadence_secs" | "max_runs" | "run_count" | "next_run_at" | "last_error">): LoopState {
  const status: LoopStatus = row.status === "active" ? "active" : row.status === "paused" ? "paused" : "exhausted";
  return Object.freeze({
    ...newLoop({ id: row.id, kind: "job", trigger: { kind: "interval", everySecs: row.cadence_secs }, budget: makeBudget({ maxTicks: row.max_runs, maxUsd: null, cadenceSecs: row.cadence_secs }) }),
    status,
    ticksUsed: row.run_count,
    nextFireAt: status === "active" ? row.next_run_at : null,
    lastError: row.last_error,
    haltReason: status === "exhausted" && row.max_runs !== null ? `Tick budget reached (${row.run_count}/${row.max_runs} ticks)` : null,
  });
}

export function toJobStatus(state: LoopState): JobRow["status"] {
  if (state.kind !== "job") throw new Error(`not a job loop: ${state.kind}`);
  if (state.status === "active") return "active";
  if (state.status === "exhausted") return "exhausted";
  if (state.status === "paused") return "paused";
  throw new Error(`job loop cannot be ${state.status}`);
}

type MissionLoopRow = Pick<MissionRow, "id" | "status" | "cadence_secs" | "max_ticks" | "ticks_used" | "budget_usd" | "spent_usd" | "next_tick_at" | "last_error" | "goal" | "gate" | "proof">;

/** Same predicate as missions.budgetExhaustedReason, expressed via checkBudget. */
function missionBudgetReason(row: MissionLoopRow): string | null {
  const verdict = checkBudget(makeBudget({ maxTicks: row.max_ticks, maxUsd: row.budget_usd, cadenceSecs: Math.max(1, row.cadence_secs) }), { ticksUsed: row.ticks_used, spentUsd: row.spent_usd }, null);
  return verdict.ok ? null : verdict.reason;
}

export function fromMissionRow(row: MissionLoopRow): LoopState {
  const budgetReason = missionBudgetReason(row);
  const statusMap: Record<MissionStatus, LoopStatus> = {
    draft: "idle",
    armed: "idle",
    running: "active",
    waiting_decision: "waiting",
    verifying: "verifying",
    done: "done",
    halted: budgetReason ? "exhausted" : "paused",
  };
  const status = statusMap[row.status];
  const locked = row.status !== "draft";
  return Object.freeze({
    ...newLoop({ id: row.id, kind: "mission", trigger: { kind: "interval", everySecs: row.cadence_secs }, budget: makeBudget({ maxTicks: row.max_ticks, maxUsd: row.budget_usd, cadenceSecs: row.cadence_secs }), contractLocked: locked }),
    status,
    ticksUsed: row.ticks_used,
    spentUsd: row.spent_usd,
    nextFireAt: status === "active" || status === "waiting" ? row.next_tick_at : null,
    lastError: row.last_error,
    haltReason: row.status === "halted" ? (budgetReason ?? row.last_error ?? "halted") : null,
  });
}

export function toMissionStatus(state: LoopState): MissionStatus {
  if (state.kind !== "mission") throw new Error(`not a mission loop: ${state.kind}`);
  switch (state.status) {
    case "idle": return state.contractLocked ? "armed" : "draft";
    case "active": return "running";
    case "waiting": return "waiting_decision";
    case "verifying": return "verifying";
    case "done": return "done";
    case "paused":
    case "exhausted": return "halted";
  }
}

export function fromMcpEventSubscription(sub: Pick<McpEventSubscription, "id" | "eventTypes" | "sourceServer" | "eventCount" | "expiresAt">, now: string): LoopState {
  const budget = makeBudget({ maxTicks: null, maxUsd: null, cadenceSecs: CADENCE_BOUNDS.watch.min, expiresAt: sub.expiresAt });
  const base = newLoop({ id: sub.id, kind: "watch", trigger: { kind: "event", eventTypes: sub.eventTypes, source: sub.sourceServer }, budget });
  const verdict = checkBudget(budget, { ticksUsed: sub.eventCount, spentUsd: 0 }, now);
  return Object.freeze({ ...base, status: verdict.ok ? "active" : "exhausted", ticksUsed: sub.eventCount, haltReason: verdict.ok ? null : verdict.reason });
}

const TICK_STATUS_TO_RECEIPT: Record<Exclude<MissionTickStatus, "running">, LoopReceiptStatus> = {
  ok: "ok",
  waiting_decision: "waiting_decision",
  verified: "verified",
  failed: "failed",
  halted: "halted",
};

/** Convert a finished mission_ticks row. Returns null for still-running ticks. */
export function receiptFromMissionTick(row: MissionTickRow, evidence: string | null = null): LoopReceipt | null {
  if (row.status === "running" || !row.finished_at) return null;
  const source: LoopFireSource["kind"] = row.trigger === "manual" ? "manual" : row.trigger === "cron" ? "cron" : row.trigger.startsWith("event") ? "event" : "interval";
  const embedded = /sha256=([0-9a-f]{64})/i.exec(row.proof_output)?.[1]?.toLowerCase() ?? null;
  return makeReceipt({
    loopId: row.mission_id,
    tick: row.tick_number,
    source,
    status: TICK_STATUS_TO_RECEIPT[row.status],
    startedAt: sqliteToIso(row.started_at),
    finishedAt: sqliteToIso(row.finished_at),
    costUsd: row.cost_usd,
    evidenceSha256: evidence ?? embedded,
    summary: row.summary,
    error: row.status === "failed" ? row.summary : null,
  });
}

/** Receipt for one recurring-job run (recurring-job-run.completeRecurringJobRun input shape). */
export function receiptFromJobRun(input: { jobId: string; runCount: number; startedAt: string; ranAt: Date; error?: string | null; source?: LoopFireSource["kind"] }): LoopReceipt {
  return makeReceipt({
    loopId: input.jobId,
    tick: input.runCount,
    source: input.source ?? "interval",
    status: input.error ? "failed" : "ok",
    startedAt: input.startedAt,
    finishedAt: input.ranAt.toISOString(),
    error: input.error ?? null,
  });
}

/** D1 `datetime('now')` yields "YYYY-MM-DD HH:MM:SS" (UTC, no zone). */
function sqliteToIso(value: string): string {
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? `${value.replace(" ", "T")}Z` : value;
}
