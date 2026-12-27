// routes/decisions.ts — interactive decision widgets delivered over push.
//
// The agent calls the ask_user tool, which creates an owner-scoped decision
// (stored as a Run Receipt), pushes a deep link, and pauses for input. Tapping
// the push opens a sandboxed decision page; answering validates the choice
// server-side, records a receipt event, and injects the decision back into the
// originating Think session so the agent resumes.

import { accentVarsCss } from "../accent";
import { accentForRender } from "./accent";
import { SESSION_SQL, sessionWrite, type SessionStoreDb } from "../domain/Session/Session.store";
import { dismissRunRecord, dismissRunRecords, startRunRecord, type RunStoreDb } from "../domain/Run/Run.store";
import { applyRunEvent } from "../fsm/run-status";
import { closeOwnerNotifications, decisionNotificationTag } from "../notify";
import { markAttentionItemsSeen, type AttentionStoreDb } from "../domain/Attention/Attention.store";
import { readD1 } from "../d1-read";
import { sessionControl } from "../session-control";
import { Effect } from "effect";
import type { Hono } from "hono";
import type { AppEnv } from "../app-env";
import type { ApiResponse } from "../types";
import type { DecisionResponseStore } from "../decision-response";
import { decisionResponseLiveLayer, recordDecisionResponse } from "../decision-response-program";

import { jsonForHtml } from "../html-embed";
import { RIG_APPROVAL_EVENT } from "../rig-pipeline";

export { jsonForHtml };

const ID_RE = /^run-decision-[0-9a-f-]{36}$/i;

type ScriptLink = { id: string; token: string };

type DecisionBounds = {
  script?: ScriptLink;
  surface: "decision";
  question: string;
  options: string[];
  sessionId: string;
  parentSessionId?: string;
  missionId?: string;
  rigInstanceId?: string;
  amberProgramId?: string;
  amberCallName?: "ask" | "change";
};

export interface CreateDecisionExtra {
  script?: ScriptLink;
  parentSessionId?: string;
  missionId?: string;
  rigInstanceId?: string;
  amberProgramId?: string;
  amberCallName?: "ask" | "change";
}

export async function resumeRigWorkflow(env: Pick<AppEnv["Bindings"], "RIG_PIPELINE">, instanceId: string, choice: string): Promise<void> {
  const instance = await env.RIG_PIPELINE.get(instanceId);
  await instance.sendEvent({ type: RIG_APPROVAL_EVENT, payload: { choice, via: "push" } });
}

type DecisionDb = Pick<AppEnv["Bindings"], "DB">;

export function decisionThreadHref(sessionId: string, decisionId: string): string {
  return `/?session=${encodeURIComponent(sessionId)}&decision=${encodeURIComponent(decisionId)}`;
}

export type DecisionState = {
  id: string;
  sessionId: string;
  question: string;
  options: string[];
  state: "open" | "answered" | "replaced" | "dismissed";
  choice: string | null;
  answeredAt: string | null;
  replacedBy: string | null;
};

async function readDecisionState(env: DecisionDb, id: string, email: string): Promise<DecisionState | null> {
  const row = await env.DB.prepare("SELECT bounds_json, status FROM runs WHERE id = ? AND owner_email = ?").bind(id, email).first<{ bounds_json: string; status: string }>();
  const bounds = row ? parseBounds(row.bounds_json) : null;
  if (!row || !bounds) return null;
  const base = { id, sessionId: bounds.sessionId, question: bounds.question, options: bounds.options, choice: null, answeredAt: null, replacedBy: null };
  if (row.status === "open") return { ...base, state: "open" };
  if (row.status === "aborted") {
    const dismissed = await env.DB.prepare("SELECT ts FROM run_events WHERE run_id = ? AND owner_email = ? AND type = 'decision.dismissed' ORDER BY ts DESC LIMIT 1").bind(id, email).first<{ ts: string }>();
    if (dismissed) return { ...base, state: "dismissed", answeredAt: dismissed.ts };
    const event = await env.DB.prepare("SELECT data_json FROM run_events WHERE run_id = ? AND owner_email = ? AND type = 'decision.superseded' ORDER BY ts DESC LIMIT 1").bind(id, email).first<{ data_json: string }>();
    const replacedBy = event ? (JSON.parse(event.data_json) as { replacedBy?: string }).replacedBy ?? null : null;
    return { ...base, state: "replaced", replacedBy: replacedBy && ID_RE.test(replacedBy) ? replacedBy : null };
  }
  const event = await env.DB.prepare("SELECT ts, data_json FROM run_events WHERE run_id = ? AND owner_email = ? AND type = 'decision.answered' ORDER BY ts DESC LIMIT 1").bind(id, email).first<{ ts: string; data_json: string }>();
  const choice = event ? (JSON.parse(event.data_json) as { choice?: string }).choice ?? null : null;
  return { ...base, state: "answered", choice, answeredAt: event?.ts ?? null };
}

export function sameDecision(bounds: Pick<DecisionBounds, "question" | "options">, question: string, options: readonly string[]): boolean {
  return bounds.question === question && bounds.options.length === options.length && bounds.options.every((option, index) => option === options[index]);
}

function parseBounds(json: string): DecisionBounds | null {
  try {
    const bounds = JSON.parse(json) as DecisionBounds;
    return typeof bounds.question === "string" && Array.isArray(bounds.options) ? bounds : null;
  } catch {
    return null;
  }
}

export async function createDecision(
  env: DecisionDb,
  ownerEmail: string,
  sessionId: string,
  question: string,
  options: string[],
  extra?: CreateDecisionExtra,
) {
  const open = await env.DB.prepare("SELECT id, bounds_json FROM runs WHERE owner_email = ? AND session_id = ? AND status = 'open' AND task_summary = ? AND json_extract(bounds_json, '$.surface') = 'decision' ORDER BY created_at DESC")
    .bind(ownerEmail, sessionId, question.slice(0, 200)).all<{ id: string; bounds_json: string }>();
  const candidates = (open.results ?? []).map((row) => ({ id: row.id, bounds: parseBounds(row.bounds_json) }));
  const sameScript = (bounds: DecisionBounds | null) => bounds?.script?.id === extra?.script?.id && bounds?.script?.token === extra?.script?.token;
  const identical = candidates.find(
    (candidate) =>
      candidate.bounds &&
      sameScript(candidate.bounds) &&
      sameDecision(candidate.bounds, question, options) &&
      (candidate.bounds.amberProgramId ?? undefined) === (extra?.amberProgramId ?? undefined),
  );
  if (identical) return { id: identical.id, href: decisionThreadHref(sessionId, identical.id), reused: true };
  const id = `run-decision-${crypto.randomUUID()}`;
  const bounds: DecisionBounds = {
    surface: "decision",
    question,
    options,
    sessionId,
    ...(extra?.script ? { script: extra.script } : {}),
    ...(extra?.rigInstanceId ? { rigInstanceId: extra.rigInstanceId } : {}),
    ...(extra?.amberProgramId ? { amberProgramId: extra.amberProgramId } : {}),
    ...(extra?.amberCallName ? { amberCallName: extra.amberCallName } : {}),
  };
  await startRunRecord(env.DB as unknown as RunStoreDb, { id, ownerEmail, sessionId, status: "open", title: "Decision requested", taskSummary: question.slice(0, 200), boundsJson: JSON.stringify(bounds), createdAt: null });
  const superseded = candidates.filter((candidate) => sameScript(candidate.bounds) && candidate.bounds?.question === question).map((candidate) => candidate.id);
  for (const staleId of superseded) await supersedeDecision(env, ownerEmail, staleId, id);
  await import("../chat-policy")
    .then((mod) => mod.relayDecisionOpenedToParent(env.DB, ownerEmail, sessionId, id, question))
    .catch((error: unknown) => console.error("decision_relay_failed", { id, err: String(error) }));
  return { id, href: decisionThreadHref(sessionId, id), ...(superseded.length ? { superseded } : {}) };
}

async function supersedeDecision(env: DecisionDb, ownerEmail: string, staleId: string, replacementId: string): Promise<void> {
  if (!await applyRunEvent(env.DB, { id: staleId, ownerEmail }, "decision_superseded")) return;
  await env.DB.prepare("INSERT INTO run_events(run_id, event_id, owner_email, ts, actor_json, type, data_json, evidence_json) VALUES (?, ?, ?, ?, ?, 'decision.superseded', ?, NULL)")
    .bind(staleId, crypto.randomUUID(), ownerEmail, new Date().toISOString(), JSON.stringify({ id: "my-ax", kind: "agent", mode: "live" }), JSON.stringify({ replacedBy: replacementId })).run();
}

const APPROVAL_OPTIONS = JSON.stringify(["Allow once", "Deny"]);

/**
 * Close the older plain questions in a chat once the owner has dealt with a newer one.
 * They were hidden behind it, so leaving them open made the banner come straight back.
 * Questions that something else is waiting on (scripts, rigs, Amber, missions, approvals) stay open.
 */
export async function closeOlderQuestions(env: DecisionDb, ownerEmail: string, id: string): Promise<string[]> {
  const rows = await env.DB.prepare(
    `SELECT older.id AS id
       FROM runs newer JOIN runs older
         ON older.owner_email = newer.owner_email AND older.session_id = newer.session_id AND older.created_at < newer.created_at
      WHERE newer.id = ? AND newer.owner_email = ?
        AND older.status = 'open'
        AND json_extract(older.bounds_json, '$.surface') = 'decision'
        AND json_extract(older.bounds_json, '$.script') IS NULL
        AND json_extract(older.bounds_json, '$.rigInstanceId') IS NULL
        AND json_extract(older.bounds_json, '$.amberProgramId') IS NULL
        AND json_extract(older.bounds_json, '$.missionId') IS NULL
        AND json_extract(older.bounds_json, '$.parentSessionId') IS NULL
        AND json_extract(older.bounds_json, '$.options') != ?
      LIMIT 50`,
  ).bind(id, ownerEmail, APPROVAL_OPTIONS).all<{ id: string }>();
  const closed = (rows.results ?? []).map((row) => row.id);
  for (const olderId of closed) await supersedeDecision(env, ownerEmail, olderId, id);
  return closed;
}

async function closeOlderQuestionsQuietly(env: AppEnv["Bindings"], ownerEmail: string, id: string): Promise<void> {
  try {
    for (const olderId of await closeOlderQuestions(env, ownerEmail, id)) await settleDecisionNotifications(env, ownerEmail, olderId);
  } catch (error) {
    console.warn("decision_close_older_failed", { id, err: error instanceof Error ? error.message : String(error) });
  }
}

export type DismissOutcome = "dismissed" | "already_closed" | "not_found";

export async function dismissDecision(env: DecisionDb, ownerEmail: string, id: string): Promise<DismissOutcome> {
  const row = await env.DB.prepare("SELECT status FROM runs WHERE id = ? AND owner_email = ? AND json_extract(bounds_json, '$.surface') = 'decision'").bind(id, ownerEmail).first<{ status: string }>();
  if (!row) return "not_found";
  if (row.status !== "open") return "already_closed";
  if (!await applyRunEvent(env.DB, { id, ownerEmail }, "owner_aborted")) return "already_closed";
  await env.DB.prepare("INSERT INTO run_events(run_id, event_id, owner_email, ts, actor_json, type, data_json, evidence_json) VALUES (?, ?, ?, ?, ?, 'decision.dismissed', '{}', NULL)")
    .bind(id, crypto.randomUUID(), ownerEmail, new Date().toISOString(), JSON.stringify({ id: ownerEmail, kind: "human", mode: "live" })).run();
  return "dismissed";
}

export const DECISION_PAGE_SCRIPT = `(()=>{
  const data=JSON.parse(document.getElementById('decision-data').textContent);
  const id=data.id;const opts=data.options;
  const submit=document.getElementById('submit');const status=document.getElementById('status');let selected=-1;
  const inputs=()=>document.querySelectorAll('input[name=choice]');
  inputs().forEach(input=>input.addEventListener('change',()=>{selected=+input.value;submit.disabled=false;}));
  submit.addEventListener('click',async()=>{
    if(selected<0)return;submit.disabled=true;inputs().forEach(x=>x.disabled=true);
    status.textContent='Sending…';
    try{const r=await fetch('/api/decisions/'+encodeURIComponent(id)+'/respond',{method:'POST',credentials:'include',headers:{'content-type':'application/json'},body:JSON.stringify({choice:opts[selected]})});
    const j=await r.json();if(!r.ok)throw new Error(j&&j.error&&j.error.message||'failed');
    document.getElementById('opts').replaceChildren();submit.remove();
    const strong=document.createElement('strong');strong.textContent=opts[selected];
    status.replaceChildren('Thanks — answered ',strong,'. The agent is continuing.');}
    catch(e){status.textContent='Error: '+e.message;submit.disabled=false;inputs().forEach(x=>x.disabled=false);}
  });
})();`;

export function decisionPageCsp(nonce: string): string {
  return `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
}

export function decisionPage(id: string, question: string, options: string[], answered: string | null, sessionHref: string, nonce: string, accent?: string): string {
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
  const choices = options.map((option, index) => `<label class="choice"><input type="radio" name="choice" value="${index}"><span>${esc(option)}</span></label>`).join("");
  const closeBar = `<a class="close" href="${esc(sessionHref)}" aria-label="Close" title="Open My AX">×</a>`;
  const returnLink = `<a class="return" href="${esc(sessionHref)}">View conversation →</a>`;
  const body = answered
    ? `${closeBar}<h1>${esc(question)}</h1><p class="done">You answered: <strong>${esc(answered)}</strong></p>${returnLink}`
    : `${closeBar}<h1>${esc(question)}</h1><div id="opts">${choices}</div><button id="submit" disabled>Submit choice</button><p id="status"></p>${returnLink}`;
  const script = answered ? "" : `<script type="application/json" id="decision-data">${jsonForHtml({ id, options })}</script><script nonce="${nonce}">${DECISION_PAGE_SCRIPT}</script>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>My AX decision</title><style>@font-face{font-family:"Inter";font-style:normal;font-weight:100 900;font-display:swap;src:url("/static/fonts/inter-latin-wght.woff2") format("woff2")}:root{color-scheme:dark;--bg:#151413;--card:#1d1c1a;--fg:#f7f5f2;--mut:#b7b1a9;--line:rgb(226 215 195 / 0.14);--ink:#f6821f;--mark:#f6821f}@media (prefers-color-scheme:light){:root{color-scheme:light;--bg:#f3f1ed;--card:#fefefd;--fg:#1f1a17;--mut:#4d463f;--line:rgb(74 43 24 / 0.14);--ink:#9a4310}}body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:24px;background:var(--bg);color:var(--fg);font-family:"Inter",system-ui,sans-serif;font-size:14px;line-height:1.5;font-optical-sizing:auto}main{position:relative;width:100%;max-width:32rem}h1{font-size:1.25rem;font-weight:600;line-height:1.3;padding-right:2.5rem;margin:0}#opts{display:grid;gap:.6rem;margin-top:1.25rem}.choice{display:flex;align-items:flex-start;gap:.7rem;padding:.85rem 1rem;border:1px solid var(--line);border-radius:12px;background:var(--card);cursor:pointer}.choice:has(input:checked){border-color:var(--mark);background:color-mix(in srgb,var(--mark) 8%,transparent)}.choice input{margin-top:.18rem;accent-color:var(--mark)}.choice span{line-height:1.4}#submit{width:100%;margin-top:1rem;padding:.75rem 1rem;border:0;border-radius:8px;background:var(--fg);color:var(--bg);font:500 14px/1.2 inherit;cursor:pointer}#submit:hover:not(:disabled){opacity:.88}#submit:disabled{opacity:.4;cursor:default}.done strong,#status strong{color:var(--ink);font-weight:500}p{color:var(--mut);margin-top:1rem}.close{position:absolute;top:-.1rem;right:0;width:2rem;height:2rem;display:grid;place-items:center;border:1px solid var(--line);border-radius:8px;color:var(--mut);text-decoration:none;font-size:1.1rem;line-height:1}.close:hover{color:var(--fg);border-color:var(--mark)}.return{display:inline-block;margin-top:1.25rem;color:var(--ink);text-decoration:none;font-weight:500}.return:hover{text-decoration:underline}${accentVarsCss(accent, ["--ink", "--mark"])}</style></head><body><main>${body}${script}</main></body></html>`;
}

export async function settleDecisionNotifications(env: AppEnv["Bindings"], email: string, decisionId: string): Promise<void> {
  const tag = decisionNotificationTag(decisionId);
  try {
    const unseen = await env.DB.prepare("SELECT id FROM attention_items WHERE owner_email = ? AND notification_tag = ? AND seen_at IS NULL").bind(email, tag).all<{ id: string }>();
    await markAttentionItemsSeen(env.DB as unknown as AttentionStoreDb, email, { ids: (unseen.results ?? []).map((row) => row.id) });
    await closeOwnerNotifications(env, email, [tag]);
  } catch (error) {
    console.warn("decision_notification_close_failed", { decisionId, err: error instanceof Error ? error.message : String(error) });
  }
}

export function registerDecisionRoutes(app: Hono<AppEnv>) {
  // Conversation UI uses this to offer a durable way back to an unanswered
  // widget after the user follows "View conversation" or dismisses the push.
  app.post("/api/decisions", async (c) => {
    const email = c.get("identity").email.toLowerCase();
    const body = await c.req
      .json<{ sessionId?: unknown; question?: unknown; options?: unknown }>()
      .catch(() => ({} as Record<string, unknown>));
    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    const question = typeof body.question === "string" ? body.question.trim() : "";
    const options = Array.isArray(body.options)
      ? body.options.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean).slice(0, 8)
      : [];
    if (!sessionId || !question || options.length < 2) {
      return c.json<ApiResponse>(
        { ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: "sessionId, question, and at least 2 options are required" }, next_actions: [] },
        400,
      );
    }
    const owned = await c.env.DB
      .prepare("SELECT id FROM sessions WHERE id = ? AND owner_email = ?")
      .bind(sessionId, email)
      .first<{ id: string }>();
    if (!owned) {
      return c.json<ApiResponse>(
        { ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "session not found" }, next_actions: [] },
        404,
      );
    }
    const created = await createDecision(c.env, email, sessionId, question.slice(0, 400), options);
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: created, next_actions: [] }, 201);
  });

  app.get("/api/decisions/pending", async (c) => {
    const sessionId = c.req.query("sessionId")?.trim() ?? "";
    if (!sessionId) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_SESSION", message: "sessionId is required" }, next_actions: [] }, 400);
    const email = c.get("identity").email.toLowerCase();
    const row = await readD1("pending_decision", () => c.env.DB.prepare(
      `SELECT id, session_id, task_summary, bounds_json, created_at
         FROM runs
        WHERE owner_email = ?
          AND (session_id = ? OR json_extract(bounds_json, '$.parentSessionId') = ?)
          AND status = 'open'
          AND json_extract(bounds_json, '$.surface') = 'decision'
        ORDER BY created_at DESC LIMIT 1`,
    )
      .bind(email, sessionId, sessionId)
      .first<{ id: string; session_id: string | null; task_summary: string; bounds_json: string; created_at: string }>());
    let decision: {
      id: string;
      question: string;
      href: string;
      createdAt: string;
      options?: string[];
      inline?: boolean;
      missionId?: string | null;
    } | null = null;
    if (row) {
      let options: string[] = [];
      let missionId: string | null = null;
      let isCrossSession = row.session_id !== sessionId;
      let scriptQuestion: string | undefined;
      try {
        const parsed = JSON.parse(row.bounds_json) as Partial<DecisionBounds>;
        if (parsed.script && typeof parsed.question === "string") scriptQuestion = parsed.question;
        if (Array.isArray(parsed.options)) options = parsed.options.map((item) => String(item));
        if (typeof parsed.missionId === "string" && parsed.missionId.trim()) missionId = parsed.missionId.trim();
        if (typeof parsed.sessionId === "string" && parsed.sessionId.trim()) {
          isCrossSession = parsed.sessionId.trim() !== sessionId;
        }
      } catch {
        options = [];
      }
      decision = {
        id: row.id,
        question: scriptQuestion ?? row.task_summary,
        href: decisionThreadHref(sessionId, row.id),
        createdAt: row.created_at,
        ...(isCrossSession || missionId || scriptQuestion ? { inline: true, options, missionId } : {}),
      };
    }
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { decision }, next_actions: [] });
  });

  app.get("/api/decisions/:id/state", async (c) => {
    const id = c.req.param("id");
    if (!ID_RE.test(id)) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_ID", message: "invalid decision id" }, next_actions: [] }, 400);
    const decision = await readDecisionState(c.env, id, c.get("identity").email.toLowerCase());
    if (!decision) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "decision not found" }, next_actions: [] }, 404);
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: decision, next_actions: [] });
  });

  app.get("/api/decisions/:id", async (c) => {
    const id = c.req.param("id");
    if (!ID_RE.test(id)) return c.text("not found", 404);
    const email = c.get("identity").email.toLowerCase();
    if (c.req.query("page") !== "1") {
      const decision = await readDecisionState(c.env, id, email);
      if (!decision) return c.text("not found", 404);
      return c.redirect(decisionThreadHref(decision.sessionId, decision.replacedBy ?? id), 302);
    }
    const row = await c.env.DB.prepare("SELECT bounds_json, status FROM runs WHERE id = ? AND owner_email = ?").bind(id, email).first<{ bounds_json: string; status: string }>();
    if (!row) return c.text("not found", 404);
    const bounds = JSON.parse(row.bounds_json) as DecisionBounds;
    const sessionHref = `/?session=${encodeURIComponent(bounds.sessionId)}`;
    let answered: string | null = null;
    if (row.status === "aborted") {
      const event = await c.env.DB.prepare("SELECT data_json FROM run_events WHERE run_id = ? AND owner_email = ? AND type = 'decision.superseded' ORDER BY ts DESC LIMIT 1").bind(id, email).first<{ data_json: string }>();
      const replacedBy = event ? (JSON.parse(event.data_json) as { replacedBy?: string }).replacedBy : undefined;
      if (replacedBy && ID_RE.test(replacedBy)) return c.redirect(`/api/decisions/${replacedBy}`, 302);
      const dismissed = await c.env.DB.prepare("SELECT 1 AS hit FROM run_events WHERE run_id = ? AND owner_email = ? AND type = 'decision.dismissed' LIMIT 1").bind(id, email).first<{ hit: number }>();
      answered = dismissed ? "(dismissed)" : "(replaced by a newer question)";
    } else if (row.status !== "open") {
      const event = await c.env.DB.prepare("SELECT data_json FROM run_events WHERE run_id = ? AND owner_email = ? AND type = 'decision.answered' ORDER BY ts DESC LIMIT 1").bind(id, email).first<{ data_json: string }>();
      answered = event ? ((JSON.parse(event.data_json) as { choice?: string }).choice ?? null) : "(already answered)";
    }
    const nonce = crypto.randomUUID().replace(/-/g, "");
    return c.html(decisionPage(id, bounds.question, bounds.options, answered, sessionHref, nonce, await accentForRender(c)), 200, {
      "Content-Security-Policy": decisionPageCsp(nonce),
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    });
  });

  app.post("/api/decisions/:id/dismiss", async (c) => {
    const id = c.req.param("id");
    if (!ID_RE.test(id)) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_ID", message: "invalid decision id" }, next_actions: [] }, 400);
    const email = c.get("identity").email.toLowerCase();
    const outcome = await dismissDecision(c.env, email, id);
    if (outcome === "not_found") return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "decision not found" }, next_actions: [] }, 404);
    await closeOlderQuestionsQuietly(c.env, email, id);
    const settling = settleDecisionNotifications(c.env, email, id);
    try {
      c.executionCtx.waitUntil(settling);
    } catch {
      await settling;
    }
    await import("../missions")
      .then((mod) => mod.unlinkDecisionFromMissions(c.env, email, id, { resumeIfWaiting: false }))
      .catch(() => undefined);
    const dismissedRow = await c.env.DB
      .prepare("SELECT session_id, task_summary FROM runs WHERE id = ? AND owner_email = ?")
      .bind(id, email)
      .first<{ session_id: string | null; task_summary: string | null }>()
      .catch(() => null);
    if (dismissedRow?.session_id) {
      await import("../chat-policy")
        .then((mod) =>
          mod.relayDecisionResolvedToParent(
            c.env.DB,
            email,
            dismissedRow.session_id as string,
            id,
            dismissedRow.task_summary ?? "Decision",
            "dismissed",
          ),
        )
        .catch(() => undefined);
    }
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { id, outcome }, next_actions: [] });
  });

  app.post("/api/decisions/amber/resolve", async (c) => {
    const email = c.get("identity").email.toLowerCase();
    const body = await c.req
      .json<{ programId?: unknown; outcome?: unknown; status?: unknown; summary?: unknown; value?: unknown }>()
      .catch(() => ({} as Record<string, unknown>));
    const programId = typeof body.programId === "string" ? body.programId.trim() : "";
    if (!programId) {
      return c.json<ApiResponse>(
        { ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: "programId is required" }, next_actions: [] },
        400,
      );
    }
    const { parseAmberExternalResolution, resolveExternalAmberDecisions } = await import("../amber-hitl");
    const rawStatus =
      typeof body.outcome === "string" && body.outcome.trim()
        ? body.outcome.trim()
        : typeof body.status === "string" && body.status.trim()
          ? body.status.trim()
          : "finished";
    const parsed = parseAmberExternalResolution(
      "amber_snapshot",
      JSON.stringify({ id: programId, status: rawStatus, ...(body.value !== undefined ? { value: body.value } : {}) }),
      { id: programId },
    );
    if (!parsed) {
      return c.json<ApiResponse>(
        { ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: "status must be answered, finished, resumed, killed, or failed" }, next_actions: [] },
        400,
      );
    }
    const resolution =
      typeof body.summary === "string" && body.summary.trim()
        ? { ...parsed, summary: body.summary.trim().slice(0, 400) }
        : parsed;
    const resolved = await resolveExternalAmberDecisions(c.env, email, resolution);
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: resolved, next_actions: [] });
  });

type DecisionAttachmentInput = {
  key: string;
  name: string;
  contentType: string;
  size?: number;
};

function sanitizeDecisionAttachments(raw: unknown): DecisionAttachmentInput[] {
  if (!Array.isArray(raw)) return [];
  const out: DecisionAttachmentInput[] = [];
  for (const item of raw.slice(0, 12)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const key = typeof rec.key === "string" ? rec.key.trim() : "";
    if (!key || key.length > 300 || key.includes("..") || !/^[a-zA-Z0-9._/@:-]+$/.test(key)) continue;
    const name = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim().slice(0, 140) : key.split("/").pop() || "attachment";
    const contentType = typeof rec.contentType === "string" && rec.contentType.trim() ? rec.contentType.trim().slice(0, 80) : "application/octet-stream";
    const size = typeof rec.size === "number" && Number.isFinite(rec.size) && rec.size >= 0 ? Math.round(rec.size) : undefined;
    out.push({ key, name, contentType, ...(size !== undefined ? { size } : {}) });
  }
  return out;
}

function formatDecisionInjectSuffix(note: string, attachments: readonly DecisionAttachmentInput[]): string {
  const lines: string[] = [];
  if (note) lines.push(`Note: ${note}`);
  if (attachments.length > 0) {
    lines.push(
      `Attachments (${attachments.length}): ` +
        attachments.map((a) => `${a.name} (${a.contentType}, upload:${a.key})`).join("; "),
    );
  }
  return lines.length > 0 ? `\n${lines.join("\n")}` : "";
}

  app.post("/api/decisions/:id/respond", async (c) => {
    const id = c.req.param("id");
    if (!ID_RE.test(id)) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_ID", message: "invalid decision id" }, next_actions: [] }, 400);
    const email = c.get("identity").email.toLowerCase();
    const body = await c.req
      .json<{ choice?: string; note?: unknown; attachments?: unknown }>()
      .catch(() => ({} as { choice?: string; note?: unknown; attachments?: unknown }));
    const choice = typeof body.choice === "string" ? body.choice : "";
    const note = typeof body.note === "string" ? body.note.trim().slice(0, 2000) : "";
    const attachments = sanitizeDecisionAttachments(body.attachments);
    const injectSuffix = formatDecisionInjectSuffix(note, attachments);
    const row = await c.env.DB.prepare("SELECT bounds_json, status FROM runs WHERE id = ? AND owner_email = ?").bind(id, email).first<{ bounds_json: string; status: string }>();
    if (!row) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "decision not found" }, next_actions: [] }, 404);
    const bounds = JSON.parse(row.bounds_json) as DecisionBounds;
    if (!bounds.options.includes(choice)) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_CHOICE", message: "choice is not an allowed option" }, next_actions: [] }, 400);
    if (row.status === "aborted") {
      const dismissed = await c.env.DB.prepare("SELECT 1 AS hit FROM run_events WHERE run_id = ? AND owner_email = ? AND type = 'decision.dismissed' LIMIT 1").bind(id, email).first<{ hit: number }>();
      if (dismissed) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "DECISION_DISMISSED", message: "this question was dismissed" }, next_actions: [] }, 409);
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "DECISION_SUPERSEDED", message: "this question was replaced by a newer one with different options" }, next_actions: [] }, 409);
    }
    if (row.status !== "open") return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "ALREADY_ANSWERED", message: "decision already answered" }, next_actions: [] }, 409);

    const store: DecisionResponseStore = {
      insertEvent: async ({ id, eventId, email, question, choice, now }) => {
        await c.env.DB.prepare("INSERT INTO run_events(run_id, event_id, owner_email, ts, actor_json, type, data_json, evidence_json) VALUES (?, ?, ?, ?, ?, 'decision.answered', ?, NULL)")
          .bind(
            id,
            eventId,
            email,
            now,
            JSON.stringify({ id: email, kind: "human", mode: "live" }),
            JSON.stringify({
              question,
              choice,
              ...(note ? { note } : {}),
              ...(attachments.length > 0 ? { attachments } : {}),
            }),
          )
          .run();
      },
      completeRun: async ({ id, email }) => {
        return applyRunEvent(c.env.DB, { id, ownerEmail: email }, "decision_answered");
      },
      reopenRun: async ({ id, email }) => {
        return applyRunEvent(c.env.DB, { id, ownerEmail: email }, "decision_reopened");
      },
      deleteEvent: async ({ id, eventId, email }) => {
        await c.env.DB.prepare("DELETE FROM run_events WHERE run_id = ? AND event_id = ? AND owner_email = ? AND type = 'decision.answered'").bind(id, eventId, email).run();
      },
    };
    try {
      const resume = async () => {
        if (bounds.script) {
          const {openPiChat}=await import('../pi-engine/routes');
          const {command}=await import('../rpc/contract');
          const link=bounds.script;
          await command('PiChat.answerScript',async()=> (await openPiChat(c.env,email,bounds.sessionId)).answerScript(link.id,link.token,choice));
          return;
        }
        if (bounds.rigInstanceId) {
          await resumeRigWorkflow(c.env, bounds.rigInstanceId, choice);
          return;
        }
        if (bounds.amberProgramId) {
          const { resumeAmberProgram } = await import("../amber-hitl");
          const amberResult = await resumeAmberProgram(
            c.env,
            c.get("identity"),
            bounds.amberProgramId,
            note ? `${choice}\n${note}` : choice,
            bounds.amberCallName,
          );
          await (await sessionControl(c.env, c.get("identity"), bounds.sessionId)).inject(
            `[decision] In response to "${bounds.question}" for Amber program "${bounds.amberProgramId}", I chose: ${choice}${injectSuffix}\n[amber_answer] ${amberResult.slice(0, 1200)}`,
            `decision:${id}`,
          );
          await sessionWrite(c.env.DB as unknown as SessionStoreDb, SESSION_SQL.S09_TOUCH, [bounds.sessionId, email]);
          await import("../missions")
            .then((mod) => mod.unlinkDecisionFromMissions(c.env, email, id, { resumeIfWaiting: true }))
            .catch(() => undefined);
          return;
        }
        await (await sessionControl(c.env, c.get("identity"), bounds.sessionId)).inject(
          `[decision] In response to "${bounds.question}", I chose: ${choice}${injectSuffix}`,
          `decision:${id}`,
        );
        await sessionWrite(c.env.DB as unknown as SessionStoreDb, SESSION_SQL.S09_TOUCH, [bounds.sessionId, email]);
        await import("../missions")
          .then((mod) => mod.unlinkDecisionFromMissions(c.env, email, id, { resumeIfWaiting: true }))
          .catch(() => undefined);
        await import("../chat-policy")
          .then((mod) =>
            mod.relayDecisionResolvedToParent(
              c.env.DB,
              email,
              bounds.sessionId,
              id,
              bounds.question,
              choice,
              async (parentId, message, key) => {
                await (await sessionControl(c.env, c.get("identity"), parentId)).inject(message, key);
              },
            ),
          )
          .catch(() => undefined);
      };
      const recorded = await Effect.runPromise(
        recordDecisionResponse({ id, email, question: bounds.question, choice }).pipe(
          Effect.provide(decisionResponseLiveLayer(store, resume)),
        ),
      );
      if (!recorded) {
        return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "ALREADY_ANSWERED", message: "decision already answered" }, next_actions: [] }, 409);
      }
    } catch (error) {
      console.error("decision_inject_failed", { id, err: error instanceof Error ? error.message : String(error) });
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "DECISION_RESUME_FAILED", message: "The decision could not reach the conversation. Try again." }, next_actions: [] }, 503);
    }
    await closeOlderQuestionsQuietly(c.env, email, id);
    const settling = settleDecisionNotifications(c.env, email, id);
    try {
      c.executionCtx.waitUntil(settling);
    } catch {
      await settling;
    }
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { id, choice, resumed: true }, next_actions: [] });
  });
}
