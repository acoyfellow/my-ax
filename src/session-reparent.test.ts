import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeTargetParentId,
  reparentSession,
  resolveCreateParentId,
  wouldCreateReparentCycle,
  type ReparentDb,
} from "./session-reparent";
import { wouldCreateReparentCycle as uiWouldCreateReparentCycle } from "./ui/session-tree";

type FakeRow = { id: string; owner_email: string; parent_id: string | null; name: string; status: string; updated_at: number };

function makeFakeDb(seed: Array<{ id: string; owner: string; parent_id?: string | null; name?: string }>) {
  const rows = new Map<string, FakeRow>();
  let tick = 1;
  for (const r of seed) {
    rows.set(r.id, {
      id: r.id,
      owner_email: r.owner,
      parent_id: r.parent_id ?? null,
      name: r.name ?? r.id,
      status: "active",
      updated_at: tick++,
    });
  }
  const db: ReparentDb = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async first<T>() {
              if (sql.includes("SELECT id, owner_email, parent_id FROM sessions WHERE id = ? AND LOWER(owner_email) = ?")) {
                const [id, email] = args as [string, string];
                const row = rows.get(id);
                if (!row || row.owner_email.toLowerCase() !== email.toLowerCase()) return null as T | null;
                return { id: row.id, owner_email: row.owner_email, parent_id: row.parent_id } as T;
              }
              if (sql.startsWith("SELECT * FROM sessions WHERE id = ? AND owner_email = ?")) {
                const [id, email] = args as [string, string];
                const row = rows.get(id);
                if (!row || row.owner_email !== email) return null as T | null;
                return { ...row } as T;
              }
              return null as T | null;
            },
            async run() {
              if (sql.startsWith("UPDATE sessions SET parent_id = ?")) {
                const [nextParent, id, email] = args as [string | null, string, string];
                const row = rows.get(id);
                if (!row || row.owner_email !== email) return { success: true, meta: { changes: 0 } };
                row.parent_id = nextParent;
                row.updated_at = tick++;
                return { success: true, meta: { changes: 1 } };
              }
              if (sql.startsWith("UPDATE sessions SET updated_at = datetime('now') WHERE id = ? AND owner_email = ?")) {
                const [id, email] = args as [string, string];
                const row = rows.get(id);
                if (!row || row.owner_email !== email) return { success: true, meta: { changes: 0 } };
                row.updated_at = tick++;
                return { success: true, meta: { changes: 1 } };
              }
              return { success: true, meta: { changes: 0 } };
            },
          };
        },
      };
    },
  };
  return { db, rows };
}

test("normalizeTargetParentId treats null and blank strings as top level", () => {
  assert.equal(normalizeTargetParentId(null), null);
  assert.equal(normalizeTargetParentId(""), null);
  assert.equal(normalizeTargetParentId("   "), null);
  assert.equal(normalizeTargetParentId(" abc "), "abc");
  assert.equal(normalizeTargetParentId(42), undefined);
  assert.equal(normalizeTargetParentId({}), undefined);
});

test("reparentSession detaches to top level, nests arbitrarily deep, and touches old parent", async () => {
  const { db, rows } = makeFakeDb([
    { id: "a", owner: "me@example.com" },
    { id: "b", owner: "me@example.com", parent_id: "a" },
    { id: "c", owner: "me@example.com", parent_id: "b" },
    { id: "d", owner: "me@example.com" },
  ]);
  const oldParentUpdatedBefore = rows.get("a")!.updated_at;

  // Move c under d (cross-branch nesting)
  const movedCross = await reparentSession(db, "me@example.com", "c", "d");
  assert.equal(movedCross.ok, true);
  if (movedCross.ok) {
    assert.equal(movedCross.previousParentId, "b");
    assert.equal(movedCross.parentId, "d");
    assert.equal(movedCross.moved, true);
  }
  assert.equal(rows.get("c")!.parent_id, "d");

  // Detach b to top level
  const detached = await reparentSession(db, "me@example.com", "b", null);
  assert.equal(detached.ok, true);
  if (detached.ok) {
    assert.equal(detached.previousParentId, "a");
    assert.equal(detached.parentId, null);
    assert.equal(detached.moved, true);
  }
  assert.ok(rows.get("a")!.updated_at > oldParentUpdatedBefore);

  // No-op move returns moved: false
  const noop = await reparentSession(db, "me@example.com", "b", null);
  assert.equal(noop.ok, true);
  if (noop.ok) assert.equal(noop.moved, false);
});

test("reparentSession rejects self-parent, direct/deep cycles, and unowned sessions", async () => {
  const { db, rows } = makeFakeDb([
    { id: "a", owner: "me@example.com" },
    { id: "b", owner: "me@example.com", parent_id: "a" },
    { id: "c", owner: "me@example.com", parent_id: "b" },
    { id: "d", owner: "me@example.com", parent_id: "c" },
    { id: "other", owner: "other@example.com" },
  ]);

  const self = await reparentSession(db, "me@example.com", "a", "a");
  assert.equal(self.ok, false);
  if (!self.ok) assert.equal(self.code, "SELF_PARENT");

  const directCycle = await reparentSession(db, "me@example.com", "a", "b");
  assert.equal(directCycle.ok, false);
  if (!directCycle.ok) assert.equal(directCycle.code, "CYCLE");

  const deepCycle = await reparentSession(db, "me@example.com", "a", "d");
  assert.equal(deepCycle.ok, false);
  if (!deepCycle.ok) assert.equal(deepCycle.code, "CYCLE");

  const unownedTarget = await reparentSession(db, "me@example.com", "d", "other");
  assert.equal(unownedTarget.ok, false);
  if (!unownedTarget.ok) assert.equal(unownedTarget.code, "PARENT_NOT_FOUND");

  const unownedSource = await reparentSession(db, "me@example.com", "other", "a");
  assert.equal(unownedSource.ok, false);
  if (!unownedSource.ok) assert.equal(unownedSource.code, "NOT_FOUND");

  assert.equal(rows.get("a")!.parent_id, null);
  assert.equal(rows.get("d")!.parent_id, "c");
});

test("resolveCreateParentId supports root, sibling (from root or nested), child, and explicit parentId", async () => {
  const { db } = makeFakeDb([
    { id: "root", owner: "me@example.com" },
    { id: "child", owner: "me@example.com", parent_id: "root" },
    { id: "grand", owner: "me@example.com", parent_id: "child" },
    { id: "other", owner: "other@example.com" },
  ]);

  const r1 = await resolveCreateParentId(db, "me@example.com", "child", {});
  assert.equal(r1.ok, true);
  if (r1.ok) {
    assert.equal(r1.parentId, null);
    assert.equal(r1.relation, "root");
  }

  const r2 = await resolveCreateParentId(db, "me@example.com", "grand", { relation: "sibling" });
  assert.equal(r2.ok, true);
  if (r2.ok) {
    assert.equal(r2.parentId, "child");
    assert.equal(r2.relation, "sibling");
  }

  const r3 = await resolveCreateParentId(db, "me@example.com", "root", { sibling: true });
  assert.equal(r3.ok, true);
  if (r3.ok) {
    assert.equal(r3.parentId, null);
    assert.equal(r3.relation, "root");
  }

  const r4 = await resolveCreateParentId(db, "me@example.com", "root", { relation: "child" });
  assert.equal(r4.ok, true);
  if (r4.ok) {
    assert.equal(r4.parentId, "root");
    assert.equal(r4.relation, "child");
  }

  const r5 = await resolveCreateParentId(db, "me@example.com", "root", { parentId: "grand" });
  assert.equal(r5.ok, true);
  if (r5.ok) {
    assert.equal(r5.parentId, "grand");
    assert.equal(r5.relation, "nested");
  }

  const r6 = await resolveCreateParentId(db, "me@example.com", "root", { parentId: "other" });
  assert.equal(r6.ok, false);
  if (!r6.ok) assert.equal(r6.code, "PARENT_NOT_FOUND");
});

test("wouldCreateReparentCycle matches server and UI helpers", () => {
  const parents = new Map<string, string>([
    ["b", "a"],
    ["c", "b"],
  ]);
  for (const fn of [wouldCreateReparentCycle, uiWouldCreateReparentCycle]) {
    assert.equal(fn(parents, "a", null), false);
    assert.equal(fn(parents, "a", "a"), true);
    assert.equal(fn(parents, "a", "c"), true);
    assert.equal(fn(parents, "c", "a"), false);
    assert.equal(fn(parents, "b", "other"), false);
  }
});
