export type ConversationSearchOptions = {
  limit?: number;
  sort?: "relevance" | "recent";
  since?: string;
  until?: string;
  sessionId?: string;
  offset?: number;
};

export type ConversationSearchQuery = { sql: string; params: Array<string | number> } | null;

function normalizeTimestamp(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

export function buildConversationSearchQuery(query: string, ownerEmail: string, options: ConversationSearchOptions = {}): ConversationSearchQuery {
  const tokens = (query.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []).slice(0, 24);
  if (!tokens.length) return null;
  const ftsQuery = tokens.map((token) => `"${token}"`).join(" ");
  const params: Array<string | number> = [ftsQuery, ownerEmail.toLowerCase()];
  const filters: string[] = [];
  const since = normalizeTimestamp(options.since);
  const until = normalizeTimestamp(options.until);
  if (since) { filters.push("e.ts >= ?"); params.push(since); }
  if (until) { filters.push("e.ts <= ?"); params.push(until); }
  const sessionId = typeof options.sessionId === "string" ? options.sessionId.trim() : "";
  if (sessionId) { filters.push("e.session_id = ?"); params.push(sessionId); }
  const recent = options.sort === "recent";
  params.push(Math.max(1, Math.min(options.limit ?? 20, 100)));
  const offset = Math.max(0, Math.floor(Number(options.offset) || 0));
  params.push(offset, ftsQuery);
  const where = ["conversation_entries_fts MATCH ?", "e.owner_email = ?", ...filters].join(" AND ");
  // CROSS JOIN pins the plan: run the text match once, then look rows up by id.
  // With a plain JOIN and a date filter, SQLite walks the date index and runs the
  // whole text match again for every row, which burns D1's 30 s CPU limit and
  // resets the database for every other request. Snippets are cut only for the page.
  const matched = `SELECT e.id, e.session_id, e.owner_email, e.ts, e.role, ${recent ? "0" : "bm25(conversation_entries_fts)"} AS score FROM conversation_entries_fts CROSS JOIN conversation_entries e ON e.id = conversation_entries_fts.rowid WHERE ${where} ORDER BY ${recent ? "e.ts DESC" : "bm25(conversation_entries_fts)"}, e.id LIMIT ? OFFSET ?`;
  return {
    sql: `WITH matched AS MATERIALIZED (${matched}) SELECT m.id AS entryId, m.session_id AS sessionId, s.name AS sessionName, m.ts, m.role, snippet(conversation_entries_fts, 0, '<<', '>>', '…', 24) AS snippet FROM matched m CROSS JOIN conversation_entries_fts ON conversation_entries_fts.rowid = m.id AND conversation_entries_fts MATCH ? LEFT JOIN sessions s ON s.id = m.session_id AND s.owner_email = m.owner_email ORDER BY ${recent ? "m.ts DESC" : "m.score"}, m.id`,
    params,
  };
}
