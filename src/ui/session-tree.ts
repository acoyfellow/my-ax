import { groupByTime, type TimeGroup } from "./session-groups";

export interface TreeSessionLike {
  id: string;
  parent_session_id?: string | null;
}

export interface SessionTreeResult<T extends TreeSessionLike> {
  roots: T[];
  childrenByParent: Map<string, T[]>;
  parentById: Map<string, string>;
  effectiveUpdatedMs: Map<string, number>;
}

export function buildSessionTree<T extends TreeSessionLike>(
  rows: readonly T[],
  updatedMsOf?: (row: T) => number,
): SessionTreeResult<T> {
  const byId = new Map<string, T>();
  const indexById = new Map<string, number>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    byId.set(row.id, row);
    indexById.set(row.id, i);
  }

  const parentById = new Map<string, string>();
  const childrenByParent = new Map<string, T[]>();

  const createsCycle = (childId: string, candidateParentId: string): boolean => {
    let cursor: string | undefined = candidateParentId;
    const seen = new Set<string>([childId]);
    while (cursor) {
      if (seen.has(cursor)) return true;
      seen.add(cursor);
      cursor = parentById.get(cursor);
    }
    return false;
  };

  const roots: T[] = [];
  for (const row of rows) {
    const pid = typeof row.parent_session_id === "string" ? row.parent_session_id.trim() : "";
    if (pid && pid !== row.id && byId.has(pid) && !createsCycle(row.id, pid)) {
      parentById.set(row.id, pid);
      const list = childrenByParent.get(pid);
      if (list) list.push(row);
      else childrenByParent.set(pid, [row]);
    } else {
      roots.push(row);
    }
  }

  const effectiveUpdatedMs = new Map<string, number>();
  if (updatedMsOf) {
    const visiting = new Set<string>();
    const computeEffective = (id: string): number => {
      const cached = effectiveUpdatedMs.get(id);
      if (cached !== undefined) return cached;
      const row = byId.get(id);
      if (!row || visiting.has(id)) return 0;
      visiting.add(id);
      const ownRaw = updatedMsOf(row);
      let best = Number.isFinite(ownRaw) ? ownRaw : 0;
      for (const child of childrenByParent.get(id) ?? []) {
        const childBest = computeEffective(child.id);
        if (childBest > best) best = childBest;
      }
      visiting.delete(id);
      effectiveUpdatedMs.set(id, best);
      return best;
    };

    for (const row of rows) computeEffective(row.id);

    const compareByActivity = (a: T, b: T): number => {
      const diff = (effectiveUpdatedMs.get(b.id) ?? 0) - (effectiveUpdatedMs.get(a.id) ?? 0);
      if (diff !== 0) return diff;
      return (indexById.get(a.id) ?? 0) - (indexById.get(b.id) ?? 0);
    };

    roots.sort(compareByActivity);
    for (const list of childrenByParent.values()) {
      list.sort(compareByActivity);
    }
  }

  return { roots, childrenByParent, parentById, effectiveUpdatedMs };
}

export function effectiveUpdatedDateOf(
  sessionId: string,
  effectiveUpdatedMs: ReadonlyMap<string, number>,
  fallback: Date | null,
): Date | null {
  const ms = effectiveUpdatedMs.get(sessionId);
  if (typeof ms === "number" && Number.isFinite(ms) && ms > 0) {
    return new Date(ms);
  }
  return fallback;
}

export function treeGroupKey(parentId: string | null, group: TimeGroup): string {
  return parentId ? `${parentId}:${group}` : group;
}

export function groupTreeLevel<T extends TreeSessionLike>(
  rows: readonly T[],
  effectiveUpdatedMs: ReadonlyMap<string, number>,
  fallbackDateOf: (row: T) => Date | null,
  now: Date,
): Array<{ group: TimeGroup; rows: T[] }> {
  return groupByTime(
    rows,
    (row) => effectiveUpdatedDateOf(row.id, effectiveUpdatedMs, fallbackDateOf(row)),
    now,
  );
}

export function ancestorIdsOf(sessionId: string | null | undefined, parentById: ReadonlyMap<string, string>): string[] {
  if (!sessionId) return [];
  const ancestors: string[] = [];
  const seen = new Set<string>([sessionId]);
  let cursor = parentById.get(sessionId);
  while (cursor && !seen.has(cursor)) {
    ancestors.push(cursor);
    seen.add(cursor);
    cursor = parentById.get(cursor);
  }
  return ancestors;
}

export function wouldCreateReparentCycle(
  parentById: ReadonlyMap<string, string | null | undefined>,
  sessionId: string,
  targetParentId: string | null | undefined,
): boolean {
  if (!targetParentId) return false;
  if (targetParentId === sessionId) return true;
  const seen = new Set<string>([sessionId]);
  let cursor: string | null | undefined = targetParentId;
  let steps = 0;
  while (cursor && steps < 64) {
    if (seen.has(cursor)) return true;
    seen.add(cursor);
    cursor = parentById.get(cursor);
    steps += 1;
  }
  return false;
}

export function countDescendants<T extends TreeSessionLike>(
  parentId: string,
  childrenByParent: ReadonlyMap<string, readonly T[]>,
): number {
  let count = 0;
  const stack = [...(childrenByParent.get(parentId) ?? [])];
  const seen = new Set<string>([parentId]);
  while (stack.length > 0) {
    const item = stack.pop()!;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    count += 1;
    const nested = childrenByParent.get(item.id);
    if (nested) stack.push(...nested);
  }
  return count;
}
