import { createReconnectingSocket, type ReconnectingSocket } from "./reconnecting-socket";

export const MACHINES_CHANGED = "machines.changed";
export const SESSION_TILE_CHANGED = "session.tile";
export const SESSION_CANVAS_CHANGED = "session.canvas";
export const ARTIFACT_UPDATED = "artifact.updated";
export const PERSONAL_APP_UPDATED = "personal_app.updated";
export const SCOUT_AUDIT_REQUEST = "scout.audit.request";
export const SCOUT_AUDIT_RESULT = "scout.audit.result";

type Listener = (payload?: Record<string, unknown>) => void;
type ScoutGlobal = { callTool(name: string, input?: Record<string, unknown>): Promise<unknown> };

const listeners = new Map<string, Set<Listener>>();
let socket: ReconnectingSocket | null = null;

async function handleScoutAuditRequest(payload: Record<string, unknown>) {
  const requestId = typeof payload.requestId === "string" ? payload.requestId : "";
  if (!requestId || !socket) return;
  const tool = typeof payload.tool === "string" && payload.tool ? payload.tool : "diag_invariants";
  const params = payload.params && typeof payload.params === "object" ? (payload.params as Record<string, unknown>) : {};
  const scout = (window as unknown as { __SCOUT__?: ScoutGlobal }).__SCOUT__;
  let result: unknown;
  if (!scout || typeof scout.callTool !== "function") {
    result = { ok: false, error: "scout_not_loaded" };
  } else {
    try {
      result = await scout.callTool(tool, params);
    } catch (err) {
      result = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
  try {
    socket.send(JSON.stringify({ type: SCOUT_AUDIT_RESULT, requestId, result }));
  } catch {}
}

export function ownerLiveUrl(location: Pick<Location, "protocol" | "host">): string {
  return `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/agents/live`;
}

export function frameType(data: string): string | null {
  try {
    const frame = JSON.parse(data) as { type?: unknown };
    return typeof frame?.type === "string" ? frame.type : null;
  } catch {
    return null;
  }
}

function notify(type: string, payload?: Record<string, unknown>) {
  for (const listener of listeners.get(type) ?? []) listener(payload);
}

function ensureSocket() {
  if (socket || typeof window === "undefined") return;
  socket = createReconnectingSocket(ownerLiveUrl(window.location), {
    onOpen: () => notify(MACHINES_CHANGED),
    onClose: () => {},
    onError: () => {},
    onMessage: (data) => {
      try {
        const parsed = JSON.parse(data) as Record<string, unknown>;
        if (parsed?.type === SCOUT_AUDIT_REQUEST) {
          void handleScoutAuditRequest(parsed);
          return;
        }
        if (typeof parsed?.type === "string") notify(parsed.type, parsed);
      } catch {}
    },
  });
}

export function onOwnerEvent(type: string, listener: Listener): () => void {
  const set = listeners.get(type) ?? new Set<Listener>();
  set.add(listener);
  listeners.set(type, set);
  ensureSocket();
  return () => {
    set.delete(listener);
    if ([...listeners.values()].every((entries) => entries.size === 0)) {
      socket?.close();
      socket = null;
    }
  };
}
