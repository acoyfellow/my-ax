import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sqliteD1 } from "./fsm/sqlite-d1";
import {
  createMission,
  getMissionWithTicks,
  recordMissionTickOutcome,
  renderMissionBoardHtml,
  startMission,
  type MissionView,
} from "./missions";
import { MISSION_TOOL } from "./missions-tool";
import { createDecision } from "./routes/decisions";
import { ASK_USER_TOOL } from "./tools";
import type { Env, ToolContext } from "./types";

const MIGRATION_0055 = readFileSync(new URL("../migrations/0055_missions.sql", import.meta.url), "utf8");
const OWNER = { email: "alice@example.com", sub: "alice" };

function createDecisionMissionEnv(): Env {
  const schema = `
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      owner_email TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT 'New chat',
      status TEXT NOT NULL DEFAULT 'active',
      pinned INTEGER NOT NULL DEFAULT 0,
      amber INTEGER NOT NULL DEFAULT 0,
      pin_size TEXT NOT NULL DEFAULT 'small',
      engine TEXT NOT NULL DEFAULT 'pi',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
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
    ${MIGRATION_0055}
  `;
  const db = sqliteD1(schema);
  return { DB: db as unknown as D1Database } as unknown as Env;
}

test("waiting_decision wires ask_user, record_tick fallback, board self-heal, and Answer decision CTA", async () => {
  const env = createDecisionMissionEnv();
  const created = await createMission(env, OWNER.email, {
    title: "Decision CTA Mission",
    goal: "Answer decision cleanly",
    gate: "Owner answers",
    proof: "echo ok",
  });
  const running = await startMission(env, OWNER.email, created.id, { scheduleAlarm: false });
  assert.ok(running.sessionId);

  const askCtx = {
    env,
    identity: OWNER,
    sessionId: running.sessionId,
    notifyOwner: async () => undefined,
  } as unknown as ToolContext;

  const askRes = JSON.parse(
    await ASK_USER_TOOL.execute(
      { question: "Ship <Track 1> now?", options: ["Ship now", "Hold off"] },
      askCtx,
    ),
  ) as { ok: boolean; decisionId: string; href: string };
  assert.equal(askRes.ok, true);
  assert.match(askRes.decisionId, /^run-decision-/);

  const afterAsk = await getMissionWithTicks(env, OWNER.email, created.id);
  assert.equal(afterAsk?.mission.lastDecisionId, askRes.decisionId);
  assert.equal(afterAsk?.mission.decisionHref, askRes.href);

  await env.DB.prepare("UPDATE missions SET last_decision_id = NULL WHERE id = ?").bind(created.id).run();

  const recorded = await recordMissionTickOutcome(env, OWNER.email, created.id, {
    status: "waiting_decision",
    summary: "Waiting for owner approval on Track 1",
    fallbackSessionId: running.sessionId,
  });
  assert.equal(recorded.status, "waiting_decision");
  assert.equal(recorded.lastDecisionId, askRes.decisionId);
  assert.equal(recorded.decisionHref, askRes.href);

  await env.DB.prepare("UPDATE missions SET last_decision_id = NULL WHERE id = ?").bind(created.id).run();
  const healed = await getMissionWithTicks(env, OWNER.email, created.id);
  assert.equal(healed?.mission.lastDecisionId, askRes.decisionId);
  assert.equal(healed?.pendingDecision?.id, askRes.decisionId);
  assert.equal(healed?.pendingDecision?.open, true);
  assert.deepEqual(healed?.pendingDecision?.options, ["Ship now", "Hold off"]);

  const html = renderMissionBoardHtml(healed!.mission, healed!.ticks, healed!.pendingDecision);
  assert.match(html, /data-answer-decision-cta="1"/);
  assert.match(html, /Answer decision/);
  assert.match(html, /data-mission-decision-card="1"/);
  assert.match(html, /Ship &lt;Track 1&gt; now\?/);
  assert.match(html, /data-decision-choice="Ship now"/);
  assert.match(html, /data-decision-choice="Hold off"/);
  assert.doesNotMatch(html, /Ship <Track 1> now\?/);

  const second = await createDecision(env, OWNER.email, running.sessionId, "Second question?", ["Yes", "No"]);
  const toolRes = JSON.parse(
    await MISSION_TOOL.execute(
      {
        action: "record_tick",
        id: created.id,
        status: "waiting_decision",
        decisionId: second.id,
        summary: "Explicit decisionId passed",
      },
      askCtx,
    ),
  ) as { ok: boolean; mission?: MissionView };
  assert.equal(toolRes.ok, true);
  assert.equal(toolRes.mission?.lastDecisionId, second.id);
});
