export type PrefetchCandidateRow = {
  id: string;
  engine?: string | null;
  pinned?: number | boolean | null;
  updated_at?: string | null;
};

export const PREFETCH_CONCURRENCY = 2;

export function selectPrefetchTargets(
  rows: readonly PrefetchCandidateRow[],
  activeSessionId: string | null,
  isCached: (id: string) => boolean,
  limit = 8,
): PrefetchCandidateRow[] {
  const unpinned: PrefetchCandidateRow[] = [];
  const pinned: PrefetchCandidateRow[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    if (!row?.id || row.id === activeSessionId || row.engine !== "pi") continue;
    if (seen.has(row.id) || isCached(row.id)) continue;
    seen.add(row.id);
    if (row.pinned) pinned.push(row);
    else unpinned.push(row);
  }

  const picked: PrefetchCandidateRow[] = [];
  let u = 0;
  let p = 0;
  while (picked.length < limit && (u < unpinned.length || p < pinned.length)) {
    if (u < unpinned.length) picked.push(unpinned[u++]);
    if (picked.length < limit && p < pinned.length) picked.push(pinned[p++]);
  }
  return picked;
}

export async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
  shouldContinue: () => boolean = () => true,
): Promise<void> {
  if (!items.length || concurrency < 1) return;
  let cursor = 0;
  const runWorker = async () => {
    while (cursor < items.length && shouldContinue()) {
      const next = items[cursor++];
      await worker(next);
    }
  };
  const slots = Math.min(concurrency, items.length);
  await Promise.allSettled(Array.from({ length: slots }, () => runWorker()));
}
