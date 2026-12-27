import assert from "node:assert/strict";
import test from "node:test";
import { testDb } from "./domain/test-db";
import { saveOwnerErrorReport } from "./error-issue";
import type { Env } from "./types";

const REPORT = { origin: "client", message: "Could not open notes for Acme", stack: "Error: x\n    at open (Notes.svelte:4:1)", href: "https://ax.example/?session=s1", sessionId: "s1" };

function setup(t: test.TestContext) {
  const db = testDb() as unknown as D1Database;
  const env = { DB: db, GITHUB_TOKEN: "token", GITHUB_REPO: "acoyfellow/my-ax" } as unknown as Env;
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => { requests.push(String(url)); return Response.json({ number: 1, html_url: "https://github.com/x/y/issues/1" }, { status: 201 }); });
  const rows = async () => (await db.prepare("SELECT owner_email, fingerprint, issue_url, report_json FROM error_issue_fingerprints").all<{ owner_email: string; fingerprint: string; issue_url: string; report_json: string }>()).results;
  const deskCards = async () => {
    const row = await db.prepare("SELECT * FROM owner_preferences WHERE owner_email = ?").bind("owner@example.com").first();
    return JSON.stringify(row).match(/error-[0-9a-f]{16}/g) ?? [];
  };
  return { db, env, requests, rows, deskCards };
}

test("a report is kept in the owner's database and sent nowhere, even with a GitHub token", async (t) => {
  const { env, requests, rows, deskCards } = setup(t);
  const saved = await saveOwnerErrorReport(env, "Owner@Example.com", REPORT);
  assert.ok("fingerprint" in saved && saved.created);
  assert.deepEqual(requests, []);
  const [row, ...more] = await rows();
  assert.deepEqual(more, []);
  assert.equal(row.owner_email, "owner@example.com");
  assert.equal(row.fingerprint, saved.fingerprint);
  assert.equal(row.issue_url, "");
  assert.deepEqual(JSON.parse(row.report_json), REPORT);
  assert.deepEqual(await deskCards(), [`error-${saved.fingerprint}`]);
});

test("the same error again updates its one row; after a day it counts as new", async (t) => {
  const { db, env, requests, rows } = setup(t);
  await saveOwnerErrorReport(env, "owner@example.com", REPORT);
  const again = await saveOwnerErrorReport(env, "owner@example.com", { ...REPORT, sessionId: "s2" });
  assert.ok("created" in again && !again.created);
  const saved = await rows();
  assert.equal(saved.length, 1);
  assert.equal(JSON.parse(saved[0].report_json).sessionId, "s2");
  await db.prepare("UPDATE error_issue_fingerprints SET last_seen_at = datetime('now', '-2 days')").run();
  const later = await saveOwnerErrorReport(env, "owner@example.com", REPORT);
  assert.ok("created" in later && later.created);
  assert.deepEqual(requests, []);
});

test("an invalid or expected report is not saved", async (t) => {
  const { env, rows } = setup(t);
  assert.deepEqual(await saveOwnerErrorReport(env, "owner@example.com", { origin: "nope" }), { error: "invalid error report" });
  const reconnecting = "Message not sent: reconnecting. Your draft is still in the composer — retry when the connection is live.";
  assert.deepEqual(await saveOwnerErrorReport(env, "owner@example.com", { origin: "client", message: reconnecting }), { skipped: "transient" });
  assert.deepEqual(await rows(), []);
});
