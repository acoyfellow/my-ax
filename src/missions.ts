import { accentVarsCss } from "./accent";
import type { AccessIdentity } from "./auth";
import { getUserAgent } from "./agent-stub";
import { SESSION_SQL, sessionWrite, type SessionStoreDb } from "./domain/Session/Session.store";
import { updateRunBoundsJson, type RunStoreDb } from "./domain/Run/Run.store";
import { notifyOwner } from "./notify";
import type { Env } from "./types";

export type MissionStatus =
  | "draft"
  | "armed"
  | "running"
  | "waiting_decision"
  | "verifying"
  | "done"
  | "halted";

export type MissionEvent =
  | "lock"
  | "start"
  | "pause"
  | "resume"
  | "request_decision"
  | "begin_verify"
  | "verify_pass"
  | "verify_fail"
  | "halt";

export type MissionTickStatus =
  | "running"
  | "ok"
  | "waiting_decision"
  | "verified"
  | "failed"
  | "halted";

export interface MissionRow {
  id: string;
  owner_email: string;
  title: string;
  north_star: string;
  goal: string;
  gate: string;
  proof: string;
  scope_json: string;
  status: MissionStatus;
  cadence_secs: number;
  max_ticks: number;
  ticks_used: number;
  budget_usd: number;
  spent_usd: number;
  baseline_spent_usd?: number | null;
  spend_started_ms?: number | null;
  session_id: string | null;
  parent_session_id?: string | null;
  schedule_id: string | null;
  last_decision_id: string | null;
  last_receipt: string;
  last_error: string | null;
  next_tick_at: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface MissionTickRow {
  id: string;
  mission_id: string;
  owner_email: string;
  tick_number: number;
  trigger: string;
  status: MissionTickStatus;
  summary: string;
  proof_output: string;
  cost_usd: number;
  started_at: string;
  finished_at: string | null;
}

export interface MissionView {
  id: string;
  title: string;
  northStar: string;
  goal: string;
  gate: string;
  proof: string;
  contractLocked?: boolean;
  scope: string[];
  status: MissionStatus;
  cadenceSecs: number;
  maxTicks: number | null;
  ticksUsed: number;
  budgetUsd: number | null;
  spentUsd: number;
  sessionId: string | null;
  parentSessionId?: string | null;
  scheduleId: string | null;
  lastDecisionId: string | null;
  decisionHref?: string | null;
  lastReceipt: string;
  lastError: string | null;
  nextTickAt: string | null;
  boardUrl: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface MissionPendingDecision {
  id: string;
  question: string;
  options: string[];
  href: string;
  pageHref: string;
  open: boolean;
  amberProgramId?: string | null;
}

export interface MissionTickView {
  id: string;
  missionId: string;
  tickNumber: number;
  trigger: string;
  status: MissionTickStatus;
  summary: string;
  proofOutput: string;
  costUsd: number;
  startedAt: string;
  finishedAt: string | null;
}

export interface CreateMissionInput {
  title: string;
  northStar?: string;
  goal?: string;
  gate?: string;
  proof?: string;
  scope?: string[];
  cadenceSecs?: number;
  maxTicks?: number | null;
  budgetUsd?: number | null;
  sessionId?: string | null;
  parentSessionId?: string | null;
}

export interface LockMissionInput {
  goal?: string;
  gate?: string;
  proof?: string;
  scope?: string[];
  cadenceSecs?: number;
  maxTicks?: number | null;
  budgetUsd?: number | null;
}

export type MissionProofVerifier = "command" | "assay" | "spock" | "semguard" | "http" | "test" | "manual";

export interface MissionProofCheck {
  name: string;
  passed: boolean;
  output?: string;
}

export interface MissionProofReceipt {
  command?: string;
  exitCode?: number;
  verifier?: MissionProofVerifier;
  evidenceSha256?: string;
  chainDigest?: string;
  kilnClean?: boolean;
  checks?: MissionProofCheck[];
}

export interface EvaluatedMissionProof {
  ok: boolean;
  reason?: string;
  verifier: MissionProofVerifier;
  digest: string;
  exitCode: number | null;
  checkCount: number;
  passedChecks: number;
  formattedOutput: string;
}

const PROOF_VERIFIERS = new Set<MissionProofVerifier>(["command", "assay", "spock", "semguard", "http", "test", "manual"]);

export function parseMissionProofReceipt(raw: Record<string, unknown>): MissionProofReceipt | undefined {
  const source = raw.receipt && typeof raw.receipt === "object" && !Array.isArray(raw.receipt)
    ? (raw.receipt as Record<string, unknown>)
    : raw;
  const command = typeof source.command === "string"
    ? source.command.trim()
    : typeof source.proofCommand === "string"
      ? source.proofCommand.trim()
      : undefined;
  const exitCode = typeof source.exitCode === "number" && Number.isFinite(source.exitCode)
    ? source.exitCode
    : undefined;
  const rawVerifier = typeof source.verifier === "string"
    ? source.verifier.trim()
    : typeof source.verifiedBy === "string"
      ? source.verifiedBy.trim()
      : undefined;
  const verifier = rawVerifier && PROOF_VERIFIERS.has(rawVerifier as MissionProofVerifier)
    ? (rawVerifier as MissionProofVerifier)
    : undefined;
  const evidenceSha256 = typeof source.evidenceSha256 === "string"
    ? source.evidenceSha256.trim()
    : typeof source.evidenceHash === "string"
      ? source.evidenceHash.trim()
      : undefined;
  const chainDigest = typeof source.chainDigest === "string"
    ? source.chainDigest.trim()
    : typeof source.chain_digest === "string"
      ? source.chain_digest.trim()
      : undefined;
  const kilnClean = typeof source.kilnClean === "boolean"
    ? source.kilnClean
    : typeof source.kiln_clean === "boolean"
      ? source.kiln_clean
      : undefined;
  const checks = Array.isArray(source.checks)
    ? source.checks
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object" && !Array.isArray(item)))
        .map((item) => ({
          name: typeof item.name === "string" ? item.name.trim() : "",
          passed: item.passed === true,
          ...(typeof item.output === "string" ? { output: item.output.slice(0, 400) } : {}),
        }))
    : undefined;
  if (
    command === undefined &&
    exitCode === undefined &&
    verifier === undefined &&
    evidenceSha256 === undefined &&
    chainDigest === undefined &&
    kilnClean === undefined &&
    checks === undefined
  ) {
    return undefined;
  }
  return { command, exitCode, verifier, evidenceSha256, chainDigest, kilnClean, checks };
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function evaluateMissionProofReceipt(
  proofOutput: string,
  receipt?: MissionProofReceipt,
): Promise<EvaluatedMissionProof> {
  const trimmed = proofOutput.trim();
  const verifier: MissionProofVerifier = receipt?.verifier ?? (
    receipt?.exitCode !== undefined || (receipt?.checks && receipt.checks.length > 0) || receipt?.command
      ? "command"
      : "manual"
  );
  if (!trimmed) {
    return {
      ok: false,
      reason: "Verified completion requires non-empty proofOutput",
      verifier,
      digest: "",
      exitCode: null,
      checkCount: 0,
      passedChecks: 0,
      formattedOutput: "",
    };
  }

  const fullDigest = await sha256Hex(trimmed);
  const shortDigest = fullDigest.slice(0, 16);

  if (receipt?.exitCode !== undefined) {
    if (!Number.isInteger(receipt.exitCode) || receipt.exitCode !== 0) {
      return {
        ok: false,
        reason: `Proof receipt failed with non-zero exitCode (${String(receipt.exitCode)})`,
        verifier,
        digest: fullDigest,
        exitCode: Number.isFinite(receipt.exitCode) ? Math.trunc(receipt.exitCode) : null,
        checkCount: receipt.checks?.length ?? 0,
        passedChecks: (receipt.checks ?? []).filter((c) => c.passed).length,
        formattedOutput: trimmed,
      };
    }
  }

  if (receipt?.evidenceSha256 !== undefined) {
    const expected = receipt.evidenceSha256.trim().toLowerCase().replace(/^sha256:/, "");
    if (expected.length < 16 || !fullDigest.startsWith(expected)) {
      return {
        ok: false,
        reason: "Proof receipt evidenceSha256 does not match proofOutput",
        verifier,
        digest: fullDigest,
        exitCode: receipt.exitCode ?? null,
        checkCount: receipt.checks?.length ?? 0,
        passedChecks: (receipt.checks ?? []).filter((c) => c.passed).length,
        formattedOutput: trimmed,
      };
    }
  }

  if (receipt?.chainDigest !== undefined) {
    const cleanChain = receipt.chainDigest.trim().toLowerCase().replace(/^sha256:/, "");
    if (!/^[0-9a-f]{16,128}$/.test(cleanChain)) {
      return {
        ok: false,
        reason: "Proof receipt chainDigest must be a valid hex digest (at least 16 hex chars)",
        verifier,
        digest: fullDigest,
        exitCode: receipt.exitCode ?? null,
        checkCount: receipt.checks?.length ?? 0,
        passedChecks: (receipt.checks ?? []).filter((c) => c.passed).length,
        formattedOutput: trimmed,
      };
    }
  }

  if (receipt?.kilnClean === false) {
    return {
      ok: false,
      reason: "Proof receipt rejected by Kiln diff anti-cheat (kilnClean=false)",
      verifier,
      digest: fullDigest,
      exitCode: receipt.exitCode ?? null,
      checkCount: receipt.checks?.length ?? 0,
      passedChecks: (receipt.checks ?? []).filter((c) => c.passed).length,
      formattedOutput: trimmed,
    };
  }

  const checks = Array.isArray(receipt?.checks) ? receipt.checks : [];
  if (receipt?.checks !== undefined) {
    if (checks.length === 0) {
      return {
        ok: false,
        reason: "Proof receipt checks array must not be empty",
        verifier,
        digest: fullDigest,
        exitCode: receipt.exitCode ?? null,
        checkCount: 0,
        passedChecks: 0,
        formattedOutput: trimmed,
      };
    }
    const failed = checks.find((check) => check.passed !== true);
    if (failed) {
      return {
        ok: false,
        reason: `Proof check failed: ${failed.name || "unnamed"}`,
        verifier,
        digest: fullDigest,
        exitCode: receipt.exitCode ?? null,
        checkCount: checks.length,
        passedChecks: checks.filter((c) => c.passed).length,
        formattedOutput: trimmed,
      };
    }
  }

  const machineVerifier = verifier !== "manual";
  const hasMachineSignal =
    receipt?.exitCode === 0 ||
    checks.length > 0 ||
    Boolean(receipt?.command?.trim()) ||
    Boolean(receipt?.evidenceSha256?.trim()) ||
    Boolean(receipt?.chainDigest?.trim());
  if (machineVerifier && !hasMachineSignal) {
    return {
      ok: false,
      reason: `Machine verifier '${verifier}' requires exitCode=0, checks, command, evidenceSha256, or chainDigest`,
      verifier,
      digest: fullDigest,
      exitCode: null,
      checkCount: 0,
      passedChecks: 0,
      formattedOutput: trimmed,
    };
  }

  const cleanChain = receipt?.chainDigest?.trim().toLowerCase().replace(/^sha256:/, "");
  const metaParts = [
    `sha256=${shortDigest}`,
    `verifier=${verifier}`,
    ...(receipt?.exitCode !== undefined ? [`exit=${receipt.exitCode}`] : []),
    ...(cleanChain ? [`chain=${cleanChain.slice(0, 16)}`] : []),
    ...(receipt?.kilnClean === true ? [`kiln=clean`] : []),
    ...(checks.length > 0 ? [`checks=${checks.length}/${checks.length}`] : []),
    ...(receipt?.command?.trim() ? [`cmd=${receipt.command.trim().slice(0, 120)}`] : []),
  ];
  const stamp = `[receipt ${metaParts.join(" ")}]`;
  const formattedOutput = `${stamp}\n${trimmed}`.slice(0, 4000);

  return {
    ok: true,
    verifier,
    digest: fullDigest,
    exitCode: receipt?.exitCode ?? null,
    checkCount: checks.length,
    passedChecks: checks.length,
    formattedOutput,
  };
}

const MIN_CADENCE_SECS = 30;
const MAX_CADENCE_SECS = 3600;
const MIN_TICKS = 1;
const MAX_TICKS = 10_000;
const MIN_BUDGET_USD = 0.05;
const MAX_BUDGET_USD = 10_000;

const TRANSITIONS: Record<MissionStatus, Partial<Record<MissionEvent, MissionStatus>>> = {
  draft: { lock: "armed", halt: "halted" },
  armed: { lock: "armed", start: "running", halt: "halted" },
  running: {
    pause: "halted",
    halt: "halted",
    request_decision: "waiting_decision",
    begin_verify: "verifying",
    verify_pass: "done",
  },
  waiting_decision: {
    resume: "running",
    start: "running",
    halt: "halted",
  },
  verifying: {
    verify_pass: "done",
    verify_fail: "running",
    halt: "halted",
  },
  halted: {
    lock: "armed",
    resume: "running",
    start: "running",
  },
  done: {},
};

export function nextMissionStatus(from: MissionStatus, event: MissionEvent): MissionStatus | null {
  return TRANSITIONS[from]?.[event] ?? null;
}

export function clampCadenceSecs(value: unknown, fallback = 180): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : fallback;
  return Math.max(MIN_CADENCE_SECS, Math.min(MAX_CADENCE_SECS, n));
}

export function missionWatchdogCadenceSecs(cadenceSecs: number): number {
  const base = clampCadenceSecs(cadenceSecs, 180);
  return Math.min(MAX_CADENCE_SECS, Math.max(base * 3, 600));
}

export function clampMaxTicks(value: unknown, fallback = 0): number {
  if (value === null) return 0;
  if (value === undefined) return fallback > 0 ? Math.max(MIN_TICKS, Math.min(MAX_TICKS, Math.trunc(fallback))) : 0;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback > 0 ? Math.max(MIN_TICKS, Math.min(MAX_TICKS, Math.trunc(fallback))) : 0;
  }
  if (value <= 0) return 0;
  return Math.max(MIN_TICKS, Math.min(MAX_TICKS, Math.trunc(value)));
}

export function clampBudgetUsd(value: unknown, fallback = 0): number {
  if (value === null) return 0;
  if (value === undefined) {
    return fallback > 0 ? Math.round(Math.max(MIN_BUDGET_USD, Math.min(MAX_BUDGET_USD, fallback)) * 100) / 100 : 0;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback > 0 ? Math.round(Math.max(MIN_BUDGET_USD, Math.min(MAX_BUDGET_USD, fallback)) * 100) / 100 : 0;
  }
  if (value <= 0) return 0;
  return Math.round(Math.max(MIN_BUDGET_USD, Math.min(MAX_BUDGET_USD, value)) * 100) / 100;
}

export function normalizeScope(scope: unknown): string[] {
  if (!Array.isArray(scope)) return [];
  const out: string[] = [];
  for (const item of scope) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().slice(0, 300);
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
    if (out.length >= 24) break;
  }
  return out;
}

export function hasCompleteContract(m: { goal: string; gate: string; proof: string }): boolean {
  return m.goal.trim().length > 0 && m.gate.trim().length > 0 && m.proof.trim().length > 0;
}

export function budgetExhaustedReason(m: {
  ticks_used: number;
  max_ticks: number | null;
  spent_usd: number;
  budget_usd: number | null;
}): string | null {
  if (typeof m.max_ticks === "number" && m.max_ticks > 0 && m.ticks_used >= m.max_ticks) {
    return `Tick budget reached (${m.ticks_used}/${m.max_ticks} ticks)`;
  }
  if (typeof m.budget_usd === "number" && m.budget_usd > 0 && m.spent_usd >= m.budget_usd) {
    return `Cost budget reached ($${m.spent_usd.toFixed(2)}/$${m.budget_usd.toFixed(2)})`;
  }
  return null;
}

function parseScopeJson(raw: string): string[] {
  try {
    return normalizeScope(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function missionDecisionHref(
  sessionId: string | null,
  decisionId: string | null,
  parentSessionId?: string | null,
): string | null {
  const id = typeof decisionId === "string" ? decisionId.trim() : "";
  if (!id) return null;
  const preferred = (typeof parentSessionId === "string" ? parentSessionId.trim() : "") || (typeof sessionId === "string" ? sessionId.trim() : "");
  if (preferred) return `/?session=${encodeURIComponent(preferred)}&decision=${encodeURIComponent(id)}`;
  return `/api/decisions/${encodeURIComponent(id)}?page=1`;
}

export function missionRowToView(row: MissionRow): MissionView {
  const parentSessionId = row.parent_session_id ?? null;
  return {
    id: row.id,
    title: row.title,
    northStar: row.north_star,
    goal: row.goal,
    gate: row.gate,
    proof: row.proof,
    contractLocked: hasCompleteContract(row),
    scope: parseScopeJson(row.scope_json),
    status: row.status,
    cadenceSecs: row.cadence_secs,
    maxTicks: row.max_ticks > 0 ? row.max_ticks : null,
    ticksUsed: row.ticks_used,
    budgetUsd: Number(row.budget_usd) > 0 ? Number(row.budget_usd) : null,
    spentUsd: Number(row.spent_usd),
    sessionId: row.session_id,
    parentSessionId,
    scheduleId: row.schedule_id,
    lastDecisionId: row.last_decision_id,
    decisionHref: missionDecisionHref(row.session_id, row.last_decision_id, parentSessionId),
    lastReceipt: row.last_receipt,
    lastError: row.last_error,
    nextTickAt: row.next_tick_at,
    boardUrl: `/missions/${encodeURIComponent(row.id)}/board`,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

export function tickRowToView(row: MissionTickRow): MissionTickView {
  return {
    id: row.id,
    missionId: row.mission_id,
    tickNumber: row.tick_number,
    trigger: row.trigger,
    status: row.status,
    summary: row.summary,
    proofOutput: row.proof_output,
    costUsd: Number(row.cost_usd),
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

export async function getMissionRow(env: Env, ownerEmail: string, id: string): Promise<MissionRow | null> {
  const row = await env.DB.prepare(
    `SELECT * FROM missions WHERE id = ? AND owner_email = ? LIMIT 1`,
  ).bind(id, ownerEmail.toLowerCase()).first<MissionRow>();
  return row ?? null;
}

async function sumSessionSpanCostUsd(
  env: Env,
  ownerEmail: string,
  sessionId: string | null | undefined,
  sinceMs?: number,
): Promise<number> {
  if (!sessionId) return 0;
  try {
    const query =
      typeof sinceMs === "number" && Number.isFinite(sinceMs)
        ? env.DB.prepare(
            `SELECT COALESCE(SUM(cost_usd), 0) AS total
               FROM pi_spans
              WHERE owner_email = ? AND chat_id = ? AND started_ms >= ?`,
          ).bind(ownerEmail.toLowerCase(), sessionId, Math.floor(sinceMs))
        : env.DB.prepare(
            `SELECT COALESCE(SUM(cost_usd), 0) AS total
               FROM pi_spans
              WHERE owner_email = ? AND chat_id = ?`,
          ).bind(ownerEmail.toLowerCase(), sessionId);
    const res = await query.first<{ total: number | null }>();
    const total = Number(res?.total ?? 0);
    return Number.isFinite(total) && total > 0 ? Math.round(total * 10000) / 10000 : 0;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("no such table")) return 0;
    return 0;
  }
}

async function writeMissionSpendBaseline(
  env: Env,
  ownerEmail: string,
  missionId: string,
  sessionId: string | null | undefined,
  startedMs: number,
  markStarted = true,
): Promise<{ baselineSpentUsd: number; spendStartedMs: number }> {
  const effectiveStartMs = Math.floor(startedMs);
  const storedStartMs = markStarted ? effectiveStartMs : 0;
  const baselineSpentUsd = await sumSessionSpanCostUsd(env, ownerEmail, sessionId, effectiveStartMs);
  try {
    await env.DB.prepare(
      `UPDATE missions SET baseline_spent_usd = ?, spend_started_ms = ? WHERE id = ? AND owner_email = ?`,
    ).bind(baselineSpentUsd, storedStartMs, missionId, ownerEmail.toLowerCase()).run();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("no such column")) {
      console.error("mission_spend_baseline_update_failed", { missionId, err: msg });
    }
  }
  return { baselineSpentUsd, spendStartedMs: storedStartMs };
}

function hasRecordedSpendStart(row: Pick<MissionRow, "spend_started_ms">): boolean {
  return typeof row.spend_started_ms === "number" && Number.isFinite(row.spend_started_ms) && row.spend_started_ms > 0;
}

function isUnstartedMission(row: Pick<MissionRow, "status" | "ticks_used" | "spend_started_ms">): boolean {
  return (
    row.ticks_used === 0 &&
    !hasRecordedSpendStart(row) &&
    (row.status === "draft" || row.status === "armed" || row.status === "halted")
  );
}

function isFrozenSpendMission(row: Pick<MissionRow, "status">): boolean {
  return row.status === "done" || row.status === "halted";
}

async function countMissionsSharingSession(
  env: Env,
  ownerEmail: string,
  sessionId: string | null | undefined,
): Promise<number> {
  if (!sessionId) return 0;
  try {
    const res = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM missions WHERE owner_email = ? AND session_id = ?`,
    ).bind(ownerEmail.toLowerCase(), sessionId).first<{ cnt: number | null }>();
    return Number(res?.cnt ?? 0);
  } catch {
    return 1;
  }
}

async function sumMissionTickWindowSpanCostUsd(
  env: Env,
  ownerEmail: string,
  missionId: string,
  sessionId: string,
  sinceMs?: number,
): Promise<number> {
  try {
    const ticksRes = await env.DB.prepare(
      `SELECT started_at, finished_at
         FROM mission_ticks
        WHERE mission_id = ? AND owner_email = ?
        ORDER BY tick_number ASC`,
    ).bind(missionId, ownerEmail.toLowerCase()).all<{
      started_at: string;
      finished_at: string | null;
    }>();
    const ticks = ticksRes.results ?? [];
    if (ticks.length === 0) return 0;
    const nowMs = Date.now();
    const windows: Array<[number, number]> = [];
    for (const t of ticks) {
      const start = Date.parse(t.started_at);
      if (!Number.isFinite(start)) continue;
      const clampedStart =
        typeof sinceMs === "number" && Number.isFinite(sinceMs)
          ? Math.max(start, Math.floor(sinceMs))
          : start;
      const rawEnd = t.finished_at ? Date.parse(t.finished_at) : nowMs;
      const end = Number.isFinite(rawEnd) ? Math.max(clampedStart, rawEnd) : nowMs;
      if (windows.length > 0 && clampedStart <= windows[windows.length - 1]![1]) {
        windows[windows.length - 1]![1] = Math.max(windows[windows.length - 1]![1], end);
      } else {
        windows.push([clampedStart, end]);
      }
    }
    if (windows.length === 0) return 0;
    let total = 0;
    for (const [wStart, wEnd] of windows) {
      const res = await env.DB.prepare(
        `SELECT COALESCE(SUM(cost_usd), 0) AS total
           FROM pi_spans
          WHERE owner_email = ? AND chat_id = ? AND started_ms >= ? AND started_ms <= ?`,
      ).bind(ownerEmail.toLowerCase(), sessionId, wStart, wEnd).first<{ total: number | null }>();
      const part = Number(res?.total ?? 0);
      if (Number.isFinite(part) && part > 0) total += part;
    }
    return total > 0 ? Math.round(total * 10000) / 10000 : 0;
  } catch {
    return 0;
  }
}

async function sumExplicitMissionTickCostUsd(
  env: Env,
  ownerEmail: string,
  missionId: string,
): Promise<number> {
  try {
    const res = await env.DB.prepare(
      `SELECT COALESCE(SUM(cost_usd), 0) AS total
         FROM mission_ticks
        WHERE mission_id = ? AND owner_email = ?`,
    ).bind(missionId, ownerEmail.toLowerCase()).first<{ total: number | null }>();
    const total = Number(res?.total ?? 0);
    return Number.isFinite(total) && total > 0 ? Math.round(total * 10000) / 10000 : 0;
  } catch {
    return 0;
  }
}

async function syncMissionSpend(
  env: Env,
  row: MissionRow,
  fallbackSessionId?: string | null,
): Promise<MissionRow> {
  if (isUnstartedMission(row)) {
    return row;
  }
  const recordedStartMs =
    typeof row.spend_started_ms === "number" && Number.isFinite(row.spend_started_ms) && row.spend_started_ms > 0
      ? Math.floor(row.spend_started_ms)
      : undefined;
  const createdMs = Date.parse(row.created_at);
  const sinceMs = recordedStartMs ?? (Number.isFinite(createdMs) ? createdMs : undefined);
  const baselineUsd =
    typeof row.baseline_spent_usd === "number" && Number.isFinite(row.baseline_spent_usd) && row.baseline_spent_usd > 0
      ? row.baseline_spent_usd
      : 0;

  const sharedCount = await countMissionsSharingSession(env, row.owner_email, row.session_id);
  const current = Number(row.spent_usd);

  if (sharedCount > 1 && row.session_id) {
    // Recompute exact tick-window spend for shared-session missions — also self-heals
    // previously double-counted rows (including already-halted/done rows) downward.
    const tickSpanTotal = await sumMissionTickWindowSpanCostUsd(env, row.owner_email, row.id, row.session_id, sinceMs);
    const explicitTotal = await sumExplicitMissionTickCostUsd(env, row.owner_email, row.id);
    const trueSpent = Math.round(Math.max(tickSpanTotal, explicitTotal) * 10000) / 10000;
    if (isFrozenSpendMission(row)) {
      if (trueSpent >= current) return row;
    } else if (trueSpent === current) {
      return row;
    }
    await env.DB.prepare(
      `UPDATE missions SET spent_usd = ? WHERE id = ? AND owner_email = ?`,
    ).bind(trueSpent, row.id, row.owner_email).run();
    return { ...row, spent_usd: trueSpent };
  }

  if (isFrozenSpendMission(row)) {
    return row;
  }

  const primaryTotal = await sumSessionSpanCostUsd(env, row.owner_email, row.session_id, sinceMs);
  let observed = Math.max(0, Math.round((primaryTotal - baselineUsd) * 10000) / 10000);
  if (observed === 0 && fallbackSessionId && fallbackSessionId !== row.session_id) {
    const fbShared = await countMissionsSharingSession(env, row.owner_email, fallbackSessionId);
    observed = fbShared > 1
      ? await sumMissionTickWindowSpanCostUsd(env, row.owner_email, row.id, fallbackSessionId, sinceMs)
      : await sumSessionSpanCostUsd(env, row.owner_email, fallbackSessionId, sinceMs);
  }
  if (observed <= current) return row;
  const rounded = Math.round(observed * 10000) / 10000;
  await env.DB.prepare(
    `UPDATE missions SET spent_usd = ? WHERE id = ? AND owner_email = ?`,
  ).bind(rounded, row.id, row.owner_email).run();
  return { ...row, spent_usd: rounded };
}

export async function listMissions(env: Env, ownerEmail: string, limit = 50): Promise<MissionView[]> {
  const bounded = Math.max(1, Math.min(100, Math.trunc(limit)));
  const res = await env.DB.prepare(
    `SELECT * FROM missions WHERE owner_email = ? ORDER BY updated_at DESC LIMIT ?`,
  ).bind(ownerEmail.toLowerCase(), bounded).all<MissionRow>();
  const rows = await Promise.all((res.results ?? []).map((row) => syncMissionSpend(env, row)));
  return rows.map(missionRowToView);
}

export async function listMissionTicks(env: Env, ownerEmail: string, missionId: string, limit = 30): Promise<MissionTickView[]> {
  const bounded = Math.max(1, Math.min(100, Math.trunc(limit)));
  const res = await env.DB.prepare(
    `SELECT * FROM mission_ticks WHERE mission_id = ? AND owner_email = ? ORDER BY tick_number DESC LIMIT ?`,
  ).bind(missionId, ownerEmail.toLowerCase(), bounded).all<MissionTickRow>();
  return (res.results ?? []).map(tickRowToView);
}

async function findLatestOpenDecisionId(
  env: Env,
  ownerEmail: string,
  sessionIds: Array<string | null | undefined>,
): Promise<string | null> {
  const email = ownerEmail.toLowerCase();
  const seen = new Set<string>();
  for (const rawSessionId of sessionIds) {
    const sid = typeof rawSessionId === "string" ? rawSessionId.trim() : "";
    if (!sid || seen.has(sid)) continue;
    seen.add(sid);
    try {
      const hit = await env.DB.prepare(
        `SELECT id FROM runs
          WHERE owner_email = ? AND session_id = ? AND status = 'open'
            AND json_extract(bounds_json, '$.surface') = 'decision'
          ORDER BY created_at DESC LIMIT 1`,
      ).bind(email, sid).first<{ id: string }>();
      if (hit?.id) return hit.id;
    } catch {
      continue;
    }
  }
  return null;
}

async function readMissionPendingDecision(
  env: Env,
  ownerEmail: string,
  decisionId: string | null,
  fallbackSessionId: string | null,
  parentSessionId: string | null = null,
): Promise<MissionPendingDecision | null> {
  const email = ownerEmail.toLowerCase();
  const targetId = decisionId?.trim() || (await findLatestOpenDecisionId(env, email, [fallbackSessionId, parentSessionId]));
  if (!targetId) return null;
  try {
    const row = await env.DB.prepare(
      `SELECT id, session_id, status, bounds_json FROM runs
        WHERE id = ? AND owner_email = ? LIMIT 1`,
    ).bind(targetId, email).first<{ id: string; session_id: string | null; status: string; bounds_json: string }>();
    if (!row) return null;
    const parsed = JSON.parse(row.bounds_json) as {
      question?: unknown;
      options?: unknown;
      sessionId?: unknown;
      parentSessionId?: unknown;
      amberProgramId?: unknown;
    };
    const question = typeof parsed.question === "string" ? parsed.question.trim() : "";
    const options = Array.isArray(parsed.options)
      ? parsed.options.map((opt) => String(opt).trim()).filter(Boolean)
      : [];
    const sid = (typeof parsed.sessionId === "string" && parsed.sessionId.trim()) || row.session_id || fallbackSessionId;
    const parentSid =
      (typeof parentSessionId === "string" && parentSessionId.trim()) ||
      (typeof parsed.parentSessionId === "string" && parsed.parentSessionId.trim()) ||
      null;
    const amberProgramId =
      typeof parsed.amberProgramId === "string" && parsed.amberProgramId.trim()
        ? parsed.amberProgramId.trim()
        : null;
    const href = missionDecisionHref(sid, row.id, parentSid) ?? `/api/decisions/${encodeURIComponent(row.id)}?page=1`;
    return {
      id: row.id,
      question,
      options,
      href,
      pageHref: `/api/decisions/${encodeURIComponent(row.id)}?page=1`,
      open: row.status === "open",
      ...(amberProgramId ? { amberProgramId } : {}),
    };
  } catch {
    return null;
  }
}

async function writeMissionParentSession(
  env: Env,
  ownerEmail: string,
  missionId: string,
  parentSessionId: string | null | undefined,
): Promise<void> {
  const parent = typeof parentSessionId === "string" ? parentSessionId.trim() : "";
  if (!parent) return;
  try {
    await env.DB.prepare(
      `UPDATE missions SET parent_session_id = ? WHERE id = ? AND owner_email = ?`,
    ).bind(parent, missionId, ownerEmail.toLowerCase()).run();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("no such column")) {
      console.error("mission_parent_session_update_failed", { missionId, err: msg });
    }
  }
}

async function attachDecisionToMissionParentSession(
  env: Env,
  ownerEmail: string,
  decisionId: string | null,
  parentSessionId: string | null | undefined,
  missionId: string,
): Promise<void> {
  const did = typeof decisionId === "string" ? decisionId.trim() : "";
  const parent = typeof parentSessionId === "string" ? parentSessionId.trim() : "";
  if (!did || !parent) return;
  const email = ownerEmail.toLowerCase();
  try {
    const row = await env.DB.prepare(
      `SELECT bounds_json FROM runs WHERE id = ? AND owner_email = ? LIMIT 1`,
    ).bind(did, email).first<{ bounds_json: string }>();
    if (!row?.bounds_json) return;
    const parsed = JSON.parse(row.bounds_json) as Record<string, unknown>;
    if (parsed.parentSessionId === parent && parsed.missionId === missionId) return;
    const nextBounds = { ...parsed, parentSessionId: parent, missionId };
    await updateRunBoundsJson(env.DB as unknown as RunStoreDb, did, email, JSON.stringify(nextBounds));
  } catch {
    return;
  }
}

async function announceToParentSession(
  env: Env,
  ownerEmail: string,
  row: Pick<MissionRow, "id" | "session_id" | "parent_session_id">,
  message: string,
  idempotencyKey: string,
): Promise<boolean> {
  const parent = typeof row.parent_session_id === "string" ? row.parent_session_id.trim() : "";
  if (!parent || parent === row.session_id || !env.USER_AGENT) return false;
  try {
    const { sessionControl } = await import("./session-control");
    const control = await sessionControl(
      env,
      { email: ownerEmail.toLowerCase(), sub: `mission:${ownerEmail.toLowerCase()}` } as AccessIdentity,
      parent,
    );
    await control.inject(message, idempotencyKey);
    return true;
  } catch (err) {
    console.error("mission_parent_session_announce_failed", { missionId: row.id, parentSessionId: parent, err: String(err) });
    return false;
  }
}

export async function linkDecisionToSessionMission(
  env: Env,
  ownerEmail: string,
  sessionId: string,
  decisionId: string,
): Promise<string | null> {
  const email = ownerEmail.toLowerCase();
  const sid = sessionId.trim();
  const did = decisionId.trim();
  if (!sid || !did) return null;
  try {
    const row = await env.DB.prepare(
      `SELECT * FROM missions
        WHERE owner_email = ? AND session_id = ?
          AND status IN ('running', 'waiting_decision', 'verifying', 'armed')
        ORDER BY updated_at DESC LIMIT 1`,
    ).bind(email, sid).first<MissionRow>();
    if (!row?.id) return null;
    const now = new Date().toISOString();
    await env.DB.prepare(
      `UPDATE missions SET last_decision_id = ?, updated_at = ? WHERE id = ? AND owner_email = ?`,
    ).bind(did, now, row.id, email).run();
    if (row.parent_session_id) {
      await attachDecisionToMissionParentSession(env, email, did, row.parent_session_id, row.id);
    }
    return row.id;
  } catch {
    return null;
  }
}

export async function unlinkDecisionFromMissions(
  env: Env,
  ownerEmail: string,
  decisionId: string,
  options: { resumeIfWaiting?: boolean; summary?: string; scheduleAlarm?: boolean } = {},
): Promise<string[]> {
  const email = ownerEmail.toLowerCase();
  const did = decisionId.trim();
  if (!did) return [];
  const linked = await env.DB.prepare(
    `SELECT * FROM missions WHERE owner_email = ? AND last_decision_id = ?`,
  )
    .bind(email, did)
    .all<MissionRow>()
    .catch(() => ({ results: [] as MissionRow[] }));
  const rows = linked.results ?? [];
  if (rows.length === 0) return [];

  const now = new Date().toISOString();
  const summary = (options.summary ?? "").trim().slice(0, 1200);
  const unlinkedIds: string[] = [];

  for (const row of rows) {
    await env.DB.prepare(
      `UPDATE missions
          SET last_decision_id = NULL,
              last_receipt = CASE WHEN ? != '' THEN ? ELSE last_receipt END,
              updated_at = ?
        WHERE id = ? AND owner_email = ? AND last_decision_id = ?`,
    )
      .bind(summary, summary, now, row.id, email, did)
      .run()
      .catch(() => undefined);
    unlinkedIds.push(row.id);

    if (row.status === "waiting_decision" && options.resumeIfWaiting !== false) {
      await startMission(env, email, row.id, { scheduleAlarm: options.scheduleAlarm }).catch(() => undefined);
    }
  }
  return unlinkedIds;
}

export async function getMissionWithTicks(
  env: Env,
  ownerEmail: string,
  id: string,
): Promise<{ mission: MissionView; ticks: MissionTickView[]; pendingDecision: MissionPendingDecision | null } | null> {
  const email = ownerEmail.toLowerCase();
  const raw = await getMissionRow(env, email, id);
  if (!raw) return null;
  let row = await syncMissionSpend(env, raw);
  if (row.status === "waiting_decision" && !row.last_decision_id && (row.session_id || row.parent_session_id)) {
    const openId = await findLatestOpenDecisionId(env, email, [row.session_id, row.parent_session_id]);
    if (openId) {
      await env.DB.prepare(
        `UPDATE missions SET last_decision_id = ? WHERE id = ? AND owner_email = ?`,
      ).bind(openId, row.id, email).run().catch(() => undefined);
      row = { ...row, last_decision_id: openId };
    }
  }
  if (row.status === "waiting_decision" && row.last_decision_id && row.parent_session_id) {
    await attachDecisionToMissionParentSession(env, email, row.last_decision_id, row.parent_session_id, row.id);
  }
  let pendingDecision =
    row.status === "waiting_decision" || row.last_decision_id
      ? await readMissionPendingDecision(env, email, row.last_decision_id, row.session_id, row.parent_session_id ?? null)
      : null;

  if (pendingDecision?.open && pendingDecision.amberProgramId) {
    const { hasConnectorAgentBinding, reconcileExternalAmberProgram } = await import("./amber-hitl");
    if (hasConnectorAgentBinding(env)) {
      const reconciled = await reconcileExternalAmberProgram(env, email, pendingDecision.amberProgramId).catch(() => null);
      if (reconciled && (reconciled.resolvedDecisionIds.length > 0 || reconciled.unlinkedMissionIds.includes(row.id))) {
        const refreshed = await getMissionRow(env, email, id);
        if (refreshed) row = refreshed;
        pendingDecision = row.last_decision_id
          ? await readMissionPendingDecision(env, email, row.last_decision_id, row.session_id, row.parent_session_id ?? null)
          : null;
      }
    }
  }

  if (pendingDecision && !pendingDecision.open && row.last_decision_id === pendingDecision.id) {
    await env.DB.prepare(
      `UPDATE missions SET last_decision_id = NULL WHERE id = ? AND owner_email = ? AND last_decision_id = ?`,
    ).bind(row.id, email, pendingDecision.id).run().catch(() => undefined);
    row = { ...row, last_decision_id: null };
    pendingDecision = null;
  }

  const ticks = await listMissionTicks(env, email, id, 30);
  return { mission: missionRowToView(row), ticks, pendingDecision };
}

export async function createMission(env: Env, ownerEmail: string, input: CreateMissionInput): Promise<MissionView> {
  const email = ownerEmail.toLowerCase();
  const title = (input.title ?? "").trim().slice(0, 140);
  if (!title) throw new Error("Mission title is required");
  const northStar = (input.northStar ?? title).trim().slice(0, 1000);
  const goal = (input.goal ?? "").trim().slice(0, 2000);
  const gate = (input.gate ?? "").trim().slice(0, 2000);
  const proof = (input.proof ?? "").trim().slice(0, 2000);
  const scope = normalizeScope(input.scope);
  const cadenceSecs = clampCadenceSecs(input.cadenceSecs, 180);
  const maxTicks = clampMaxTicks(input.maxTicks, 0);
  const budgetUsd = clampBudgetUsd(input.budgetUsd, 0);
  const status: MissionStatus = hasCompleteContract({ goal, gate, proof }) ? "armed" : "draft";
  const id = `msn_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const initialSessionId =
    (typeof input.sessionId === "string" && input.sessionId.trim() ? input.sessionId.trim() : null) ??
    (typeof input.parentSessionId === "string" && input.parentSessionId.trim() ? input.parentSessionId.trim() : null);

  await env.DB.prepare(
    `INSERT INTO missions (
      id, owner_email, title, north_star, goal, gate, proof, scope_json,
      status, cadence_secs, max_ticks, ticks_used, budget_usd, spent_usd,
      session_id, schedule_id, last_decision_id, last_receipt, last_error,
      next_tick_at, created_at, updated_at, completed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0.0, ?, NULL, NULL, '', NULL, NULL, ?, ?, NULL)`,
  ).bind(
    id,
    email,
    title,
    northStar,
    goal,
    gate,
    proof,
    JSON.stringify(scope),
    status,
    cadenceSecs,
    maxTicks,
    budgetUsd,
    initialSessionId,
    now,
    now,
  ).run();

  if (input.parentSessionId) {
    await writeMissionParentSession(env, email, id, input.parentSessionId);
  }
  await writeMissionSpendBaseline(env, email, id, initialSessionId, nowMs, false);

  const created = await getMissionRow(env, email, id);
  if (!created) throw new Error("Failed to read created mission");
  return missionRowToView(created);
}

export async function lockMissionContract(
  env: Env,
  ownerEmail: string,
  id: string,
  input: LockMissionInput,
): Promise<MissionView> {
  const email = ownerEmail.toLowerCase();
  const row = await getMissionRow(env, email, id);
  if (!row) throw new Error(`Mission ${id} not found`);
  const nextStatus = nextMissionStatus(row.status, "lock");
  if (!nextStatus) throw new Error(`Cannot lock contract while mission is ${row.status}`);
  const goal = ((input.goal ?? "").trim() || row.goal.trim()).slice(0, 2000);
  const gate = ((input.gate ?? "").trim() || row.gate.trim()).slice(0, 2000);
  const proof = ((input.proof ?? "").trim() || row.proof.trim()).slice(0, 2000);
  if (!hasCompleteContract({ goal, gate, proof })) {
    throw new Error("Contract requires non-empty goal, gate, and proof");
  }
  const scope = input.scope ? normalizeScope(input.scope) : parseScopeJson(row.scope_json);
  const cadenceSecs = clampCadenceSecs(input.cadenceSecs, row.cadence_secs);
  const maxTicks = clampMaxTicks(input.maxTicks, row.max_ticks);
  const budgetUsd = clampBudgetUsd(input.budgetUsd, row.budget_usd);
  const now = new Date().toISOString();

  await env.DB.prepare(
    `UPDATE missions
       SET goal = ?, gate = ?, proof = ?, scope_json = ?,
           cadence_secs = ?, max_ticks = ?, budget_usd = ?,
           status = ?, last_error = NULL, updated_at = ?
     WHERE id = ? AND owner_email = ?`,
  ).bind(
    goal,
    gate,
    proof,
    JSON.stringify(scope),
    cadenceSecs,
    maxTicks,
    budgetUsd,
    nextStatus,
    now,
    id,
    email,
  ).run();

  const updated = await getMissionRow(env, email, id);
  if (!updated) throw new Error(`Mission ${id} vanished after lock`);
  return missionRowToView(updated);
}

async function cancelScheduleBestEffort(env: Env, ownerEmail: string, scheduleId: string | null): Promise<void> {
  if (!scheduleId || !env.USER_AGENT) return;
  try {
    const ua = await getUserAgent(env, ownerEmail);
    await ua.cancelMissionAlarm(scheduleId);
  } catch (err) {
    console.error("mission_alarm_cancel_failed", { ownerEmail, scheduleId, err: String(err) });
  }
}

async function ensureMissionHeartbeat(
  env: Env,
  row: Pick<MissionRow, "id" | "owner_email" | "cadence_secs" | "schedule_id" | "status">,
  desiredCadenceSecs?: number,
): Promise<{ scheduleId: string | null; rearmed: boolean }> {
  if (!env.USER_AGENT || (row.status !== "running" && row.status !== "waiting_decision")) {
    return { scheduleId: row.schedule_id, rearmed: false };
  }
  const email = row.owner_email.toLowerCase();
  const cadenceSecs =
    desiredCadenceSecs ??
    (row.status === "waiting_decision" ? missionWatchdogCadenceSecs(row.cadence_secs) : row.cadence_secs);
  try {
    const ua = await getUserAgent(env, email);
    const ensureFn = (ua as {
      ensureMissionAlarm?: (payload: {
        missionId: string;
        ownerEmail: string;
        cadenceSecs: number;
        currentScheduleId?: string | null;
      }) => Promise<{ id: string; rearmed: boolean }>;
    }).ensureMissionAlarm;
    if (typeof ensureFn === "function") {
      const res = await ensureFn.call(ua, {
        missionId: row.id,
        ownerEmail: email,
        cadenceSecs,
        currentScheduleId: row.schedule_id,
      });
      if (res.id && (res.rearmed || res.id !== row.schedule_id)) {
        await env.DB.prepare(
          `UPDATE missions SET schedule_id = ?, updated_at = ? WHERE id = ? AND owner_email = ?`,
        ).bind(res.id, new Date().toISOString(), row.id, email).run();
      }
      return { scheduleId: res.id, rearmed: res.rearmed };
    }
    if (!row.schedule_id) {
      const scheduled = await ua.scheduleMissionAlarm({ missionId: row.id, ownerEmail: email, cadenceSecs });
      await env.DB.prepare(
        `UPDATE missions SET schedule_id = ?, updated_at = ? WHERE id = ? AND owner_email = ?`,
      ).bind(scheduled.id, new Date().toISOString(), row.id, email).run();
      return { scheduleId: scheduled.id, rearmed: true };
    }
    return { scheduleId: row.schedule_id, rearmed: false };
  } catch (err) {
    console.error("mission_heartbeat_ensure_failed", { missionId: row.id, err: String(err) });
    return { scheduleId: row.schedule_id, rearmed: false };
  }
}

async function ensureMissionSession(env: Env, row: MissionRow): Promise<string> {
  if (row.session_id) return row.session_id;
  if (row.parent_session_id && row.parent_session_id.trim()) {
    const parentId = row.parent_session_id.trim();
    await env.DB.prepare(
      `UPDATE missions SET session_id = ?, updated_at = ? WHERE id = ? AND owner_email = ?`,
    ).bind(parentId, new Date().toISOString(), row.id, row.owner_email).run();
    return parentId;
  }
  const sessionId = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  try {
    await sessionWrite(
      env.DB as unknown as SessionStoreDb,
      SESSION_SQL.S06_OPEN,
      [sessionId, `Mission: ${row.title}`.slice(0, 120), row.owner_email, nowIso, nowIso],
    );
  } catch (err) {
    console.error("mission_session_open_failed", { missionId: row.id, err: String(err) });
  }
  await env.DB.prepare(
    `UPDATE missions SET session_id = ?, updated_at = ? WHERE id = ? AND owner_email = ?`,
  ).bind(sessionId, nowIso, row.id, row.owner_email).run();
  return sessionId;
}

export async function startMission(
  env: Env,
  ownerEmail: string,
  id: string,
  options: { scheduleAlarm?: boolean; parentSessionId?: string | null; immediateWakeup?: boolean } = {},
): Promise<MissionView> {
  const email = ownerEmail.toLowerCase();
  const row = await getMissionRow(env, email, id);
  if (!row) throw new Error(`Mission ${id} not found`);
  if (!hasCompleteContract(row)) {
    throw new Error("Lock mission contract (goal, gate, proof) before starting");
  }
  const isInitialStart = isUnstartedMission(row);
  const exhausted = budgetExhaustedReason(isInitialStart ? { ...row, spent_usd: 0 } : row);
  if (exhausted) throw new Error(exhausted);

  const event: MissionEvent = row.status === "waiting_decision" || row.status === "halted" ? "resume" : "start";
  const nextStatus = nextMissionStatus(row.status, event);
  if (!nextStatus) throw new Error(`Cannot start mission from status ${row.status}`);

  await cancelScheduleBestEffort(env, email, row.schedule_id);
  const effectiveRow: MissionRow =
    options.parentSessionId && !row.parent_session_id
      ? { ...row, parent_session_id: options.parentSessionId }
      : row;
  if (options.parentSessionId && !row.parent_session_id) {
    await writeMissionParentSession(env, email, id, options.parentSessionId);
  }
  const sessionId = await ensureMissionSession(env, effectiveRow);

  let scheduleId: string | null = null;
  if (options.scheduleAlarm !== false && env.USER_AGENT) {
    try {
      const ua = await getUserAgent(env, email);
      const scheduled = await ua.scheduleMissionAlarm({
        missionId: row.id,
        ownerEmail: email,
        cadenceSecs: row.cadence_secs,
      });
      scheduleId = scheduled.id;
      const shouldWakeNow =
        options.immediateWakeup !== false && (row.ticks_used === 0 || row.status === "waiting_decision");
      const wakeFn = (ua as {
        scheduleMissionWakeup?: (payload: { missionId: string; ownerEmail: string; delaySecs?: number }) => Promise<{ id: string }>;
      }).scheduleMissionWakeup;
      if (shouldWakeNow && typeof wakeFn === "function") {
        await wakeFn.call(ua, { missionId: row.id, ownerEmail: email, delaySecs: 2 }).catch(() => undefined);
      }
    } catch (err) {
      console.error("mission_alarm_schedule_failed", { missionId: row.id, err: String(err) });
    }
  }

  const now = new Date();
  const nextTickAt = new Date(now.getTime() + row.cadence_secs * 1000).toISOString();
  if (isInitialStart) {
    await env.DB.prepare(
      `UPDATE missions
         SET status = ?, session_id = ?, schedule_id = ?, spent_usd = 0.0, last_error = NULL,
             last_decision_id = CASE WHEN status = 'waiting_decision' THEN NULL ELSE last_decision_id END,
             next_tick_at = ?, updated_at = ?
       WHERE id = ? AND owner_email = ?`,
    ).bind(nextStatus, sessionId, scheduleId, nextTickAt, now.toISOString(), id, email).run();
    await writeMissionSpendBaseline(env, email, id, sessionId, now.getTime());
  } else {
    await env.DB.prepare(
      `UPDATE missions
         SET status = ?, session_id = ?, schedule_id = ?, last_error = NULL,
             last_decision_id = CASE WHEN status = 'waiting_decision' THEN NULL ELSE last_decision_id END,
             next_tick_at = ?, updated_at = ?
       WHERE id = ? AND owner_email = ?`,
    ).bind(nextStatus, sessionId, scheduleId, nextTickAt, now.toISOString(), id, email).run();
  }

  const updated = await getMissionRow(env, email, id);
  if (!updated) throw new Error(`Mission ${id} vanished after start`);
  if (updated.session_id) {
    let scopeList: string[] = [];
    try {
      const parsed = JSON.parse(updated.scope_json);
      if (Array.isArray(parsed)) scopeList = parsed.map((item) => String(item).trim()).filter(Boolean);
    } catch {
      scopeList = [];
    }
    await import("./chat-policy")
      .then((mod) =>
        mod.writeChatPolicy(env.DB, email, updated.session_id as string, {
          titleLocked: true,
          missionId: updated.id,
          scope: scopeList,
        }),
      )
      .catch(() => undefined);
  }
  return missionRowToView(updated);
}

export async function haltMission(
  env: Env,
  ownerEmail: string,
  id: string,
  reason = "Paused by owner",
  options: { notify?: boolean } = {},
): Promise<MissionView> {
  const email = ownerEmail.toLowerCase();
  const row = await getMissionRow(env, email, id);
  if (!row) throw new Error(`Mission ${id} not found`);
  if (row.status === "done") throw new Error("Mission is already done");

  await cancelScheduleBestEffort(env, email, row.schedule_id);
  const now = new Date().toISOString();
  await env.DB.prepare(
    `UPDATE missions
       SET status = 'halted', schedule_id = NULL, next_tick_at = NULL,
           last_error = ?, updated_at = ?
     WHERE id = ? AND owner_email = ?`,
  ).bind(reason.slice(0, 600), now, id, email).run();
  if (row.session_id) {
    await detachMissionChatPolicy(env.DB, email, row.session_id as string, id);
  }

  if (options.notify) {
    const targetSessionId = row.parent_session_id || row.session_id;
    const href = targetSessionId ? `/?session=${encodeURIComponent(targetSessionId)}` : `/missions/${row.id}/board`;
    await announceToParentSession(
      env,
      email,
      row,
      `[Mission halted: ${row.title} (${row.id})]\n${reason.slice(0, 400)}\nBoard: /missions/${row.id}/board`,
      `mission:halt:${row.id}:${row.ticks_used}`,
    );
    await notifyOwner(env, email, {
      kind: "job.complete",
      title: `Mission halted: ${row.title}`,
      body: reason.slice(0, 240),
      sessionId: targetSessionId ?? undefined,
      href,
      dedupeKey: `mission:halt:${row.id}:${row.ticks_used}`,
    }).catch(() => undefined);
  }

  const updated = await getMissionRow(env, email, id);
  if (!updated) throw new Error(`Mission ${id} vanished after halt`);
  return missionRowToView(updated);
}

export function buildMissionTickPrompt(row: MissionRow, tickNumber: number, trigger: string): string {
  const scope = parseScopeJson(row.scope_json);
  const tickLabel = row.max_ticks > 0 ? `${tickNumber}/${row.max_ticks}` : `${tickNumber} (durable)`;
  const budgetLabel =
    Number(row.budget_usd) > 0
      ? `Budget: $${Number(row.spent_usd).toFixed(2)} / $${Number(row.budget_usd).toFixed(2)} spent`
      : `Spend: $${Number(row.spent_usd).toFixed(2)} (no budget cap)`;
  const lines = [
    `[Cloud Mission Tick ${tickLabel} · trigger=${trigger} · id=${row.id}]`,
    `Title: ${row.title}`,
    `Goal: ${row.goal}`,
    `Gate: ${row.gate}`,
    `Proof: ${row.proof}`,
    scope.length > 0 ? `Scope: ${scope.join(", ")}` : null,
    budgetLabel,
    row.last_receipt ? `Previous receipt: ${row.last_receipt}` : null,
    "",
    "Execution Modes (Mission is the ONLY durable outer loop — NEVER run assay CLI inside a Spore cell):",
    "- Mode A (zero-container / Worker / JS work): call assay_lessons_match first -> fan out 2-3 spawn_child agents (each gets its own isolated per-session spore cell) -> grade candidate diffs via assay_dispatch_spore (or assay_warden_check + assay_status) -> promote winner.",
    "- Mode B (full git repo / real toolchain work): run assay CLI inside My AX Workspace Sandbox (workspace.exec; run myax-ensure-assay if needed; metered via ASSAY_UPSTREAM_URL + ASSAY_RELAY_TOKEN) so assay packs N isolated worktree attempts and returns ONE verified branch + assay.json receipt.",
    "",
    "Instructions:",
    "1. Advance the mission by one concrete, verifiable step using Mode A (Spore + AssayDO MCP) or Mode B (Sandbox + assay CLI), plus amber, accrete, personal_app, or computer tools as needed.",
    "2. If a real human decision is required, call ask_user AND call mission(action='record_tick', id='" + row.id + "', status='waiting_decision', decisionId='<decisionId from ask_user>', summary='...').",
    "3. When the gate is satisfied with real machine proof, call mission(action='verify_complete', id='" + row.id + "', passed=true, verifier='assay'|'spock'|'semguard'|'command'|'test', exitCode=0, evidenceSha256='<sha256>' or chainDigest='<assay chainDigest>', summary='...', proofOutput='...'). Include kilnClean=true when modifying tests.",
    "4. Otherwise call mission(action='record_tick', id='" + row.id + "', status='ok', summary='...', proofOutput='...') with what changed this tick.",
  ].filter((line): line is string => line !== null);
  return lines.join("\n");
}

export async function tickMission(
  env: Env,
  ownerEmail: string,
  id: string,
  trigger: "alarm" | "manual" | "cron" = "manual",
  options: { dispatchTurn?: boolean } = {},
): Promise<{
  ok: boolean;
  halted?: boolean;
  watchdog?: boolean;
  resumed?: boolean;
  reason?: string;
  mission: MissionView;
  tick?: MissionTickView;
  dispatched?: boolean;
}> {
  const email = ownerEmail.toLowerCase();
  const raw = await getMissionRow(env, email, id);
  if (!raw) throw new Error(`Mission ${id} not found`);
  let row = await syncMissionSpend(env, raw);

  if (row.status === "waiting_decision") {
    let pending = await readMissionPendingDecision(
      env,
      email,
      row.last_decision_id,
      row.session_id,
      row.parent_session_id ?? null,
    );
    if (pending?.open && pending.amberProgramId) {
      const { hasConnectorAgentBinding, reconcileExternalAmberProgram } = await import("./amber-hitl");
      if (hasConnectorAgentBinding(env)) {
        const reconciled = await reconcileExternalAmberProgram(env, email, pending.amberProgramId).catch(() => null);
        if (reconciled && (reconciled.resolvedDecisionIds.length > 0 || reconciled.unlinkedMissionIds.includes(row.id))) {
          const refreshed = await getMissionRow(env, email, id);
          if (refreshed) row = refreshed;
          pending = row.last_decision_id
            ? await readMissionPendingDecision(env, email, row.last_decision_id, row.session_id, row.parent_session_id ?? null)
            : null;
        }
      }
    }
    if (row.status === "waiting_decision" && (!pending || !pending.open)) {
      if (row.last_decision_id) {
        await env.DB.prepare(
          `UPDATE missions SET last_decision_id = NULL WHERE id = ? AND owner_email = ?`,
        ).bind(row.id, email).run().catch(() => undefined);
      }
      const resumedView = await startMission(env, email, id, { scheduleAlarm: options.dispatchTurn !== false });
      const fresh = await getMissionRow(env, email, id);
      if (!fresh) {
        return { ok: true, resumed: true, mission: resumedView };
      }
      row = fresh;
    } else if (row.status === "waiting_decision") {
      const watchdogSecs = missionWatchdogCadenceSecs(row.cadence_secs);
      if (options.dispatchTurn !== false && env.USER_AGENT) {
        const hb = await ensureMissionHeartbeat(env, row, watchdogSecs);
        if (hb.scheduleId && hb.scheduleId !== row.schedule_id) {
          row = { ...row, schedule_id: hb.scheduleId };
        }
      }
      const now = new Date();
      const nextTickAt = new Date(now.getTime() + watchdogSecs * 1000).toISOString();
      await env.DB.prepare(
        `UPDATE missions SET next_tick_at = ?, updated_at = ? WHERE id = ? AND owner_email = ?`,
      ).bind(nextTickAt, now.toISOString(), row.id, email).run();
      const targetSessionId = row.parent_session_id || row.session_id;
      const decisionId = pending?.id ?? row.last_decision_id;
      const href =
        missionDecisionHref(row.session_id, decisionId, row.parent_session_id ?? null) ??
        (targetSessionId ? `/?session=${encodeURIComponent(targetSessionId)}` : `/missions/${row.id}/board`);
      const pingBucket = Math.floor(now.getTime() / (watchdogSecs * 1000));
      await notifyOwner(env, email, {
        kind: "job.needs_input",
        title: `Still waiting on decision: ${row.title}`,
        body: (pending?.question || row.last_receipt || "Mission watchdog heartbeat — decision still open.").slice(0, 240),
        sessionId: targetSessionId ?? undefined,
        href,
        ...(pending?.open && pending.options.length >= 2 ? { decision: { id: pending.id, options: pending.options } } : {}),
        dedupeKey: `mission:watchdog:${row.id}:${decisionId ?? "open"}:${pingBucket}`,
      }).catch(() => undefined);
      const updatedWatchdog = await getMissionRow(env, email, id);
      return {
        ok: true,
        watchdog: true,
        reason: "Decision still open; watchdog alarm active",
        mission: missionRowToView(updatedWatchdog ?? { ...row, next_tick_at: nextTickAt }),
      };
    }
  }

  if (row.status !== "running") {
    return {
      ok: false,
      reason: `Mission is ${row.status}, not running`,
      mission: missionRowToView(row),
    };
  }

  const exhausted = budgetExhaustedReason(row);
  if (exhausted) {
    const halted = await haltMission(env, email, id, exhausted, { notify: true });
    return { ok: false, halted: true, reason: exhausted, mission: halted };
  }

  if (options.dispatchTurn !== false && env.USER_AGENT) {
    const heartbeat = await ensureMissionHeartbeat(env, row, row.cadence_secs);
    if (heartbeat.scheduleId && heartbeat.scheduleId !== row.schedule_id) {
      row = { ...row, schedule_id: heartbeat.scheduleId };
    }
  }

  const now = new Date();
  const nextTickAt = new Date(now.getTime() + row.cadence_secs * 1000).toISOString();
  const sessionId = await ensureMissionSession(env, row);

  if (options.dispatchTurn !== false && env.USER_AGENT && trigger !== "manual") {
    try {
      const { sessionControl } = await import("./session-control");
      const control = await sessionControl(env, { email, sub: `mission:${email}` } as AccessIdentity, sessionId);
      const state = await control.state();
      if (state.sessionStatus === "running") {
        await env.DB.prepare(
          `UPDATE missions SET next_tick_at = ?, updated_at = ? WHERE id = ? AND owner_email = ?`,
        ).bind(nextTickAt, now.toISOString(), row.id, email).run();
        const freshBusy = await getMissionRow(env, email, id);
        return {
          ok: true,
          watchdog: true,
          reason: "Mission thread is actively running a turn; heartbeat kept alive",
          mission: missionRowToView(freshBusy ?? { ...row, next_tick_at: nextTickAt }),
          dispatched: false,
        };
      }
    } catch {
      void 0;
    }
  }

  const tickNumber = row.ticks_used + 1;
  const tickId = `mtk_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;

  await env.DB.prepare(
    `INSERT INTO mission_ticks (
      id, mission_id, owner_email, tick_number, trigger, status,
      summary, proof_output, cost_usd, started_at, finished_at
    ) VALUES (?, ?, ?, ?, ?, 'running', '', '', 0.0, ?, NULL)`,
  ).bind(tickId, row.id, email, tickNumber, trigger, now.toISOString()).run();

  await env.DB.prepare(
    `UPDATE missions
       SET ticks_used = ?, next_tick_at = ?, updated_at = ?
     WHERE id = ? AND owner_email = ?`,
  ).bind(tickNumber, nextTickAt, now.toISOString(), row.id, email).run();

  let dispatched = false;
  if (options.dispatchTurn !== false && env.USER_AGENT) {
    try {
      const prompt = buildMissionTickPrompt(row, tickNumber, trigger);
      const { sessionControl } = await import("./session-control");
      const control = await sessionControl(env, { email, sub: `mission:${email}` } as AccessIdentity, sessionId);
      await control.inject(prompt, `mission:${row.id}:${now.getTime()}:${tickNumber}`);
      dispatched = true;
      const summary = `Tick ${tickNumber} dispatched to cloud session`;
      await env.DB.prepare(
        `UPDATE mission_ticks SET status = 'ok', summary = ?, finished_at = ? WHERE id = ?`,
      ).bind(summary, new Date().toISOString(), tickId).run();
      await env.DB.prepare(
        `UPDATE missions SET last_receipt = ?, updated_at = ? WHERE id = ? AND owner_email = ?`,
      ).bind(summary, new Date().toISOString(), row.id, email).run();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await env.DB.prepare(
        `UPDATE mission_ticks SET status = 'failed', summary = ?, finished_at = ? WHERE id = ?`,
      ).bind(message.slice(0, 600), new Date().toISOString(), tickId).run();
      await env.DB.prepare(
        `UPDATE missions SET last_error = ?, updated_at = ? WHERE id = ? AND owner_email = ?`,
      ).bind(message.slice(0, 600), new Date().toISOString(), row.id, email).run();
    }
  }

  const updated = await getMissionRow(env, email, id);
  const tickRow = await env.DB.prepare(`SELECT * FROM mission_ticks WHERE id = ?`).bind(tickId).first<MissionTickRow>();
  return {
    ok: true,
    mission: missionRowToView(updated ?? row),
    tick: tickRow ? tickRowToView(tickRow) : undefined,
    dispatched,
  };
}

export async function recordMissionTickOutcome(
  env: Env,
  ownerEmail: string,
  id: string,
  input: {
    status: "ok" | "waiting_decision" | "failed";
    summary: string;
    proofOutput?: string;
    costUsd?: number;
    decisionId?: string | null;
    fallbackSessionId?: string | null;
  },
): Promise<MissionView> {
  const email = ownerEmail.toLowerCase();
  const raw = await getMissionRow(env, email, id);
  if (!raw) throw new Error(`Mission ${id} not found`);
  const row = await syncMissionSpend(env, raw, input.fallbackSessionId);
  if (row.status === "done") throw new Error("Mission is already done");

  const deltaCost = typeof input.costUsd === "number" && Number.isFinite(input.costUsd) && input.costUsd > 0 ? input.costUsd : 0;
  const nextSpent = Math.round((Number(row.spent_usd) + deltaCost) * 10000) / 10000;
  const summary = (input.summary ?? "").trim().slice(0, 1200);
  const proofOutput = (input.proofOutput ?? "").trim().slice(0, 2000);
  const now = new Date().toISOString();

  const latestTick = await env.DB.prepare(
    `SELECT id FROM mission_ticks WHERE mission_id = ? AND owner_email = ? ORDER BY tick_number DESC LIMIT 1`,
  ).bind(row.id, email).first<{ id: string }>();
  let nextTicksUsed = row.ticks_used;
  if (latestTick) {
    await env.DB.prepare(
      `UPDATE mission_ticks
         SET status = ?, summary = ?, proof_output = ?, cost_usd = cost_usd + ?, finished_at = ?
       WHERE id = ?`,
    ).bind(input.status, summary, proofOutput, deltaCost, now, latestTick.id).run();
  } else {
    nextTicksUsed = Math.max(row.ticks_used, 1);
    const tickId = `mtk_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    await env.DB.prepare(
      `INSERT INTO mission_ticks (
        id, mission_id, owner_email, tick_number, trigger, status,
        summary, proof_output, cost_usd, started_at, finished_at
      ) VALUES (?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?, ?)`,
    ).bind(tickId, row.id, email, nextTicksUsed, input.status, summary, proofOutput, nextSpent, now, now).run();
  }

  let nextStatus: MissionStatus = row.status;
  let scheduleId = row.schedule_id;
  let nextTickAt = row.next_tick_at;
  let resolvedDecisionId = typeof input.decisionId === "string" && input.decisionId.trim() ? input.decisionId.trim() : null;
  if (input.status === "waiting_decision") {
    nextStatus = "waiting_decision";
    if (!resolvedDecisionId) {
      resolvedDecisionId = await findLatestOpenDecisionId(env, email, [
        row.session_id,
        row.parent_session_id,
        input.fallbackSessionId,
      ]);
    }
    if (resolvedDecisionId && row.parent_session_id) {
      await attachDecisionToMissionParentSession(env, email, resolvedDecisionId, row.parent_session_id, row.id);
    }
    const watchdogSecs = missionWatchdogCadenceSecs(row.cadence_secs);
    nextTickAt = new Date(Date.now() + watchdogSecs * 1000).toISOString();
    if (env.USER_AGENT) {
      await cancelScheduleBestEffort(env, email, row.schedule_id);
      try {
        const ua = await getUserAgent(env, email);
        const scheduled = await ua.scheduleMissionAlarm({
          missionId: row.id,
          ownerEmail: email,
          cadenceSecs: watchdogSecs,
        });
        scheduleId = scheduled.id;
      } catch (err) {
        console.error("mission_watchdog_schedule_failed", { missionId: row.id, err: String(err) });
      }
    }
    const pendingDecision = resolvedDecisionId
      ? await readMissionPendingDecision(env, email, resolvedDecisionId, row.session_id, row.parent_session_id ?? null)
      : null;
    const effectiveSessionId = row.parent_session_id || row.session_id || input.fallbackSessionId || null;
    const targetHref =
      missionDecisionHref(row.session_id ?? input.fallbackSessionId ?? null, resolvedDecisionId, row.parent_session_id ?? null) ??
      (effectiveSessionId ? `/?session=${encodeURIComponent(effectiveSessionId)}` : `/missions/${row.id}/board`);
    await announceToParentSession(
      env,
      email,
      row,
      [
        `[Mission waiting on your decision: ${row.title} (${row.id})]`,
        pendingDecision?.question || summary || "Mission paused waiting for your decision.",
        `Answer in this chat or on the board: ${targetHref}`,
      ].join("\n"),
      `mission:decision:${row.id}:${resolvedDecisionId ?? row.ticks_used}`,
    );
    await notifyOwner(env, email, {
      kind: "job.needs_input",
      title: `Decision needed: ${row.title}`,
      body: (pendingDecision?.question || summary || "Mission paused waiting for your decision.").slice(0, 240),
      sessionId: effectiveSessionId ?? undefined,
      href: targetHref,
      ...(pendingDecision?.open && pendingDecision.options.length >= 2
        ? { decision: { id: pendingDecision.id, options: pendingDecision.options } }
        : {}),
      dedupeKey: `mission:decision:${row.id}:${resolvedDecisionId ?? row.ticks_used}`,
    }).catch(() => undefined);
  } else if (input.status === "failed") {
    const effectiveSessionId = row.parent_session_id || row.session_id || input.fallbackSessionId || null;
    const href = effectiveSessionId ? `/?session=${encodeURIComponent(effectiveSessionId)}` : `/missions/${row.id}/board`;
    await announceToParentSession(
      env,
      email,
      row,
      `[Mission tick failed: ${row.title} (${row.id})]\n${summary || "Tick failed."}\nBoard: /missions/${row.id}/board`,
      `mission:tick_fail:${row.id}:${nextTicksUsed}`,
    );
    await notifyOwner(env, email, {
      kind: "job.complete",
      title: `Mission error: ${row.title}`,
      body: (summary || "Mission tick reported an error.").slice(0, 240),
      sessionId: effectiveSessionId ?? undefined,
      href,
      dedupeKey: `mission:tick_fail:${row.id}:${nextTicksUsed}`,
    }).catch(() => undefined);
    if (row.budget_usd > 0 && nextSpent >= row.budget_usd) {
      nextStatus = "halted";
      await cancelScheduleBestEffort(env, email, row.schedule_id);
      scheduleId = null;
      nextTickAt = null;
    }
  } else if (row.budget_usd > 0 && nextSpent >= row.budget_usd) {
    nextStatus = "halted";
    await cancelScheduleBestEffort(env, email, row.schedule_id);
    scheduleId = null;
    nextTickAt = null;
  }

  await env.DB.prepare(
    `UPDATE missions
       SET status = ?, ticks_used = ?, spent_usd = ?, schedule_id = ?, next_tick_at = ?,
           last_decision_id = COALESCE(?, last_decision_id),
           last_receipt = CASE WHEN ? != '' THEN ? ELSE last_receipt END,
           last_error = CASE WHEN ? = 'failed' THEN ? ELSE last_error END,
           updated_at = ?
     WHERE id = ? AND owner_email = ?`,
  ).bind(
    nextStatus,
    nextTicksUsed,
    nextSpent,
    scheduleId,
    nextTickAt,
    resolvedDecisionId,
    summary,
    summary,
    input.status,
    summary,
    now,
    row.id,
    email,
  ).run();

  const updated = await getMissionRow(env, email, id);
  if (!updated) throw new Error(`Mission ${id} vanished after record`);
  return missionRowToView(updated);
}

export async function verifyAndCompleteMission(
  env: Env,
  ownerEmail: string,
  id: string,
  input: {
    passed: boolean;
    summary: string;
    proofOutput: string;
    receipt?: MissionProofReceipt;
    fallbackSessionId?: string | null;
  },
): Promise<MissionView> {
  const email = ownerEmail.toLowerCase();
  const raw = await getMissionRow(env, email, id);
  if (!raw) throw new Error(`Mission ${id} not found`);
  const row = await syncMissionSpend(env, raw, input.fallbackSessionId);
  if (row.status === "done") return missionRowToView(row);

  if (!hasCompleteContract(row)) {
    throw new Error("Cannot verify mission without a locked contract");
  }
  if (row.status === "draft" || row.status === "armed") {
    throw new Error(`Cannot verify_complete while mission is ${row.status}; start the mission first`);
  }
  if (row.status === "halted" && row.ticks_used < 1) {
    throw new Error("Cannot verify_complete a halted mission that has not run any ticks");
  }

  const summary = (input.summary ?? "").trim().slice(0, 1200);
  const proofOutput = (input.proofOutput ?? "").trim().slice(0, 4000);
  const now = new Date().toISOString();

  if (input.passed) {
    const evaluated = await evaluateMissionProofReceipt(proofOutput, input.receipt);
    if (!evaluated.ok) {
      throw new Error(evaluated.reason ?? "Proof verification failed");
    }
    const recordedProof = evaluated.formattedOutput;
    await cancelScheduleBestEffort(env, email, row.schedule_id);
    const nextTicksUsed = Math.max(row.ticks_used, 1);
    await env.DB.prepare(
      `UPDATE missions
         SET status = 'done', ticks_used = ?, schedule_id = NULL, next_tick_at = NULL,
             last_decision_id = NULL, last_receipt = ?, last_error = NULL, completed_at = ?, updated_at = ?
       WHERE id = ? AND owner_email = ?`,
    ).bind(nextTicksUsed, summary || recordedProof.slice(0, 600), now, now, id, email).run();

    const latestTick = await env.DB.prepare(
      `SELECT id FROM mission_ticks WHERE mission_id = ? AND owner_email = ? ORDER BY tick_number DESC LIMIT 1`,
    ).bind(row.id, email).first<{ id: string }>();
    if (latestTick) {
      await env.DB.prepare(
        `UPDATE mission_ticks SET status = 'verified', summary = ?, proof_output = ?, cost_usd = MAX(cost_usd, ?), finished_at = ? WHERE id = ?`,
      ).bind(summary || "Gate verified", recordedProof, Number(row.spent_usd), now, latestTick.id).run();
    } else {
      const tickId = `mtk_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
      await env.DB.prepare(
        `INSERT INTO mission_ticks (
          id, mission_id, owner_email, tick_number, trigger, status,
          summary, proof_output, cost_usd, started_at, finished_at
        ) VALUES (?, ?, ?, ?, 'manual', 'verified', ?, ?, ?, ?, ?)`,
      ).bind(tickId, row.id, email, nextTicksUsed, summary || "Gate verified", recordedProof, Number(row.spent_usd), now, now).run();
    }

    const targetSessionId = row.parent_session_id || row.session_id || input.fallbackSessionId || null;
    const targetHref = targetSessionId ? `/?session=${encodeURIComponent(targetSessionId)}` : `/missions/${row.id}/board`;
    await announceToParentSession(
      env,
      email,
      row,
      `[Mission done: ${row.title} (${row.id})]\n${(summary || recordedProof).slice(0, 600)}\nBoard: /missions/${row.id}/board`,
      `mission:done:${row.id}`,
    );
    await notifyOwner(env, email, {
      kind: "job.complete",
      title: `Mission done: ${row.title}`,
      body: (summary || recordedProof).slice(0, 240),
      sessionId: targetSessionId ?? undefined,
      href: targetHref,
      dedupeKey: `mission:done:${row.id}`,
    }).catch(() => undefined);
  } else {
    const nextStatus: MissionStatus = row.status === "verifying" ? "running" : row.status;
    await env.DB.prepare(
      `UPDATE missions
         SET status = ?, last_receipt = ?, last_error = ?, updated_at = ?
       WHERE id = ? AND owner_email = ?`,
    ).bind(nextStatus, summary || "Verification failed; continuing loop", proofOutput.slice(0, 600) || null, now, id, email).run();
  }

  const updated = await getMissionRow(env, email, id);
  if (!updated) throw new Error(`Mission ${id} vanished after verify`);
  if (updated.status === "done" && updated.session_id) {
    await detachMissionChatPolicy(env.DB, email, updated.session_id as string, id);
  }
  return missionRowToView(updated);
}

async function detachMissionChatPolicy(db: D1Database, email: string, sessionId: string, missionId: string): Promise<void> {
  await import("./chat-policy")
    .then(async (mod) => {
      const current = await mod.loadChatPolicy(db, email, sessionId);
      if (current.missionId === missionId) {
        await mod.writeChatPolicy(db, email, sessionId, { titleLocked: false, missionId: null, scope: [] });
      } else {
        await mod.writeChatPolicy(db, email, sessionId, { titleLocked: false });
      }
    })
    .catch(() => undefined);
}

export async function deleteMission(env: Env, ownerEmail: string, id: string): Promise<boolean> {
  const email = ownerEmail.toLowerCase();
  const row = await getMissionRow(env, email, id);
  if (!row) return false;
  if (row.session_id) await detachMissionChatPolicy(env.DB, email, row.session_id as string, id);
  await cancelScheduleBestEffort(env, email, row.schedule_id);
  await env.DB.prepare(`DELETE FROM mission_ticks WHERE mission_id = ? AND owner_email = ?`).bind(id, email).run();
  await env.DB.prepare(`DELETE FROM missions WHERE id = ? AND owner_email = ?`).bind(id, email).run();
  return true;
}

export async function scanDueMissions(
  env: Env,
): Promise<{ checked: number; rearmed: number; ticked: number }> {
  const nowMs = Date.now();
  const active = await env.DB.prepare(
    `SELECT id, owner_email, status, cadence_secs, schedule_id, next_tick_at FROM missions
      WHERE status IN ('running', 'waiting_decision')
      ORDER BY COALESCE(next_tick_at, '') ASC LIMIT 25`,
  ).all<Pick<MissionRow, "id" | "owner_email" | "status" | "cadence_secs" | "schedule_id" | "next_tick_at">>();
  const rows = active.results ?? [];
  let rearmed = 0;
  let ticked = 0;
  for (const row of rows) {
    try {
      const hb = await ensureMissionHeartbeat(env, row);
      if (hb.rearmed) rearmed += 1;
      const dueMs = row.next_tick_at ? Date.parse(row.next_tick_at) : NaN;
      const isDue = !row.next_tick_at || !Number.isFinite(dueMs) || dueMs <= nowMs;
      if (isDue) {
        const res = await tickMission(env, row.owner_email, row.id, "cron");
        if (res.ok) ticked += 1;
      }
    } catch (err) {
      console.error("mission_cron_tick_failed", { missionId: row.id, err: String(err) });
    }
  }
  return { checked: rows.length, rearmed, ticked };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatUsd(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "$0.00";
  return value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`;
}

export function renderMissionBoardHtml(
  mission: MissionView,
  ticks: MissionTickView[],
  pendingDecision: MissionPendingDecision | null = null,
  accent?: string,
): string {
  const tickPct =
    mission.maxTicks !== null && mission.maxTicks > 0
      ? Math.min(100, Math.round((mission.ticksUsed / mission.maxTicks) * 100))
      : null;
  const budgetPct =
    mission.budgetUsd !== null && mission.budgetUsd > 0
      ? Math.min(100, Math.round((mission.spentUsd / mission.budgetUsd) * 100))
      : null;
  const heartbeatLabel =
    mission.status === "running"
      ? `Heartbeat · every ${mission.cadenceSecs}s`
      : mission.status === "waiting_decision"
        ? `Watchdog · every ${missionWatchdogCadenceSecs(mission.cadenceSecs)}s`
        : mission.status;
  const decisionHref =
    pendingDecision?.href ??
    mission.decisionHref ??
    missionDecisionHref(mission.sessionId, mission.lastDecisionId, mission.parentSessionId ?? null) ??
    (mission.parentSessionId
      ? `/?session=${encodeURIComponent(mission.parentSessionId)}`
      : mission.sessionId
        ? `/?session=${encodeURIComponent(mission.sessionId)}`
        : null);
  const decisionBannerHtml =
    mission.status === "waiting_decision"
      ? `<section class="decision-card" data-mission-decision-card="1">
          <div class="decision-head">
            <strong>Decision needed</strong>
            ${decisionHref ? `<a class="btn btn-decision" data-answer-decision-link="1" href="${escapeHtml(decisionHref)}" target="_top">Answer decision →</a>` : ""}
          </div>
          <div class="decision-q">${escapeHtml(pendingDecision?.question || mission.lastReceipt || "This mission is waiting for your decision.")}</div>
          ${pendingDecision?.open && pendingDecision.options.length > 0
            ? `<div class="decision-opts">${pendingDecision.options
                .map(
                  (opt) =>
                    `<button type="button" class="btn btn-opt" data-decision-id="${escapeHtml(pendingDecision.id)}" data-decision-choice="${escapeHtml(opt)}" onclick="answerDecision(this)">${escapeHtml(opt)}</button>`,
                )
                .join("")}</div><div id="decision-status" class="mut"></div>`
            : ""}
        </section>`
      : "";
  const scopeHtml = mission.scope.length
    ? mission.scope.map((s) => `<li><code>${escapeHtml(s)}</code></li>`).join("")
    : `<li class="mut">No scope paths locked</li>`;
  const ticksHtml = ticks.length
    ? ticks
        .map(
          (t) => `<div class="tick">
            <div class="tick-head">
              <span class="mono">#${t.tickNumber}</span>
              <span class="pill" data-status="${escapeHtml(t.status)}">${escapeHtml(t.status)}</span>
              <span class="mut">${escapeHtml(t.trigger)}</span>
              <span class="mut mono">${escapeHtml(t.startedAt.slice(11, 19))}Z</span>
            </div>
            ${t.summary ? `<div class="tick-body">${escapeHtml(t.summary)}</div>` : ""}
            ${t.proofOutput ? `<pre class="proof">${escapeHtml(t.proofOutput)}</pre>` : ""}
          </div>`,
        )
        .join("")
    : `<div class="mut">No ticks recorded yet.</div>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(mission.title)} · Mission Control</title>
<style>
  @font-face { font-family: "Inter"; font-style: normal; font-weight: 100 900; font-display: swap; src: url("/static/fonts/inter-latin-wght.woff2") format("woff2"); }
  @font-face { font-family: "Obel Mono"; font-style: normal; font-weight: 100 900; font-display: swap; src: url("/static/fonts/obel-mono-vf.woff2") format("woff2"); }
  :root { color-scheme: light dark; --bg:#f3f1ed; --bg2:#fefefd; --fg:#1f1a17; --mut:#4d463f; --line:rgb(74 43 24 / 0.14); --accent:#f6821f; --good:#136a34; --bad:#b3261e; --warn:#7a5206; --warn-bg:rgb(212 154 41 / 0.12); }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#151413; --bg2:#1d1c1a; --fg:#f7f5f2; --mut:#b7b1a9; --line:rgb(226 215 195 / 0.11); --accent:#f6821f; --good:#4ade80; --bad:#f87171; --warn:#d49a29; --warn-bg:rgb(212 154 41 / 0.12); }
  }
  * { box-sizing: border-box; }
  html { height: 100%; }
  body { margin: 0; height: 100%; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; -webkit-overflow-scrolling: touch; font: 14px/1.5 "Inter", system-ui, -apple-system, sans-serif; font-optical-sizing: auto; background: var(--bg); color: var(--fg); padding: 16px; }
  header { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; border-bottom: 1px solid var(--line); padding-bottom: 12px; margin-bottom: 14px; }
  h1 { margin: 0; font-size: 18px; font-weight: 600; }
  .mut { color: var(--mut); font-size: 13px; }
  .mono { font-family: "Obel Mono", ui-monospace, SFMono-Regular, Menlo, monospace; font-variant-numeric: tabular-nums; }
  .pill { display: inline-flex; align-items: center; padding: 3px 9px; border-radius: 999px; font-size: 12px; font-weight: 500; border: 1px solid var(--line); background: var(--bg2); }
  .pill[data-status="running"] { border-color: #22c55e; color: var(--good); }
  .pill[data-status="running"]::before { content: ""; width: 10px; height: 10px; box-sizing: border-box; margin-right: 6px; border-radius: 50%; border: 2px solid #16a34a40; border-top-color: currentColor; }
  @media (prefers-reduced-motion: no-preference) { .pill[data-status="running"]::before { animation: mission-spin 700ms linear infinite; } }
  @keyframes mission-spin { to { transform: rotate(360deg); } }
  .pill[data-status="done"], .pill[data-status="verified"] { border-color: #16a34a; color: var(--good); }
  .pill[data-status="waiting_decision"] { border-color: var(--warn); color: var(--warn); }
  .pill[data-status="halted"], .pill[data-status="failed"] { border-color: #f87171; color: var(--bad); }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
  button, a.btn { appearance: none; border: 1px solid var(--line); background: var(--bg2); color: var(--fg); font: 500 13px/1 inherit; padding: 7px 12px; border-radius: 8px; cursor: pointer; text-decoration: none; }
  button:hover, a.btn:hover { border-color: var(--fg); }
  a.btn-decision, button.btn-decision { border-color: var(--warn); background: var(--warn-bg); color: var(--warn); font-weight: 500; }
  .decision-card { border: 1px solid var(--warn); background: var(--warn-bg); border-radius: 12px; padding: 12px 14px; margin-bottom: 14px; display: flex; flex-direction: column; gap: 8px; }
  .decision-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .decision-q { white-space: pre-wrap; word-break: break-word; }
  .decision-opts { display: flex; flex-wrap: wrap; gap: 6px; }
  button.btn-opt { background: var(--bg); border-color: var(--warn); font-weight: 500; }
  button.btn-opt:disabled { opacity: 0.5; cursor: default; }
  .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin-bottom: 14px; }
  .card { min-width: 0; border: 1px solid var(--line); border-radius: 12px; padding: 12px 14px; background: var(--bg2); }
  .bar { height: 6px; border-radius: 999px; background: var(--line); overflow: hidden; margin-top: 6px; }
  .bar > span { display: block; height: 100%; background: var(--accent); }
  dl { margin: 0; display: grid; grid-template-columns: 72px minmax(0, 1fr); gap: 6px 10px; }
  dt { color: var(--mut); font-size: 12px; font-weight: 500; padding-top: 1px; }
  dd { margin: 0; min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; }
  ul { margin: 0; padding-left: 16px; }
  .ticks { display: flex; flex-direction: column; gap: 8px; margin-top: 10px; }
  .tick { min-width: 0; border: 1px solid var(--line); border-radius: 12px; background: var(--bg2); padding: 10px 12px; }
  .tick-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 4px; }
  .tick-body { white-space: pre-wrap; overflow-wrap: anywhere; }
  pre.proof { margin: 6px 0 0; padding: 8px 10px; max-width: 100%; background: var(--bg); border: 1px solid var(--line); border-radius: 8px; overflow-x: auto; font-size: 12px; }
${accentVarsCss(accent, ["--accent"])}</style>
</head>
<body>
  <header>
    <div>
      <h1>${escapeHtml(mission.title)}</h1>
      <div class="mut mono">${escapeHtml(mission.id)} · <span id="heartbeat-meta" data-next-tick="${escapeHtml(mission.nextTickAt ?? "")}">${escapeHtml(heartbeatLabel)}</span></div>
    </div>
    <span class="pill" id="mission-status-pill" data-status="${escapeHtml(mission.status)}">${escapeHtml(mission.status)}</span>
  </header>
  <div class="actions">
    ${mission.status === "waiting_decision" && decisionHref
      ? `<a class="btn btn-decision" data-answer-decision-cta="1" href="${escapeHtml(decisionHref)}" target="_top">Answer decision</a>`
      : ""}
    ${mission.status === "running"
      ? `<button type="button" onclick="act('tick')">Tick Now</button><button type="button" onclick="act('pause')">Pause</button>`
      : mission.status === "done"
        ? ""
        : `<button type="button" onclick="act('start')">Start / Resume</button>`}
    ${mission.status !== "done" && mission.status !== "halted" ? `<button type="button" onclick="act('halt')">Halt</button>` : ""}
  </div>
  ${decisionBannerHtml}
  <div class="grid">
    <div class="card">
      <div class="mut">Ticks</div>
      <div class="mono" id="mission-ticks-val">${mission.maxTicks !== null ? `<strong>${mission.ticksUsed}</strong> / ${mission.maxTicks}` : `<strong>${mission.ticksUsed}</strong> · durable`}</div>
      ${tickPct !== null ? `<div class="bar"><span style="width:${tickPct}%"></span></div>` : ""}
    </div>
    <div class="card">
      <div class="mut">Budget</div>
      <div class="mono" id="mission-budget-val">${mission.budgetUsd !== null ? `<strong>${formatUsd(mission.spentUsd)}</strong> / ${formatUsd(mission.budgetUsd)}` : `<strong>${formatUsd(mission.spentUsd)}</strong> · no cap`}</div>
      ${budgetPct !== null ? `<div class="bar"><span style="width:${budgetPct}%"></span></div>` : ""}
    </div>
  </div>
  <div class="card" style="margin-bottom:14px">
    <dl>
      <dt>Goal</dt><dd>${escapeHtml(mission.goal || "—")}</dd>
      <dt>Gate</dt><dd>${escapeHtml(mission.gate || "—")}</dd>
      <dt>Proof</dt><dd class="mono">${escapeHtml(mission.proof || "—")}</dd>
      <dt>Scope</dt><dd><ul>${scopeHtml}</ul></dd>
      ${mission.lastReceipt ? `<dt>Receipt</dt><dd>${escapeHtml(mission.lastReceipt)}</dd>` : ""}
      ${mission.lastError ? `<dt>Error</dt><dd>${escapeHtml(mission.lastError)}</dd>` : ""}
    </dl>
  </div>
  <div class="mut" style="font-weight:500;">Tick history (${ticks.length})</div>
  <div class="ticks">${ticksHtml}</div>
<script>
const MISSION_ID = ${JSON.stringify(mission.id)};
let lastRevision = ${JSON.stringify(`${mission.updatedAt}|${mission.status}|${mission.ticksUsed}|${ticks.length}|${mission.lastDecisionId ?? ""}`)};
async function syncBoard() {
  if (document.visibilityState === 'hidden') return;
  try {
    const res = await fetch('/api/missions/' + encodeURIComponent(MISSION_ID), { credentials: 'include' });
    if (!res.ok) return;
    const data = await res.json();
    const m = data && data.result && data.result.mission;
    const t = data && data.result && data.result.ticks;
    if (!m) return;
    const nextRev = [m.updatedAt || '', m.status || '', m.ticksUsed || 0, Array.isArray(t) ? t.length : 0, m.lastDecisionId || ''].join('|');
    if (nextRev !== lastRevision) {
      lastRevision = nextRev;
      location.reload();
    }
  } catch {}
}
if (${JSON.stringify(mission.status === "running" || mission.status === "waiting_decision" || mission.status === "verifying")}) {
  setInterval(syncBoard, 5000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncBoard(); });
}
async function act(verb) {
  const res = await fetch('/api/missions/' + encodeURIComponent(MISSION_ID) + '/' + verb, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}'
  });
  if (res.ok) location.reload();
  else alert('Action failed: ' + (await res.text()));
}
async function answerDecision(btn) {
  const id = btn.getAttribute('data-decision-id');
  const choice = btn.getAttribute('data-decision-choice');
  if (!id || !choice) return;
  const buttons = document.querySelectorAll('button.btn-opt');
  buttons.forEach((b) => { b.disabled = true; });
  const statusEl = document.getElementById('decision-status');
  if (statusEl) statusEl.textContent = 'Sending choice…';
  try {
    const res = await fetch('/api/decisions/' + encodeURIComponent(id) + '/respond', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ choice })
    });
    if (!res.ok) throw new Error(await res.text());
    if (statusEl) statusEl.textContent = 'Answered: ' + choice;
    location.reload();
  } catch (err) {
    if (statusEl) statusEl.textContent = 'Error: ' + (err && err.message ? err.message : String(err));
    buttons.forEach((b) => { b.disabled = false; });
  }
}
</script>
</body>
</html>`;
}
