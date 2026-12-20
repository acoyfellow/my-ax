import { SLIM_ENTRY_WINDOW, slimEntry, type SlimmableEntry } from "./slim-entries";

export type EntryScanPage = {
  items: readonly SlimmableEntry[];
  next?: unknown;
};

export type EntryPageResult = {
  entries: SlimmableEntry[];
  olderCount: number;
  entryTimes: Record<string, number>;
};

const MAX_EMPTY_VISIBLE_HOPS = 3;

function isVisibleEntry(entry: SlimmableEntry): boolean {
  return entry.kind !== "pi.system";
}

function pickEntryTimes(entries: readonly SlimmableEntry[], allTimes: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const entry of entries) {
    const at = allTimes[String(entry.id)];
    if (typeof at === "number") out[String(entry.id)] = at;
  }
  return out;
}

export async function latestTranscriptWindow(
  fetchDescending: (limit: number) => Promise<EntryScanPage>,
  allTimes: Record<string, number>,
  window = SLIM_ENTRY_WINDOW,
): Promise<EntryPageResult> {
  const page = await fetchDescending(Math.min(Math.max(Math.trunc(window) || SLIM_ENTRY_WINDOW, 1), 200));
  const chronological = [...page.items].reverse();
  const entries = chronological.map(slimEntry);
  return {
    entries,
    olderCount: page.next !== undefined ? 1 : 0,
    entryTimes: pickEntryTimes(entries, allTimes),
  };
}

export async function pageEntriesBefore(
  fetchDescendingBefore: (maxEntryId: number, limit: number) => Promise<EntryScanPage>,
  before: number,
  limit: number,
  allTimes: Record<string, number>,
): Promise<EntryPageResult> {
  const clampedLimit = Math.min(Math.max(Math.trunc(limit) || 80, 1), 200);
  const startCursor = Math.trunc(before) - 1;
  if (!Number.isFinite(before) || startCursor < 1) {
    return { entries: [], olderCount: 0, entryTimes: {} };
  }

  let cursor = startCursor;
  let hasMore = false;
  const collected: SlimmableEntry[] = [];
  const seen = new Set<number>();

  for (let hop = 0; hop < MAX_EMPTY_VISIBLE_HOPS; hop++) {
    const page = await fetchDescendingBefore(cursor, clampedLimit);
    hasMore = page.next !== undefined;
    if (page.items.length === 0) break;
    let lowest = cursor;
    for (const item of page.items) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        collected.push(item);
      }
      if (item.id < lowest) lowest = item.id;
    }
    if (collected.some(isVisibleEntry) || !hasMore || lowest <= 1) break;
    cursor = lowest - 1;
  }

  collected.sort((a, b) => a.id - b.id);
  const entries = collected.map(slimEntry);
  return {
    entries,
    olderCount: hasMore && entries.length > 0 ? 1 : 0,
    entryTimes: pickEntryTimes(entries, allTimes),
  };
}
