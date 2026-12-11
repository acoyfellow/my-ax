import type { AccessIdentity } from "./auth";
import { applyRunEvent } from "./fsm/run-status";
import { notifyOwner } from "./notify";
import { createDecision, settleDecisionNotifications } from "./routes/decisions";
import { ownerDeskRemove, ownerDeskUpsert } from "./routes/desk";
import { command } from "./rpc/contract";
import type { Env } from "./types";

export interface AmberPendingAsk {
  programId: string;
  callName: "ask" | "change";
  question: string;
  options: string[];
}

export type AmberExternalOutcome = "answered" | "finished" | "resumed" | "killed" | "failed";

export interface AmberExternalResolution {
  programId: string;
  outcome: AmberExternalOutcome;
  summary: string;
}

export interface AmberExternalResolutionResult {
  programId: string;
  outcome: AmberExternalOutcome;
  resolvedDecisionIds: string[];
  unlinkedMissionIds: string[];
  deskCleared: boolean;
}

export interface SurfacedAmberDecision {
  decisionId: string;
  href: string;
  reused: boolean;
  programId: string;
  callName: "ask" | "change";
  question: string;
  options: string[];
}

export interface AmberConnectorCaller {
  connectorCallByName(serverName: string, toolName: string, args: Record<string, unknown>): Promise<string>;
}

const AMBER_TOOL_RE = /amber(?:_(?:start|snapshot|status|answer|kill|cancel|delete|resume|get))?/i;
const AMBER_KILL_TOOL_RE = /amber_(?:kill|cancel|delete)|^(?:kill|cancel|delete)$/i;
const AMBER_ANSWER_TOOL_RE = /amber_answer|^answer$/i;

function unwrapMcpPayload(rawOutput: string): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawOutput);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  if (Array.isArray(record.content)) {
    for (const part of record.content) {
      if (!part || typeof part !== "object") continue;
      const text = (part as { text?: unknown }).text;
      if (typeof text !== "string") continue;
      try {
        return JSON.parse(text);
      } catch {
        continue;
      }
    }
  }
  return record;
}

function unwrapOutcome(rawOutcome: unknown): Record<string, unknown> | null {
  if (!rawOutcome || typeof rawOutcome !== "object") return null;
  const record = rawOutcome as Record<string, unknown>;
  if (record._tag === "Some" && record.value && typeof record.value === "object") {
    return record.value as Record<string, unknown>;
  }
  if (typeof record._tag === "string") return record;
  return null;
}

function extractProgramIdFromIdempotencyKey(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const match = raw.trim().match(/^amber:([^:]+):/i);
  return match?.[1]?.trim() ?? "";
}

function extractAmberProgramId(payload: Record<string, unknown> | null, toolArgs?: Record<string, unknown>): string {
  const candidates = [
    payload?.id,
    payload?.programId,
    payload?.program_id,
    toolArgs?.id,
    toolArgs?.programId,
    toolArgs?.program_id,
    extractProgramIdFromIdempotencyKey(toolArgs?.idempotencyKey),
    extractProgramIdFromIdempotencyKey(payload?.idempotencyKey),
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return "";
}

function normalizeExternalOutcome(raw: unknown): AmberExternalOutcome | null {
  if (typeof raw !== "string") return null;
  const normalized = raw.trim().toLowerCase();
  if (!normalized || normalized === "waiting" || normalized === "pending" || normalized === "open") return null;
  if (normalized === "finished" || normalized === "completed" || normalized === "done" || normalized === "succeeded") {
    return "finished";
  }
  if (normalized === "answered") return "answered";
  if (normalized === "running" || normalized === "resumed" || normalized === "active") return "resumed";
  if (normalized === "killed" || normalized === "cancelled" || normalized === "canceled" || normalized === "aborted" || normalized === "deleted") {
    return "killed";
  }
  if (normalized === "failed" || normalized === "error") return "failed";
  return null;
}

export function parseAmberExternalResolution(
  toolName: string,
  rawMcpOutput: string,
  toolArgs?: Record<string, unknown>,
): AmberExternalResolution | null {
  if (!AMBER_TOOL_RE.test(toolName)) return null;
  const payload = unwrapMcpPayload(rawMcpOutput);
  const record = payload && typeof payload === "object" && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : null;

  const outcomeObj = record ? unwrapOutcome(record.outcome) : null;
  if (outcomeObj?._tag === "Waiting") return null;

  const programId = extractAmberProgramId(record, toolArgs);
  if (!programId) return null;

  const rawTag =
    (typeof outcomeObj?._tag === "string" ? outcomeObj._tag : null) ??
    (typeof record?.status === "string" ? record.status : null) ??
    (typeof record?.state === "string" ? record.state : null);

  let outcome = normalizeExternalOutcome(rawTag);
  if (!outcome && AMBER_KILL_TOOL_RE.test(toolName)) {
    outcome = "killed";
  }
  if (!outcome && AMBER_ANSWER_TOOL_RE.test(toolName)) {
    if (record && (record.error || record.ok === false)) return null;
    outcome = "answered";
  }
  if (!outcome) return null;

  const valuePreview =
    outcomeObj && "value" in outcomeObj && outcomeObj.value !== undefined
      ? JSON.stringify(outcomeObj.value).slice(0, 240)
      : record && "value" in record && record.value !== undefined
        ? JSON.stringify(record.value).slice(0, 240)
        : typeof toolArgs?.answer === "string"
          ? toolArgs.answer.slice(0, 240)
          : typeof toolArgs?.value === "string"
            ? toolArgs.value.slice(0, 240)
            : "";
  const summary = valuePreview
    ? `Amber program ${programId} ${outcome} externally (${valuePreview})`
    : `Amber program ${programId} ${outcome} externally`;
  return { programId, outcome, summary };
}

function parseCallArgs(rawArgs: unknown): Record<string, unknown> {
  if (rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
    return rawArgs as Record<string, unknown>;
  }
  if (typeof rawArgs === "string") {
    try {
      const parsed = JSON.parse(rawArgs);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

export function parseAmberWaitingAsk(toolName: string, rawMcpOutput: string): AmberPendingAsk | null {
  if (!AMBER_TOOL_RE.test(toolName)) return null;
  const payload = unwrapMcpPayload(rawMcpOutput);
  if (!payload || typeof payload !== "object") return null;
  const snapshot = payload as Record<string, unknown>;
  const programId = typeof snapshot.id === "string" ? snapshot.id.trim() : "";
  if (!programId) return null;

  const outcome = unwrapOutcome(snapshot.outcome);
  if (!outcome || outcome._tag !== "Waiting") return null;
  const call = outcome.call && typeof outcome.call === "object" ? (outcome.call as Record<string, unknown>) : null;
  if (!call) return null;

  const callName = call.name === "ask" || call.name === "change" ? call.name : null;
  if (!callName) return null;
  const args = parseCallArgs(call.args);

  if (callName === "change") {
    const cmd = typeof args.command === "string" ? args.command.trim() : "";
    const why = typeof args.why === "string" ? args.why.trim() : "";
    const question = cmd
      ? `Approve Amber command: ${cmd}${why ? ` (${why})` : ""}`
      : why
        ? `Approve Amber action: ${why}`
        : `Approve paused Amber program "${programId}"?`;
    return {
      programId,
      callName,
      question: question.slice(0, 400),
      options: ["Approve", "Deny"],
    };
  }

  const question = typeof args.question === "string" ? args.question.trim() : "";
  if (!question) return null;
  const rawOptions = Array.isArray(args.options)
    ? args.options.map((item) => String(item).trim()).filter(Boolean).slice(0, 4)
    : [];
  const options = rawOptions.length >= 2 ? rawOptions : ["Yes", "No"];
  return {
    programId,
    callName,
    question: question.slice(0, 400),
    options,
  };
}

export function formatAmberAnswerPayload(choice: string, callName?: "ask" | "change"): string {
  if (callName === "change") {
    return choice.toLowerCase() === "approve" ? "true" : "false";
  }
  return JSON.stringify(choice);
}

export function amberDeskCardId(programId: string): string {
  const clean = programId.trim().replace(/[^a-zA-Z0-9._:-]/g, "-").slice(0, 70) || "program";
  return `amber:${clean}`;
}

export async function surfaceAmberDecision(
  env: Env,
  identity: AccessIdentity,
  sessionId: string,
  pending: AmberPendingAsk,
): Promise<SurfacedAmberDecision> {
  const email = identity.email.toLowerCase();
  const decision = await createDecision(env, email, sessionId, pending.question, pending.options, {
    amberProgramId: pending.programId,
    amberCallName: pending.callName,
  });

  const linkedMissionId = await import("./missions")
    .then((mod) => mod.linkDecisionToSessionMission(env, email, sessionId, decision.id))
    .catch(() => null);

  if (!linkedMissionId) {
    await ownerDeskUpsert(env, email, {
      id: amberDeskCardId(pending.programId),
      title: `Amber: ${pending.programId}`,
      body: pending.question.slice(0, 280),
      href: decision.href,
      decisionHref: decision.href,
      status: "pending",
    }).catch(() => undefined);
  }

  if (!decision.reused) {
    await notifyOwner(env, email, {
      kind: "job.needs_input",
      title: `Amber needs your input (${pending.programId})`,
      body: pending.question.slice(0, 160),
      sessionId,
      href: decision.href,
      decision: { id: decision.id, options: pending.options },
    }).catch(() => undefined);
  }

  return {
    decisionId: decision.id,
    href: decision.href,
    reused: Boolean(decision.reused),
    programId: pending.programId,
    callName: pending.callName,
    question: pending.question,
    options: pending.options,
  };
}

export async function resumeAmberProgram(
  env: Env,
  identity: AccessIdentity,
  programId: string,
  choice: string,
  callName?: "ask" | "change",
  connectorOverride?: AmberConnectorCaller,
): Promise<string> {
  const caller =
    connectorOverride ??
    (await (async () => {
      const { getConnectorAgent } = await import("./agent-stub");
      return command("Connector.open", () => getConnectorAgent(env, identity));
    })());

  const answer = formatAmberAnswerPayload(choice, callName);
  const rawResult = await caller.connectorCallByName("amber", "amber_answer", {
    id: programId,
    answer,
  });

  await ownerDeskRemove(env, identity.email.toLowerCase(), amberDeskCardId(programId)).catch(() => undefined);
  return rawResult;
}

export async function resolveExternalAmberDecisions(
  env: Env,
  ownerEmail: string,
  resolution: AmberExternalResolution,
  options: { scheduleAlarm?: boolean } = {},
): Promise<AmberExternalResolutionResult> {
  const email = ownerEmail.toLowerCase();
  const programId = resolution.programId.trim();
  const result: AmberExternalResolutionResult = {
    programId,
    outcome: resolution.outcome,
    resolvedDecisionIds: [],
    unlinkedMissionIds: [],
    deskCleared: false,
  };
  if (!programId) return result;

  const isAbort = resolution.outcome === "killed" || resolution.outcome === "failed";
  const fsmEvent = isAbort ? "owner_aborted" : "decision_answered";
  const eventType = isAbort ? "decision.dismissed" : "decision.answered";

  const openDecisions = await env.DB.prepare(
    `SELECT id, bounds_json FROM runs
      WHERE owner_email = ?
        AND status = 'open'
        AND json_extract(bounds_json, '$.surface') = 'decision'
        AND json_extract(bounds_json, '$.amberProgramId') = ?`,
  )
    .bind(email, programId)
    .all<{ id: string; bounds_json: string }>()
    .catch(() => ({ results: [] as Array<{ id: string; bounds_json: string }> }));

  const now = new Date().toISOString();
  const linkedDecisionIds = new Set<string>();

  for (const row of openDecisions.results ?? []) {
    linkedDecisionIds.add(row.id);
    const transitioned = await applyRunEvent(env.DB, { id: row.id, ownerEmail: email }, fsmEvent).catch(() => false);
    if (transitioned) {
      result.resolvedDecisionIds.push(row.id);
      let question = "";
      try {
        const parsed = JSON.parse(row.bounds_json) as { question?: unknown };
        if (typeof parsed.question === "string") question = parsed.question;
      } catch {
        question = "";
      }
      await env.DB.prepare(
        `INSERT INTO run_events(run_id, event_id, owner_email, ts, actor_json, type, data_json, evidence_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
        .bind(
          row.id,
          crypto.randomUUID(),
          email,
          now,
          JSON.stringify({ id: "amber", kind: "system", source: "amber_external" }),
          eventType,
          JSON.stringify({
            question,
            choice: resolution.summary,
            outcome: resolution.outcome,
            amberProgramId: programId,
            source: "amber_external",
          }),
        )
        .run()
        .catch(() => undefined);
      await settleDecisionNotifications(env, email, row.id).catch(() => undefined);
    }
  }

  const allDecisionsForProgram = await env.DB.prepare(
    `SELECT id FROM runs
      WHERE owner_email = ?
        AND json_extract(bounds_json, '$.surface') = 'decision'
        AND json_extract(bounds_json, '$.amberProgramId') = ?`,
  )
    .bind(email, programId)
    .all<{ id: string }>()
    .catch(() => ({ results: [] as Array<{ id: string }> }));
  for (const row of allDecisionsForProgram.results ?? []) {
    linkedDecisionIds.add(row.id);
  }

  const removed = await ownerDeskRemove(env, email, amberDeskCardId(programId)).catch(() => false);
  result.deskCleared = Boolean(removed);

  if (linkedDecisionIds.size > 0) {
    const missionsMod = await import("./missions");
    for (const decisionId of linkedDecisionIds) {
      const unlinked = await missionsMod
        .unlinkDecisionFromMissions(env, email, decisionId, {
          resumeIfWaiting: !isAbort,
          summary: resolution.summary,
          scheduleAlarm: options.scheduleAlarm,
        })
        .catch(() => [] as string[]);
      for (const mid of unlinked) {
        if (!result.unlinkedMissionIds.includes(mid)) result.unlinkedMissionIds.push(mid);
      }
    }
  }

  return result;
}

export function hasConnectorAgentBinding(env: Env): boolean {
  return Boolean((env as unknown as { CONNECTOR_AGENT?: unknown }).CONNECTOR_AGENT);
}

export async function reconcileExternalAmberProgram(
  env: Env,
  ownerEmail: string,
  programId: string,
  connectorOverride?: AmberConnectorCaller,
): Promise<AmberExternalResolutionResult | null> {
  const cleanId = programId.trim();
  if (!cleanId) return null;
  if (!connectorOverride && !hasConnectorAgentBinding(env)) return null;
  try {
    const caller =
      connectorOverride ??
      (await (async () => {
        const { getConnectorAgent } = await import("./agent-stub");
        return command("Connector.open", () =>
          getConnectorAgent(env, { email: ownerEmail.toLowerCase(), sub: `mission:${ownerEmail.toLowerCase()}` } as AccessIdentity),
        );
      })());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const rawResult = await Promise.race([
      caller.connectorCallByName("amber", "amber_snapshot", { id: cleanId }),
      new Promise<string>((_, reject) => {
        timer = setTimeout(() => reject(new Error("amber_snapshot timeout")), 3000);
      }),
    ]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
    const resolution = parseAmberExternalResolution("amber_snapshot", rawResult, { id: cleanId });
    if (!resolution) return null;
    return await resolveExternalAmberDecisions(env, ownerEmail, resolution);
  } catch {
    return null;
  }
}
