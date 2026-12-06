import { Clock, Effect, Layer } from "effect";
import {
  costSummary,
  costSummaryWindow,
  cycleCostPoint,
  type CostSummary,
  type CostSummaryModelRow,
  type CostSummaryTotalsRow,
  type CycleCostInput,
  type CycleCostPoint,
  type CycleCostRow,
} from "./cycle-costs";
import { Database, databaseLayer, type DatabaseBinding, type DatabaseError } from "./effect/database";
import { IdGenerator, idGeneratorLive } from "./effect/id-generator";

export function cycleCostLayer(database: DatabaseBinding) {
  return Layer.mergeAll(databaseLayer(database), idGeneratorLive);
}

function owner(ownerEmail: string): string {
  return ownerEmail.toLowerCase();
}

export function nextCycleIndex(
  ownerEmail: string,
  sessionOrRunId: string,
): Effect.Effect<number, DatabaseError, Database> {
  return Effect.gen(function* () {
    const database = yield* Database;
    const row = yield* database.first<{ next: number }>(
      "SELECT COALESCE(MAX(cycle_index), -1) + 1 AS next FROM cycle_costs WHERE owner_email = ? AND session_or_run_id = ?",
      [owner(ownerEmail), sessionOrRunId],
    );
    return row?.next ?? 0;
  });
}

export function recordCycleCost(
  input: CycleCostInput,
): Effect.Effect<{ id: string }, DatabaseError, Database | IdGenerator> {
  return Effect.gen(function* () {
    const database = yield* Database;
    const ids = yield* IdGenerator;
    const id = yield* ids.next;
    const ts = input.ts ?? new Date(yield* Clock.currentTimeMillis).toISOString();
    yield* database.run(
      `INSERT INTO cycle_costs (id, owner_email, session_or_run_id, cycle_index, ts, model, finish_reason, input_tokens, output_tokens, total_tokens, usage_basis, recipes_used_json, recipes_saved_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        owner(input.ownerEmail),
        input.sessionOrRunId,
        input.cycleIndex,
        ts,
        input.model ?? null,
        input.finishReason ?? null,
        input.usage.inputTokens,
        input.usage.outputTokens,
        input.usage.totalTokens,
        input.usage.basis,
        JSON.stringify(input.recipesUsed ?? []),
        JSON.stringify(input.recipesSaved ?? []),
      ],
    );
    return { id };
  });
}

export function readCycleCostSeries(
  ownerEmail: string,
  sessionOrRunId: string,
): Effect.Effect<CycleCostPoint[], DatabaseError, Database> {
  return Effect.gen(function* () {
    const database = yield* Database;
    const rows = yield* database.all<CycleCostRow>(
      "SELECT * FROM cycle_costs WHERE owner_email = ? AND session_or_run_id = ? ORDER BY cycle_index ASC, ts ASC",
      [owner(ownerEmail), sessionOrRunId],
    );
    if (rows.length > 0) return rows.map(cycleCostPoint);
    const spans = yield* database
      .all<{
        span_id: string;
        chat_id: string;
        started_ms: number;
        model: string | null;
        status: string;
        input_tokens: number | null;
        output_tokens: number | null;
        cache_read_tokens: number | null;
        cache_write_tokens: number | null;
      }>(
        `SELECT span_id, chat_id, started_ms, model, status, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens
         FROM pi_spans
         WHERE owner_email = ? AND chat_id = ? AND name = 'pi.ai.request'
         ORDER BY started_ms ASC`,
        [owner(ownerEmail), sessionOrRunId],
      )
      .pipe(Effect.catch((err) => (String(err.cause).includes("no such table") ? Effect.succeed([]) : Effect.fail(err))));
    return spans.map((span, idx) => {
      const inputTokens = (span.input_tokens ?? 0) + (span.cache_read_tokens ?? 0) + (span.cache_write_tokens ?? 0);
      const outputTokens = span.output_tokens ?? 0;
      return {
        id: span.span_id,
        sessionOrRunId: span.chat_id,
        cycleIndex: idx,
        ts: new Date(span.started_ms).toISOString(),
        model: span.model,
        finishReason: span.status,
        inputTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens,
        usageBasis: "pi_spans",
        recipesUsed: [],
        recipesSaved: [],
      };
    });
  });
}

export function readCostSummary(
  ownerEmail: string,
  labelFor: (model: string) => string | undefined,
): Effect.Effect<CostSummary, DatabaseError, Database> {
  return Effect.gen(function* () {
    const database = yield* Database;
    const nowMillis = yield* Clock.currentTimeMillis;
    const window = costSummaryWindow(nowMillis);
    const email = owner(ownerEmail);
    const todayStartMs = Date.parse(window.todayStart);
    const weekStartMs = Date.parse(window.weekStart);

    const legacyTotals = yield* database.first<CostSummaryTotalsRow>(
      `SELECT
         COALESCE(SUM(CASE WHEN ts >= ? THEN total_tokens END), 0) AS today_tokens,
         COALESCE(SUM(total_tokens), 0) AS week_tokens,
         COUNT(*) AS cycles,
         COUNT(DISTINCT session_or_run_id) AS sessions
       FROM cycle_costs
       WHERE owner_email = ? AND ts >= ?`,
      [window.todayStart, email, window.weekStart],
    );
    const legacyModels = yield* database.all<CostSummaryModelRow>(
      `SELECT model, COALESCE(SUM(total_tokens), 0) AS tokens, COUNT(*) AS cycles
       FROM cycle_costs
       WHERE owner_email = ? AND ts >= ?
       GROUP BY model
       ORDER BY tokens DESC, model ASC`,
      [email, window.weekStart],
    );

    const ignoreMissingTable = <T>(fallback: T) =>
      Effect.catch((err: DatabaseError) => (String(err.cause).includes("no such table") ? Effect.succeed(fallback) : Effect.fail(err)));

    const piTotals = yield* database
      .first<CostSummaryTotalsRow>(
        `SELECT
           COALESCE(SUM(CASE WHEN started_ms >= ? THEN COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0) + COALESCE(cache_read_tokens, 0) + COALESCE(cache_write_tokens, 0) END), 0) AS today_tokens,
           COALESCE(SUM(COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0) + COALESCE(cache_read_tokens, 0) + COALESCE(cache_write_tokens, 0)), 0) AS week_tokens,
           COUNT(*) AS cycles,
           COUNT(DISTINCT chat_id) AS sessions
         FROM pi_spans
         WHERE owner_email = ? AND name = 'pi.ai.request' AND started_ms >= ?`,
        [todayStartMs, email, weekStartMs],
      )
      .pipe(ignoreMissingTable<CostSummaryTotalsRow | null>(null));

    const piModels = yield* database
      .all<CostSummaryModelRow>(
        `SELECT
           model,
           COALESCE(SUM(COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0) + COALESCE(cache_read_tokens, 0) + COALESCE(cache_write_tokens, 0)), 0) AS tokens,
           COUNT(*) AS cycles
         FROM pi_spans
         WHERE owner_email = ? AND name = 'pi.ai.request' AND started_ms >= ?
         GROUP BY model
         ORDER BY tokens DESC, model ASC`,
        [email, weekStartMs],
      )
      .pipe(ignoreMissingTable<CostSummaryModelRow[]>([]));

    const mergedTotals: CostSummaryTotalsRow = {
      today_tokens: Number(legacyTotals?.today_tokens ?? 0) + Number(piTotals?.today_tokens ?? 0),
      week_tokens: Number(legacyTotals?.week_tokens ?? 0) + Number(piTotals?.week_tokens ?? 0),
      cycles: Number(legacyTotals?.cycles ?? 0) + Number(piTotals?.cycles ?? 0),
      sessions: Number(legacyTotals?.sessions ?? 0) + Number(piTotals?.sessions ?? 0),
    };

    const byModel = new Map<string | null, { tokens: number; cycles: number }>();
    for (const row of [...legacyModels, ...piModels]) {
      const key = row.model ?? null;
      const prev = byModel.get(key) ?? { tokens: 0, cycles: 0 };
      byModel.set(key, {
        tokens: prev.tokens + Number(row.tokens ?? 0),
        cycles: prev.cycles + Number(row.cycles ?? 0),
      });
    }
    const mergedModels: CostSummaryModelRow[] = [...byModel.entries()]
      .map(([model, v]) => ({ model, tokens: v.tokens, cycles: v.cycles }))
      .sort((a, b) => Number(b.tokens ?? 0) - Number(a.tokens ?? 0) || (a.model ?? "").localeCompare(b.model ?? ""));

    return costSummary(window, mergedTotals, mergedModels, labelFor);
  });
}
