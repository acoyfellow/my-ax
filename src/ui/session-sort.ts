export type SessionSortMode = "pinned" | "recent";

export const SESSION_SORT_STORAGE_KEY = "my-ax:sessions-sort";

export function parseSessionSortMode(raw: unknown): SessionSortMode {
  return raw === "recent" ? "recent" : "pinned";
}

export function readSessionSortMode(storage?: Pick<Storage, "getItem"> | null): SessionSortMode {
  try {
    const target = storage ?? (typeof localStorage === "undefined" ? null : localStorage);
    return parseSessionSortMode(target?.getItem(SESSION_SORT_STORAGE_KEY));
  } catch {
    return "pinned";
  }
}

export function writeSessionSortMode(
  mode: SessionSortMode,
  storage?: Pick<Storage, "setItem"> | null,
): void {
  try {
    const target = storage ?? (typeof localStorage === "undefined" ? null : localStorage);
    target?.setItem(SESSION_SORT_STORAGE_KEY, mode);
  } catch {}
}

export function nextSessionSortMode(mode: SessionSortMode): SessionSortMode {
  return mode === "recent" ? "pinned" : "recent";
}

export function sortSessionsByLatest<T extends { updated_at: string }>(
  rows: readonly T[],
  parseTime: (iso: string) => number,
): T[] {
  return [...rows].sort((a, b) => parseTime(b.updated_at) - parseTime(a.updated_at));
}
