import { addCanvasCard, defaultCanvasCardSize } from "./canvas-board";
import {
  createMission,
  deleteMission,
  getMissionWithTicks,
  haltMission,
  listMissions,
  lockMissionContract,
  parseMissionProofReceipt,
  recordMissionTickOutcome,
  startMission,
  tickMission,
  verifyAndCompleteMission,
} from "./missions";
import type { ToolContext, ToolDef } from "./types";

async function pinMissionBoardToCanvas(
  ctx: ToolContext,
  mission: { id: string; title: string; boardUrl: string },
): Promise<void> {
  const { readSessionCanvas, saveSessionCanvas } = await import("./canvas-tools");
  const current = await readSessionCanvas(ctx.env, ctx.identity, ctx.sessionId);
  const next = addCanvasCard(
    { cards: current?.cards ?? [] },
    {
      id: `mission:${mission.id}`,
      kind: "app",
      title: `Mission: ${mission.title}`,
      url: mission.boardUrl,
      size: defaultCanvasCardSize("app"),
      updatedAt: new Date().toISOString(),
    },
  );
  await saveSessionCanvas(ctx.env, ctx.identity, ctx.sessionId, next.cards, { open: true });
}

export const MISSION_TOOL: ToolDef = {
  name: "mission",
  description:
    "Create, lock, start, tick, verify, pause, resume, halt, pin, or inspect Cloudflare-native Autonomous Missions (cloud Terraloop running 24/7 on Durable Object alarms with a locked contract, falsifiable proof gate, tick/dollar budget, dedicated Pi thread, and web-push alerts only on real human decisions or verified completion). Actions: create, lock, start, tick, record_tick, verify_complete, pause, resume, halt, get, list, pin, delete.",
  parameters: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: [
          "create",
          "lock",
          "start",
          "tick",
          "record_tick",
          "verify_complete",
          "pause",
          "resume",
          "halt",
          "get",
          "list",
          "pin",
          "delete",
        ],
      },
      id: { type: "string", description: "Mission id (e.g. msn_...)." },
      title: { type: "string", description: "Short mission title." },
      northStar: { type: "string", description: "One-line north star." },
      goal: { type: "string", description: "Falsifiable end state." },
      gate: { type: "string", description: "Binary stop condition." },
      proof: { type: "string", description: "Exact command or check proving the gate." },
      scope: { type: "array", items: { type: "string" }, description: "Repos, URLs, or paths in play." },
      cadenceSecs: { type: "number", description: "Seconds between forced heartbeat alarms (30..3600, default 180)." },
      maxTicks: { type: "number", description: "Optional tick cap (omit or 0 for a durable, never-ending mission)." },
      budgetUsd: { type: "number", description: "Optional dollar cap (omit or 0 for no budget cap)." },
      status: { type: "string", enum: ["ok", "waiting_decision", "failed"] },
      decisionId: { type: "string", description: "Optional decision id from ask_user when status='waiting_decision'." },
      summary: { type: "string", description: "Concise tick or completion summary." },
      proofOutput: { type: "string", description: "Observed verification output." },
      passed: { type: "boolean", description: "For verify_complete: true only if gate proof actually passed." },
      verifier: { type: "string", enum: ["command", "assay", "spock", "semguard", "http", "test", "manual"], description: "Machine verifier that produced the proof receipt." },
      proofCommand: { type: "string", description: "Exact proof command executed for verify_complete." },
      exitCode: { type: "number", description: "Process exit code (must be 0 for passed=true)." },
      evidenceSha256: { type: "string", description: "Optional SHA-256 hex digest of proofOutput for tamper verification." },
      chainDigest: { type: "string", description: "Optional Assay receipt chainDigest (from assay_status or assay.json) for verifier='assay'." },
      kilnClean: { type: "boolean", description: "Optional Kiln diff anti-cheat verdict when modifying tests (false rejects completion)." },
      checks: {
        type: "array",
        items: {
          type: "object",
          properties: {
            name: { type: "string" },
            passed: { type: "boolean" },
            output: { type: "string" },
          },
          required: ["name", "passed"],
        },
        description: "Structured machine check receipts; every check must have passed=true.",
      },
      costUsd: { type: "number", description: "Optional incremental cost for record_tick." },
      reason: { type: "string", description: "Reason when pausing or halting." },
      pinToCanvas: { type: "boolean", description: "Pin Mission Control board to Canvas (default true on create/start)." },
    },
    required: ["action"],
  },
  async execute(args, ctx) {
    const action = typeof args.action === "string" ? args.action.trim() : "";
    const email = ctx.identity.email;
    const id = typeof args.id === "string" ? args.id.trim() : "";

    try {
      if (action === "list") {
        const missions = await listMissions(ctx.env, email);
        return JSON.stringify({ ok: true, kind: "mission_list", missions });
      }
      if (action === "create") {
        const mission = await createMission(ctx.env, email, {
          title: typeof args.title === "string" ? args.title : "",
          northStar: typeof args.northStar === "string" ? args.northStar : undefined,
          goal: typeof args.goal === "string" ? args.goal : undefined,
          gate: typeof args.gate === "string" ? args.gate : undefined,
          proof: typeof args.proof === "string" ? args.proof : undefined,
          scope: Array.isArray(args.scope) ? args.scope.map(String) : undefined,
          cadenceSecs: typeof args.cadenceSecs === "number" ? args.cadenceSecs : undefined,
          maxTicks: args.maxTicks === null ? null : typeof args.maxTicks === "number" ? args.maxTicks : undefined,
          budgetUsd: args.budgetUsd === null ? null : typeof args.budgetUsd === "number" ? args.budgetUsd : undefined,
          sessionId: ctx.sessionId,
          parentSessionId: ctx.sessionId,
        });
        if (args.pinToCanvas !== false) await pinMissionBoardToCanvas(ctx, mission);
        return JSON.stringify({ ok: true, kind: "mission", action: "created", mission });
      }
      if (!id) return JSON.stringify({ ok: false, error: `id is required for action '${action}'` });

      if (action === "get") {
        const data = await getMissionWithTicks(ctx.env, email, id);
        if (!data) return JSON.stringify({ ok: false, error: `Mission ${id} not found` });
        return JSON.stringify({ ok: true, kind: "mission", ...data });
      }
      if (action === "lock") {
        const mission = await lockMissionContract(ctx.env, email, id, {
          goal: typeof args.goal === "string" ? args.goal : undefined,
          gate: typeof args.gate === "string" ? args.gate : undefined,
          proof: typeof args.proof === "string" ? args.proof : undefined,
          scope: Array.isArray(args.scope) ? args.scope.map(String) : undefined,
          cadenceSecs: typeof args.cadenceSecs === "number" ? args.cadenceSecs : undefined,
          maxTicks: args.maxTicks === null ? null : typeof args.maxTicks === "number" ? args.maxTicks : undefined,
          budgetUsd: args.budgetUsd === null ? null : typeof args.budgetUsd === "number" ? args.budgetUsd : undefined,
        });
        return JSON.stringify({ ok: true, kind: "mission", action: "locked", mission });
      }
      if (action === "start" || action === "resume") {
        const mission = await startMission(ctx.env, email, id, { parentSessionId: ctx.sessionId });
        if (args.pinToCanvas !== false) await pinMissionBoardToCanvas(ctx, mission);
        return JSON.stringify({ ok: true, kind: "mission", action: "started", mission });
      }
      if (action === "tick") {
        const result = await tickMission(ctx.env, email, id, "manual");
        return JSON.stringify({ ...result, kind: "mission", action: "ticked" });
      }
      if (action === "record_tick") {
        const status = args.status === "waiting_decision" || args.status === "failed" ? args.status : "ok";
        const mission = await recordMissionTickOutcome(ctx.env, email, id, {
          status,
          summary: typeof args.summary === "string" ? args.summary : "",
          proofOutput: typeof args.proofOutput === "string" ? args.proofOutput : undefined,
          costUsd: typeof args.costUsd === "number" ? args.costUsd : undefined,
          decisionId: typeof args.decisionId === "string" ? args.decisionId : undefined,
          fallbackSessionId: ctx.sessionId,
        });
        return JSON.stringify({ ok: true, kind: "mission", action: "recorded", mission });
      }
      if (action === "verify_complete") {
        const mission = await verifyAndCompleteMission(ctx.env, email, id, {
          passed: args.passed === true,
          summary: typeof args.summary === "string" ? args.summary : "",
          proofOutput: typeof args.proofOutput === "string" ? args.proofOutput : "",
          receipt: parseMissionProofReceipt(args as Record<string, unknown>),
          fallbackSessionId: ctx.sessionId,
        });
        return JSON.stringify({ ok: true, kind: "mission", action: args.passed === true ? "completed" : "verify_failed", mission });
      }
      if (action === "pause" || action === "halt") {
        const mission = await haltMission(
          ctx.env,
          email,
          id,
          typeof args.reason === "string" ? args.reason : action === "pause" ? "Paused" : "Halted",
        );
        return JSON.stringify({ ok: true, kind: "mission", action: "halted", mission });
      }
      if (action === "pin") {
        const data = await getMissionWithTicks(ctx.env, email, id);
        if (!data) return JSON.stringify({ ok: false, error: `Mission ${id} not found` });
        await pinMissionBoardToCanvas(ctx, data.mission);
        return JSON.stringify({ ok: true, kind: "mission", action: "pinned", mission: data.mission });
      }
      if (action === "delete") {
        const deleted = await deleteMission(ctx.env, email, id);
        return JSON.stringify({ ok: deleted, id, deleted });
      }
      return JSON.stringify({ ok: false, error: `Unknown mission action '${action}'` });
    } catch (err) {
      return JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  },
};
