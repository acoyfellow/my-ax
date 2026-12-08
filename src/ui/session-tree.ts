export interface TreeSessionLike {
  id: string;
  parent_session_id?: string | null;
}

export interface SessionTreeResult<T extends TreeSessionLike> {
  roots: T[];
  childrenByParent: Map<string, T[]>;
  parentById: Map<string, string>;
}

export function buildSessionTree<T extends TreeSessionLike>(rows: readonly T[]): SessionTreeResult<T> {
  const byId = new Map<string, T>();
  for (const row of rows) byId.set(row.id, row);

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

  return { roots, childrenByParent, parentById };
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
