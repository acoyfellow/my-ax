import { Agent, type Connection, type WSMessage } from "agents";
import { deskAppFrame, deskBoardFrame, filterLiveDeskTargets, LIVE_CHAT_KEY_PREFIX, LIVE_CHAT_TTL_MS } from "./desk-live";
import { SESSION_TILE_FRAME, type TileStateObject } from "./tile-panel";
import { ARTIFACT_UPDATED_FRAME, PERSONAL_APP_UPDATED_FRAME, SESSION_CANVAS_FRAME, type CanvasCard } from "./canvas-board";
import type { DeskBoard } from "./desk-board";
import type { DeskApp } from "./desk-app";
import type { Env } from "./types";

export const MACHINES_CHANGED_FRAME = "machines.changed";
export const SCOUT_AUDIT_REQUEST_FRAME = "scout.audit.request";
export const SCOUT_AUDIT_RESULT_FRAME = "scout.audit.result";

export type JobAlarmPayload = { jobId: string; ownerEmail: string };
export type MissionAlarmPayload = { missionId: string; ownerEmail: string };

export class UserAgent extends Agent<Env> {
  private pendingScoutAudits = new Map<string, (result: unknown) => void>();

  shouldSendProtocolMessages(): boolean {
    return false;
  }

  onMessage(_connection: Connection, message: WSMessage): void {
    if (typeof message !== "string") return;
    try {
      const frame = JSON.parse(message) as { type?: unknown; requestId?: unknown; result?: unknown };
      if (frame.type !== SCOUT_AUDIT_RESULT_FRAME || typeof frame.requestId !== "string") return;
      const resolve = this.pendingScoutAudits.get(frame.requestId);
      if (!resolve) return;
      this.pendingScoutAudits.delete(frame.requestId);
      resolve(frame.result);
    } catch {}
  }

  async requestScoutAudit(
    tool = "diag_invariants",
    params: Record<string, unknown> = {},
    timeoutMs = 4_000,
  ): Promise<{ ok: boolean; tool: string; result?: unknown; reason?: string; hint?: string }> {
    const requestId = crypto.randomUUID();
    const boundedMs = Math.max(500, Math.min(15_000, Math.trunc(timeoutMs)));
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingScoutAudits.delete(requestId);
        resolve({
          ok: false,
          tool,
          reason: "no_live_tab",
          hint: "No authenticated my-ax browser/PWA tab answered within timeout. Open my-ax and retry.",
        });
      }, boundedMs);
      this.pendingScoutAudits.set(requestId, (result) => {
        clearTimeout(timer);
        resolve({ ok: true, tool, result });
      });
      this.broadcast(JSON.stringify({ type: SCOUT_AUDIT_REQUEST_FRAME, requestId, tool, params }));
    });
  }

  async scheduleJobAlarm(payload: JobAlarmPayload & { cadenceSecs: number }): Promise<{ id: string }> {
    const schedule = await this.scheduleEvery(payload.cadenceSecs, "runJobAlarm", { jobId: payload.jobId, ownerEmail: payload.ownerEmail });
    return { id: schedule.id };
  }

  async cancelJobAlarm(scheduleId: string): Promise<boolean> {
    return this.cancelSchedule(scheduleId);
  }

  async runJobAlarm(payload: JobAlarmPayload): Promise<void> {
    const { loadActiveJob, runJobNow } = await import("./jobs");
    const row = await loadActiveJob(this.env, payload.jobId, payload.ownerEmail);
    if (!row) return;
    const result = await runJobNow(this.env, row);
    if (!result.ok && result.error !== "job is not active or has exhausted its run limit") throw new Error(result.error ?? "recurring job failed");
  }

  async scheduleMissionAlarm(payload: MissionAlarmPayload & { cadenceSecs: number }): Promise<{ id: string }> {
    const schedule = await this.scheduleEvery(payload.cadenceSecs, "runMissionAlarm", { missionId: payload.missionId, ownerEmail: payload.ownerEmail });
    return { id: schedule.id };
  }

  async scheduleMissionWakeup(payload: MissionAlarmPayload & { delaySecs?: number }): Promise<{ id: string }> {
    const delay = Math.max(1, Math.min(30, Math.trunc(payload.delaySecs ?? 2)));
    const schedule = await this.schedule(delay, "runMissionAlarm", { missionId: payload.missionId, ownerEmail: payload.ownerEmail });
    return { id: schedule.id };
  }

  async hasMissionAlarm(scheduleId: string): Promise<boolean> {
    if (!scheduleId) return false;
    try {
      const schedules = this.getSchedules({ type: "interval" });
      return schedules.some((item) => item.id === scheduleId);
    } catch {
      return false;
    }
  }

  async ensureMissionAlarm(
    payload: MissionAlarmPayload & { cadenceSecs: number; currentScheduleId?: string | null },
  ): Promise<{ id: string; rearmed: boolean }> {
    const existingSchedules = (() => {
      try {
        return this.getSchedules({ type: "interval" });
      } catch {
        return [];
      }
    })();
    if (payload.currentScheduleId && existingSchedules.some((item) => item.id === payload.currentScheduleId)) {
      return { id: payload.currentScheduleId, rearmed: false };
    }
    const matching = existingSchedules.find((item) => {
      const p = item.payload as Partial<MissionAlarmPayload> | undefined;
      return item.callback === "runMissionAlarm" && p?.missionId === payload.missionId;
    });
    if (matching) {
      return { id: matching.id, rearmed: false };
    }
    const created = await this.scheduleEvery(payload.cadenceSecs, "runMissionAlarm", {
      missionId: payload.missionId,
      ownerEmail: payload.ownerEmail,
    });
    return { id: created.id, rearmed: true };
  }

  async cancelMissionAlarm(scheduleId: string): Promise<boolean> {
    return this.cancelSchedule(scheduleId);
  }

  async runMissionAlarm(payload: MissionAlarmPayload): Promise<void> {
    const { tickMission } = await import("./missions");
    await tickMission(this.env, payload.ownerEmail, payload.missionId, "alarm");
  }

  async announceMachinesChanged(): Promise<void> {
    this.broadcast(JSON.stringify({ type: MACHINES_CHANGED_FRAME }));
  }

  async announceSessionTile(sessionId: string, tileArtifactId: string | null, tileState: TileStateObject): Promise<void> {
    this.broadcast(JSON.stringify({ type: SESSION_TILE_FRAME, sessionId, tileArtifactId, tileState }));
  }

  async announceSessionCanvas(
    sessionId: string,
    cards: readonly CanvasCard[],
    options: { open?: boolean; artifactHashes?: Record<string, string>; cardDates?: Record<string, string> } = {},
  ): Promise<void> {
    this.broadcast(JSON.stringify({
      type: SESSION_CANVAS_FRAME,
      sessionId,
      cards,
      open: options.open,
      ...(options.artifactHashes ? { artifactHashes: options.artifactHashes } : {}),
      ...(options.cardDates ? { cardDates: options.cardDates } : {}),
    }));
  }

  async announceArtifactUpdated(artifactId: string, sourceHash: string, updatedAt: string): Promise<void> {
    this.broadcast(JSON.stringify({ type: ARTIFACT_UPDATED_FRAME, artifactId, sourceHash, updatedAt }));
  }

  async announcePersonalAppUpdated(slug: string, updatedAt: string): Promise<void> {
    this.broadcast(JSON.stringify({ type: PERSONAL_APP_UPDATED_FRAME, slug, updatedAt }));
  }

  async registerChatSocket(chatId: string, connected: boolean): Promise<void> {
    if (!chatId) return;
    const key = `${LIVE_CHAT_KEY_PREFIX}${chatId}`;
    if (connected) this.ctx.storage.kv.put(key, Date.now());
    else this.ctx.storage.kv.delete(key);
  }

  private liveChats(now: number): Map<string, number> {
    const live = new Map<string, number>();
    for (const [key, value] of this.ctx.storage.kv.list<number>({ prefix: LIVE_CHAT_KEY_PREFIX })) {
      const chatId = key.slice(LIVE_CHAT_KEY_PREFIX.length);
      if (typeof value === "number" && now - value <= LIVE_CHAT_TTL_MS) live.set(chatId, value);
      else this.ctx.storage.kv.delete(key);
    }
    return live;
  }

  async broadcastDeskBoard(sessionIds: string[], board: DeskBoard): Promise<void> {
    const frame = deskBoardFrame(board);
    this.broadcast(frame);
    await this.sendToSessionSockets(sessionIds, frame);
  }

  async broadcastDeskApp(sessionIds: string[], app: DeskApp): Promise<void> {
    const frame = deskAppFrame(app);
    this.broadcast(frame);
    await this.sendToSessionSockets(sessionIds, frame);
  }

  private async sendToSessionSockets(sessionIds: string[], frame: string): Promise<void> {
    const targets = filterLiveDeskTargets(sessionIds, this.liveChats(Date.now()), Date.now());
    if (!targets.length) return;
    const { openPiChat } = await import("./pi-engine/routes");
    const owner = this.name;
    await Promise.allSettled(targets.map(async (sessionId) => (await openPiChat(this.env, owner, sessionId)).broadcastFrame(frame)));
  }
}

export class DeskHub extends Agent<Env> {}
