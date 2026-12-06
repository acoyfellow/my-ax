import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../app-env";
import { sqliteD1 } from "../fsm/sqlite-d1";
import { registerCostSeriesRoutes } from "./cost-series";

const cycleSchema = readFileSync(new URL("../../migrations/0013_cycle_cost.sql", import.meta.url), "utf8");
const spansSchema = readFileSync(new URL("../../migrations/0049_pi_spans.sql", import.meta.url), "utf8");
const HOUR = 60 * 60 * 1000;

function appFor(email: string, database: ReturnType<typeof sqliteD1>) {
  const app = new Hono<AppEnv>();
  app.use("/api/*", async (c, next) => { c.set("identity", { email, sub: email } as never); await next(); });
  registerCostSeriesRoutes(app);
  return (path: string) => app.request(path, {}, { DB: database } as never);
}

test("cost summary aggregates pi_spans ai requests per owner and separates today from the 7-day window", async () => {
  const database = sqliteD1(`${cycleSchema}\n${spansSchema}`);
  const owner = "owner@example.com";
  const now = Date.now();
  const sinceMidnight = now - Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());

  database.raw
    .prepare(
      `INSERT INTO pi_spans (span_id, trace_id, owner_email, chat_id, source, name, model, status, started_ms, dur_ms, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
       VALUES (?, 't1', ?, ?, 'my-ax', ?, ?, 'ok', ?, 120, ?, ?, ?, ?)`,
    )
    .run("sp1", owner, "pi-chat-1", "pi.ai.request", "gemini-4-neon", now - Math.min(1000, sinceMidnight / 2), 100, 50, 1000, 200);
  database.raw
    .prepare(
      `INSERT INTO pi_spans (span_id, trace_id, owner_email, chat_id, source, name, model, status, started_ms, dur_ms, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
       VALUES (?, 't2', ?, ?, 'my-ax', ?, ?, 'ok', ?, 90, ?, ?, ?, ?)`,
    )
    .run("sp2", owner, "pi-chat-2", "pi.ai.request", "claude-opus-5-5", now - sinceMidnight - 2 * HOUR, 20, 30, 500, 0);
  database.raw
    .prepare(
      `INSERT INTO pi_spans (span_id, trace_id, owner_email, chat_id, source, name, model, status, started_ms, dur_ms, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
       VALUES (?, 't3', ?, ?, 'my-ax', ?, ?, 'ok', ?, 10, ?, ?, ?, ?)`,
    )
    .run("sp-non-ai", owner, "pi-chat-1", "pi.durable.phase", null, now - 500, 0, 0, 0, 0);
  database.raw
    .prepare(
      `INSERT INTO pi_spans (span_id, trace_id, owner_email, chat_id, source, name, model, status, started_ms, dur_ms, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
       VALUES (?, 't4', ?, ?, 'my-ax', ?, ?, 'ok', ?, 90, ?, ?, ?, ?)`,
    )
    .run("sp-other", "other@example.com", "pi-other", "pi.ai.request", "claude-opus-5-5", now - 500, 99999, 0, 0, 0);

  const response = await appFor(owner, database)("/api/cost-summary");
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    ok: boolean;
    result: { todayTokens: number; weekTokens: number; cycles: number; sessions: number; models: Array<{ model: string | null; label: string; tokens: number; cycles: number }> };
  };
  assert.equal(body.ok, true);
  assert.equal(body.result.todayTokens, 1350);
  assert.equal(body.result.weekTokens, 1900);
  assert.equal(body.result.cycles, 2);
  assert.equal(body.result.sessions, 2);
  assert.equal(body.result.models.length, 2);
  assert.equal(body.result.models[0].model, "gemini-4-neon");
  assert.equal(body.result.models[0].tokens, 1350);
  assert.equal(body.result.models[1].model, "claude-opus-5-5");
  assert.equal(body.result.models[1].tokens, 550);

  const seriesRes = await appFor(owner, database)("/api/cost-series?session=pi-chat-1");
  assert.equal(seriesRes.status, 200);
  const seriesBody = (await seriesRes.json()) as { ok: boolean; result: { series: Array<{ totalTokens: number; usageBasis: string }> } };
  assert.equal(seriesBody.result.series.length, 1);
  assert.equal(seriesBody.result.series[0].totalTokens, 1350);
  assert.equal(seriesBody.result.series[0].usageBasis, "pi_spans");
});
