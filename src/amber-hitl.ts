import type { AccessIdentity } from "./auth";
import { notifyOwner } from "./notify";
import { createDecision } from "./routes/decisions";
import { ownerDeskRemove, ownerDeskUpsert } from "./routes/desk";
import { command } from "./rpc/contract";
import type { Env } from "./types";

export interface AmberPendingAsk {
  programId: string;
  callName: "ask" | "change";
  question: string;
  options: string[];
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

const AMBER_TOOL_RE = /amber(?:_(?:start|snapshot|answer))?/i;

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
  if (record._tag === "Waiting") return record;
  return null;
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
