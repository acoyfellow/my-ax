# Loop consolidation manifest (Slice D)

Status: plan. Slice D adds `src/loop-primitive.ts` and changes no runtime behavior.
Each follow-up PR below can be reverted on its own and must keep `npm run check` green.

## Why

Jobs, missions and watches are one idea: **a trigger fires a tick, a budget gates it, the tick leaves a receipt**.
Today that idea is written three times:

| Concern | Jobs | Missions | Watches (MCP events) |
|---|---|---|---|
| Status vocabulary | `active/paused/exhausted` (`jobs.ts`, `fsm/job-status.ts`, `domain/Job/Job.aggregate.ts`) | `draft/armed/running/waiting_decision/verifying/done/halted` (`missions.ts` `TRANSITIONS`) | none (TTL in KV) |
| Trigger | `scheduleEvery` → `UserAgent.runJobAlarm` | `scheduleEvery` → `UserAgent.runMissionAlarm` + `*/5` cron `scanDueMissions` + `scheduleMissionWakeup` | webhook → `routes/mcp-events.ts` |
| Budget | `max_runs`/`run_count`, checked in SQL `CLAIM_RUN_SQL` | `max_ticks`/`ticks_used` + `budget_usd`/`spent_usd`, `budgetExhaustedReason` | `expiresAt` TTL |
| Cadence bounds | 60s–30d (`jobs.ts`) | 30s–3600s (`missions.ts clampCadenceSecs`) | n/a |
| Receipt | `recurring-job-receipt.ts` (push only) + `job_events` table | `mission_ticks` table + `[receipt sha256=…]` string in `proof_output` | `eventCount`/`lastEventAt` in KV |

`src/loop-primitive.ts` is the shared model: `LoopTrigger`, `LoopBudget` (fail-closed `checkBudget`), frozen
`LoopReceipt` (with `durationMs`, `costUsd`, `evidenceSha256`), one pure `stepLoop(state, event) → {state, effects}`,
and read-only adapters `fromJobRow`, `fromMissionRow`, `fromMcpEventSubscription`, `receiptFromMissionTick`,
`receiptFromJobRun`, `toJobStatus`, `toMissionStatus`.

## Audit: the 48 job/mission/watch files in `src/` (7f81853), plus `mcp-events.ts`

Lines in parentheses. **K** = keep (I/O shell), **C** = collapse into loop-primitive, **D** = delete after collapse.

Jobs (core)
- `jobs.ts` (218) K: D1/session I/O. Move `computeNextRun`, `remainingRecurringJobRuns`, `MIN/MAX_CADENCE_SECS` → C
- `job-service.ts` (198) K: the one write path for jobs
- `job-state-transition.ts` (37) C → `stepLoop` pause/resume + `schedule`/`cancel_schedule` effects. Then D
- `fsm/job-status.ts` (69) C: `nextJobStatus`, `pausedJob`, `activeJob` → `stepLoop`; keep only the SQL writers (`markJobPaused/Resumed`, `saveJobEdit`)
- `recurring-job-run.ts` (102) K: `completeRecurringJobRun` builds a `LoopReceipt` via `receiptFromJobRun`
- `recurring-job-receipt.ts` (48) C: renders from `LoopReceipt` + budget (`runProgress` = `checkBudget`)
- `job-list-query.ts` (50) K
- `jobs-prompt.ts` (9) K
- `routes/jobs.ts` (107) K
- `ui/job-health.ts` (48), `ui/session-job-indicator.ts` (8) K: read `LoopStatus` later

Jobs (domain/Job, Effect aggregate — duplicates the FSM a third time)
- `domain/Job/Job.aggregate.ts` (86) C: `decide`/`evolve` call `stepLoop`; `exhaustedAt` → `checkBudget`
- `domain/Job/{Create,Edit,Pause,Resume,Delete,RecordJobBookkeeping,ClaimRun}Job.command.ts` (7 files, ~95) K
- `domain/Job/Job.store.ts` (111), `Job.id.ts` (4), `JobRejections.rejection.ts` (8) K

Missions
- `missions.ts` (1976) split:
  - C: `MissionStatus`/`MissionEvent`/`TRANSITIONS`/`nextMissionStatus`, `clampCadenceSecs`, `clampMaxTicks`, `clampBudgetUsd`, `budgetExhaustedReason`, receipt stamp formatting in `evaluateMissionProofReceipt`
  - K (move to `missions-store.ts`): D1 CRUD, `tickMission`, `recordMissionTickOutcome`, `verifyAndCompleteMission`, `scanDueMissions`
  - K (move to `missions-board.ts`): `renderMissionBoardHtml`, `escapeHtml`, `formatUsd` (~215 lines)
- `missions-tool.ts` (202), `routes/missions.ts` (247) K

Watches / watchdogs
- `mcp-events.ts` K: auth/KV. C: `matchesMcpEventFilter` → `matchesEventFilter`; TTL check → `checkBudget(expiresAt)`
- `turn-watchdog.ts` (74) K: turn liveness, not a loop. Out of scope

Tests (24 files) — migrate assertions, do not delete coverage
- jobs: `job-alarm-owner`, `job-list-query`, `job-service`, `job-state-transition`, `recurring-job-{limits,receipt,run,semantics}`, `schedule-api`, `routes/jobs`, `fsm/job-status`, `domain/job-store`, `domain/Job/Job.story`, `ui/job-health`, `ui/session-job-indicator`
- missions: `missions`, `missions-cost-and-oauth`, `missions-hardening`, `mission-{assay-integration,decision-cta,durable-heartbeat,parent-heartbeat}`
- other: `turn-watchdog`, `ui/ios-idle-loops`

## Follow-up PRs (in order)

**D1 — jobs delegate to stepLoop.** `job-state-transition.ts` and `fsm/job-status.nextJobStatus` call `stepLoop` and run its effects.
Delete `job-state-transition.ts` (37) and fold its test into `loop-primitive.test.ts`. Gate: `test:job-state`, `test:fsm`, `test:recurring-job-run` unchanged.

**D2 — missions delegate to stepLoop.** Replace `TRANSITIONS`, `nextMissionStatus`, `budgetExhaustedReason` and the three `clamp*` with
loop-primitive calls through `fromMissionRow`/`toMissionStatus`. Split `missions.ts` into `missions-store.ts` + `missions-board.ts` (target: no file >800 lines).
Delete the pinned copies at the top of `loop-primitive.test.ts`. Gate: all `mission*.test.ts`.

**D3 — one receipt table.** Add migration `00xx_loop_receipts.sql`:
`loop_receipts(loop_id, loop_kind, tick, source, status, started_at, finished_at, duration_ms, cost_usd, evidence_sha256, summary, error, owner_email)`,
PK `(loop_id, tick)`. Dual-write from `recordMissionTickOutcome` and `completeRecurringJobRun` for one release, backfill, then:
- drop `mission_ticks` (and stop parsing `sha256=` out of `proof_output`)
- drop `job_events` rows with `action='run'` (keep mutation audit rows, or move them to `run_events`)

**D4 — one alarm entry point.** Collapse `UserAgent.runJobAlarm` / `runMissionAlarm` / `scheduleJobAlarm` / `scheduleMissionAlarm` /
`ensureMissionAlarm` / `scheduleMissionWakeup` / `cancelJobAlarm` / `cancelMissionAlarm` (8 methods) into
`scheduleLoop` / `cancelLoop` / `runLoopAlarm({loopId, kind})`. The `*/5` cron keeps `scanDueMissions`, renamed `scanDueLoops`, as the missed-alarm rescue for every interval loop (`triggerAccepts` already allows `cron` for interval loops).

**D5 — watches as loops.** `routes/mcp-events.ts` runs `stepLoop(fire{event})` before waking the target; `touchMcpEventSubscription` persists `ticksUsed`.
Optional `maxTicks`/`maxUsd` on subscriptions then come free.

**D6 — one status column.** After D1–D5, `jobs.status` and `missions.status` can both store `LoopStatus` (+ `contract_locked` on missions).
Then merge `jobs` + `missions` into `loops` (mission contract fields nullable) and delete the duplicate Effect aggregate decide/evolve in `domain/Job/Job.aggregate.ts`.

## Behavior decisions encoded in loop-primitive (review before D1/D2)

1. **Fail closed.** Malformed caps, negative/non-finite usage, unparseable `expiresAt`, or no clock = exhausted.
2. **Exhausted jobs stay dead** (matches `saveJobEdit`). Exhausted missions/watches whose budget is raised go to `paused`; an explicit `resume` re-arms them (matches today's halted → resume).
3. **No overlapping ticks.** A second `fire` while a tick is in flight is rejected.
4. **`done` needs evidence.** `verify{passed:true}` needs a `verified` receipt with a 64-hex `evidenceSha256`.
5. **Mission `halted` splits** into `paused` (manual) and `exhausted` (budget), so the UI can say which one.
6. **Cadence bounds stay per kind** (`CADENCE_BOUNDS`). Unifying them would change behavior, so it is not done here.

## Known unrelated failures on main (7f81853)

- `node scripts/rpc-audit.mjs`: 1 R4 in `src/amber-hitl.ts`. Pre-existing; loop-primitive adds 0.
- `node scripts/test-inventory.mjs`: `voice-fast-opener`, `voice-latency`, `voice-resilient-transcriber` tests are not wired (from #502).
