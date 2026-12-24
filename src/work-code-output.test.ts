import assert from "node:assert/strict";
import test from "node:test";
import {
  capWorkCodeCollection,
  capWorkCodeCollectionWithMetadata,
  capWorkCodeValue,
  deliverWorkCodeResult,
  summarizeCmuxInventory,
  WORK_CODE_CALLS_MAX_BYTES,
  WORK_CODE_CALLS_MAX_ENTRIES,
  WORK_CODE_LOGS_MAX_BYTES,
  WORK_CODE_LOGS_MAX_ENTRIES,
  WORK_CODE_RESULT_MAX_BYTES,
} from "./work-code-output";

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;

test("cmux inventory is summarized before the work_code byte cap", () => {
  const workspaces = Array.from({ length: 39 }, (_, index) => ({
    id: `id-${index}`,
    title: `ws-${index}`,
    surfaces: [{ id: "s" }],
    piSessions: [{ dispatchable: index < 32 }],
  }));
  const capped = capWorkCodeValue({ workspaces }, WORK_CODE_RESULT_MAX_BYTES) as { workspaceCount?: number; truncated?: boolean; reason?: string };
  assert.equal(capped.workspaceCount, 39);
  assert.equal(capped.reason, "cmux_inventory_summary");
  assert.ok(bytes(capped) <= WORK_CODE_RESULT_MAX_BYTES);
});

test("work_code result cap bounds nested strings before outer serialization", () => {
  const result = capWorkCodeValue({ output: "x".repeat(WORK_CODE_RESULT_MAX_BYTES * 8), nested: { more: "y".repeat(WORK_CODE_RESULT_MAX_BYTES * 8) } }, WORK_CODE_RESULT_MAX_BYTES);
  assert.ok(bytes(result) <= WORK_CODE_RESULT_MAX_BYTES);
});

test("work_code collection caps calls and logs by entry and byte budgets", () => {
  const values = Array.from({ length: WORK_CODE_LOGS_MAX_ENTRIES * 4 }, (_, index) => ({ index, output: "x".repeat(1024) }));
  const logs = capWorkCodeCollection(values, WORK_CODE_LOGS_MAX_ENTRIES, WORK_CODE_LOGS_MAX_BYTES);
  assert.ok(logs.length <= WORK_CODE_LOGS_MAX_ENTRIES);
  assert.ok(bytes(logs) <= WORK_CODE_LOGS_MAX_BYTES);

  const calls = capWorkCodeCollection(values, WORK_CODE_CALLS_MAX_ENTRIES, WORK_CODE_CALLS_MAX_BYTES);
  assert.ok(calls.length <= WORK_CODE_CALLS_MAX_ENTRIES);
  assert.ok(bytes(calls) <= WORK_CODE_CALLS_MAX_BYTES);
});

test("work_code collection metadata records omitted receipt calls without exposing them", () => {
  const values = Array.from({ length: WORK_CODE_CALLS_MAX_ENTRIES + 5 }, (_, index) => ({ index }));
  const capped = capWorkCodeCollectionWithMetadata(values, WORK_CODE_CALLS_MAX_ENTRIES, WORK_CODE_CALLS_MAX_BYTES);
  assert.equal(capped.truncated, true);
  assert.equal(capped.values.length, WORK_CODE_CALLS_MAX_ENTRIES);
  assert.ok(bytes(capped.values) <= WORK_CODE_CALLS_MAX_BYTES);
});

test("work_code collection budgets JSON array brackets, commas, and exact element bytes", () => {
  const values = [{ method: "read" }, { method: "write" }];
  const maxBytes = bytes(values);
  const capped = capWorkCodeCollectionWithMetadata([...values, { method: "delete" }], values.length + 1, maxBytes);
  assert.deepEqual(capped.values, values);
  assert.equal(capped.truncated, true);
  assert.equal(bytes(capped.values), maxBytes);
});

test("work_code collection remains byte-bounded after 5,000 rejected entries", () => {
  const values = Array.from({ length: 5_000 }, (_, index) => ({ index, error: "x".repeat(2_048) }));
  const capped = capWorkCodeCollectionWithMetadata(values, WORK_CODE_CALLS_MAX_ENTRIES, WORK_CODE_CALLS_MAX_BYTES);
  assert.equal(capped.truncated, true);
  assert.ok(capped.values.length <= WORK_CODE_CALLS_MAX_ENTRIES);
  assert.ok(bytes(capped.values) <= WORK_CODE_CALLS_MAX_BYTES);
});

test("work_code result cap handles circular values without propagating them to serialization", () => {
  const result: { self?: unknown } = {};
  result.self = result;
  assert.doesNotThrow(() => JSON.stringify(capWorkCodeValue(result, WORK_CODE_RESULT_MAX_BYTES)));
});

test("a result that fits comes back whole, however long one string in it is", async () => {
  const listing = JSON.stringify({ total: 111, hits: Array.from({ length: 60 }, (_, i) => ({ id: `chat-${i}`, title: `Chat number ${i}` })) });
  assert.ok(listing.length > 2_000);
  assert.equal(capWorkCodeValue(listing, WORK_CODE_RESULT_MAX_BYTES), listing);
  const rows = Array.from({ length: 200 }, (_, i) => ({ id: i, name: `row ${i}` }));
  assert.deepEqual(capWorkCodeValue(rows, WORK_CODE_RESULT_MAX_BYTES), rows);
  assert.deepEqual(await deliverWorkCodeResult(listing, async () => { throw new Error("must not save"); }), { result: listing });
});

test("a log line longer than a few words is kept", () => {
  const line = "deploy finished: ".repeat(20);
  assert.deepEqual(capWorkCodeCollection([line], WORK_CODE_LOGS_MAX_ENTRIES, WORK_CODE_LOGS_MAX_BYTES), [line]);
});

test("a result too big to show is saved whole and says where", async () => {
  const big = "row of text\n".repeat(20_000);
  let saved = "";
  const delivered = await deliverWorkCodeResult(big, async (content) => { saved = content; return "/home/user/.my-ax/tool-output/x.txt"; });
  assert.equal(saved, big);
  assert.equal(delivered.fullResult?.path, "/home/user/.my-ax/tool-output/x.txt");
  assert.equal(delivered.fullResult?.bytes, big.length);
  assert.match(delivered.fullResult?.note ?? "", /INCOMPLETE RESULT/);
  assert.ok(bytes(delivered.result) <= WORK_CODE_RESULT_MAX_BYTES);
  assert.ok(String(delivered.result).length > 1_000);
});

test("when a big result cannot be saved it says so", async () => {
  const delivered = await deliverWorkCodeResult("x".repeat(100_000), async () => { throw new Error("disk"); });
  assert.match(delivered.fullResult?.note ?? "", /could not be saved/);
});
