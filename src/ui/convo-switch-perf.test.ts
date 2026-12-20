import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  PREFETCH_CONCURRENCY,
  runWithConcurrency,
  selectPrefetchTargets,
  type PrefetchCandidateRow,
} from "./convo-switch-perf";
import { piSnapshotFingerprint, PiSnapshotStore } from "./snapshot-store";
import type { PiSnapshot } from "./pi-transcript";

function countingStorage() {
  const data = new Map<string, string>();
  let reads = 0;
  let writes = 0;
  return {
    data,
    counts: () => ({ reads, writes }),
    getItem(key: string) {
      reads += 1;
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      writes += 1;
      data.set(key, value);
    },
    removeItem(key: string) {
      data.delete(key);
    },
  };
}

function heavySnapshot(tag: string, entryCount = 60): PiSnapshot {
  return {
    busy: false,
    model: "claude-sonnet",
    olderCount: 1,
    entries: Array.from({ length: entryCount }, (_, i) => ({
      id: i + 1,
      kind: i % 2 === 0 ? "pi.user" : "pi.assistant",
      model: [{ role: i % 2 === 0 ? "user" : "assistant", content: `${tag}-msg-${i}-${"x".repeat(1400)}` }],
    })),
    partial: null,
    tools: [],
    queued: 0,
  };
}

test("selectPrefetchTargets warms both recent unpinned Today chats and pinned tiles when 8+ chats are pinned", () => {
  const rows: PrefetchCandidateRow[] = [
    ...Array.from({ length: 8 }, (_, i) => ({ id: `pin-${i}`, engine: "pi", pinned: 1 })),
    ...Array.from({ length: 6 }, (_, i) => ({ id: `today-${i}`, engine: "pi", pinned: 0 })),
    { id: "legacy-1", engine: "think", pinned: 0 },
  ];

  const picked = selectPrefetchTargets(rows, "pin-0", (id) => id === "today-1", 8);
  const ids = picked.map((row) => row.id);
  assert.equal(ids.length, 8);
  assert.equal(ids.includes("pin-0"), false);
  assert.equal(ids.includes("today-1"), false);
  assert.equal(ids.includes("legacy-1"), false);
  assert.deepEqual(ids.slice(0, 4), ["today-0", "pin-1", "today-2", "pin-2"]);
  assert.equal(ids.filter((id) => id.startsWith("today-")).length, 4);
  assert.equal(ids.filter((id) => id.startsWith("pin-")).length, 4);
});

test("runWithConcurrency caps parallel prefetch slots and stops when paused", async () => {
  let active = 0;
  let peak = 0;
  const started: number[] = [];
  let keepGoing = true;

  await runWithConcurrency(
    [1, 2, 3, 4, 5, 6],
    PREFETCH_CONCURRENCY,
    async (item) => {
      active += 1;
      peak = Math.max(peak, active);
      started.push(item);
      await new Promise((r) => setTimeout(r, 15));
      if (item === 3) keepGoing = false;
      active -= 1;
    },
    () => keepGoing,
  );

  assert.equal(peak, PREFETCH_CONCURRENCY);
  assert.ok(started.length < 6, `expected early stop after pause, started=${started.length}`);
});

test("PiSnapshotStore serves cached ~90KB reads from memory in <5ms with zero sync writes on hot path", () => {
  const storage = countingStorage();
  const store = new PiSnapshotStore(storage, 24);
  const snap = heavySnapshot("heavy", 60);

  const tWrite0 = performance.now();
  store.writeDeferred("s-heavy", snap);
  const writeMs = performance.now() - tWrite0;

  assert.equal(storage.counts().writes, 0, "writeDeferred must not block synchronously on localStorage.setItem");
  assert.ok(writeMs < 20, `deferred write should be near-instant (got ${writeMs.toFixed(2)}ms)`);
  assert.equal(store.has("s-heavy"), true);
  assert.equal(storage.counts().reads, 0, "has() must hit memory without touching storage");

  const tRead0 = performance.now();
  for (let i = 0; i < 10; i++) {
    const got = store.read("s-heavy");
    assert.equal(got?.entries.length, 60);
  }
  const readMs = performance.now() - tRead0;
  assert.equal(storage.counts().reads, 0, "cached read() must hit memory with zero storage reads / JSON.parse");
  assert.ok(readMs < 5, `10 in-memory 90KB reads should take <5ms (got ${readMs.toFixed(2)}ms)`);

  store.flushPending();
  const writesAfterFirstFlush = storage.counts().writes;
  assert.ok(writesAfterFirstFlush >= 1);

  store.writeDeferred("s-heavy", snap);
  store.flushPending();
  assert.equal(storage.counts().writes, writesAfterFirstFlush, "identical fingerprint must be a 0-write no-op");
  assert.equal(piSnapshotFingerprint(snap), piSnapshotFingerprint(snap));
});

test("Chat.svelte and PiChatAgent enforce deduplicated snapshots, bounded prefetch, and zero redundant Pi RPCs", () => {
  const chat = readFileSync(new URL("./Chat.svelte", import.meta.url), "utf8");
  const agent = readFileSync(new URL("../pi-engine/pi-chat-agent.ts", import.meta.url), "utf8");

  assert.match(chat, /selectPrefetchTargets\(rows, readTabSession\(\), \(id\) => savedSnapshots\.has\(id\), PREFETCH_CHAT_LIMIT\)/);
  assert.match(chat, /runWithConcurrency\(/);
  assert.match(chat, /savedSnapshots\.writeDeferred\(/);
  assert.match(chat, /lastRenderedSnapshot\?\.sessionId === sessionId && lastRenderedSnapshot\.fingerprint === fp/);
  assert.match(chat, /if \(!targetIsPi\) \{\s*void refreshAgentSettings\(id\);\s*void refreshRemoteTurn\(id\);/);
  assert.match(agent, /private eventStreamInFlight: Promise<void> \| null = null;/);
  assert.match(agent, /private slimLiveInFlight: Promise<PiChatSlimView> \| null = null;/);
});
