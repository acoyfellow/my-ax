import assert from "node:assert/strict";
import test from "node:test";
import { loadCosmicKeep, saveCosmicKeep } from "./cosmic-memory";

const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
};

test("a program's memory comes back per chat, and oversized or broken values are refused", () => {
  assert.equal(loadCosmicKeep("a:page"), undefined);
  assert.equal(saveCosmicKeep("a:page", { gen: 3 }), true);
  assert.deepEqual(loadCosmicKeep("a:page"), { gen: 3 });
  assert.equal(loadCosmicKeep("b:page"), undefined);
  assert.equal(saveCosmicKeep("a:page", { big: "x".repeat(9_000) }), false);
  const loop: Record<string, unknown> = {};
  loop.self = loop;
  assert.equal(saveCosmicKeep("a:page", loop), false);
  assert.equal(saveCosmicKeep("a:page", undefined), false);
  assert.deepEqual(loadCosmicKeep("a:page"), { gen: 3 });
  store.set("my-ax-cosmic-keep-v1", "not json");
  assert.equal(loadCosmicKeep("a:page"), undefined);
});

test("only the 24 most recent memories are kept", () => {
  store.clear();
  const realNow = Date.now;
  let now = 1;
  Date.now = () => now++;
  try {
    for (let i = 0; i < 30; i++) saveCosmicKeep(`c${i}:page`, { i });
  } finally {
    Date.now = realNow;
  }
  assert.equal(loadCosmicKeep("c5:page"), undefined);
  assert.deepEqual(loadCosmicKeep("c6:page"), { i: 6 });
  assert.deepEqual(loadCosmicKeep("c29:page"), { i: 29 });
});
