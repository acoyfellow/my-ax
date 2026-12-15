export type SessionSignal = "idle" | "running" | "error" | "delegated" | "mission";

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

export function sessionSignalLabel(signal: SessionSignal): string {
  if (signal === "running") return "Response in progress";
  if (signal === "error") return "Last turn failed";
  if (signal === "mission") return "Mission running";
  if (signal === "delegated") return "Child thread running";
  return "Idle";
}
