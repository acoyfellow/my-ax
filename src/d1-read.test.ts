import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { readD1 } from "./d1-read";
import { testDb } from "./domain/test-db";
import { registerSessionRoutes } from "./routes/sessions";
import { requireOwnedSession } from "./session-ownership";

const OVERLOADED = "D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.";
const fast = { baseBackoffMs: 1, maxBackoffMs: 2 };

function failing(message: string, times: number) {
  let calls = 0;
  return { calls: () => calls, start: async () => { calls += 1; if (calls <= times) throw new Error(message); return "row"; } };
}

test("a read survives a short overload or a database reset", async () => {
  for (const message of [OVERLOADED, "D1_ERROR: D1 DB exceeded its CPU time limit and was reset."]) {
    const read = failing(message, 2);
    assert.equal(await readD1("t", read.start, fast), "row");
    assert.equal(read.calls(), 3);
  }
});

test("a long overload still fails with the database's own error after three tries", async () => {
  const read = failing(OVERLOADED, 99);
  await assert.rejects(() => readD1("t", read.start, fast), (error: Error) => error.message === OVERLOADED);
  assert.equal(read.calls(), 3);
});

test("a real query mistake is not retried", async () => {
  const read = failing("D1_ERROR: no such column: nope: SQLITE_ERROR", 99);
  await assert.rejects(() => readD1("t", read.start, fast), /no such column/);
  assert.equal(read.calls(), 1);
});

function flakyDb(failures: number, message = OVERLOADED) {
  const db = testDb();
  db.exec("INSERT INTO sessions (id, owner_email, name, created_at, updated_at) VALUES ('session-1', 'o@example.com', 'Kept', datetime('now'), datetime('now'))");
  let left = failures;
  const wrap = (statement: ReturnType<typeof db.prepare>): unknown => ({
    ...statement,
    bind: (...values: unknown[]) => wrap(statement.bind(...values) as ReturnType<typeof db.prepare>),
    all: async () => { if (left-- > 0) throw new Error(message); return statement.all(); },
    first: async () => { if (left-- > 0) throw new Error(message); return statement.first(); },
  });
  return { prepare: (sql: string) => wrap(db.prepare(sql)) };
}

function sessionsApp(DB: unknown) {
  const app = new Hono<any>();
  app.use("*", async (c, next) => { c.set("identity", { email: "o@example.com" }); await next(); });
  registerSessionRoutes(app as never);
  return app.request("/api/sessions?limit=50", {}, { DB });
}

test("the session check behind drafts, aura and canvas rides out one overloaded answer", async () => {
  assert.equal(await requireOwnedSession({ DB: flakyDb(1) } as never, "session-1", "o@example.com"), true);
});

test("the session list rides out one overloaded answer and returns the real rows", async () => {
  const response = await sessionsApp(flakyDb(1));
  assert.equal(response.status, 200);
  const body = await response.json() as { result: { sessions: Array<{ name: string }> } };
  assert.deepEqual(body.result.sessions.map((row) => row.name), ["Kept"]);
});

test("the session list still says 500 when the database stays down", async () => {
  const response = await sessionsApp(flakyDb(99));
  assert.equal(response.status, 500);
  assert.match(JSON.stringify(await response.json()), /overloaded/);
});

test("short database trouble is told apart from real mistakes", async () => {
  const { isTransientD1Error } = await import("./d1-read");
  for (const message of ["D1_ERROR: storage caused object to be reset.", "D1_ERROR: Cannot resolve D1 DB due to transient issue on remote node.", "D1_ERROR: Network connection lost."]) assert.equal(isTransientD1Error(new Error(message)), true, message);
  for (const message of ["D1_ERROR: no such column: nope", "D1_ERROR: UNIQUE constraint failed", "boom"]) assert.equal(isTransientD1Error(new Error(message)), false, message);
});
