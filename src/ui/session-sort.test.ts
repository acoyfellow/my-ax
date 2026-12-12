import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  nextSessionSortMode,
  parseSessionSortMode,
  readSessionSortMode,
  SESSION_SORT_STORAGE_KEY,
  sortSessionsByLatest,
  writeSessionSortMode,
} from "./session-sort";

describe("session-sort", () => {
  it("defaults to pinned and toggles cleanly between pinned and recent", () => {
    assert.equal(parseSessionSortMode(null), "pinned");
    assert.equal(parseSessionSortMode("bogus"), "pinned");
    assert.equal(parseSessionSortMode("recent"), "recent");
    assert.equal(nextSessionSortMode("pinned"), "recent");
    assert.equal(nextSessionSortMode("recent"), "pinned");
  });

  it("persists and restores mode from storage", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
    };
    assert.equal(readSessionSortMode(storage), "pinned");
    writeSessionSortMode("recent", storage);
    assert.equal(map.get(SESSION_SORT_STORAGE_KEY), "recent");
    assert.equal(readSessionSortMode(storage), "recent");
  });

  it("sorts pinned and unpinned conversations together by latest updated_at first", () => {
    const rows = [
      { id: "pinned-old", pinned: 1, updated_at: "2026-12-10T10:00:00Z" },
      { id: "unpinned-newest", pinned: 0, updated_at: "2026-12-11T20:00:00Z" },
      { id: "pinned-mid", pinned: 1, updated_at: "2026-12-11T15:00:00Z" },
    ];
    const sorted = sortSessionsByLatest(rows, (iso) => Date.parse(iso));
    assert.deepEqual(
      sorted.map((r) => r.id),
      ["unpinned-newest", "pinned-mid", "pinned-old"],
    );
  });
});
