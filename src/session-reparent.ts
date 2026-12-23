import { SESSION_SQL, sessionWrite, touchSessionAncestors, type SessionStoreDb } from "./domain/Session/Session.store";

export const MAX_REPARENT_DEPTH = 64;

export type ReparentDb = SessionStoreDb;

export type ReparentErrorCode = "NOT_FOUND" | "PARENT_NOT_FOUND" | "SELF_PARENT" | "CYCLE";

export type ReparentResult =
  | {
      ok: true;
      id: string;
      previousParentId: string | null;
      parentId: string | null;
      moved: boolean;
      ownerEmail: string;
    }
  | {
      ok: false;
      code: ReparentErrorCode;
      status: 404 | 409;
      message: string;
    };

export type ResolvedCreateParent =
  | { ok: true; parentId: string | null; ownerEmail: string; relation: "root" | "child" | "sibling" | "nested" }
  | { ok: false; code: "NOT_FOUND" | "PARENT_NOT_FOUND" | "INVALID_RELATION"; message: string };

export function normalizeTargetParentId(raw: unknown): string | null | undefined {
  if (raw === null) return null;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed === "" ? null : trimmed;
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
  while (cursor && steps < MAX_REPARENT_DEPTH) {
    if (seen.has(cursor)) return true;
    seen.add(cursor);
    cursor = parentById.get(cursor);
    steps += 1;
  }
  return false;
}

type OwnershipRow = { id: string; owner_email: string; parent_id: string | null };

async function readOwnedSession(db: ReparentDb, ownerEmail: string, id: string): Promise<OwnershipRow | null> {
  const email = ownerEmail.trim().toLowerCase();
  const stmt = db.prepare("SELECT id, owner_email, parent_id FROM sessions WHERE id = ? AND LOWER(owner_email) = ?").bind(id, email);
  if (typeof stmt.first !== "function") return null;
  return stmt.first<OwnershipRow>();
}

export async function reparentSession(
  db: ReparentDb,
  ownerEmail: string,
  sessionId: string,
  rawTargetParentId: string | null,
): Promise<ReparentResult> {
  const id = sessionId.trim();
  const targetParentId = rawTargetParentId ? rawTargetParentId.trim() : null;
  if (!id) {
    return { ok: false, code: "NOT_FOUND", status: 404, message: "conversation not found or not owned" };
  }
  if (targetParentId === id) {
    return { ok: false, code: "SELF_PARENT", status: 409, message: "a conversation cannot be its own parent" };
  }

  const target = await readOwnedSession(db, ownerEmail, id);
  if (!target) {
    return { ok: false, code: "NOT_FOUND", status: 404, message: "conversation not found or not owned" };
  }

  const previousParentId = target.parent_id ? target.parent_id.trim() : null;

  if (targetParentId !== null) {
    const parentRow = await readOwnedSession(db, ownerEmail, targetParentId);
    if (!parentRow) {
      return { ok: false, code: "PARENT_NOT_FOUND", status: 404, message: "target parent conversation not found or not owned" };
    }
    // Walk targetParentId -> ancestors to reject cycles at any depth.
    const seen = new Set<string>([id]);
    let cursor: string | null = parentRow.id;
    let steps = 0;
    while (cursor && steps < MAX_REPARENT_DEPTH) {
      if (seen.has(cursor)) {
        return {
          ok: false,
          code: "CYCLE",
          status: 409,
          message: "cannot move a conversation under one of its own descendants",
        };
      }
      seen.add(cursor);
      const anc: OwnershipRow | null = cursor === parentRow.id ? parentRow : await readOwnedSession(db, ownerEmail, cursor);
      cursor = anc?.parent_id ? anc.parent_id.trim() : null;
      steps += 1;
    }
  }

  if (previousParentId === targetParentId) {
    return {
      ok: true,
      id: target.id,
      previousParentId,
      parentId: targetParentId,
      moved: false,
      ownerEmail: target.owner_email,
    };
  }

  const res = await sessionWrite(db, SESSION_SQL.S23_REPARENT, [targetParentId, target.id, target.owner_email]);
  const moved = (res.meta?.changes ?? 0) > 0;
  if (!moved) {
    return { ok: false, code: "NOT_FOUND", status: 404, message: "conversation not found or not owned" };
  }

  // Keep updated_at bubbles fresh on both the old and new branches.
  if (previousParentId) {
    await db
      .prepare("UPDATE sessions SET updated_at = datetime('now') WHERE id = ? AND owner_email = ?")
      .bind(previousParentId, target.owner_email)
      .run()
      .catch(() => undefined);
    await touchSessionAncestors(db, previousParentId, target.owner_email);
  }
  if (targetParentId) {
    await touchSessionAncestors(db, target.id, target.owner_email);
  }

  return {
    ok: true,
    id: target.id,
    previousParentId,
    parentId: targetParentId,
    moved: true,
    ownerEmail: target.owner_email,
  };
}

export async function resolveCreateParentId(
  db: ReparentDb,
  ownerEmail: string,
  currentSessionId: string,
  opts: { parentId?: unknown; relation?: unknown; sibling?: unknown },
): Promise<ResolvedCreateParent> {
  const current = await readOwnedSession(db, ownerEmail, currentSessionId);
  const resolvedOwner = current?.owner_email ?? ownerEmail.trim().toLowerCase();

  // Explicit parentId wins (including null or "" for a top-level root chat).
  if (opts.parentId !== undefined) {
    const normalized = normalizeTargetParentId(opts.parentId);
    if (normalized === undefined) {
      return { ok: false, code: "INVALID_RELATION", message: "parentId must be a conversation id string or null" };
    }
    if (normalized === null) {
      return { ok: true, parentId: null, ownerEmail: resolvedOwner, relation: "root" };
    }
    const parentRow = await readOwnedSession(db, ownerEmail, normalized);
    if (!parentRow) {
      return { ok: false, code: "PARENT_NOT_FOUND", message: "parent conversation not found or not owned" };
    }
    const currentParentId = current?.parent_id ? current.parent_id.trim() : null;
    const relation = parentRow.id === currentSessionId ? "child" : parentRow.id === currentParentId ? "sibling" : "nested";
    return { ok: true, parentId: parentRow.id, ownerEmail: parentRow.owner_email, relation };
  }

  if (opts.sibling === true || opts.relation === "sibling") {
    if (!current) {
      return { ok: false, code: "NOT_FOUND", message: "this conversation is not owned by the caller" };
    }
    const parentId = current.parent_id ? current.parent_id.trim() : null;
    return { ok: true, parentId, ownerEmail: current.owner_email, relation: parentId === null ? "root" : "sibling" };
  }

  if (opts.relation === undefined || opts.relation === "root") {
    return { ok: true, parentId: null, ownerEmail: resolvedOwner, relation: "root" };
  }

  if (opts.relation === "child") {
    if (!current) {
      return { ok: false, code: "NOT_FOUND", message: "this conversation is not owned by the caller" };
    }
    return { ok: true, parentId: current.id, ownerEmail: current.owner_email, relation: "child" };
  }

  return { ok: false, code: "INVALID_RELATION", message: "relation must be root, sibling, or child" };
}
