export type SessionSignal = "idle" | "running" | "error" | "delegated" | "mission" | "unread";

export function runningAncestors<T extends {id:string; parent_session_id?:string|null}>(rows: readonly T[], running: (row:T)=>boolean): Set<string> {
  const parents = new Map(rows.map(row => [row.id,row.parent_session_id?.trim()]));
  const result = new Set<string>();
  for (const row of rows) {
    if (!running(row)) continue;
    let parent = parents.get(row.id);
    while (parent && parent !== row.id && parents.has(parent) && !result.has(parent)) {
      result.add(parent);
      parent = parents.get(parent);
    }
  }
  return result;
}

export function sessionSignalOf(status: string | null | undefined): SessionSignal {
  const normalized = (status || "active").toLowerCase();
  if (normalized === "running" || normalized === "thinking") return "running";
  if (normalized === "error" || normalized === "failed") return "error";
  return "idle";
}

export function parseSessionTimestampMs(value: string | null | undefined): number | null {
  const raw = value?.trim();
  if (!raw) return null;
  const iso = raw.includes("T") ? raw : raw.replace(" ", "T") + (/(?:Z|[+-]\d\d:\d\d)$/i.test(raw) ? "" : "Z");
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export function isSessionUnread(
  row: { last_unread_at?: string | null; last_read_at?: string | null },
  active: boolean,
): boolean {
  if (active) return false;
  const unreadMs = parseSessionTimestampMs(row.last_unread_at);
  if (unreadMs === null) return false;
  const readMs = parseSessionTimestampMs(row.last_read_at);
  if (readMs === null) return true;
  return unreadMs > readMs;
}

export function resolveRowSignal(base: SessionSignal, delegated: boolean, unread: boolean): SessionSignal {
  if (base === "idle" && delegated) return "delegated";
  if (base === "idle" && unread) return "unread";
  return base;
}

export function sessionSignalLabel(signal: SessionSignal): string {
  if (signal === "running") return "Response in progress";
  if (signal === "error") return "Last turn failed";
  if (signal === "mission") return "Mission running";
  if (signal === "delegated") return "Child thread running";
  if (signal === "unread") return "Waiting for you";
  return "Idle";
}
