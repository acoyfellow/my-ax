import { accentForRender } from "./accent";
import type { Hono } from "hono";
import type { AppEnv } from "../app-env";
import {
  createMission,
  deleteMission,
  getMissionWithTicks,
  haltMission,
  listMissions,
  lockMissionContract,
  parseMissionProofReceipt,
  recordMissionTickOutcome,
  renderMissionBoardHtml,
  startMission,
  tickMission,
  verifyAndCompleteMission,
} from "../missions";
import type { ApiResponse } from "../types";

async function readJsonObject(req: { json<T>(): Promise<T> }): Promise<Record<string, unknown>> {
  try {
    const parsed = await req.json<unknown>();
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function registerMissionRoutes(app: Hono<AppEnv>) {
  app.get("/api/missions", async (c) => {
    const email = c.get("identity").email;
    const missions = await listMissions(c.env, email);
    return c.json<ApiResponse>({
      ok: true,
      command: "GET /api/missions",
      result: { missions },
      next_actions: [{ command: "POST /api/missions", description: "Create a new cloud mission" }],
    });
  });

  app.post("/api/missions", async (c) => {
    const email = c.get("identity").email;
    let body: Record<string, unknown>;
    try {
      body = await c.req.json<Record<string, unknown>>();
    } catch {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: "Invalid JSON body" }, next_actions: [] }, 400);
    }
    try {
      const mission = await createMission(c.env, email, {
        title: typeof body.title === "string" ? body.title : "",
        northStar: typeof body.northStar === "string" ? body.northStar : undefined,
        goal: typeof body.goal === "string" ? body.goal : undefined,
        gate: typeof body.gate === "string" ? body.gate : undefined,
        proof: typeof body.proof === "string" ? body.proof : undefined,
        scope: Array.isArray(body.scope) ? body.scope.map(String) : undefined,
        cadenceSecs: typeof body.cadenceSecs === "number" ? body.cadenceSecs : undefined,
        maxTicks: body.maxTicks === null ? null : typeof body.maxTicks === "number" ? body.maxTicks : undefined,
        budgetUsd: body.budgetUsd === null ? null : typeof body.budgetUsd === "number" ? body.budgetUsd : undefined,
        sessionId: typeof body.sessionId === "string" ? body.sessionId : null,
        parentSessionId: typeof body.parentSessionId === "string" ? body.parentSessionId : null,
      });
      return c.json<ApiResponse>(
        {
          ok: true,
          command: "POST /api/missions",
          result: { mission },
          next_actions: [{ command: `POST /api/missions/${mission.id}/start`, description: "Start the cloud mission loop" }],
        },
        201,
      );
    } catch (err) {
      return c.json<ApiResponse>(
        { ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: err instanceof Error ? err.message : String(err) }, next_actions: [] },
        400,
      );
    }
  });

  app.get("/api/missions/:id", async (c) => {
    const email = c.get("identity").email;
    const data = await getMissionWithTicks(c.env, email, c.req.param("id"));
    if (!data) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "Mission not found" }, next_actions: [] }, 404);
    }
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: data, next_actions: [] });
  });

  app.post("/api/missions/:id/lock", async (c) => {
    const email = c.get("identity").email;
    const body = await readJsonObject(c.req);
    try {
      const mission = await lockMissionContract(c.env, email, c.req.param("id"), {
        goal: typeof body.goal === "string" ? body.goal : undefined,
        gate: typeof body.gate === "string" ? body.gate : undefined,
        proof: typeof body.proof === "string" ? body.proof : undefined,
        scope: Array.isArray(body.scope) ? body.scope.map(String) : undefined,
        cadenceSecs: typeof body.cadenceSecs === "number" ? body.cadenceSecs : undefined,
        maxTicks: body.maxTicks === null ? null : typeof body.maxTicks === "number" ? body.maxTicks : undefined,
        budgetUsd: body.budgetUsd === null ? null : typeof body.budgetUsd === "number" ? body.budgetUsd : undefined,
      });
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { mission }, next_actions: [] });
    } catch (err) {
      return c.json<ApiResponse>(
        { ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: err instanceof Error ? err.message : String(err) }, next_actions: [] },
        400,
      );
    }
  });

  app.post("/api/missions/:id/start", async (c) => {
    const email = c.get("identity").email;
    const body = await readJsonObject(c.req);
    try {
      const mission = await startMission(c.env, email, c.req.param("id"), {
        scheduleAlarm: body.scheduleAlarm === false ? false : true,
        parentSessionId: typeof body.parentSessionId === "string" ? body.parentSessionId : null,
      });
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { mission }, next_actions: [] });
    } catch (err) {
      return c.json<ApiResponse>(
        { ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: err instanceof Error ? err.message : String(err) }, next_actions: [] },
        400,
      );
    }
  });

  app.post("/api/missions/:id/resume", async (c) => {
    const email = c.get("identity").email;
    try {
      const mission = await startMission(c.env, email, c.req.param("id"));
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { mission }, next_actions: [] });
    } catch (err) {
      return c.json<ApiResponse>(
        { ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: err instanceof Error ? err.message : String(err) }, next_actions: [] },
        400,
      );
    }
  });

  app.post("/api/missions/:id/tick", async (c) => {
    const email = c.get("identity").email;
    const body = await readJsonObject(c.req);
    try {
      const result = await tickMission(c.env, email, c.req.param("id"), "manual", {
        dispatchTurn: body.dispatchTurn === false ? false : true,
      });
      return c.json<ApiResponse>({ ok: result.ok, command: c.req.path, result, next_actions: [] }, result.ok ? 200 : 409);
    } catch (err) {
      return c.json<ApiResponse>(
        { ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: err instanceof Error ? err.message : String(err) }, next_actions: [] },
        400,
      );
    }
  });

  app.post("/api/missions/:id/record", async (c) => {
    const email = c.get("identity").email;
    const body = await readJsonObject(c.req);
    const status = body.status === "waiting_decision" || body.status === "failed" ? body.status : "ok";
    try {
      const mission = await recordMissionTickOutcome(c.env, email, c.req.param("id"), {
        status,
        summary: typeof body.summary === "string" ? body.summary : "",
        proofOutput: typeof body.proofOutput === "string" ? body.proofOutput : undefined,
        costUsd: typeof body.costUsd === "number" ? body.costUsd : undefined,
        decisionId: typeof body.decisionId === "string" ? body.decisionId : null,
      });
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { mission }, next_actions: [] });
    } catch (err) {
      return c.json<ApiResponse>(
        { ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: err instanceof Error ? err.message : String(err) }, next_actions: [] },
        400,
      );
    }
  });

  app.post("/api/missions/:id/verify", async (c) => {
    const email = c.get("identity").email;
    const body = await readJsonObject(c.req);
    try {
      const mission = await verifyAndCompleteMission(c.env, email, c.req.param("id"), {
        passed: body.passed === true,
        summary: typeof body.summary === "string" ? body.summary : "",
        proofOutput: typeof body.proofOutput === "string" ? body.proofOutput : "",
        receipt: parseMissionProofReceipt(body),
      });
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { mission }, next_actions: [] });
    } catch (err) {
      return c.json<ApiResponse>(
        { ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: err instanceof Error ? err.message : String(err) }, next_actions: [] },
        400,
      );
    }
  });

  app.post("/api/missions/:id/pause", async (c) => {
    const email = c.get("identity").email;
    const body = await readJsonObject(c.req);
    try {
      const mission = await haltMission(c.env, email, c.req.param("id"), typeof body.reason === "string" ? body.reason : "Paused by owner");
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { mission }, next_actions: [] });
    } catch (err) {
      return c.json<ApiResponse>(
        { ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: err instanceof Error ? err.message : String(err) }, next_actions: [] },
        400,
      );
    }
  });

  app.post("/api/missions/:id/halt", async (c) => {
    const email = c.get("identity").email;
    const body = await readJsonObject(c.req);
    try {
      const mission = await haltMission(c.env, email, c.req.param("id"), typeof body.reason === "string" ? body.reason : "Halted by owner", { notify: false });
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { mission }, next_actions: [] });
    } catch (err) {
      return c.json<ApiResponse>(
        { ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: err instanceof Error ? err.message : String(err) }, next_actions: [] },
        400,
      );
    }
  });

  app.delete("/api/missions/:id", async (c) => {
    const email = c.get("identity").email;
    const deleted = await deleteMission(c.env, email, c.req.param("id"));
    if (!deleted) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "Mission not found" }, next_actions: [] }, 404);
    }
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { deleted: true, id: c.req.param("id") }, next_actions: [] });
  });

  app.get("/missions/:id/board", async (c) => {
    const email = c.get("identity").email;
    const data = await getMissionWithTicks(c.env, email, c.req.param("id"));
    if (!data) return c.text("Mission not found", 404);
    return new Response(renderMissionBoardHtml(data.mission, data.ticks, data.pendingDecision, await accentForRender(c)), {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  });
}
