import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { testDb } from "../domain/test-db";
import { registerScoutRoutes } from "./scout";

function scout() {
  const db = testDb();
  const app = new Hono<any>();
  app.use("*", async (c, next) => { c.set("identity", { email: "o@example.com" }); await next(); });
  registerScoutRoutes(app as never);
  const env = { DB: db, CF_VERSION_METADATA: { id: "592e51d7-88a0-1111" }, BRIDGE_BASE_URL: "https://app.example.dev" };
  const report = async (findings: unknown[], pathname = "/", search = "") => {
    const response = await app.request("/api/scout/report", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ gitSha: "x", pathname, search, stateHash: "abc", findings }) }, env);
    assert.equal(response.status, 200, await response.clone().text());
  };
  const rows = () => db.rows<{ title: string; body: string; dedupe_key: string }>("SELECT title, body, dedupe_key FROM attention_items ORDER BY rowid");
  return { db, report, rows };
}

const failed = (detail: string, count?: number) => ({ id: "zero_failed_fetches", title: "No failed requests", severity: "high", detail, ...(count ? { count } : {}) });

test("repeats of one problem update one alert with a running count", async () => {
  const { report, rows } = scout();
  await report([failed("GET /api/sessions -> 500")]);
  assert.match(rows()[0].body, /^GET \/api\/sessions -> 500 \(v:/);
  await report([failed("GET /api/sessions -> 500", 2)]);
  await report([failed("GET /api/sessions -> 500", 4)]);
  assert.equal(rows().length, 1);
  assert.match(rows()[0].body, /^7× GET \/api\/sessions -> 500 \(v:/);
});

test("tabs still running the old page script no longer create a new alert per growing list", async () => {
  const { report, rows } = scout();
  const a = "POST /api/save -> 409";
  for (const detail of [a, `${a}; ${a}`, `${a}; ${a}; POST /api/claim -> 409`]) await report([failed(detail)], "/p/outworld/live/");
  assert.equal(rows().length, 2);
});

test("an alert from a personal app names the app and stays separate from My AX and other apps", async () => {
  const { report, rows } = scout();
  await report([failed("POST /p/outworld/live/api/save -> 409")], "/p/outworld/live/");
  await report([failed("POST /api/save -> 409")], "/p/outworld/live/");
  await report([failed("POST /api/save -> 409")], "/p/gaze-pilot/live/");
  await report([failed("POST /api/save -> 409")], "/");
  assert.equal(rows().length, 3);
  assert.match(rows()[0].title, /outworld/);
  assert.match(rows()[0].body, /^2× outworld: POST \/api\/save -> 409/);
  assert.match(rows()[1].body, /^gaze-pilot: POST \/api\/save -> 409/);
  assert.match(rows()[2].body, /^POST \/api\/save -> 409/);
});

test("different endpoints and statuses in one report each get their own alert, across chats", async () => {
  const { report, rows } = scout();
  await report([failed("GET /api/sessions/b0b4882e-aa3c-4a32-ad56-626c7e6bdb67/canvas -> 500; GET /api/sessions/af515bf3-2cca-40c6-bbef-2890056ce6f1/canvas -> 500; GET /api/sessions?limit=50 -> 500; GET /api/sessions?limit=50 -> ERR")]);
  assert.deepEqual(rows().map((row) => row.body.split(" (v:")[0]), ["2× GET /api/sessions/:id/canvas -> 500", "GET /api/sessions -> 500", "GET /api/sessions -> ERR"]);
});

test("a problem that comes back a day later raises a fresh alert", async () => {
  const { db, report, rows } = scout();
  await report([failed("GET /api/sessions -> 500")]);
  db.exec("UPDATE attention_items SET created_at = datetime('now', '-25 hours')");
  await report([failed("GET /api/sessions -> 500")]);
  assert.equal(rows().length, 2);
});
