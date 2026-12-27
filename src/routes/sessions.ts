import { scrubSecrets } from "../secret-scrubber";
import { SESSION_SQL, sessionWrite, type SessionStoreDb } from "../domain/Session/Session.store";
import { deleteSessionJobs, type JobStoreDb } from "../domain/Job/Job.store";
import * as rpc from "../rpc/contract";
import { applySessionEvent } from "../fsm/session-status";
import { containsDecisionMarker } from "../decision-forgery-guard";
import { Effect } from "effect";
import type { Hono } from "hono";
import type { ApiResponse } from "../types";
import type { AppEnv } from "../app-env";
import { getConnector, type ConnectorId } from "../connectors";
import { makeOAuthClientStore } from "../oauth-store";
import { mintBridgeTicket } from "../bridge";
import { clampEntriesLimit, pageConversationEntries, pageConversationEntriesDesc, parseEntriesCursor, parseEntriesBeforeCursor, type ConversationEntryRow } from "../session-entries";
import { checkSequenceIntegrity, isSequenceNumber } from "../sequence-integrity";
import { forkPiChat } from "../pi-engine/routes";
import { deleteSessionArtifacts } from "../artifacts";
import { deleteSessionAudioMessages } from "../audio-messages";
import { cancelJobSchedule, type JobRow } from "../jobs";
import { parsePinSizeValue } from "../session-pin-size";
import { buildSeismographMap, type SpanSample } from "../seismograph";
import { clearSessionTilePanel, patchSessionTileState, readSessionTilePanel, saveSessionTilePanel } from "../tile-panel-tools";
import { readSessionCanvas, saveSessionCanvas } from "../canvas-tools";
import { listNamedComputers } from "../named-computer";
import { parseTileState } from "../tile-panel";
import { readD1 } from "../d1-read";
import { requireOwnedSession, SessionOwnershipCheckError } from "../session-ownership";
import { databaseLayer } from "../effect/database";
import { PinLimitError } from "../session-pinning";
import { reorderPinnedSession, setSessionPinned } from "../session-pinning-program";
import { buildSessionTurnState } from "../session-turn";
import { MAX_GENERATED_SESSION_TITLE_CODE_POINTS } from "../unicode-text";
import { writeUsage } from "../usage-meter";
import { amberEnabled, setAmber } from "../amber";
import { clearRefusal, lookupSession, refuseIfRoot, ROOT_STABLE_NAME } from "../root-session";
import {
  CHAT_POLICY_UNAVAILABLE,
  buildPolicyContextSection,
  inheritChildPolicyOnSpawn,
  isChatTitleLocked,
  isToolAllowedInMode,
  maybeWakeParentOnce,
  readChatPolicy,
  resolveInheritedChildModel,
  validateChatPolicyPatch,
  writeChatPolicy,
  type ChatPolicyPatch,
} from "../chat-policy";
import { normalizeTargetParentId, reparentSession } from "../session-reparent";

type SequencedConversationEntryRow = ConversationEntryRow & {
  sequence_number: number | null;
};

type SessionRow = { id: string; name: string };

type CreateSessionBody = { name?: unknown; model?: unknown; stableName?: unknown; parentId?: unknown; policy?: unknown };

function stableSessionName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized || Array.from(normalized).length > MAX_GENERATED_SESSION_TITLE_CODE_POINTS) return null;
  return normalized;
}

function sessionCreationResponse(id: string, name: string, owner: string, stableName: string | null, created: boolean) {
  return {
    sessionId: id,
    name,
    owner,
    stableName,
    created,
    wsUrl: `/agents/my-agent/${id}`,
  };
}

function reportConversationSequenceIntegrity(
  sessionId: string,
  rows: readonly SequencedConversationEntryRow[],
  expectedStart?: number,
): void {
  const sequenceRows = rows.map((row) => ({ sequence: row.sequence_number }));
  const validSequences = sequenceRows
    .map((row) => row.sequence)
    .filter(isSequenceNumber);
  const integrity = checkSequenceIntegrity(sequenceRows, expectedStart ?? (validSequences.length ? Math.min(...validSequences) : 1));
  if (!integrity.ok) {
    console.error("conversation_sequence_integrity_failed", {
      sessionId,
      ...integrity.violation,
    });
  }
}

export function registerSessionRoutes(app: Hono<AppEnv>) {
  // ─── Session lifecycle ─────────────────────────────────────────────────────
  // GET /api/sessions?limit=50&before=<iso-utc>
  //   - limit: 1..100 (default 50). Clamped server-side.
  //   - before: keyset cursor — the updated_at of the OLDEST row in the
  //     previous page. Returns rows STRICTLY OLDER than this. The sidebar
  //     "Load more" button passes the last row's updated_at as `before`.
  // Response includes:
  //   result.sessions  — page of rows (newest-first by updated_at)
  //   result.nextCursor — updated_at to use as `before` on the next page,
  //                       or null if we returned fewer than `limit` rows.
  app.get("/api/sessions", async (c) => {
    const url = new URL(c.req.url);
    const limitRaw = parseInt(url.searchParams.get("limit") || "50", 10);
    const limit = Math.min(100, Math.max(1, Number.isFinite(limitRaw) ? limitRaw : 50));
    const before = url.searchParams.get("before"); // ISO-ish; passed through as-is to D1
    const archivedOnly = url.searchParams.get("archived") === "1";
    const archiveFilter = archivedOnly ? "status = 'archived'" : "status != 'archived'";

    try {
      const email = c.get("identity").email;
      // Pinned conversations are a small, always-loaded group ordered by their
      // fractional rank (server-authoritative). They are returned first on the
      // FIRST page only; keyset pagination applies to the unpinned tail, which
      // stays ordered by recency exactly as before.
      const pinned = before
        ? []
        : ((await readD1("sessions_pinned", () => c.env.DB.prepare(
            `SELECT id, name, status, created_at, updated_at, last_read_at, last_unread_at, pinned, pin_rank, pin_size, engine, amber, parent_id AS parent_session_id, tile_artifact_id, tile_state_json, (SELECT COUNT(*) FROM jobs WHERE jobs.session_id = sessions.id AND jobs.owner_email = sessions.owner_email AND jobs.status = 'active') AS active_jobs FROM sessions WHERE owner_email = ? AND pinned = 1 AND ${archiveFilter} ORDER BY pin_rank ASC, updated_at DESC LIMIT 100`,
          ).bind(email).all())).results ?? []) as Array<Record<string, unknown>>;
      const query = before
        ? `SELECT id, name, status, created_at, updated_at, last_read_at, last_unread_at, pinned, pin_rank, pin_size, engine, amber, parent_id AS parent_session_id, tile_artifact_id, tile_state_json, (SELECT COUNT(*) FROM jobs WHERE jobs.session_id = sessions.id AND jobs.owner_email = sessions.owner_email AND jobs.status = 'active') AS active_jobs FROM sessions WHERE owner_email = ? AND pinned = 0 AND ${archiveFilter} AND updated_at < ? ORDER BY updated_at DESC LIMIT ?`
        : `SELECT id, name, status, created_at, updated_at, last_read_at, last_unread_at, pinned, pin_rank, pin_size, engine, amber, parent_id AS parent_session_id, tile_artifact_id, tile_state_json, (SELECT COUNT(*) FROM jobs WHERE jobs.session_id = sessions.id AND jobs.owner_email = sessions.owner_email AND jobs.status = 'active') AS active_jobs FROM sessions WHERE owner_email = ? AND pinned = 0 AND ${archiveFilter} ORDER BY updated_at DESC LIMIT ?`;
      const stmt = before
        ? c.env.DB.prepare(query).bind(email, before, limit)
        : c.env.DB.prepare(query).bind(email, limit);
      const result = await readD1("sessions_page", () => stmt.all());
      const unpinned = (result.results ?? []) as Array<{ updated_at: string }>;
      if (pinned.length > 0) {
        try {
          const ids = pinned.map((r) => String(r.id));
          const placeholders = ids.map(() => "?").join(", ");
          const sinceMs = Date.now() - 7 * 24 * 60 * 60 * 1000;
          const spanResult = await c.env.DB.prepare(
            `SELECT chat_id, tool_name, phase, status, error, started_ms, dur_ms, output_tokens FROM pi_spans WHERE owner_email = ? AND chat_id IN (${placeholders}) AND started_ms >= ? ORDER BY started_ms DESC LIMIT 400`,
          ).bind(email, ...ids, sinceMs).all();
          const pulseMap = buildSeismographMap((spanResult.results ?? []) as unknown as SpanSample[], 16);
          for (const row of pinned) {
            row.pulse = pulseMap.get(String(row.id)) ?? null;
          }
        } catch {
          // pi_spans is optional telemetry; never block session listing.
        }
        try {
          const tileIds = [...new Set(pinned.map((r) => (typeof r.tile_artifact_id === "string" ? r.tile_artifact_id : "")).filter(Boolean))];
          if (tileIds.length > 0) {
            const tilePlaceholders = tileIds.map(() => "?").join(", ");
            const hashRows = await c.env.DB.prepare(
              `SELECT id, source_hash FROM artifacts WHERE owner_email = ? AND id IN (${tilePlaceholders})`,
            ).bind(email, ...tileIds).all<{ id: string; source_hash: string }>();
            const hashMap = new Map((hashRows.results ?? []).map((item) => [item.id, item.source_hash]));
            for (const row of pinned) {
              const aid = typeof row.tile_artifact_id === "string" ? row.tile_artifact_id : "";
              if (aid && hashMap.has(aid)) row.tile_artifact_hash = hashMap.get(aid) ?? null;
            }
          }
        } catch {
        }
      }
      const sessions = [...pinned, ...unpinned];
      const activeMissions = await readD1("sessions_missions", () => c.env.DB.prepare(
        "SELECT session_id, parent_session_id FROM missions WHERE owner_email = ? AND status = 'running'",
      ).bind(email).all<{session_id:string|null; parent_session_id:string|null}>());
      const runningSessions = new Set(activeMissions.results.flatMap(m => [m.session_id, m.parent_session_id]).filter(Boolean));
      for (const row of sessions as Array<Record<string, unknown>>) {
        row.mission_running = runningSessions.has(String(row.id));
        row.tile_state = parseTileState(row.tile_state_json);
      }
      // Cursor tracks the UNPINNED tail only, so pinned rows never affect paging.
      const nextCursor =
        unpinned.length === limit ? unpinned[unpinned.length - 1]?.updated_at ?? null : null;

      return c.json<ApiResponse>({
        ok: true,
        command: "GET /api/sessions",
        result: { sessions, nextCursor, limit },
        next_actions: [
          { command: "POST /api/sessions", description: "Create a new session" },
        ],
      });
    } catch (error) {
      return c.json<ApiResponse>({
        ok: false,
        command: "GET /api/sessions",
        error: { code: "DBError", message: error instanceof Error ? error.message : String(error) },
        next_actions: [{ command: "npm run db:migrate:local", description: "Apply missing D1 migrations" }],
      }, 500);
    }
  });

  // PATCH /api/sessions/:id  { name: string }
  // Rename a conversation. Only the owner can rename their own sessions.
  // Name is trimmed and capped at 200 chars (way longer than the
  // auto-title's 50 since the user is being deliberate). Empty/whitespace
  // is rejected so users can't accidentally clear the title via prompt.
  app.patch("/api/sessions/:id", async (c) => {
    const id = c.req.param("id");
    const body = (await c.req
      .json<{ name?: string }>()
      .catch(() => ({}))) as { name?: string };
    const trimmed = (body.name ?? "").trim();
    if (!trimmed) {
      return c.json(
        {
          ok: false,
          command: `PATCH /api/sessions/${id}`,
          error: { tag: "InvalidName", message: "name must be non-empty" },
        },
        400,
      );
    }
    const name = trimmed.slice(0, 200);
    try {
      if (await isChatTitleLocked(c.env.DB, c.get("identity").email, id)) {
        return c.json(
          {
            ok: false,
            command: `PATCH /api/sessions/${id}`,
            error: { tag: "TitleLocked", message: "chat title is locked by policy" },
          },
          409,
        );
      }
      const r = await sessionWrite(c.env.DB as unknown as SessionStoreDb, SESSION_SQL.S08_NAME, [name, id, c.get("identity").email]);
      if (!r.success || (r.meta?.changes ?? 0) === 0) {
        return c.json(
          {
            ok: false,
            command: `PATCH /api/sessions/${id}`,
            error: { tag: "NotFound", message: "session not found or not owned" },
          },
          404,
        );
      }
    } catch (err) {
      return c.json(
        {
          ok: false,
          command: `PATCH /api/sessions/${id}`,
          error: {
            tag: "DBError",
            message: err instanceof Error ? err.message : String(err),
          },
        },
        500,
      );
    }
    return c.json<ApiResponse>({
      ok: true,
      command: `PATCH /api/sessions/${id}`,
      result: { id, name },
      next_actions: [],
    });
  });

  // POST /api/sessions/:id/pin  { pinned: boolean }
  // Pin (to the top of the pinned group) or unpin a conversation. Server holds
  // the authoritative pinned flag + fractional rank so it syncs across devices.
  app.on(["GET", "PUT"], "/api/sessions/:id/composer-draft", async c => {
    const id = c.req.param("id");
    const {email} = c.get("identity");
    c.header("Cache-Control", "private, no-store");
    if (!(await requireOwnedSession(c.env,id,email))) return c.json({ok:false},404);
    const {openPiChat} = await import("../pi-engine/routes");
    const chat = await openPiChat(c.env,email,id);
    if (c.req.method === "GET") {
      const result = await rpc.query("PiChat.readComposerDraft", () => chat.readComposerDraft());
      return c.json({ok:true,result});
    }
    const body = await c.req.json<{text:string;at:number}>().catch(()=>null);
    if (!body || typeof body.text !== "string" || new TextEncoder().encode(body.text).length > 48000 || !Number.isSafeInteger(body.at) || body.at <= 0 || body.at > Date.now()+60000) return c.json({ok:false},400);
    const saved = await rpc.command("PiChat.saveComposerDraft", () => chat.saveComposerDraft(body.text,body.at));
    return c.json({ok:true,result:{saved}});
  });

  app.get("/api/sessions/:id/policy", async (c) => {
    const id = c.req.param("id");
    const email = c.get("identity").email;
    if (!(await requireOwnedSession(c.env, id, email))) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found" }, next_actions: [] }, 404);
    }
    const [policy, inherited, briefing] = await Promise.all([
      readChatPolicy(c.env.DB, email, id),
      resolveInheritedChildModel(c.env.DB, email, id),
      buildPolicyContextSection(c.env.DB, email, id),
    ]);
    return c.json<ApiResponse>({
      ok: true,
      command: c.req.path,
      result: {
        policy,
        inheritedChildModel: inherited.choice?.id ?? null,
        inheritedChildReasoning: inherited.reasoning ?? null,
        inheritedFromSessionId: inherited.sourceSessionId,
        briefing,
      },
      next_actions: [],
    });
  });

  app.patch("/api/sessions/:id/parent", async (c) => {
    const id = c.req.param("id");
    const parsed = await c.req.json<unknown>().catch(() => null);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !Object.hasOwn(parsed, "parentId")) {
      return c.json<ApiResponse>({
        ok: false,
        command: `PATCH /api/sessions/${id}/parent`,
        error: { code: "BAD_REQUEST", message: "parentId (conversation id string or null) is required" },
        next_actions: [],
      }, 400);
    }
    const target = normalizeTargetParentId((parsed as { parentId?: unknown }).parentId);
    if (target === undefined) {
      return c.json<ApiResponse>({
        ok: false,
        command: `PATCH /api/sessions/${id}/parent`,
        error: { code: "BAD_REQUEST", message: "parentId must be a string or null" },
        next_actions: [],
      }, 400);
    }
    const res = await reparentSession(c.env.DB as unknown as SessionStoreDb, c.get("identity").email, id, target);
    if (!res.ok) {
      return c.json<ApiResponse>({
        ok: false,
        command: `PATCH /api/sessions/${id}/parent`,
        error: { code: res.code, message: res.message },
        next_actions: [],
      }, res.status);
    }
    return c.json<ApiResponse>({
      ok: true,
      command: `PATCH /api/sessions/${id}/parent`,
      result: {
        id: res.id,
        previousParentId: res.previousParentId,
        parentId: res.parentId,
        moved: res.moved,
      },
      next_actions: [],
    });
  });

  app.put("/api/sessions/:id/policy", async (c) => {
    const id = c.req.param("id");
    const email = c.get("identity").email;
    if (!(await requireOwnedSession(c.env, id, email))) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found" }, next_actions: [] }, 404);
    }
    const raw = await c.req.json<unknown>().catch(() => null);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: "JSON object required" }, next_actions: [] }, 400);
    }
    const checked = validateChatPolicyPatch(raw as Record<string, unknown>);
    if (!checked.ok) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "INVALID_POLICY", message: checked.error }, next_actions: [] }, 400);
    }
    const policy = await writeChatPolicy(c.env.DB, email, id, checked.patch);
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { policy }, next_actions: [] });
  });

  app.post("/api/sessions/:id/policy/check-tool", async (c) => {
    const id = c.req.param("id");
    const email = c.get("identity").email;
    if (!(await requireOwnedSession(c.env, id, email))) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found" }, next_actions: [] }, 404);
    }
    const body = await c.req.json<{ toolName?: unknown; args?: unknown }>().catch(() => ({} as Record<string, unknown>));
    const toolName = typeof body.toolName === "string" ? body.toolName.trim() : "";
    if (!toolName) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: "toolName is required" }, next_actions: [] }, 400);
    }
    const policy = await readChatPolicy(c.env.DB, email, id);
    const verdict = isToolAllowedInMode(policy.mode, toolName, body.args);
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { mode: policy.mode, ...verdict }, next_actions: [] });
  });

  app.post("/api/sessions/:id/policy/wake-parent", async (c) => {
    const id = c.req.param("id");
    const identity = c.get("identity");
    if (!(await requireOwnedSession(c.env, id, identity.email))) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found" }, next_actions: [] }, 404);
    }
    const body = await c.req.json<{ dryRun?: unknown }>().catch(() => ({} as Record<string, unknown>));
    const dryRun = body.dryRun === true;
    const outcome = await maybeWakeParentOnce(c.env.DB, identity.email, id, async (parentId, message, key) => {
      if (dryRun) return;
      const { sessionControl } = await import("../session-control");
      await (await sessionControl(c.env, identity, parentId)).inject(message, key);
    });
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: outcome, next_actions: [] });
  });

  app.get("/api/sessions/:id/aura", async (c) => {
    const id = c.req.param("id");
    const identity = c.get("identity");
    if (!(await requireOwnedSession(c.env, id, identity.email))) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found or not owned" }, next_actions: [] }, 404);
    }
    const { openPiChat } = await import("../pi-engine/routes");
    const chat = await openPiChat(c.env, identity.email, id);
    const aura = await rpc.query("PiChat.getAuraSettings", async () => chat.getAuraSettings());
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { sessionId: id, aura }, next_actions: [] });
  });

  app.get("/api/sessions/:id/aura/program.js", async (c) => {
    const id = c.req.param("id");
    const identity = c.get("identity");
    if (!(await requireOwnedSession(c.env, id, identity.email))) {
      return c.text("// not found\nexport default function() {}", 404, { "Content-Type": "application/javascript; charset=utf-8" });
    }
    const { openPiChat } = await import("../pi-engine/routes");
    const { validateCosmicProgram } = await import("../ui/cosmic-program-runner");
    const chat = await openPiChat(c.env, identity.email, id);
    const aura = await rpc.query("PiChat.getAuraSettings", async () => chat.getAuraSettings());
    const src = typeof aura.program === "string" ? aura.program.trim() : "";
    if (!src || !validateCosmicProgram(src).ok) {
      return c.text("export default function() {}", 200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-store",
      });
    }
    const moduleCode = `export default function(ctx, g, t, dt, state, window, document, fetch, localStorage, sessionStorage, globalThis) {\n${src}\n}\n`;
    return c.text(moduleCode, 200, {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
  });

  app.put("/api/sessions/:id/aura", async (c) => {
    const id = c.req.param("id");
    const identity = c.get("identity");
    if (!(await requireOwnedSession(c.env, id, identity.email))) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found or not owned" }, next_actions: [] }, 404);
    }
    const body = await c.req.json<unknown>().catch(() => null);
    if (!body || typeof body !== "object") {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: "aura settings object is required" }, next_actions: [] }, 400);
    }
    const { openPiChat } = await import("../pi-engine/routes");
    const chat = await openPiChat(c.env, identity.email, id);
    const aura = await rpc.command("PiChat.setAuraSettings", async () => chat.setAuraSettings(body));
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { sessionId: id, aura }, next_actions: [] });
  });

  app.get("/api/sessions/:id/agent-settings", async (c) => {
    const id = c.req.param("id");
    const identity = c.get("identity");
    if (!(await requireOwnedSession(c.env, id, identity.email))) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found or not owned" }, next_actions: [] }, 404);
    }
    const { openPiChat } = await import("../pi-engine/routes");
    const chat = await openPiChat(c.env, identity.email, id);
    const settings = await rpc.query("PiChat.getAgentSettings", async () => chat.getAgentSettings());
    const activeModel = await rpc.query("PiChat.getActiveModel", async () => chat.getActiveModel());
    const persistentReasoningStatus = await rpc.query("PiChat.getPersistentReasoningStatus", async () => chat.getPersistentReasoningStatus());
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { settings, activeModel, persistentReasoningStatus }, next_actions: [] });
  });

  app.get("/api/sessions/:id/context", async (c) => {
    const id = c.req.param("id");
    const identity = c.get("identity");
    if (!(await requireOwnedSession(c.env, id, identity.email))) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found or not owned" }, next_actions: [] }, 404);
    }
    const { openPiChat } = await import("../pi-engine/routes");
    const result = await rpc.query("PiChat.getContextSnapshot", async () => (await openPiChat(c.env, identity.email, id)).getContextSnapshot());
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result, next_actions: [] });
  });

  app.post("/api/sessions/:id/context/compact", async (c) => {
    const id = c.req.param("id");
    const identity = c.get("identity");
    if (!(await requireOwnedSession(c.env, id, identity.email))) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found or not owned" }, next_actions: [] }, 404);
    }
    const body = await c.req.json<{ instructions?: unknown }>().catch(() => ({}) as { instructions?: unknown });
    const instructions = typeof body.instructions === "string" ? body.instructions : undefined;
    const { openPiChat } = await import("../pi-engine/routes");
    const result = await rpc.command("PiChat.compactNow", async () => (await openPiChat(c.env, identity.email, id)).compactNow(instructions));
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result, next_actions: [] });
  });

  app.post("/api/sessions/:id/context/reset", async (c) => {
    const id = c.req.param("id");
    const identity = c.get("identity");
    if (!(await requireOwnedSession(c.env, id, identity.email))) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found or not owned" }, next_actions: [] }, 404);
    }
    const body = await c.req.json<{ handoff?: unknown }>().catch(() => ({}) as { handoff?: unknown });
    const handoff = typeof body.handoff === "string" ? body.handoff : undefined;
    const { openPiChat } = await import("../pi-engine/routes");
    try {
      await rpc.command("PiChat.resetContext", async () => (await openPiChat(c.env, identity.email, id)).resetContext(handoff));
    } catch (error) {
      if (String(error).includes("TURN_RUNNING")) {
        return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "TURN_RUNNING", message: "wait for the current turn to finish" }, next_actions: [] }, 409);
      }
      throw error;
    }
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { reset: true }, next_actions: [] });
  });

  app.put("/api/sessions/:id/agent-settings", async (c) => {
    const id = c.req.param("id");
    const identity = c.get("identity");
    if (!(await requireOwnedSession(c.env, id, identity.email))) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found or not owned" }, next_actions: [] }, 404);
    }
    const body = await c.req.json<unknown>().catch(() => null);
    if (!body || typeof body !== "object") {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: "settings object is required" }, next_actions: [] }, 400);
    }
    const { openPiChat } = await import("../pi-engine/routes");
    const chat = await openPiChat(c.env, identity.email, id);
    const settings = await rpc.command("PiChat.setAgentSettings", async () => chat.setAgentSettings(body));
    const persistentReasoningStatus = await rpc.query("PiChat.getPersistentReasoningStatus", async () => chat.getPersistentReasoningStatus());
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { settings, persistentReasoningStatus }, next_actions: [] });
  });

  app.get("/api/sessions/:id/classifier", async (c) => {
    const id = c.req.param("id");
    const identity = c.get("identity");
    if (!(await requireOwnedSession(c.env, id, identity.email))) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found or not owned" }, next_actions: [] }, 404);
    }
    const { openPiChat } = await import("../pi-engine/routes");
    const status = await rpc.query("PiChat.getClassifierStatus", async () => (await openPiChat(c.env, identity.email, id)).getClassifierStatus());
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: status, next_actions: [] });
  });

  app.post("/api/sessions/:id/classifier/test", async (c) => {
    const id = c.req.param("id");
    const identity = c.get("identity");
    if (!(await requireOwnedSession(c.env, id, identity.email))) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found or not owned" }, next_actions: [] }, 404);
    }
    const body = await c.req.json<{ phase?: "turn" | "tool"; text?: string; toolName?: string; config?: unknown }>().catch(() => ({}) as { phase?: "turn" | "tool"; text?: string; toolName?: string; config?: unknown });
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: "text is required" }, next_actions: [] }, 400);
    }
    const { openPiChat } = await import("../pi-engine/routes");
    const result = await rpc.command("PiChat.testClassifier", async () =>
      (await openPiChat(c.env, identity.email, id)).testClassifier({
        phase: body.phase === "tool" ? "tool" : "turn",
        text,
        toolName: typeof body.toolName === "string" ? body.toolName : undefined,
        config: body.config,
      }),
    );
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result, next_actions: [] });
  });

  app.post("/api/sessions/:id/classifier/weights", async (c) => {
    const id = c.req.param("id");
    const identity = c.get("identity");
    if (!(await requireOwnedSession(c.env, id, identity.email))) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found or not owned" }, next_actions: [] }, 404);
    }
    const body = await c.req.json<{ base64?: string }>().catch(() => ({}) as { base64?: string });
    const base64 = typeof body.base64 === "string" ? body.base64.trim() : "";
    if (!base64) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: "base64 pack is required" }, next_actions: [] }, 400);
    }
    const { openPiChat } = await import("../pi-engine/routes");
    try {
      const result = await rpc.command("PiChat.uploadClassifierWeights", async () => (await openPiChat(c.env, identity.email, id)).uploadClassifierWeights(base64));
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result, next_actions: [] });
    } catch (err) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: err instanceof Error ? err.message : String(err) }, next_actions: [] }, 400);
    }
  });

  app.post("/api/sessions/:id/classifier/reset", async (c) => {
    const id = c.req.param("id");
    const identity = c.get("identity");
    if (!(await requireOwnedSession(c.env, id, identity.email))) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found or not owned" }, next_actions: [] }, 404);
    }
    const body = await c.req.json<{ clearCustomWeights?: boolean }>().catch(() => ({}) as { clearCustomWeights?: boolean });
    const { openPiChat } = await import("../pi-engine/routes");
    const result = await rpc.command("PiChat.resetClassifierState", async () =>
      (await openPiChat(c.env, identity.email, id)).resetClassifierState(body.clearCustomWeights === true),
    );
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result, next_actions: [] });
  });

  app.get("/api/sessions/:id/tile", async (c) => {
    const panel = await readSessionTilePanel(c.env, c.get("identity"), c.req.param("id"));
    if (!panel) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found or not owned" }, next_actions: [] }, 404);
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: panel, next_actions: [] });
  });

  app.put("/api/sessions/:id/tile", async (c) => {
    const body = (await c.req.json<{ source?: string; title?: string; state?: unknown; pin?: boolean; size?: string }>().catch(() => ({}))) as { source?: string; title?: string; state?: unknown; pin?: boolean; size?: string };
    if (typeof body.source !== "string" || !body.source.trim()) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: "source is required" }, next_actions: [] }, 400);
    }
    try {
      const saved = await saveSessionTilePanel(c.env, c.get("identity"), c.req.param("id"), {
        source: body.source,
        title: body.title,
        state: body.state,
        pin: body.pin,
        size: body.size,
      });
      if (!saved) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found or not owned" }, next_actions: [] }, 404);
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: saved, next_actions: [] });
    } catch (error) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: error instanceof Error ? error.message : String(error) }, next_actions: [] }, 400);
    }
  });

  app.patch("/api/sessions/:id/tile/state", async (c) => {
    const body = (await c.req.json<{ patch?: unknown }>().catch(() => ({}))) as { patch?: unknown };
    try {
      const updated = await patchSessionTileState(c.env, c.get("identity"), c.req.param("id"), body.patch ?? body);
      if (!updated) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found or not owned" }, next_actions: [] }, 404);
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: updated, next_actions: [] });
    } catch (error) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: error instanceof Error ? error.message : String(error) }, next_actions: [] }, 400);
    }
  });

  app.delete("/api/sessions/:id/tile", async (c) => {
    const cleared = await clearSessionTilePanel(c.env, c.get("identity"), c.req.param("id"));
    if (!cleared) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found or not owned" }, next_actions: [] }, 404);
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { cleared: true }, next_actions: [] });
  });

  app.get("/api/sessions/:id/canvas", async (c) => {
    const board = await readSessionCanvas(c.env, c.get("identity"), c.req.param("id"));
    if (!board) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found or not owned" }, next_actions: [] }, 404);
    const artifactHashes: Record<string, string> = {};
    try {
      const widgetIds = [...new Set(board.cards.map((card) => (card.kind === "widget" && card.artifactId ? card.artifactId : "")).filter(Boolean))];
      if (widgetIds.length > 0) {
        const placeholders = widgetIds.map(() => "?").join(", ");
        const email = c.get("identity").email.trim().toLowerCase();
        const rows = await c.env.DB.prepare(
          `SELECT id, source_hash FROM artifacts WHERE owner_email = ? AND id IN (${placeholders})`,
        ).bind(email, ...widgetIds).all<{ id: string; source_hash: string }>();
        for (const row of rows.results ?? []) {
          if (row.id && row.source_hash) artifactHashes[row.id] = row.source_hash;
        }
      }
    } catch {}
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { ...board, artifactHashes }, next_actions: [] });
  });

  app.put("/api/sessions/:id/canvas", async (c) => {
    const body = (await c.req.json<{ cards?: unknown }>().catch(() => ({}))) as { cards?: unknown };
    if (!Array.isArray(body.cards)) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: "cards array is required" }, next_actions: [] }, 400);
    }
    try {
      const saved = await saveSessionCanvas(c.env, c.get("identity"), c.req.param("id"), body.cards);
      if (!saved) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found or not owned" }, next_actions: [] }, 404);
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: saved, next_actions: [] });
    } catch (error) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: error instanceof Error ? error.message : String(error) }, next_actions: [] }, 400);
    }
  });

  app.get("/api/sessions/:id/artifacts", async (c) => {
    const id = c.req.param("id");
    const identity = c.get("identity");
    const email = identity.email.toLowerCase();
    const owned = await c.env.DB.prepare("SELECT id FROM sessions WHERE id = ? AND owner_email = ?")
      .bind(id, email)
      .first<{ id: string }>();
    if (!owned) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found or not owned" }, next_actions: [] }, 404);
    }
    const [artifactRows, recordingRows, computers] = await Promise.all([
      c.env.DB.prepare(
        "SELECT id, kind, title, created_at, updated_at FROM artifacts WHERE session_id = ? AND owner_email = ? ORDER BY updated_at DESC LIMIT 40",
      )
        .bind(id, email)
        .all<{ id: string; kind: string; title: string; created_at: string; updated_at: string }>(),
      c.env.DB.prepare(
        "SELECT id, created_at FROM browser_recordings WHERE session_id = ? AND owner_email = ? ORDER BY created_at DESC LIMIT 20",
      )
        .bind(id, email)
        .all<{ id: string; created_at: string }>(),
      listNamedComputers(c.env, identity),
    ]);
    return c.json<ApiResponse>({
      ok: true,
      command: c.req.path,
      result: {
        sessionId: id,
        artifacts: artifactRows.results ?? [],
        recordings: recordingRows.results ?? [],
        computers,
      },
      next_actions: [],
    });
  });

  app.post("/api/sessions/:id/pin", async (c) => {
    const id = c.req.param("id");
    const command = `POST /api/sessions/${id}/pin`;
    const body = (await c.req.json<{ pinned?: unknown }>().catch(() => ({}))) as { pinned?: unknown };
    if (typeof body.pinned !== "boolean") {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "InvalidInput", message: "pinned must be a boolean" }, next_actions: [] }, 400);
    }
    try {
      const result = await Effect.runPromise(
        setSessionPinned(c.get("identity").email, id, body.pinned).pipe(Effect.provide(databaseLayer(c.env.DB))),
      );
      if (!result) return c.json<ApiResponse>({ ok: false, command, error: { code: "NotFound", message: "session not found or not owned" }, next_actions: [] }, 404);
      return c.json<ApiResponse>({ ok: true, command, result, next_actions: [] });
    } catch (err) {
      if (err instanceof PinLimitError) {
        return c.json<ApiResponse>({ ok: false, command, error: { code: err.code, message: err.message }, next_actions: [] }, 409);
      }
      return c.json<ApiResponse>({ ok: false, command, error: { code: "DBError", message: err instanceof Error ? err.message : String(err) }, next_actions: [] }, 500);
    }
  });

  app.post("/api/sessions/:id/pin-size", async (c) => {
    const id = c.req.param("id");
    const command = `POST /api/sessions/${id}/pin-size`;
    const body = (await c.req.json<{ size?: unknown }>().catch(() => ({}))) as { size?: unknown };
    const size = parsePinSizeValue(body.size);
    if (!size) return c.json<ApiResponse>({ ok: false, command, error: { code: "InvalidInput", message: "size must be small, medium, large, xlarge, or CxR (1x1..4x6)" }, next_actions: [] }, 400);
    const result = await sessionWrite(c.env.DB as unknown as SessionStoreDb, SESSION_SQL.S11_PIN, [size, id, c.get("identity").email]);
    if (!result.meta.changes) return c.json<ApiResponse>({ ok: false, command, error: { code: "NotFound", message: "pinned session not found or not owned" }, next_actions: [] }, 404);
    return c.json<ApiResponse>({ ok: true, command, result: { id, size }, next_actions: [] });
  });

  app.post("/api/sessions/:id/read", async (c) => {
    const id = c.req.param("id");
    const command = `POST /api/sessions/${id}/read`;
    const email = c.get("identity").email;
    const result = await sessionWrite(c.env.DB as unknown as SessionStoreDb, SESSION_SQL.S22_MARK_READ, [id, email]);
    if (!(result?.meta?.changes ?? 0)) {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "NotFound", message: "session not found or not owned" }, next_actions: [] }, 404);
    }
    return c.json<ApiResponse>({ ok: true, command, result: { id, read: true }, next_actions: [] });
  });

  app.post("/api/sessions/:id/archive", async (c) => {
    const id = c.req.param("id");
    const command = `POST /api/sessions/${id}/archive`;
    const body = (await c.req.json<{ archived?: unknown }>().catch(() => ({}))) as { archived?: unknown };
    if (typeof body.archived !== "boolean") {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "InvalidInput", message: "archived must be a boolean" }, next_actions: [] }, 400);
    }
    const archiveRefusal = body.archived ? refuseIfRoot(await lookupSession(c.env.DB, c.get("identity").email, id), "archive") : null;
    if (archiveRefusal) return c.json<ApiResponse>({ ok: false, command, error: archiveRefusal, next_actions: [] }, 409);
    const changed = await applySessionEvent(c.env.DB, { id, ownerEmail: c.get("identity").email }, body.archived ? "archived" : "unarchived");
    if (!changed) {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "Conflict", message: body.archived ? "only an idle conversation you own can be archived" : "conversation is not archived" }, next_actions: [] }, 409);
    }
    return c.json<ApiResponse>({ ok: true, command, result: { id, archived: body.archived }, next_actions: [] });
  });

  app.post("/api/sessions/:id/stop", async (c) => {
    const id = c.req.param("id");
    const command = `POST /api/sessions/${id}/stop`;
    const identity = c.get("identity");
    const owned = await c.env.DB.prepare("SELECT id FROM sessions WHERE id = ? AND owner_email = ?").bind(id, identity.email.toLowerCase()).first();
    if (!owned) {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "NotFound", message: "session not found or not owned" }, next_actions: [] }, 404);
    }
    const { sessionControl } = await import("../session-control");
    const result = await (await sessionControl(c.env, identity, id)).abort();
    return c.json<ApiResponse>({ ok: true, command, result: { id, aborted: result.aborted }, next_actions: [] });
  });

  app.post("/api/sessions/:id/amber", async (c) => {
    const id = c.req.param("id");
    const command = `POST /api/sessions/${id}/amber`;
    if (!amberEnabled(c.env) || (c.env.AMBER_PROBE_SESSION && c.env.AMBER_PROBE_SESSION !== id)) {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "AMBER_DISABLED", message: "Amber is disabled (AMBER_ENABLED is not 1)" }, next_actions: [] }, 503);
    }
    const body = (await c.req.json<{ amber?: unknown }>().catch(() => ({}))) as { amber?: unknown };
    if (typeof body.amber !== "boolean") {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "InvalidInput", message: "amber must be a boolean" }, next_actions: [] }, 400);
    }
    const changed = await setAmber(c.env.DB, id, c.get("identity").email, body.amber);
    if (!changed) {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "NotFound", message: "session not found or not owned" }, next_actions: [] }, 404);
    }
    return c.json<ApiResponse>({ ok: true, command, result: { id, amber: body.amber }, next_actions: [] });
  });

  // POST /api/sessions/:id/rank  { beforeId: string | null }
  // Reorder a pinned conversation to sit immediately before `beforeId` (or to
  // the bottom of the pinned group when null). The client sends neighbor
  // INTENT; the server computes the fractional key so it stays authoritative.
  app.post("/api/sessions/:id/rank", async (c) => {
    const id = c.req.param("id");
    const command = `POST /api/sessions/${id}/rank`;
    const body = (await c.req.json<{ beforeId?: unknown }>().catch(() => ({}))) as { beforeId?: unknown };
    const beforeId = typeof body.beforeId === "string" && body.beforeId.trim() ? body.beforeId : null;
    try {
      const result = await Effect.runPromise(
        reorderPinnedSession(c.get("identity").email, id, beforeId).pipe(Effect.provide(databaseLayer(c.env.DB))),
      );
      if (!result) return c.json<ApiResponse>({ ok: false, command, error: { code: "NotFound", message: "pinned session not found or not owned" }, next_actions: [] }, 404);
      return c.json<ApiResponse>({ ok: true, command, result, next_actions: [] });
    } catch (err) {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "DBError", message: err instanceof Error ? err.message : String(err) }, next_actions: [] }, 500);
    }
  });

  app.get("/api/sessions/:id/turn", async (c) => {
    const command = c.req.path;
    const id = c.req.param("id");
    const email = c.get("identity").email;
    try {
      const owned = await requireOwnedSession(c.env, id, email);
      if (!owned) {
        return c.json<ApiResponse>({ ok: false, command, error: { code: "NotFound", message: "session not found or not owned" }, next_actions: [] }, 404);
      }
      const session = await c.env.DB.prepare("SELECT id, status, updated_at FROM sessions WHERE id = ? AND owner_email = ?")
        .bind(id, email).first<{ id: string; status: string; updated_at: string }>();
      if (!session) {
        return c.json<ApiResponse>({ ok: false, command, error: { code: "NotFound", message: "session not found or not owned" }, next_actions: [] }, 404);
      }
      const { sessionControl } = await import("../session-control");
      const live = await rpc.query("Session.turnState", async () => (await sessionControl(c.env, c.get("identity"), id)).state()).catch(() => null);
      const result = buildSessionTurnState({
        sessionId: id,
        sessionStatus: live?.sessionStatus ?? session.status,
        requestId: live?.requestId ?? null,
        updatedAt: session.updated_at ?? null,
      });
      return c.json<ApiResponse>({ ok: true, command, result, next_actions: [] });
    } catch (err) {
      if (err instanceof SessionOwnershipCheckError) {
        return c.json<ApiResponse>({ ok: false, command, error: { code: "OwnershipCheckFailed", message: err.message }, next_actions: [] }, 503);
      }
      return c.json<ApiResponse>({ ok: false, command, error: { code: "DBError", message: err instanceof Error ? err.message : String(err) }, next_actions: [] }, 500);
    }
  });

  app.post("/api/sessions", async (c) => {
    const identity = c.get("identity");
    const parsedBody = await c.req.json<unknown>().catch(() => ({}));
    const body: CreateSessionBody = parsedBody && typeof parsedBody === "object" && !Array.isArray(parsedBody)
      ? parsedBody as CreateSessionBody
      : {};
    const hasStableName = Object.hasOwn(body, "stableName");
    const requestedStableName = hasStableName ? stableSessionName(body.stableName) : null;
    if (hasStableName && !requestedStableName) {
      return c.json<ApiResponse>({
        ok: false,
        command: "POST /api/sessions",
        error: { code: "INVALID_STABLE_NAME", message: `stableName must contain 1 to ${MAX_GENERATED_SESSION_TITLE_CODE_POINTS} Unicode code points` },
        next_actions: [],
      }, 400);
    }

    let policyPatch: ChatPolicyPatch | null = null;
    if (body.policy && typeof body.policy === "object" && !Array.isArray(body.policy)) {
      const checked = validateChatPolicyPatch(body.policy as Record<string, unknown>);
      if (!checked.ok) {
        return c.json<ApiResponse>({
          ok: false,
          command: "POST /api/sessions",
          error: { code: "INVALID_POLICY", message: checked.error },
          next_actions: [],
        }, 400);
      }
      policyPatch = checked.patch;
    }
    const policyUnavailable = (error: unknown) => {
      console.error("new_chat_policy_failed", { err: String(error) });
      return c.json<ApiResponse>({ ok: false, command: "POST /api/sessions", error: { code: "POLICY_UNAVAILABLE", message: CHAT_POLICY_UNAVAILABLE }, next_actions: [] }, 503);
    };

    let id: string = crypto.randomUUID();
    const requestedName = typeof body.name === "string" ? body.name.replace(/\s+/g, " ").trim().slice(0, 200) : "";
    let name = requestedName || `Session ${id.slice(0, 8)}`;
    let created = true;

    if (requestedStableName) {
      name = requestedStableName;
      try {
        const insert = await sessionWrite(c.env.DB as unknown as SessionStoreDb, SESSION_SQL.S12_OPEN, [id, name, requestedStableName, identity.email]);
        created = (insert.meta?.changes ?? 0) === 1;
        if (!created) {
          const existing = await c.env.DB.prepare(
            "SELECT id, name FROM sessions WHERE owner_email = ? AND stable_name = ?",
          ).bind(identity.email, requestedStableName).first<SessionRow>();
          if (!existing) throw new Error("stable session was not found after insert conflict");
          id = existing.id;
          name = existing.name;
        }
      } catch (error) {
        return c.json<ApiResponse>({
          ok: false,
          command: "POST /api/sessions",
          error: { code: "SESSION_UPSERT_UNAVAILABLE", message: error instanceof Error ? error.message : String(error) },
          next_actions: [],
        }, 503);
      }
      try {
        if (policyPatch) await writeChatPolicy(c.env.DB, identity.email, id, policyPatch);
      } catch (error) {
        return policyUnavailable(error);
      }
    } else {
      const requestedParentId = typeof body.parentId === "string" ? body.parentId.trim() : "";
      if (requestedParentId) {
        const parentOwned = await c.env.DB
          .prepare("SELECT id FROM sessions WHERE id = ? AND owner_email = ?")
          .bind(requestedParentId, identity.email.toLowerCase())
          .first<{ id: string }>();
        if (!parentOwned) {
          return c.json<ApiResponse>({
            ok: false,
            command: "POST /api/sessions",
            error: { code: "PARENT_NOT_FOUND", message: "parent session not found or not owned" },
            next_actions: [],
          }, 404);
        }
      }
      try {
        if (requestedParentId) await inheritChildPolicyOnSpawn(c.env.DB, identity.email, requestedParentId, id);
        if (policyPatch) await writeChatPolicy(c.env.DB, identity.email, id, policyPatch);
      } catch (error) {
        return policyUnavailable(error);
      }
      if (requestedParentId) {
        await sessionWrite(c.env.DB as unknown as SessionStoreDb, SESSION_SQL.S05_OPEN, [id, name, identity.email, requestedParentId]);
      } else {
        try {
          await sessionWrite(c.env.DB as unknown as SessionStoreDb, SESSION_SQL.S01_OPEN, [id, name, identity.email]);
        } catch {
        }
      }
    }

    if (created) writeUsage(c.env, { name: "session_created", owner: identity.email, sessionId: id });

    const inheritedModel = await resolveInheritedChildModel(c.env.DB, identity.email, id).catch(() => null);
    const savedPolicy = await readChatPolicy(c.env.DB, identity.email, id).catch(() => null);

    return c.json<ApiResponse>(
      {
        ok: true,
        command: "POST /api/sessions",
        result: {
          ...sessionCreationResponse(id, name, identity.email, requestedStableName, created),
          ...(savedPolicy ? { policy: savedPolicy } : {}),
          ...(inheritedModel?.choice ? { inheritedChildModel: inheritedModel.choice.id } : {}),
        },
        next_actions: [
          {
            command: `POST /api/sessions/${id}/ticket`,
            description: "Mint a bridge ticket for a connector",
          },
          {
            command: `ws://host/agents/my-agent/${id}`,
            description: "Open the WS for chat",
          },
        ],
      },
      created ? 201 : 200,
    );
  });

  // Persist the UI-selected model onto the session DO so voice turns (which
  // don't send a request body) use the same model as typed chat.
  app.post("/api/sessions/:id/heal", async (c) => {
    return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "THINK_RETIRED", message: "The think engine is retired; pi chats do not need this." }, next_actions: [] }, 410);
  });

  app.post("/api/sessions/:id/model", async (c) => {
    const id = c.req.param("id");
    const identity = c.get("identity");
    const body = (await c.req.json<{ model?: string; reasoningEffort?: string }>().catch(() => ({}))) as { model?: string; reasoningEffort?: string };
    if (!body.model) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: "model is required" }, next_actions: [] }, 400);
    try {
      if (!(await requireOwnedSession(c.env, id, identity.email))) {
        return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found or not owned" }, next_actions: [] }, 404);
      }
      const model = body.model;
      const { resolvePiModelChoice } = await import("../pi-engine/gateway-models");
      const choice = resolvePiModelChoice(model);
      if (!choice) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "UNKNOWN_MODEL", message: `unknown model ${model}` }, next_actions: [] }, 400);
      const { openPiChat } = await import("../pi-engine/routes");
      await rpc.command("PiChat.setModel", async () => (await openPiChat(c.env, identity.email, id)).setModel(choice.provider, choice.id));
      const { sanitizeThinkingLevel } = await import("../pi-engine/thinking-level");
      const reasoning = sanitizeThinkingLevel(body.reasoningEffort);
      if (reasoning) await rpc.command("PiChat.applyThinkingLevel", async () => (await openPiChat(c.env, identity.email, id)).applyThinkingLevel(reasoning));
      const result = { ok: true, model: choice.id };
      return c.json<ApiResponse>({ ok: result.ok, command: c.req.path, result, next_actions: [] }, result.ok ? 200 : 400);
    } catch (err) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "MODEL_SET_FAILED", message: err instanceof Error ? err.message : String(err) }, next_actions: [] }, 500);
    }
  });

  app.get("/api/sessions/:id/diff", async (c) => {
    const leftId = c.req.param("id");
    const rightId = (c.req.query("other") ?? "").trim();
    const identity = c.get("identity");
    if (!rightId) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: "other session id query param is required" }, next_actions: [] }, 400);
    const [left, right] = await Promise.all([
      c.env.DB.prepare("SELECT id, name FROM sessions WHERE id = ? AND owner_email = ?").bind(leftId, identity.email).first<{ id: string; name: string }>(),
      c.env.DB.prepare("SELECT id, name FROM sessions WHERE id = ? AND owner_email = ?").bind(rightId, identity.email).first<{ id: string; name: string }>(),
    ]);
    if (!left || !right) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "one or both sessions not found" }, next_actions: [] }, 404);
    const { diffSporeSessions } = await import("../spore/cell");
    const diff = await diffSporeSessions(c.env.DB, identity.email, leftId, rightId);
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { left, right, diff }, next_actions: [] });
  });

  app.post("/api/sessions/:id/fork", async (c) => {
    const sourceId = c.req.param("id");
    const identity = c.get("identity");
    const body: { atMessageId?: string } = await c.req.json<{ atMessageId?: string }>().catch(() => ({}));
    const atMessageId = body.atMessageId?.trim() ?? "";
    if (!atMessageId) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_FORK_POINT", message: "atMessageId is required" }, next_actions: [] }, 400);
    const source = await c.env.DB.prepare("SELECT id, name, engine FROM sessions WHERE id = ? AND owner_email = ?").bind(sourceId, identity.email).first<{ id: string; name: string; engine: string | null }>();
    if (!source) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found or not owned" }, next_actions: [] }, 404);
    if (source.engine === "pi") {
      try {
        const fork = await forkPiChat(c.env, identity.email, sourceId, source.name, atMessageId);
        return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { sessionId: fork.sessionId, sourceSessionId: sourceId, atMessageId, name: fork.name, messageCount: fork.messageCount }, next_actions: [] }, 201);
      } catch (error) {
        return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "FORK_FAILED", message: error instanceof Error ? error.message : String(error) }, next_actions: [] }, 409);
      }
    }
    return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "THINK_RETIRED", message: "Only pi chats can be forked." }, next_actions: [] }, 410);
  });

  app.get("/api/root", async (c) => {
    const identity = c.get("identity");
    const command = "GET /api/root";
    try {
      await sessionWrite(c.env.DB as unknown as SessionStoreDb, SESSION_SQL.S12_OPEN, [crypto.randomUUID(), "Root", ROOT_STABLE_NAME, identity.email]);
      const row = await c.env.DB.prepare("SELECT id, name, status, updated_at FROM sessions WHERE owner_email = ? AND stable_name = ?")
        .bind(identity.email, ROOT_STABLE_NAME).first<{ id: string; name: string; status: string; updated_at: string }>();
      if (!row) throw new Error("root was not found after upsert");
      return c.json<ApiResponse>({ ok: true, command, result: { id: row.id, name: row.name, status: row.status, updated_at: row.updated_at }, next_actions: [{ command: `POST /api/root/clear`, description: "Clear root's history and keep its id" }] });
    } catch (error) {
      return c.json<ApiResponse>({ ok: false, command, error: { code: "ROOT_UNAVAILABLE", message: error instanceof Error ? error.message : String(error) }, next_actions: [] }, 503);
    }
  });

  app.get("/api/sessions/:id/children", async (c) => {
    const id = c.req.param("id");
    const email = c.get("identity").email.toLowerCase();
    const rows = await c.env.DB.prepare("SELECT id, name, status, updated_at FROM sessions WHERE owner_email = ? AND parent_id = ? ORDER BY updated_at DESC LIMIT 50")
      .bind(email, id).all<{ id: string; name: string; status: string; updated_at: string }>();
    return c.json<ApiResponse>({ ok: true, command: `GET /api/sessions/${id}/children`, result: { children: rows.results ?? [] }, next_actions: [] });
  });

  app.post("/api/root/clear", async (c) => {
    const identity = c.get("identity");
    const command = "POST /api/root/clear";
    const body = (await c.req.json<{ id?: unknown }>().catch(() => ({}))) as { id?: unknown };
    const id = typeof body.id === "string" ? body.id : "";
    const refusal = clearRefusal(id ? await lookupSession(c.env.DB, identity.email, id) : null);
    if (refusal) return c.json<ApiResponse>({ ok: false, command, error: refusal, next_actions: [] }, 409);
    const { sessionEngineOf } = await import("../session-control");
    const { openPiChat } = await import("../pi-engine/routes");
    const cleared = await sessionEngineOf(c.env, identity.email, id) === "pi"
      ? await rpc.command("PiChat.clearContext", async () => (await openPiChat(c.env, identity.email, id)).clearContext()).then(() => 0)
      : 0;
    const result = { cleared };
    await c.env.DB.prepare("DELETE FROM conversation_entries WHERE session_id = ? AND owner_email = ?").bind(id, identity.email).run().catch(() => undefined);
    return c.json<ApiResponse>({ ok: true, command, result: { id, cleared: result.cleared }, next_actions: [] });
  });

  // Owner-authenticated retroactive D1 transcript secret scrubber (never echoes secrets).
  app.post("/api/sessions/:id/redact", async (c) => {
    const id = c.req.param("id");
    const identity = c.get("identity");
    const body = (await c.req.json().catch(() => ({}))) as { literal?: unknown; dryRun?: unknown };
    const literal = typeof body.literal === "string" && body.literal.trim().length >= 6 ? body.literal.trim() : "";
    const dryRun = body.dryRun === true;
    const rows = await c.env.DB.prepare(
      "SELECT id, content FROM conversation_entries WHERE session_id = ? AND owner_email = ? ORDER BY id ASC",
    ).bind(id, identity.email).all<{ id: number; content: string }>();
    const list = rows.results ?? [];
    let updated = 0;
    let redactions = 0;
    const tags = new Set<string>();
    const extras = literal ? [literal] : [];
    for (const row of list) {
      if (typeof row.content !== "string" || !row.content) continue;
      const res = scrubSecrets(row.content, [], extras);
      if (res.redactedCount > 0 && res.text !== row.content) {
        updated += 1;
        redactions += res.redactedCount;
        for (const t of res.tags) tags.add(t);
        if (!dryRun) {
          // conversation_entries has AFTER INSERT/DELETE triggers only (no AFTER UPDATE),
          // so explicitly remove the old FTS5 entry and re-insert the scrubbed content.
          await c.env.DB.batch([
            c.env.DB.prepare(
              "INSERT INTO conversation_entries_fts(conversation_entries_fts, rowid, content) VALUES ('delete', ?, ?)",
            ).bind(row.id, row.content),
            c.env.DB.prepare(
              "UPDATE conversation_entries SET content = ? WHERE id = ? AND session_id = ? AND owner_email = ?",
            ).bind(res.text, row.id, id, identity.email),
            c.env.DB.prepare(
              "INSERT INTO conversation_entries_fts(rowid, content) VALUES (?, ?)",
            ).bind(row.id, res.text),
          ]);
        }
      }
    }
    return c.json<ApiResponse>({
      ok: true,
      command: `POST /api/sessions/${id}/redact`,
      result: { sessionId: id, scanned: list.length, updated, redactions, tags: [...tags], dryRun },
      next_actions: [],
    });
  });

  app.delete("/api/sessions/:id", async (c) => {
    const id = c.req.param("id");
    const deleteRefusal = refuseIfRoot(await lookupSession(c.env.DB, c.get("identity").email, id), "delete");
    if (deleteRefusal) return c.json<ApiResponse>({ ok: false, command: `DELETE /api/sessions/${id}`, error: deleteRefusal, next_actions: [] }, 409);
    try {
      const email = c.get("identity").email;
      // Cancel native alarms before removing their D1 index rows. Otherwise a
      // deleted session can keep executing recurring prompts from its facet.
      const jobs = await c.env.DB.prepare("SELECT owner_email, session_id, schedule_id FROM jobs WHERE session_id = ? AND owner_email = ?").bind(id, email).all<JobRow>();
      for (const job of jobs.results ?? []) await cancelJobSchedule(c.env, job);
      await deleteSessionJobs(c.env.DB as unknown as JobStoreDb, id, email);
      await deleteSessionArtifacts(c.env, c.get("identity"), id);
      await deleteSessionAudioMessages(c.env, c.get("identity"), id);
      await c.env.DB.prepare("DELETE FROM chat_policies WHERE session_id = ? AND owner_email = ?").bind(id, email.toLowerCase()).run().catch(() => undefined);
      const { openPiChat, PI_CHAT_ID_PATTERN } = await import("../pi-engine/routes");
      if (PI_CHAT_ID_PATTERN.test(id)) {
        await openPiChat(c.env, email, id).then((chat) => chat.clearMessageQueue()).catch((error: unknown) => console.error("pi_message_queue_clear_failed", { err: String(error) }));
      }
      await sessionWrite(c.env.DB as unknown as SessionStoreDb, SESSION_SQL.S02_DELETE, [id, email]);
    } catch (error) {
      return c.json<ApiResponse>({
        ok: false,
        command: `DELETE /api/sessions/${id}`,
        error: { code: "DELETE_FAILED", message: error instanceof Error ? error.message : String(error) },
        next_actions: [],
      }, 500);
    }

    return c.json<ApiResponse>({
      ok: true,
      command: `DELETE /api/sessions/${id}`,
      result: { deleted: id },
      next_actions: [
        { command: "GET /api/sessions", description: "List remaining sessions" },
      ],
    });
  });

  // ─── Incremental session entries feed ─────────────────────────────────────
  app.get("/api/sessions/:id/message-times", async (c) => {
    const identity = c.get("identity");
    const id = c.req.param("id");
    const owned = await c.env.DB.prepare("SELECT id FROM sessions WHERE id = ? AND owner_email = ?").bind(id, identity.email).first();
    if (!owned) return c.json({ ok: false, error: { code: "NOT_FOUND", message: "session not found" } }, 404);
    return c.json({ ok: true, result: { times: {} } });
  });

  app.get("/api/sessions/:id/transcript", async (c) => {
    const identity = c.get("identity");
    const id = c.req.param("id");
    const owned = await c.env.DB.prepare("SELECT id FROM sessions WHERE id = ? AND owner_email = ?").bind(id, identity.email).first();
    if (!owned) return c.json({ ok: false, error: { code: "NOT_FOUND", message: "session not found" } }, 404);
    return c.json({ ok: true, result: { messages: [] } });
  });

  app.get("/api/sessions/:id/entries", async (c) => {
    const id = c.req.param("id");
    const email = c.get("identity").email;
    const limit = clampEntriesLimit(c.req.query("limit"));
    const owned = await c.env.DB.prepare("SELECT id FROM sessions WHERE id = ? AND owner_email = ?")
      .bind(id, email).first<{ id: string }>();
    if (!owned) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found or not owned" }, next_actions: [] }, 404);
    }

    // P1 Stage 2: newest-first bounded page for fast first paint. `order=desc`
    // reads `id < before ORDER BY id DESC LIMIT n+1` on the existing
    // (session_id, id DESC) index, returns the page re-reversed to chronological
    // with `olderCursor`/`hasOlder` to page further back on scroll-up. This is
    // the resume hot path; the ASC `after` mode remains for idempotent forward
    // polling / external readers.
    if ((c.req.query("order") ?? "").toLowerCase() === "desc") {
      const before = parseEntriesBeforeCursor(c.req.query("before"));
      if (before === null) {
        return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_CURSOR", message: "before must be a positive conversation entry id" }, next_actions: [] }, 400);
      }
      const descResult = await c.env.DB.prepare(
        "SELECT id, ts, role, tool, is_error, content, meta_json, sequence_number FROM conversation_entries WHERE session_id = ? AND owner_email = ? AND id < ? ORDER BY id DESC LIMIT ?",
      ).bind(id, email, before, limit + 1).all<SequencedConversationEntryRow>();
      const rows = descResult.results ?? [];
      reportConversationSequenceIntegrity(id, rows);
      const page = pageConversationEntriesDesc(rows, limit);
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { sessionId: id, ...page }, next_actions: [] });
    }

    const after = parseEntriesCursor(c.req.query("after"));
    if (after === null) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_CURSOR", message: "after must be a non-negative conversation entry id" }, next_actions: [] }, 400);
    }
    const result = await c.env.DB.prepare(
      "SELECT id, ts, role, tool, is_error, content, meta_json, sequence_number FROM conversation_entries WHERE session_id = ? AND owner_email = ? AND id > ? ORDER BY id ASC LIMIT ?",
    ).bind(id, email, after, limit + 1).all<SequencedConversationEntryRow>();
    const rows = result.results ?? [];
    reportConversationSequenceIntegrity(id, rows, after === 0 ? 1 : undefined);
    const page = pageConversationEntries(rows, limit, after);
    return c.json<ApiResponse>({
      ok: true,
      command: c.req.path,
      result: { sessionId: id, ...page },
      next_actions: [],
    });
  });

  // ─── Session export ────────────────────────────────────────────────────────
  // GET /api/sessions/:id/export?format=markdown|json
  //
  // Owner-only export of the durable conversation history for a session, sourced
  // from the D1 `conversation_entries` table (the same canonical log that powers
  // `search_conversations`). The Sandbox JSONL mirror is intentionally NOT used
  // here — D1 is the hot path, is always available, and doesn't require spinning
  // up the user's container just to read history.
  //
  // Ownership is enforced by joining against `sessions.owner_email`. The session
  // row must exist and belong to the caller; otherwise we 404 (we don't leak the
  // difference between "doesn't exist" and "exists but not yours").
  //
  // Response is a download (Content-Disposition: attachment) so users can
  // click a link or hit the endpoint in a browser and get a file. JSON format
  // returns the structured rows; Markdown is a human-readable transcript that
  // groups assistant turns, user prompts, and tool calls in chronological order.
  app.get("/api/sessions/:id/export", async (c) => {
    const id = c.req.param("id");
    const email = c.get("identity").email;
    const fmtParam = (c.req.query("format") ?? "markdown").toLowerCase();
    const format: "markdown" | "json" =
      fmtParam === "json" ? "json" : "markdown";

    // Verify ownership + load session metadata in one query. We need name/timestamps
    // for the export header anyway, so this doubles as the auth check.
    type ExportSession = {
      id: string;
      name: string;
      status: string;
      created_at: string;
      updated_at: string;
      owner_email: string;
    };
    let session: ExportSession | null = null;
    try {
      session = await c.env.DB.prepare(
        "SELECT id, name, status, created_at, updated_at, owner_email FROM sessions WHERE id = ? AND owner_email = ?",
      )
        .bind(id, email)
        .first<ExportSession>();
    } catch (err) {
      return c.json<ApiResponse>(
        {
          ok: false,
          command: `GET /api/sessions/${id}/export`,
          error: {
            code: "DBError",
            message: err instanceof Error ? err.message : String(err),
          },
          next_actions: [],
        },
        500,
      );
    }
    if (!session) {
      return c.json<ApiResponse>(
        {
          ok: false,
          command: `GET /api/sessions/${id}/export`,
          error: { code: "NotFound", message: "session not found or not owned" },
          next_actions: [
            { command: "GET /api/sessions", description: "List sessions you own" },
          ],
        },
        404,
      );
    }

    // Pull all conversation entries for this session in chronological order.
    // `id ASC` is stable because the column is AUTOINCREMENT; `ts` alone could
    // tie if two entries land in the same second.
    let rows: Array<{
      id: number;
      session_id: string;
      ts: string;
      role: string;
      tool: string | null;
      is_error: number;
      content: string | null;
      meta_json: string | null;
    }> = [];
    try {
      const result = await c.env.DB.prepare(
        "SELECT id, session_id, ts, role, tool, is_error, content, meta_json FROM conversation_entries WHERE session_id = ? AND owner_email = ? ORDER BY id ASC",
      )
        .bind(id, email)
        .all();
      rows = (result.results as typeof rows) ?? [];
    } catch (err) {
      return c.json<ApiResponse>(
        {
          ok: false,
          command: `GET /api/sessions/${id}/export`,
          error: {
            code: "DBError",
            message: err instanceof Error ? err.message : String(err),
          },
          next_actions: [],
        },
        500,
      );
    }

    // Sanitize the session name into a filesystem-friendly slug for the
    // Content-Disposition filename. Anything outside [A-Za-z0-9_-] becomes "_"
    // and we cap length; the session id stays in the filename for uniqueness.
    const slug = (session.name || "session")
      .replace(/[^A-Za-z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 60) || "session";
    const shortId = id.slice(0, 8);

    if (format === "json") {
      const payload = {
        session: {
          id: session.id,
          name: session.name,
          status: session.status,
          owner: session.owner_email,
          created_at: session.created_at,
          updated_at: session.updated_at,
        },
        exported_at: new Date().toISOString(),
        entry_count: rows.length,
        entries: rows.map((r) => ({
          id: r.id,
          ts: r.ts,
          role: r.role,
          tool: r.tool,
          is_error: r.is_error === 1,
          content: r.content,
          meta: parseMetaJson(r.meta_json),
        })),
      };
      const body = JSON.stringify(payload, null, 2);
      return new Response(body, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": `attachment; filename="${slug}-${shortId}.json"`,
          "Cache-Control": "no-store",
        },
      });
    }

    // Markdown branch — render a readable transcript. Headings call out the
    // session metadata; each entry becomes a labeled block. Code fences are
    // used for tool args/results and assistant content so any embedded markdown
    // in user/assistant messages doesn't get rendered as structure.
    const md = renderMarkdownTranscript(session, rows);
    return new Response(md, {
      status: 200,
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename="${slug}-${shortId}.md"`,
        "Cache-Control": "no-store",
      },
    });
  });

  function parseMetaJson(s: string | null): unknown {
    if (!s) return null;
    try {
      return JSON.parse(s);
    } catch {
      return s; // keep raw on parse failure rather than dropping signal
    }
  }

  function renderMarkdownTranscript(
    session: {
      id: string;
      name: string;
      status: string;
      created_at: string;
      updated_at: string;
      owner_email: string;
    },
    rows: Array<{
      ts: string;
      role: string;
      tool: string | null;
      is_error: number;
      content: string | null;
      meta_json: string | null;
    }>,
  ): string {
    const lines: string[] = [];
    lines.push(`# ${session.name || "Session"}`);
    lines.push("");
    lines.push(`- **Session ID:** \`${session.id}\``);
    lines.push(`- **Owner:** ${session.owner_email}`);
    lines.push(`- **Status:** ${session.status}`);
    lines.push(`- **Created:** ${session.created_at}`);
    lines.push(`- **Updated:** ${session.updated_at}`);
    lines.push(`- **Exported:** ${new Date().toISOString()}`);
    lines.push(`- **Entries:** ${rows.length}`);
    lines.push("");
    lines.push("---");
    lines.push("");

    if (rows.length === 0) {
      lines.push("_No conversation entries recorded for this session._");
      lines.push("");
      return lines.join("\n");
    }

    for (const r of rows) {
      const roleLabel = formatRoleLabel(r.role, r.tool, r.is_error === 1);
      lines.push(`## ${roleLabel}`);
      lines.push("");
      lines.push(`_${r.ts}_`);
      lines.push("");
      const content = r.content ?? "";
      if (r.role === "tool") {
        // Tool content is typically JSON or terminal output; fence it raw.
        lines.push("```");
        lines.push(content);
        lines.push("```");
        const args = extractToolArgs(r.meta_json);
        if (args !== null) {
          lines.push("");
          lines.push("<details><summary>Tool arguments</summary>");
          lines.push("");
          lines.push("```json");
          lines.push(args);
          lines.push("```");
          lines.push("");
          lines.push("</details>");
        }
      } else if (content.length === 0) {
        lines.push("_(empty)_");
      } else {
        // User/assistant/system/error content. Render as prose; quote-prefix to
        // visually separate from the transcript chrome without breaking embedded
        // code fences inside the message.
        for (const line of content.split("\n")) {
          lines.push(`> ${line}`);
        }
      }
      const reasoning = r.role === "assistant" ? extractReasoning(r.meta_json) : null;
      if (reasoning) {
        lines.push("");
        lines.push("<details><summary>Thinking</summary>");
        lines.push("");
        lines.push("```");
        lines.push(reasoning);
        lines.push("```");
        lines.push("");
        lines.push("</details>");
      }
      lines.push("");
    }
    return lines.join("\n");
  }

  function formatRoleLabel(role: string, tool: string | null, isError: boolean): string {
    switch (role) {
      case "user":
        return "User";
      case "assistant":
        return "Assistant";
      case "system":
        return "System";
      case "error":
        return "Error";
      case "tool":
        return `Tool: ${tool ?? "unknown"}${isError ? " (error)" : ""}`;
      default:
        return role;
    }
  }

  function extractToolArgs(metaJson: string | null): string | null {
    if (!metaJson) return null;
    try {
      const parsed = JSON.parse(metaJson) as { args?: unknown };
      if (parsed && "args" in parsed && parsed.args !== undefined) {
        return JSON.stringify(parsed.args, null, 2);
      }
    } catch {
      /* fall through */
    }
    return null;
  }

  function extractReasoning(metaJson: string | null): string | null {
    if (!metaJson) return null;
    try {
      const parsed = JSON.parse(metaJson) as { reasoning?: unknown };
      return typeof parsed.reasoning === "string" && parsed.reasoning.trim()
        ? parsed.reasoning
        : null;
    } catch {
      return null;
    }
  }


  // ─── Inbound steering (Track A) ────────────────────────────────────────────
  // POST /api/sessions/:id/inject  { content: string, clientMsgId?: string }
  // Authenticated owner-only. Injects a user message into the native Think
  // session via its durable submission path, so any connected browser sees
  // the message + assistant response live over the same WS that
  // /agents/my-agent/:id is using. Ownership is validated against the D1
  // sessions row (same pattern as PATCH/DELETE above). The DO itself also
  // requires identity to be seeded (via POST /api/sessions) before it will
  // accept an injection.
  app.post("/api/sessions/:id/inject", async (c) => {
    const id = c.req.param("id");
    const identity = c.get("identity");
    const body = (await c.req
      .json<{ content?: string; clientMsgId?: string; attachments?: import("../types").Attachment[] }>()
      .catch(() => ({}))) as { content?: string; clientMsgId?: string; attachments?: import("../types").Attachment[] };
    const content = (body.content ?? "").trim();
    if (!content) {
      return c.json(
        {
          ok: false,
          command: `POST /api/sessions/${id}/inject`,
          error: { tag: "InvalidContent", message: "content must be non-empty" },
        },
        400,
      );
    }
    if (containsDecisionMarker(content)) {
      return c.json(
        {
          ok: false,
          command: `POST /api/sessions/${id}/inject`,
          error: { tag: "ForgedDecision", message: "content may not contain a [decision] line; only the decisions route records owner choices" },
        },
        400,
      );
    }

    // Fail closed before resolving the session facet. A D1 failure must not
    // turn an owner-only route into a best-effort check.
    try {
      if (!(await requireOwnedSession(c.env, id, identity.email))) {
        return c.json(
          {
            ok: false,
            command: `POST /api/sessions/${id}/inject`,
            error: { tag: "NotFound", message: "session not found or not owned" },
          },
          404,
        );
      }
    } catch (err) {
      if (!(err instanceof SessionOwnershipCheckError)) throw err;
      return c.json(
        {
          ok: false,
          command: `POST /api/sessions/${id}/inject`,
          error: {
            tag: "OwnershipCheckFailed",
            message: err.message,
          },
        },
        503,
      );
    }

    try {
      const { sessionControl } = await import("../session-control");
      try {
        await (await sessionControl(c.env, c.get("identity"), id)).inject(content, body.clientMsgId ?? `inject:${crypto.randomUUID()}`);
      } catch (err) {
        return c.json(
          {
            ok: false,
            command: `POST /api/sessions/${id}/inject`,
            error: {
              tag: "InjectFailed",
              message: err instanceof Error ? err.message : String(err),
            },
          },
          500,
        );
      }
    } catch (err) {
      return c.json(
        {
          ok: false,
          command: `POST /api/sessions/${id}/inject`,
          error: {
            tag: "AgentUnreachable",
            message: err instanceof Error ? err.message : String(err),
          },
        },
        500,
      );
    }

    writeUsage(c.env, { name: "message_injected", owner: identity.email, sessionId: id });

    // Touch updated_at so the sidebar reorders this session to the top,
    // matching the behavior of a real WS user message.
    try {
      await sessionWrite(c.env.DB as unknown as SessionStoreDb, SESSION_SQL.S09_TOUCH, [id, identity.email]);
    } catch {
      /* dev D1 missing — ignore */
    }

    return c.json<ApiResponse>({
      ok: true,
      command: `POST /api/sessions/${id}/inject`,
      result: { sessionId: id, injected: true },
      next_actions: [
        {
          command: `ws://host/agents/my-agent/${id}`,
          description: "Connect the WS to observe the injected turn live",
        },
      ],
    });
  });

  // ─── Bridge ticket mint ────────────────────────────────────────────────────
  app.post("/api/sessions/:id/ticket", async (c) => {
    const sessionId = c.req.param("id");
    const identity = c.get("identity");
    const { connectorId } = (await c.req
      .json<{ connectorId: ConnectorId }>()
      .catch(() => ({ connectorId: "" as ConnectorId }))) as {
      connectorId: ConnectorId;
    };
    if (!connectorId) {
      return c.json<ApiResponse>({
        ok: false,
        command: c.req.path,
        error: { code: "BAD_REQUEST", message: "connectorId required in JSON body" },
        next_actions: [],
      }, 400);
    }

    const owned = await c.env.DB.prepare("SELECT id FROM sessions WHERE id = ? AND owner_email = ?").bind(sessionId, identity.email.toLowerCase()).first<{ id: string }>();
    if (!owned) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found or not owned" }, next_actions: [] }, 404);
    const store = makeOAuthClientStore(c.env.OAUTH_CLIENT, new URL(c.req.url).origin);
    const userMcps = await store.listUserMcps(identity.email);
    try { getConnector(c.env, connectorId, userMcps); }
    catch { return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "connector not found or not owned" }, next_actions: [] }, 404); }

    const ticket = await mintBridgeTicket(c.env, {
      identity,
      sessionId,
      connectorId,
    });

    return c.json<ApiResponse>({
      ok: true,
      command: "POST /api/sessions/:id/ticket",
      result: { ticket, ttlSeconds: 300, connectorId },
      next_actions: [
        {
          command: `POST /bridge/${connectorId}/<upstream-path>`,
          description: "Use the ticket as Authorization: Bearer <ticket>",
        },
      ],
    });
  });

}
