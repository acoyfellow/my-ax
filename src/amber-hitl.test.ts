import assert from "node:assert/strict";
import test from "node:test";
import {
  amberDeskCardId,
  formatAmberAnswerPayload,
  parseAmberWaitingAsk,
  resumeAmberProgram,
  surfaceAmberDecision,
} from "./amber-hitl";
import { sqliteD1 } from "./fsm/sqlite-d1";
import { mcpToolsExtension } from "./pi-engine/mcp-tools";
import { ownerDeskGet } from "./routes/desk";
import type { Env } from "./types";

const OWNER = { email: "jordan@cloudflare.com", sub: "jordan" };

function createHitlTestEnv(): Env {
  const schema = `
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY,
      owner_email TEXT NOT NULL,
      session_id TEXT,
      status TEXT NOT NULL,
      title TEXT NOT NULL,
      task_summary TEXT NOT NULL DEFAULT '',
      bounds_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      dismissed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS run_events (
      run_id TEXT NOT NULL,
      event_id TEXT PRIMARY KEY,
      owner_email TEXT NOT NULL,
      ts TEXT NOT NULL,
      actor_json TEXT NOT NULL,
      type TEXT NOT NULL,
      data_json TEXT NOT NULL,
      evidence_json TEXT
    );
    CREATE TABLE IF NOT EXISTS owner_preferences (
      owner_email TEXT NOT NULL,
      preference_key TEXT NOT NULL,
      value_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (owner_email, preference_key)
    );
    CREATE TABLE IF NOT EXISTS attention_items (
      id TEXT PRIMARY KEY,
      owner_email TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      href TEXT,
      session_id TEXT,
      notification_tag TEXT,
      dedupe_key TEXT,
      seen_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id TEXT PRIMARY KEY,
      owner_email TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      user_agent TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `;
  const db = sqliteD1(schema);
  return { DB: db as unknown as D1Database } as unknown as Env;
}

test("parseAmberWaitingAsk extracts Waiting ask and change states from MCP tool payloads", () => {
  const mcpEnvelope = JSON.stringify({
    content: [
      {
        type: "text",
        text: JSON.stringify({
          id: "deploy-prod",
          outcome: {
            _tag: "Some",
            value: {
              _tag: "Waiting",
              call: {
                name: "ask",
                args: JSON.stringify({
                  question: "Ship worker build to prod?",
                  options: ["Ship now", "Hold"],
                }),
              },
            },
          },
        }),
      },
    ],
  });

  const ask = parseAmberWaitingAsk("amber_start", mcpEnvelope);
  assert.deepEqual(ask, {
    programId: "deploy-prod",
    callName: "ask",
    question: "Ship worker build to prod?",
    options: ["Ship now", "Hold"],
  });

  const changePayload = JSON.stringify({
    id: "cleanup-1",
    outcome: {
      _tag: "Waiting",
      call: {
        name: "change",
        args: JSON.stringify({ command: "wrangler deploy", why: "Roll out hardened missions" }),
      },
    },
  });
  const change = parseAmberWaitingAsk("amber_snapshot", changePayload);
  assert.equal(change?.programId, "cleanup-1");
  assert.equal(change?.callName, "change");
  assert.deepEqual(change?.options, ["Approve", "Deny"]);
  assert.match(change?.question ?? "", /wrangler deploy/);

  const finished = JSON.stringify({
    id: "done-1",
    outcome: { _tag: "Finished", result: "\"ok\"" },
  });
  assert.equal(parseAmberWaitingAsk("amber_snapshot", finished), null);
  assert.equal(parseAmberWaitingAsk("jira_search", mcpEnvelope), null);
});

test("surfaceAmberDecision persists decision bounds + desk card and resumeAmberProgram calls amber_answer", async () => {
  const env = createHitlTestEnv();
  const surfaced = await surfaceAmberDecision(env, OWNER, "sess-amber-1", {
    programId: "deploy-prod",
    callName: "ask",
    question: "Ship worker build to prod?",
    options: ["Ship now", "Hold"],
  });

  assert.match(surfaced.decisionId, /^run-decision-/);
  assert.equal(surfaced.reused, false);
  assert.equal(surfaced.programId, "deploy-prod");

  const row = await env.DB.prepare("SELECT bounds_json FROM runs WHERE id = ?")
    .bind(surfaced.decisionId)
    .first<{ bounds_json: string }>();
  const bounds = JSON.parse(row?.bounds_json ?? "{}") as { amberProgramId?: string; amberCallName?: string };
  assert.equal(bounds.amberProgramId, "deploy-prod");
  assert.equal(bounds.amberCallName, "ask");

  const boardBefore = await ownerDeskGet(env, OWNER.email);
  assert.equal(boardBefore.cards.some((c) => c.id === amberDeskCardId("deploy-prod") && c.status === "pending"), true);

  const calls: Array<{ server: string; tool: string; args: Record<string, unknown> }> = [];
  const resumed = await resumeAmberProgram(
    env,
    OWNER,
    "deploy-prod",
    "Ship now",
    "ask",
    {
      connectorCallByName: async (server, tool, args) => {
        calls.push({ server, tool, args });
        return JSON.stringify({ id: "deploy-prod", outcome: { _tag: "Finished", result: "\"shipped\"" } });
      },
    },
  );

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    server: "amber",
    tool: "amber_answer",
    args: { id: "deploy-prod", answer: '"Ship now"' },
  });
  assert.match(resumed, /Finished/);

  const boardAfter = await ownerDeskGet(env, OWNER.email);
  assert.equal(boardAfter.cards.some((c) => c.id === amberDeskCardId("deploy-prod")), false);

  assert.equal(formatAmberAnswerPayload("Approve", "change"), "true");
  assert.equal(formatAmberAnswerPayload("Deny", "change"), "false");
});

test("mcpToolsExtension invokes onToolResult hook for paused Amber tool outputs", async () => {
  const pausedOutput = JSON.stringify({
    id: "wait-demo",
    outcome: { _tag: "Waiting", call: { name: "ask", args: JSON.stringify({ question: "Continue?", options: ["Yes", "No"] }) } },
  });
  const catalog = [
    {
      name: "amber__amber_start",
      serverId: "srv-amber",
      toolName: "amber_start",
      description: "Start amber program",
      inputSchema: { type: "object", properties: {} },
    },
  ];
  const seen: string[] = [];
  const ext = mcpToolsExtension(
    catalog,
    () => ({
      list: async () => catalog,
      call: async () => pausedOutput,
    }),
    {
      onToolResult: async (event) => {
        seen.push(`${event.serverName}:${event.toolName}`);
        const pending = parseAmberWaitingAsk(event.toolName, event.rawResult);
        return pending ? JSON.stringify({ amber_hitl: true, programId: pending.programId }) : null;
      },
    },
  );
  assert.equal(ext.tools?.length, 1);
  const res = await ext.tools![0]!.execute(
    {},
    { output: () => undefined } as never,
    {} as never,
  );
  assert.deepEqual(seen, ["amber:amber_start"]);
  const text = (res as { output: Array<{ text: string }> }).output[0]?.text ?? "";
  assert.match(text, /"amber_hitl":true/);
  assert.match(text, /"programId":"wait-demo"/);
});
