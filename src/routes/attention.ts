import type { Hono } from "hono";
import { markAttentionSeen } from "../fsm/attention-item";
import { dismissAllAttention, type AttentionStoreDb } from "../domain/Attention/Attention.store";
import type { AppEnv } from "../app-env";
import type { ApiResponse } from "../types";

interface AttentionRow {
  id: string;
  session_id: string | null;
  kind: string;
  title: string;
  body: string;
  href: string;
  created_at: string;
  seen_at: string | null;
}

function owner(c: any): string {
  return c.get("identity").email.toLowerCase();
}

type AttentionKindSummary = { kind: string; unread: number; latest_at: string | null };
type AttentionSessionSummary = { session_id: string | null; unread: number; latest_at: string | null };

export function summarizeAttentionItems(items: AttentionRow[]) {
  const unreadItems = items.filter((item) => item.seen_at === null);
  const byKind = new Map<string, { kind: string; unread: number; latest_at: string | null }>();
  const bySession = new Map<string, { session_id: string | null; unread: number; latest_at: string | null }>();
  for (const item of unreadItems) {
    const kind = item.kind || "unknown";
    const kindSummary = byKind.get(kind) ?? { kind, unread: 0, latest_at: null };
    kindSummary.unread += 1;
    kindSummary.latest_at = !kindSummary.latest_at || item.created_at > kindSummary.latest_at ? item.created_at : kindSummary.latest_at;
    byKind.set(kind, kindSummary);

    const sessionKey = item.session_id ?? "__none__";
    const sessionSummary = bySession.get(sessionKey) ?? { session_id: item.session_id, unread: 0, latest_at: null };
    sessionSummary.unread += 1;
    sessionSummary.latest_at = !sessionSummary.latest_at || item.created_at > sessionSummary.latest_at ? item.created_at : sessionSummary.latest_at;
    bySession.set(sessionKey, sessionSummary);
  }
  const sortSummary = <T extends { unread: number; latest_at: string | null }>(values: T[]) => values.sort((a, b) => b.unread - a.unread || String(b.latest_at ?? "").localeCompare(String(a.latest_at ?? "")));
  return {
    byKind: sortSummary([...byKind.values()]),
    bySession: sortSummary([...bySession.values()]).slice(0, 10),
  };
}

export function parseAttentionKindSummaryRows(rows: Array<{ kind: string | null; unread: number; latest_at: string | null }>): AttentionKindSummary[] {
  return rows.map((row) => ({ kind: row.kind || "unknown", unread: Number(row.unread ?? 0), latest_at: row.latest_at ?? null }));
}

export function parseAttentionSessionSummaryRows(rows: Array<{ session_id: string | null; unread: number; latest_at: string | null }>): AttentionSessionSummary[] {
  return rows.map((row) => ({ session_id: row.session_id ?? null, unread: Number(row.unread ?? 0), latest_at: row.latest_at ?? null }));
}

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[char] ?? char);
}

export function formatRenderedAttentionViewSummary(total: unknown, shown: unknown): string {
  return `${Math.max(0, Number(total ?? 0) || 0)} matching items · showing ${Math.max(0, Number(shown ?? 0) || 0)}`;
}

export function formatRenderedAttentionKindSummary(rows: Array<{ kind: string; count: unknown }>): string {
  const links = rows.map((row) => `<a class="button outline" href="/attention?kind=${encodeURIComponent(row.kind)}"><strong>${Math.max(0, Number(row.count ?? 0) || 0)}</strong> ${escapeHtml(row.kind)}</a>`).join("");
  return `<nav class="actions" data-attention-kind-summary>${links || `<span class="button outline" data-attention-kind-summary-empty>0 unread groups</span>`}</nav>`;
}

export function formatRenderedAttentionSessionSummary(rows: Array<{ sessionId: string; count: unknown }>): string {
  const links = rows.map((row) => `<a class="button outline" href="/attention?sessionId=${encodeURIComponent(row.sessionId)}"><strong>${Math.max(0, Number(row.count ?? 0) || 0)}</strong> session ${escapeHtml(row.sessionId.slice(0, 8))}</a>`).join("");
  return `<nav class="actions" data-attention-session-summary>${links || `<span class="button outline" data-attention-session-summary-empty>0 unread sessions</span>`}</nav>`;
}

export function normalizeRenderedAttentionSourceHref(href: unknown): string {
  const value = String(href ?? "").trim();
  // Only allow root-relative paths. Reject protocol-relative "//host" AND
  // "/\\host" — browsers normalize the backslash so /\evil.example resolves to
  // a cross-origin URL, defeating the internal-path guard (open redirect).
  return value.startsWith("/") && value[1] !== "/" && value[1] !== "\\" ? value : "/";
}

export function formatRenderedAttentionListItem(item: { id: string; kind: string | null; title: string; body: string; href: string | null; created_at: string }): string {
  return `<li class="card" data-attention-list-item="${escapeHtml(item.id)}"><div class="meta">${escapeHtml(item.kind || "attention")} · ${escapeHtml(item.created_at)}</div><h2>${escapeHtml(item.title)}</h2><p>${escapeHtml(item.body)}</p><p><a class="button" href="${escapeHtml(normalizeRenderedAttentionSourceHref(item.href))}" data-attention-source-href="${escapeHtml(normalizeRenderedAttentionSourceHref(item.href))}">Open source</a> <code>${escapeHtml(item.id)}</code></p></li>`;
}

export function formatRenderedAttentionFilterLabel(query: { kind: string | null; sessionId: string | null }): string {
  const parts = [query.kind ? `kind: ${query.kind}` : null, query.sessionId ? `session: ${query.sessionId}` : null].filter(Boolean);
  return parts.length ? ` · ${escapeHtml(parts.join(" · "))}` : "";
}

export function formatRenderedAttentionEmptyList(): string {
  return `<li class="card muted" data-attention-empty>Nothing needs you in this Attention view.</li>`;
}

export function formatRenderedAttentionErrorList(message: string): string {
  return `<li class="card muted" data-attention-error>${escapeHtml(message)}</li>`;
}

export function formatRenderedAttentionApiReceiptHref(query: { kind: string | null; sessionId: string | null }): string {
  const params = new URLSearchParams();
  if (query.kind) params.set("kind", query.kind);
  if (query.sessionId) params.set("sessionId", query.sessionId);
  const suffix = params.toString();
  return suffix ? `/api/attention?${suffix}` : "/api/attention";
}

export function formatRenderedAttentionReturnHref(query: { kind: string | null; sessionId: string | null }): string {
  return formatRenderedAttentionApiReceiptHref(query).replace("/api/attention", "/attention");
}

export function formatRenderedAttentionSeenForm(query: { kind: string | null; sessionId: string | null }): string {
  const hidden = [
    query.kind ? `<input type="hidden" name="kind" value="${escapeHtml(query.kind)}">` : "",
    query.sessionId ? `<input type="hidden" name="sessionId" value="${escapeHtml(query.sessionId)}">` : "",
  ].join("");
  return `<form method="post" action="/attention/seen" data-attention-seen-form>${hidden}<button class="button" type="submit">Mark this view seen</button></form>`;
}

export function formatRenderedAttentionPageHtml(input: { unread: unknown; total: unknown; shown: number; filterLabel: string; summary: string; list: string; apiReceiptHref: string; seenForm?: string }): string {
  const apiReceiptHref = escapeHtml(input.apiReceiptHref);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Attention · My AX</title><link rel="stylesheet" href="/static/styles.css"><style>body{margin:0;background:var(--color-bg,#151514);color:var(--color-fg,#f7f9fb);font-family:var(--font-sans,"Inter",system-ui,sans-serif);font-size:14px;line-height:1.5}.wrap{max-width:900px;margin:0 auto;padding:24px}.hero,.card{border:1px solid var(--color-line,rgb(255 255 255 / 0.11));background:var(--color-bg-alt,#1e1e1c);border-radius:12px;padding:16px}.hero{display:flex;justify-content:space-between;gap:16px;align-items:start;margin-bottom:16px}a{color:var(--color-brand,#f6821f)}.hero a:not(.button){display:inline-flex;align-items:center;min-height:24px}.muted,.meta,code{color:var(--color-fg-mut,#b5b2ab)}code{font-family:var(--font-mono,"Obel Mono",monospace);font-size:0.9em}ol{list-style:none;padding:0;margin:0;display:grid;gap:12px}.button{display:inline-flex;align-items:center;gap:6px;border-radius:8px;background:var(--color-fg,#f7f9fb);color:var(--color-bg,#151514);text-decoration:none;font-weight:500;padding:8px 13px;font-size:14px;line-height:1;border:0;cursor:pointer}.button:hover{opacity:0.88}.outline{border:1px solid var(--color-line,rgb(255 255 255 / 0.11));background:var(--color-bg-alt,#1e1e1c);color:var(--color-fg,#f7f9fb)}.outline:hover{opacity:1;border-color:var(--color-line-strong,rgb(255 255 255 / 0.24));background:var(--color-surface-2,rgb(255 255 255 / 0.07))}.actions{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0 16px;align-items:center}h1{margin:.25rem 0 0;font-size:24px;font-weight:600;line-height:1.25}h2{font-size:16px;font-weight:600;margin:.35rem 0}.meta{font-size:12px;font-weight:500;font-variant-numeric:tabular-nums}p{line-height:1.55}</style></head><body><main class="wrap" data-attention-page><section class="hero"><div><a href="/">← Back to Check-in</a><h1>Attention</h1><p class="muted">${Number(input.unread ?? 0)} unread${input.filterLabel}</p><p class="muted" data-attention-view-summary>${formatRenderedAttentionViewSummary(input.total, input.shown)}</p></div><a href="${apiReceiptHref}" class="button" data-attention-api-receipt-href="${apiReceiptHref}">API receipt</a></section>${input.summary}<nav class="actions" data-attention-next-actions><a class="button outline" href="/">Back to Check-in</a><a class="button outline" href="/attention">View all attention</a><a class="button outline" href="${apiReceiptHref}" data-attention-api-receipt-href="${apiReceiptHref}">API receipt</a>${input.seenForm ?? ""}</nav><ol>${input.list}</ol></main></body></html>`;
}

export function parseAttentionListQuery(url: URL) {
  const kind = url.searchParams.get("kind")?.trim() || null;
  const sessionParam = url.searchParams.get("sessionId")?.trim() || null;
  const sessionId = sessionParam && /^[0-9a-f-]{36}$/i.test(sessionParam) ? sessionParam : null;
  return { kind, sessionId, invalidSessionId: sessionParam !== null && sessionId === null ? sessionParam : null };
}

export function buildAttentionListFilter(ownerEmail: string, query: { kind: string | null; sessionId: string | null }) {
  const filters: string[] = [];
  const bindValues: string[] = [ownerEmail];
  if (query.kind) {
    filters.push("kind = ?");
    bindValues.push(query.kind);
  }
  if (query.sessionId) {
    filters.push("session_id = ?");
    bindValues.push(query.sessionId);
  }
  return { filterSql: filters.length ? ` AND ${filters.join(" AND ")}` : "", bindValues };
}

export function normalizeAttentionSeenIds(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  return [...new Set(ids.filter((id): id is string => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id)))].slice(0, 50);
}

export function normalizeAttentionDismissalTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  return [...new Set(tags.filter((tag): tag is string => typeof tag === "string" && tag.length > 0 && tag.length <= 256))].slice(0, 50);
}

async function queueAttentionDismissals(c: { env: AppEnv["Bindings"] }, email: string, tags: string[]): Promise<void> {
  if (!tags.length) return;
  const values = tags.map(() => "(?, ?, datetime('now'))").join(",");
  await c.env.DB.prepare(`INSERT OR IGNORE INTO push_dismissals(owner_email, tag, created_at) VALUES ${values}`)
    .bind(...tags.flatMap((tag) => [email, tag])).run();
}

export function registerAttentionRoutes(app: Hono<AppEnv>) {
  app.post("/attention/seen", async (c) => {
    const origin = c.req.header("origin");
    const url = new URL(c.req.url);
    if (origin && origin !== url.origin) {
      return c.text("forbidden", 403);
    }
    const email = owner(c);
    const form = await c.req.formData();
    const params = new URLSearchParams();
    const kind = String(form.get("kind") ?? "").trim();
    const sessionId = String(form.get("sessionId") ?? "").trim();
    if (kind) params.set("kind", kind);
    if (sessionId) params.set("sessionId", sessionId);
    const query = parseAttentionListQuery(new URL(`/attention?${params.toString()}`, url.origin));
    if (query.invalidSessionId) {
      return c.redirect(`/attention?sessionId=${encodeURIComponent(query.invalidSessionId)}`, 303);
    }
    const { filterSql, bindValues } = buildAttentionListFilter(email, query);
    const pending = await c.env.DB.prepare(`SELECT COALESCE(notification_tag, id) AS tag FROM attention_items WHERE owner_email = ? AND seen_at IS NULL${filterSql}`)
      .bind(...bindValues).all<{ tag: string }>();
    await markAttentionSeen(c.env.DB, email, { filterSql, filterBinds: bindValues.slice(1) });
    await queueAttentionDismissals(c, email, normalizeAttentionDismissalTags((pending.results ?? []).map((row) => row.tag)));
    const redirectTo = formatRenderedAttentionReturnHref(query);
    return c.redirect(redirectTo, 303);
  });

  app.get("/attention", async (c) => {
    const email = owner(c);
    const query = parseAttentionListQuery(new URL(c.req.url));
    if (query.invalidSessionId) {
      const list = formatRenderedAttentionErrorList(`Unsupported sessionId: ${query.invalidSessionId}`);
      return c.html(formatRenderedAttentionPageHtml({ unread: 0, total: 0, shown: 0, filterLabel: " · filter rejected", summary: "", list, apiReceiptHref: "/api/attention" }), 400);
    }
    const { filterSql, bindValues } = buildAttentionListFilter(email, query);
    const [items, unread, total, kindRows, sessionRows] = await Promise.all([
      c.env.DB.prepare(`SELECT id, session_id, kind, title, body, href, created_at, seen_at FROM attention_items WHERE owner_email = ?${filterSql} ORDER BY created_at DESC LIMIT 50`).bind(...bindValues).all(),
      c.env.DB.prepare(`SELECT COUNT(*) AS count FROM attention_items WHERE owner_email = ? AND seen_at IS NULL${filterSql}`).bind(...bindValues).first<{ count: number }>(),
      c.env.DB.prepare(`SELECT COUNT(*) AS count FROM attention_items WHERE owner_email = ?${filterSql}`).bind(...bindValues).first<{ count: number }>(),
      c.env.DB.prepare("SELECT COALESCE(kind, 'attention') AS kind, COUNT(*) AS count FROM attention_items WHERE owner_email = ? AND seen_at IS NULL GROUP BY COALESCE(kind, 'attention') ORDER BY count DESC, kind ASC LIMIT 8").bind(email).all<{ kind: string; count: number }>(),
      c.env.DB.prepare("SELECT session_id AS sessionId, COUNT(*) AS count FROM attention_items WHERE owner_email = ? AND seen_at IS NULL AND session_id IS NOT NULL GROUP BY session_id ORDER BY count DESC, session_id ASC LIMIT 8").bind(email).all<{ sessionId: string; count: number }>(),
    ]);
    const rows = (items.results ?? []) as Array<{ id: string; kind: string | null; title: string; body: string; href: string; created_at: string }>;
    const summary = `${formatRenderedAttentionKindSummary(kindRows.results ?? [])}${formatRenderedAttentionSessionSummary(sessionRows.results ?? [])}`;
    const list = rows.length ? rows.map(formatRenderedAttentionListItem).join("") : formatRenderedAttentionEmptyList();
    const filterLabel = formatRenderedAttentionFilterLabel(query);
    const apiReceiptHref = formatRenderedAttentionApiReceiptHref(query);
    return c.html(formatRenderedAttentionPageHtml({ unread: unread?.count, total: total?.count, shown: rows.length, filterLabel, summary, list, apiReceiptHref, seenForm: formatRenderedAttentionSeenForm(query) }));
  });

  app.get("/api/attention", async (c) => {
    const email = owner(c);
    const query = parseAttentionListQuery(new URL(c.req.url));
    if (query.invalidSessionId) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_ATTENTION_SESSION", message: `unsupported sessionId: ${query.invalidSessionId}` }, next_actions: [] }, 400);
    }
    const { filterSql, bindValues } = buildAttentionListFilter(email, query);
    const [items, unread, kindSummary, sessionSummary] = await Promise.all([
      c.env.DB.prepare(`SELECT id, session_id, kind, title, body, href, created_at, seen_at
        FROM attention_items WHERE owner_email = ?${filterSql} ORDER BY created_at DESC LIMIT 20`).bind(...bindValues).all<AttentionRow>(),
      c.env.DB.prepare(`SELECT COUNT(*) AS count FROM attention_items WHERE owner_email = ? AND seen_at IS NULL${filterSql}`).bind(...bindValues).first<{ count: number }>(),
      c.env.DB.prepare(`SELECT kind, COUNT(*) AS unread, MAX(created_at) AS latest_at
        FROM attention_items WHERE owner_email = ? AND seen_at IS NULL${filterSql}
        GROUP BY kind ORDER BY unread DESC, latest_at DESC LIMIT 20`).bind(...bindValues).all<{ kind: string | null; unread: number; latest_at: string | null }>(),
      c.env.DB.prepare(`SELECT session_id, COUNT(*) AS unread, MAX(created_at) AS latest_at
        FROM attention_items WHERE owner_email = ? AND seen_at IS NULL${filterSql}
        GROUP BY session_id ORDER BY unread DESC, latest_at DESC LIMIT 10`).bind(...bindValues).all<{ session_id: string | null; unread: number; latest_at: string | null }>(),
    ]);
    const rows = items.results ?? [];
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: {
      unread: Number(unread?.count ?? 0),
      items: rows,
      filter: { kind: query.kind, sessionId: query.sessionId },
      summary: {
        byKind: parseAttentionKindSummaryRows(kindSummary.results ?? []),
        bySession: parseAttentionSessionSummaryRows(sessionSummary.results ?? []),
        sample: summarizeAttentionItems(rows),
      },
    }, next_actions: [] });
  });

  app.get("/api/attention/:id", async (c) => {
    const email = owner(c);
    const id = c.req.param("id");
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_ATTENTION_ID", message: "unsupported notification id" }, next_actions: [] }, 400);
    }
    const item = await c.env.DB.prepare(`SELECT id, session_id, kind, title, body, href, created_at, seen_at
      FROM attention_items WHERE owner_email = ? AND id = ?`).bind(email, id).first<AttentionRow>();
    if (!item) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "ATTENTION_NOT_FOUND", message: "notification not found" }, next_actions: [] }, 404);
    }
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { item }, next_actions: [] });
  });

  app.delete("/api/attention", async (c) => {
    const email = owner(c);
    const deleted = await dismissAllAttention(c.env.DB as unknown as AttentionStoreDb, email);
    return c.json<ApiResponse>({
      ok: true,
      command: c.req.path,
      result: { deleted, unread: 0, items: [] },
      next_actions: [],
    });
  });

  app.post("/api/attention/seen", async (c) => {
    const email = owner(c);
    const body: { ids?: string[] } = await c.req.json<{ ids?: string[] }>().catch(() => ({}));
    const hasExplicitIds = Array.isArray(body.ids);
    const ids = normalizeAttentionSeenIds(body.ids);
    let seen = 0;
    if (ids.length) {
      seen = await markAttentionSeen(c.env.DB, email, { ids });
    } else if (!hasExplicitIds) {
      seen = await markAttentionSeen(c.env.DB, email);
    }
    const unread = await c.env.DB.prepare("SELECT COUNT(*) AS count FROM attention_items WHERE owner_email = ? AND seen_at IS NULL").bind(email).first<{ count: number }>();
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { seen, unread: Number(unread?.count ?? 0) }, next_actions: [] });
  });
}
