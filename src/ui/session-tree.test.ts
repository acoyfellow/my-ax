import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ancestorIdsOf,
  buildSessionTree,
  countDescendants,
  effectiveUpdatedDateOf,
  groupTreeLevel,
  treeGroupKey,
} from "./session-tree";

interface Row {
  id: string;
  parent_session_id?: string | null;
  updated_at: string;
}

const NOW = new Date("2026-12-16T18:00:00Z");
const TODAY = "2026-12-16T17:55:00.000Z";
const YESTERDAY = "2026-12-15T12:00:00Z";
const LAST_WEEK = "2026-12-12T12:00:00Z";
const OLDER = "2026-11-20T12:00:00Z";

function parseIso(iso: string): Date {
  return new Date(iso);
}

test("updating a 5-deep descendant bubbles recency and shifts every ancestor up into Today at every tree level", () => {
  const rows: Row[] = [
    { id: "root-recent", updated_at: YESTERDAY },
    { id: "root-deep", updated_at: OLDER },
    { id: "c1-sibling", parent_session_id: "root-deep", updated_at: LAST_WEEK },
    { id: "c1", parent_session_id: "root-deep", updated_at: OLDER },
    { id: "c2-sibling", parent_session_id: "c1", updated_at: LAST_WEEK },
    { id: "c2", parent_session_id: "c1", updated_at: OLDER },
    { id: "c3-sibling", parent_session_id: "c2", updated_at: YESTERDAY },
    { id: "c3", parent_session_id: "c2", updated_at: OLDER },
    { id: "c4-sibling", parent_session_id: "c3", updated_at: LAST_WEEK },
    { id: "c4", parent_session_id: "c3", updated_at: OLDER },
    { id: "c5-old", parent_session_id: "c4", updated_at: OLDER },
    { id: "c5-active", parent_session_id: "c4", updated_at: TODAY },
  ];

  const tree = buildSessionTree(rows, (r) => parseIso(r.updated_at).getTime());

  assert.deepEqual(tree.roots.map((r) => r.id), ["root-deep", "root-recent"]);
  assert.deepEqual(tree.childrenByParent.get("root-deep")?.map((r) => r.id), ["c1", "c1-sibling"]);
  assert.deepEqual(tree.childrenByParent.get("c1")?.map((r) => r.id), ["c2", "c2-sibling"]);
  assert.deepEqual(tree.childrenByParent.get("c2")?.map((r) => r.id), ["c3", "c3-sibling"]);
  assert.deepEqual(tree.childrenByParent.get("c3")?.map((r) => r.id), ["c4", "c4-sibling"]);
  assert.deepEqual(tree.childrenByParent.get("c4")?.map((r) => r.id), ["c5-active", "c5-old"]);

  const expectedMs = parseIso(TODAY).getTime();
  for (const id of ["root-deep", "c1", "c2", "c3", "c4", "c5-active"]) {
    assert.equal(tree.effectiveUpdatedMs.get(id), expectedMs);
    assert.equal(effectiveUpdatedDateOf(id, tree.effectiveUpdatedMs, null)?.toISOString(), TODAY);
  }

  const rootGroups = groupTreeLevel(tree.roots, tree.effectiveUpdatedMs, (r) => parseIso(r.updated_at), NOW);
  assert.deepEqual(rootGroups.map((b) => [b.group, b.rows.map((r) => r.id)]), [
    ["Today", ["root-deep"]],
    ["Yesterday", ["root-recent"]],
  ]);

  const c1Groups = groupTreeLevel(tree.childrenByParent.get("root-deep")!, tree.effectiveUpdatedMs, (r) => parseIso(r.updated_at), NOW);
  assert.deepEqual(c1Groups.map((b) => [b.group, b.rows.map((r) => r.id)]), [
    ["Today", ["c1"]],
    ["Last 7 days", ["c1-sibling"]],
  ]);

  const c2Groups = groupTreeLevel(tree.childrenByParent.get("c1")!, tree.effectiveUpdatedMs, (r) => parseIso(r.updated_at), NOW);
  assert.deepEqual(c2Groups.map((b) => [b.group, b.rows.map((r) => r.id)]), [
    ["Today", ["c2"]],
    ["Last 7 days", ["c2-sibling"]],
  ]);

  const c3Groups = groupTreeLevel(tree.childrenByParent.get("c2")!, tree.effectiveUpdatedMs, (r) => parseIso(r.updated_at), NOW);
  assert.deepEqual(c3Groups.map((b) => [b.group, b.rows.map((r) => r.id)]), [
    ["Today", ["c3"]],
    ["Yesterday", ["c3-sibling"]],
  ]);

  const c4Groups = groupTreeLevel(tree.childrenByParent.get("c4")!, tree.effectiveUpdatedMs, (r) => parseIso(r.updated_at), NOW);
  assert.deepEqual(c4Groups.map((b) => [b.group, b.rows.map((r) => r.id)]), [
    ["Today", ["c5-active"]],
    ["Older", ["c5-old"]],
  ]);

  assert.deepEqual(ancestorIdsOf("c5-active", tree.parentById), ["c4", "c3", "c2", "c1", "root-deep"]);
  assert.equal(countDescendants("root-deep", tree.childrenByParent), 10);
});

test("treeGroupKey scopes nested time groups per parent and keeps outer layer keys unchanged", () => {
  assert.equal(treeGroupKey(null, "Last 7 days"), "Last 7 days");
  assert.equal(treeGroupKey("parent-1", "Last 7 days"), "parent-1:Last 7 days");
  assert.equal(treeGroupKey("parent-2", "Older"), "parent-2:Older");
});

test("buildSessionTree remains cycle-safe when computing effective timestamps", () => {
  const rows: Row[] = [
    { id: "a", parent_session_id: "b", updated_at: OLDER },
    { id: "b", parent_session_id: "a", updated_at: TODAY },
  ];
  const tree = buildSessionTree(rows, (r) => parseIso(r.updated_at).getTime());
  assert.equal(tree.roots.length, 1);
  assert.equal(tree.effectiveUpdatedMs.get("b"), parseIso(TODAY).getTime());
});
