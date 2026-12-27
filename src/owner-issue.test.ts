import assert from "node:assert/strict";
import test from "node:test";
import { readChatPolicy, writeChatPolicy } from "./chat-policy";
import { testDb } from "./domain/test-db";
import { OPEN_ISSUE_SESSION_TOOL } from "./tools";
import type { ToolContext } from "./types";

const EMAIL = "owner@example.com";

async function openIssue(t: test.TestContext, answer: () => Response | Promise<Response>, options: { db?: D1Database; title?: string } = {}) {
  const db = options.db ?? testDb() as unknown as D1Database;
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => { urls.push(String(url)); return answer(); });
  const context = { env: { DB: db, GITHUB_REPO: "Alice/app" }, identity: { email: EMAIL, sub: "o" }, sessionId: "factory" } as unknown as ToolContext;
  // Sending the first message needs a live runtime; by then the chat and its policy are saved.
  const text = await OPEN_ISSUE_SESSION_TOOL.execute({ number: 7, title: options.title ?? "Fix it", content: "go" }, context).catch(() => "started");
  const { results } = await db.prepare("SELECT id, name FROM sessions").all<{ id: string; name: string }>();
  return { db, text, urls, chats: results };
}
const issueBy = (login: string | null) => () => Response.json({ title: "Fix it", user: login ? { login } : null });

test("an issue the repo owner wrote opens one chat limited to its own sandbox", async (t) => {
  const run = await openIssue(t, issueBy("alice"), { title: "a title the caller made up" });
  assert.deepEqual(run.urls, ["https://api.github.com/repos/Alice/app/issues/7"]);
  assert.deepEqual(run.chats.map((chat) => chat.name), ["Issue #7: Fix it"]);
  assert.equal((await readChatPolicy(run.db, EMAIL, run.chats[0].id)).mode, "work");
});

test("anyone else's issue, or one whose author cannot be read, opens nothing", async (t) => {
  for (const answer of [
    issueBy("mallory"),
    issueBy("alice-app"),
    issueBy(null),
    () => new Response("{}", { status: 404 }),
    () => new Response(null, { status: 301, headers: { location: "https://api.github.com/repositories/1/issues/7" } }),
    () => new Response("not json"),
    () => Promise.reject(new Error("offline")),
  ]) {
    const run = await openIssue(t, answer);
    assert.match(run.text, /"ok":false/);
    assert.deepEqual(run.chats, []);
    t.mock.restoreAll();
  }
});

test("an issue chat that already exists is limited before it gets another message", async (t) => {
  const db = testDb() as unknown as D1Database;
  const first = await openIssue(t, issueBy("alice"), { db });
  await writeChatPolicy(db, EMAIL, first.chats[0].id, { mode: "full" });
  t.mock.restoreAll();
  const again = await openIssue(t, issueBy("alice"), { db });
  assert.equal(again.chats.length, 1);
  assert.equal((await readChatPolicy(db, EMAIL, first.chats[0].id)).mode, "work");
});

test("a failed policy read is not saved as an issue chat's mode", async (t) => {
  const db = testDb() as unknown as D1Database;
  const first = await openIssue(t, issueBy("alice"), { db });
  t.mock.restoreAll();
  let failed = false;
  const flaky = { prepare: (sql: string) => {
    if (!failed && /SELECT[^]*FROM chat_policies/.test(sql)) { failed = true; throw new Error("D1 down"); }
    return db.prepare(sql);
  } } as unknown as D1Database;
  await openIssue(t, issueBy("alice"), { db: flaky });
  assert.equal(failed, true);
  assert.equal((await readChatPolicy(db, EMAIL, first.chats[0].id)).mode, "work");
});
