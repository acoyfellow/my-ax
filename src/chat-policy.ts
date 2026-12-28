import { defineExtension, hook, section, ToolTask, type Extension } from "@earendil-works/pi-durable";
import type { Env } from "./types";
import { resolvePiModelChoice } from "./pi-engine/gateway-models";
import { sanitizeThinkingLevel } from "./pi-engine/thinking-level";
import { doneLine, parentMessage } from "./agent-tree";
import { capChildToolMode, extractAllowedReposFromScope, intersectAllowedRepos, maxChildToolMode, resolveSignetPolicyForChat } from "./signet";
import {
  ALL_SIGNET_PROVIDERS,
  formatProviderScopeEntries,
  hasAnyProviderScopeEntry,
  providerPrefixOf,
  sharedProviderLimit,
} from "./signet-providers";
export { capChildToolMode, maxChildToolMode, resolveSignetPolicyForChat };

export type ChatToolMode = "full" | "coordinate" | "work";
export type ChatReasoningEffort = "low" | "medium" | "high";

export type ChatPolicyNeed = {
  decisionId: string;
  childId: string;
  childName: string;
  question: string;
  createdAt: string;
};

export type ChatPolicy = {
  sessionId: string;
  mode: ChatToolMode;
  childModel: string | null;
  childReasoning: ChatReasoningEffort | null;
  titleLocked: boolean;
  missionId: string | null;
  scope: string[];
  openRequestId: string | null;
  noticedRequestId: string | null;
  needs: ChatPolicyNeed[];
  updatedAt: string | null;
};

export type ChatPolicyPatch = {
  mode?: ChatToolMode;
  childModel?: string | null;
  childReasoning?: ChatReasoningEffort | null;
  titleLocked?: boolean;
  missionId?: string | null;
  scope?: string[];
  openRequestId?: string | null;
  noticedRequestId?: string | null;
};

export type ToolModeCheck =
  | { allowed: true }
  | { allowed: false; reason: string; rule: "coordinate_guard" | "work_guard" | "work_git_guard" };

type PolicyRow = {
  session_id: string;
  owner_email: string;
  mode: string;
  child_model: string | null;
  child_reasoning: string | null;
  title_locked: number;
  mission_id: string | null;
  scope_json: string;
  open_request_id: string | null;
  noticed_request_id: string | null;
  needs_json: string;
  updated_at: string | null;
};

/** What a chat gets when its policy cannot be read. */
const LOWEST_MODE: ChatToolMode = "coordinate";

const MAX_NEEDS = 50;
const MAX_ANCESTOR_DEPTH = 10;
const MAX_ACTIVE_CHILD_DEPTH = 3;

type ToolRule = true | { arg: string; values: readonly unknown[] };

// Limited modes name what they allow, so a new tool stays refused until someone
// lists it here. These read, ask, or start a chat that is capped in turn.
const COORDINATE_TOOLS = new Map<string, ToolRule>([
  ["ask_user", true],
  ["brain_query", true],
  ["browser_open", true],
  ["cloudflare_alerts", { arg: "action", values: ["list"] }],
  ["desk_get", true],
  ["desk_upsert", true],
  ["get_widget", true],
  ["list_files", true],
  ["manage_computers", { arg: "action", values: ["list", "get"] }],
  ["manage_conversations", { arg: "action", values: ["list", "create"] }],
  ["memory_write", true],
  ["mission", { arg: "action", values: [undefined, "get", "list", "record_tick", "verify_complete", "pause", "halt"] }],
  ["notify_owner", true],
  ["read_conversation", true],
  ["read_file", true],
  ["read_tile_panel", true],
  ["search_conversations", true],
  ["search_widgets", true],
  ["spawn_child", true],
  ["spore", { arg: "action", values: ["ls", "read", "grep", "checkpoints", "receipts", "ifc"] }],
  ["tool_search", true],
  ["view_image", { arg: "source", values: [undefined, "workspace"] }],
  ["wait_child", true],
  ["web_search", true],
  ["work_search", true],
  ["workspace_list", true],
  ["workspace_read_file", true],
]);

/** Adds changing files and running commands, only inside the chat's own sandbox. */
const WORK_TOOLS = new Map<string, ToolRule>([
  ...COORDINATE_TOOLS,
  ["attach_video", { arg: "source", values: ["workspace"] }],
  ["create_widget", true],
  ["exec", true],
  ["spore", true],
  ["write_file", true],
]);

function isListed(tools: Map<string, ToolRule>, name: string, args: unknown): boolean {
  const rule = tools.get(name);
  if (rule === undefined || rule === true) return rule === true;
  return typeof args === "object" && args !== null && rule.values.includes((args as Record<string, unknown>)[rule.arg]);
}

const DEFAULT_BRANCHES = new Set(["main", "master"]);

export function parseChatToolMode(value: unknown): ChatToolMode | null {
  if (value === "full" || value === "coordinate" || value === "work") return value;
  return null;
}

export function defaultChatPolicy(sessionId: string): ChatPolicy {
  return {
    sessionId,
    mode: "full",
    childModel: null,
    childReasoning: null,
    titleLocked: false,
    missionId: null,
    scope: [],
    openRequestId: null,
    noticedRequestId: null,
    needs: [],
    updatedAt: null,
  };
}

function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter(Boolean)
      .slice(0, 64);
  } catch {
    return [];
  }
}

function parseNeedsJson(raw: string | null | undefined): ChatPolicyNeed[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: ChatPolicyNeed[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const decisionId = typeof rec.decisionId === "string" ? rec.decisionId.trim() : "";
      const childId = typeof rec.childId === "string" ? rec.childId.trim() : "";
      const childName = typeof rec.childName === "string" ? rec.childName.trim() : "";
      const question = typeof rec.question === "string" ? rec.question.trim() : "";
      const createdAt = typeof rec.createdAt === "string" ? rec.createdAt.trim() : "";
      if (!decisionId || !childId) continue;
      out.push({ decisionId, childId, childName: childName || childId.slice(0, 8), question, createdAt });
    }
    return out.slice(-MAX_NEEDS);
  } catch {
    return [];
  }
}

function rowToPolicy(row: PolicyRow): ChatPolicy {
  const mode = parseChatToolMode(row.mode) ?? LOWEST_MODE;
  const reasoning = row.child_reasoning ? sanitizeThinkingLevel(row.child_reasoning) ?? null : null;
  return {
    sessionId: row.session_id,
    mode,
    childModel: row.child_model?.trim() || null,
    childReasoning: reasoning,
    titleLocked: Number(row.title_locked) === 1,
    missionId: row.mission_id?.trim() || null,
    scope: parseJsonStringArray(row.scope_json),
    openRequestId: row.open_request_id?.trim() || null,
    noticedRequestId: row.noticed_request_id?.trim() || null,
    needs: parseNeedsJson(row.needs_json),
    updatedAt: row.updated_at ?? null,
  };
}

function extractCommandStrings(args: unknown): string[] {
  if (typeof args === "string") return [args];
  if (!args || typeof args !== "object") return [];
  const rec = args as Record<string, unknown>;
  const candidates: string[] = [];
  for (const key of ["command", "cmd", "script", "code", "input"]) {
    const val = rec[key];
    if (typeof val === "string" && val.trim()) candidates.push(val);
  }
  if (Array.isArray(rec.commands)) {
    for (const item of rec.commands) {
      if (typeof item === "string" && item.trim()) candidates.push(item);
    }
  }
  return candidates;
}

export function isProtectedGitBranchCommand(command: string): string | null {
  const normalized = command.replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  if (/\b(?:gh\s+pr\s+merge|glab\s+mr\s+merge)\b/i.test(normalized)) {
    return "work mode blocks gh/glab merge commands";
  }
  const segments = normalized.split(/(?:&&|\|\||;|\n)/);
  for (const rawSegment of segments) {
    const seg = rawSegment.trim();
    if (!/\bgit\b/i.test(seg)) continue;
    const tokens = seg.split(/\s+/);
    const gitIdx = tokens.findIndex((t) => t.toLowerCase() === "git");
    if (gitIdx < 0) continue;
    let i = gitIdx + 1;
    while (i < tokens.length && tokens[i].startsWith("-")) {
      const flag = tokens[i];
      i += 1;
      if ((flag === "-C" || flag === "-c" || flag === "--git-dir" || flag === "--work-tree") && i < tokens.length) {
        i += 1;
      }
    }
    const sub = (tokens[i] ?? "").toLowerCase();
    const rest = tokens.slice(i + 1);
    if (sub === "merge") {
      if (rest.includes("--abort") || rest.includes("--quit")) continue;
      return "work mode blocks git merge into the default branch";
    }
    if (sub === "pull") {
      const safePull = rest.some((t) => t === "--rebase" || t === "-r" || t === "--ff-only");
      if (!safePull) return "work mode blocks git pull without --rebase, -r, or --ff-only";
    }
    if (sub === "push") {
      const positional = rest.filter((t) => !t.startsWith("-"));
      const refs = positional.slice(1);
      const targetsDefault = refs.some((ref) => {
        const dst = (ref.includes(":") ? ref.split(":").pop() : ref) ?? "";
        const clean = dst.replace(/^\+/, "").replace(/^refs\/heads\//, "").trim();
        return DEFAULT_BRANCHES.has(clean);
      });
      if (targetsDefault) {
        return "work mode blocks git push to the default branch";
      }
    }
  }
  return null;
}

export function isToolAllowedInMode(mode: ChatToolMode, toolName: string, args: unknown): ToolModeCheck {
  const cleanName = toolName.trim().toLowerCase();
  if (mode === "full") return { allowed: true };
  if (mode === "coordinate") {
    if (isListed(COORDINATE_TOOLS, cleanName, args)) return { allowed: true };
    return {
      allowed: false,
      rule: "coordinate_guard",
      reason: `Blocked by chat policy (mode=coordinate): "${toolName}" is not one of the read, ask and delegate tools this mode allows. Delegate work with spawn_child.`,
    };
  }
  if (!isListed(WORK_TOOLS, cleanName, args)) {
    return {
      allowed: false,
      rule: "work_guard",
      reason: `Blocked by chat policy (mode=work): "${toolName}" reaches outside this chat's own sandbox. Report what is needed instead.`,
    };
  }
  if (cleanName === "exec") {
    for (const cmd of extractCommandStrings(args)) {
      const violation = isProtectedGitBranchCommand(cmd);
      if (violation) return { allowed: false, rule: "work_git_guard", reason: `Blocked by chat policy (mode=work): ${violation}.` };
    }
  }
  return { allowed: true };
}

export function validateChatPolicyPatch(raw: Record<string, unknown>): { ok: true; patch: ChatPolicyPatch } | { ok: false; error: string } {
  const patch: ChatPolicyPatch = {};
  if (Object.hasOwn(raw, "mode")) {
    const mode = parseChatToolMode(raw.mode);
    if (!mode) return { ok: false, error: "mode must be full, coordinate, or work" };
    patch.mode = mode;
  }
  if (Object.hasOwn(raw, "childModel")) {
    if (raw.childModel === null || raw.childModel === "") {
      patch.childModel = null;
    } else if (typeof raw.childModel === "string") {
      const trimmed = raw.childModel.trim();
      const resolved = resolvePiModelChoice(trimmed);
      if (!resolved) return { ok: false, error: `unknown childModel: ${trimmed}` };
      patch.childModel = resolved.id;
    } else {
      return { ok: false, error: "childModel must be a model id string or null" };
    }
  }
  if (Object.hasOwn(raw, "childReasoning")) {
    if (raw.childReasoning === null || raw.childReasoning === "") {
      patch.childReasoning = null;
    } else if (typeof raw.childReasoning === "string") {
      const level = sanitizeThinkingLevel(raw.childReasoning);
      if (!level) return { ok: false, error: `invalid childReasoning: ${raw.childReasoning}` };
      patch.childReasoning = level;
    } else {
      return { ok: false, error: "childReasoning must be low, medium, high, or null" };
    }
  }
  if (Object.hasOwn(raw, "titleLocked")) {
    if (typeof raw.titleLocked !== "boolean") return { ok: false, error: "titleLocked must be a boolean" };
    patch.titleLocked = raw.titleLocked;
  }
  if (Object.hasOwn(raw, "missionId")) {
    if (raw.missionId === null || raw.missionId === "") {
      patch.missionId = null;
    } else if (typeof raw.missionId === "string") {
      patch.missionId = raw.missionId.trim().slice(0, 120);
    } else {
      return { ok: false, error: "missionId must be a string or null" };
    }
  }
  if (Object.hasOwn(raw, "scope")) {
    if (!Array.isArray(raw.scope)) return { ok: false, error: "scope must be an array of strings" };
    patch.scope = raw.scope
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter(Boolean)
      .slice(0, 64);
  }
  if (Object.hasOwn(raw, "openRequestId")) {
    if (raw.openRequestId === null || raw.openRequestId === "") {
      patch.openRequestId = null;
    } else if (typeof raw.openRequestId === "string") {
      patch.openRequestId = raw.openRequestId.trim().slice(0, 120);
    } else {
      return { ok: false, error: "openRequestId must be a string or null" };
    }
  }
  if (Object.hasOwn(raw, "noticedRequestId")) {
    if (raw.noticedRequestId === null || raw.noticedRequestId === "") {
      patch.noticedRequestId = null;
    } else if (typeof raw.noticedRequestId === "string") {
      patch.noticedRequestId = raw.noticedRequestId.trim().slice(0, 120);
    } else {
      return { ok: false, error: "noticedRequestId must be a string or null" };
    }
  }
  return { ok: true, patch };
}

/** Use this, which rejects when the policy cannot be read, wherever the answer is saved. */
export async function loadChatPolicy(db: D1Database, ownerEmail: string, sessionId: string): Promise<ChatPolicy> {
  const row = await db
    .prepare(
      `SELECT session_id, owner_email, mode, child_model, child_reasoning, title_locked, mission_id, scope_json, open_request_id, noticed_request_id, needs_json, updated_at
         FROM chat_policies
        WHERE session_id = ? AND owner_email = ?`,
    )
    .bind(sessionId, ownerEmail.toLowerCase())
    .first<PolicyRow>();
  return row ? rowToPolicy(row) : defaultChatPolicy(sessionId);
}

export const CHAT_POLICY_UNAVAILABLE = "The conversation was not created: its permissions could not be read or saved. Try again.";

/** For deciding what a chat may do right now: a failed read gives the lowest mode, so never save this answer. */
export async function readChatPolicy(db: D1Database, ownerEmail: string, sessionId: string): Promise<ChatPolicy> {
  try {
    return await loadChatPolicy(db, ownerEmail, sessionId);
  } catch (error) {
    console.error("chat_policy_read_failed", { sessionId, err: String(error) });
    return { ...defaultChatPolicy(sessionId), mode: LOWEST_MODE };
  }
}

export async function writeChatPolicy(
  db: D1Database,
  ownerEmail: string,
  sessionId: string,
  patch: ChatPolicyPatch,
): Promise<ChatPolicy> {
  const email = ownerEmail.toLowerCase();
  const current = await loadChatPolicy(db, email, sessionId);
  const next: ChatPolicy = {
    ...current,
    mode: patch.mode ?? current.mode,
    childModel: patch.childModel !== undefined ? patch.childModel : current.childModel,
    childReasoning: patch.childReasoning !== undefined ? patch.childReasoning : current.childReasoning,
    titleLocked: patch.titleLocked !== undefined ? patch.titleLocked : current.titleLocked,
    missionId: patch.missionId !== undefined ? patch.missionId : current.missionId,
    scope: patch.scope !== undefined ? patch.scope : current.scope,
    openRequestId: patch.openRequestId !== undefined ? patch.openRequestId : current.openRequestId,
    noticedRequestId: patch.noticedRequestId !== undefined ? patch.noticedRequestId : current.noticedRequestId,
  };
  await db
    .prepare(
      `INSERT INTO chat_policies (
         session_id, owner_email, mode, child_model, child_reasoning, title_locked,
         mission_id, scope_json, open_request_id, noticed_request_id, needs_json, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(session_id) DO UPDATE SET
         mode = excluded.mode,
         child_model = excluded.child_model,
         child_reasoning = excluded.child_reasoning,
         title_locked = excluded.title_locked,
         mission_id = excluded.mission_id,
         scope_json = excluded.scope_json,
         open_request_id = excluded.open_request_id,
         noticed_request_id = excluded.noticed_request_id,
         updated_at = datetime('now')`,
    )
    .bind(
      sessionId,
      email,
      next.mode,
      next.childModel,
      next.childReasoning,
      next.titleLocked ? 1 : 0,
      next.missionId,
      JSON.stringify(next.scope),
      next.openRequestId,
      next.noticedRequestId,
      JSON.stringify(next.needs),
    )
    .run();
  return loadChatPolicy(db, email, sessionId).catch(() => next);
}

export async function isChatTitleLocked(db: D1Database, ownerEmail: string, sessionId: string): Promise<boolean> {
  const policy = await readChatPolicy(db, ownerEmail, sessionId);
  return policy.titleLocked;
}

export async function resolveInheritedChildModel(
  db: D1Database,
  ownerEmail: string,
  startSessionId: string,
  explicitModel?: string,
  explicitReasoning?: string,
): Promise<{
  choice: { provider: string; id: string } | null;
  reasoning?: ChatReasoningEffort;
  sourceSessionId: string | null;
  error?: string;
}> {
  const email = ownerEmail.toLowerCase();
  let explicitChoice: { provider: string; id: string } | null = null;
  if (explicitModel && explicitModel.trim()) {
    const resolved = resolvePiModelChoice(explicitModel.trim());
    if (!resolved) {
      return { choice: null, sourceSessionId: null, error: `unknown model: ${explicitModel.trim()}` };
    }
    explicitChoice = { provider: resolved.provider, id: resolved.id };
  }
  let explicitEffort: ChatReasoningEffort | undefined;
  if (explicitReasoning && explicitReasoning.trim()) {
    const sanitized = sanitizeThinkingLevel(explicitReasoning.trim());
    if (!sanitized) {
      return { choice: null, sourceSessionId: null, error: `invalid reasoning effort: ${explicitReasoning.trim()}` };
    }
    explicitEffort = sanitized;
  }
  if (explicitChoice && explicitEffort) {
    return { choice: explicitChoice, reasoning: explicitEffort, sourceSessionId: startSessionId };
  }

  let cursor: string | null = startSessionId;
  const visited = new Set<string>();
  let inheritedChoice: { provider: string; id: string } | null = null;
  let inheritedReasoning: ChatReasoningEffort | undefined;
  let sourceSessionId: string | null = null;

  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH && cursor; depth += 1) {
    if (visited.has(cursor)) break;
    visited.add(cursor);
    const policy = await readChatPolicy(db, email, cursor);
    if (!inheritedChoice && policy.childModel) {
      const resolved = resolvePiModelChoice(policy.childModel);
      if (resolved) {
        inheritedChoice = { provider: resolved.provider, id: resolved.id };
        sourceSessionId = cursor;
      }
    }
    if (!inheritedReasoning && policy.childReasoning) {
      inheritedReasoning = policy.childReasoning;
      if (!sourceSessionId) sourceSessionId = cursor;
    }
    if (inheritedChoice && inheritedReasoning) break;
    const row: { parent_id: string | null } | null = await db
      .prepare("SELECT parent_id FROM sessions WHERE id = ? AND owner_email = ?")
      .bind(cursor, email)
      .first<{ parent_id: string | null }>()
      .catch(() => null);
    cursor = row?.parent_id ?? null;
  }

  return {
    choice: explicitChoice ?? inheritedChoice,
    reasoning: explicitEffort ?? inheritedReasoning,
    sourceSessionId: explicitChoice ? startSessionId : sourceSessionId,
  };
}

/**
 * The repositories a new chat may use when the chats that make it are limited.
 * null means none of them is limited. An empty scope means "every allowed
 * repository", so limits with nothing in common must stop the chat, not empty it.
 */
export function sharedRepoLimit(makers: ReadonlyArray<{ scope: readonly string[] }>): string[] | null {
  const limits: string[][] = [];
  for (const maker of makers) {
    const repos = extractAllowedReposFromScope(maker.scope);
    if (repos.length > 0) {
      limits.push(repos);
    } else if (hasAnyProviderScopeEntry(maker.scope)) {
      limits.push([]);
    }
  }
  if (limits.length === 0) return null;
  return limits.reduce((a, b) => [...new Set([...intersectAllowedRepos(a, b), ...intersectAllowedRepos(b, a)])]);
}

/**
 * Save what a new chat may do before the chat exists. It never gets more than
 * the chat that made it, nor more than the chat it is placed under: not a higher
 * mode, and not more repositories or provider scopes (Spore, GitLab, Cloudflare).
 * A chat whose policy cannot be read or saved is not made.
 */
export async function openNewChatPolicy(
  db: D1Database,
  ownerEmail: string,
  chat: { id: string; creatorId: string; parentId: string | null; mode?: ChatToolMode },
): Promise<{ ok: true; policy: ChatPolicy | null } | { ok: false; error: string }> {
  try {
    const makers = await Promise.all([...new Set([chat.creatorId, chat.parentId ?? chat.creatorId])].map((id) => loadChatPolicy(db, ownerEmail, id)));
    const cap = capChildToolMode(makers.find((maker) => maker.mode !== "full")?.mode ?? "full", chat.mode);
    if (!cap.ok) return { ok: false, error: cap.error };

    const repos = sharedRepoLimit(makers);
    const providerScopes: string[] = [];
    let anyProviderLimited = false;
    for (const provider of ALL_SIGNET_PROVIDERS) {
      const limit = sharedProviderLimit(provider, makers);
      if (limit !== null) {
        anyProviderLimited = true;
        providerScopes.push(...formatProviderScopeEntries(provider, limit));
      }
    }

    const anyScopeLimited = repos !== null || anyProviderLimited;
    const combinedScopes = [...(repos ?? []), ...providerScopes];
    if (anyScopeLimited && combinedScopes.length === 0) {
      return {
        ok: false,
        error: "The conversation was not created: this chat and the chat it would go under have no repository in common (or shared provider scope).",
      };
    }

    if (!chat.parentId && cap.mode === "full" && !chat.mode && !anyScopeLimited) return { ok: true, policy: null };
    if (!chat.parentId) {
      return {
        ok: true,
        policy: await writeChatPolicy(db, ownerEmail, chat.id, {
          mode: cap.mode,
          ...(anyScopeLimited ? { scope: combinedScopes } : {}),
        }),
      };
    }
    const parent = makers[makers.length - 1]!;
    const notes = parent.scope.filter(
      (entry) => extractAllowedReposFromScope([entry]).length === 0 && providerPrefixOf(entry) === null,
    );
    const policy = await inheritChildPolicyOnSpawn(
      db,
      ownerEmail,
      chat.parentId,
      chat.id,
      cap.mode,
      undefined,
      anyScopeLimited ? [...combinedScopes, ...notes] : undefined,
    );
    return { ok: true, policy };
  } catch (error) {
    console.error("new_chat_policy_failed", { sessionId: chat.id, err: String(error) });
    return { ok: false, error: CHAT_POLICY_UNAVAILABLE };
  }
}

export async function inheritChildPolicyOnSpawn(
  db: D1Database,
  ownerEmail: string,
  parentId: string,
  childId: string,
  explicitMode?: ChatToolMode,
  openRequestId?: string,
  scope?: string[],
): Promise<ChatPolicy> {
  const email = ownerEmail.toLowerCase();
  const parentPolicy = await loadChatPolicy(db, email, parentId);
  const capped = capChildToolMode(parentPolicy.mode, explicitMode);
  const nextMode: ChatToolMode = capped.ok ? capped.mode : capped.maxAllowedMode;
  const reqId = openRequestId ?? `req:${childId}:init`;
  return writeChatPolicy(db, email, childId, {
    mode: nextMode,
    childModel: parentPolicy.childModel,
    childReasoning: parentPolicy.childReasoning,
    missionId: parentPolicy.missionId,
    scope: scope ?? parentPolicy.scope,
    openRequestId: reqId,
    noticedRequestId: null,
  });
}

export function summarizeChildTurn(text: string): string {
  const done = doneLine(text);
  if (done) return done;
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return "DONE: Turn finished with no text output.";
  const clipped = cleaned.length > 400 ? `${cleaned.slice(0, 397)}...` : cleaned;
  return `DONE: ${clipped}`;
}

export async function hasActiveDescendants(
  db: D1Database,
  ownerEmail: string,
  sessionId: string,
): Promise<boolean> {
  const email = ownerEmail.toLowerCase();
  try {
    const row = await db
      .prepare(
        `WITH RECURSIVE descendants(id, depth) AS (
           SELECT id, 1 FROM sessions WHERE parent_id = ? AND owner_email = ?
           UNION ALL
           SELECT s.id, d.depth + 1
             FROM sessions s
             JOIN descendants d ON s.parent_id = d.id
            WHERE s.owner_email = ? AND d.depth < ?
         )
         SELECT 1 AS busy
           FROM sessions s
           JOIN descendants d ON d.id = s.id
          WHERE s.owner_email = ? AND s.status = 'running'
          LIMIT 1`,
      )
      .bind(sessionId, email, email, MAX_ACTIVE_CHILD_DEPTH, email)
      .first<{ busy: number }>();
    return Boolean(row?.busy);
  } catch {
    return false;
  }
}

export async function maybeWakeParentOnce(
  db: D1Database,
  ownerEmail: string,
  sessionId: string,
  inject: (parentId: string, text: string, key: string) => Promise<void>,
): Promise<{ woken: boolean; reason: string; parentId?: string; requestId?: string }> {
  const email = ownerEmail.toLowerCase();
  const policy = await readChatPolicy(db, email, sessionId);
  if (!policy.openRequestId) return { woken: false, reason: "no_open_request" };
  if (policy.noticedRequestId === policy.openRequestId) return { woken: false, reason: "already_noticed" };
  if (policy.needs.length > 0) return { woken: false, reason: "waiting_decision" };
  if (await hasActiveDescendants(db, email, sessionId)) return { woken: false, reason: "active_children" };

  const session = await db
    .prepare("SELECT parent_id, name FROM sessions WHERE id = ? AND owner_email = ?")
    .bind(sessionId, email)
    .first<{ parent_id: string | null; name: string }>();
  if (!session?.parent_id) return { woken: false, reason: "no_parent" };

  const claim = await db
    .prepare(
      `UPDATE chat_policies
          SET noticed_request_id = ?, updated_at = datetime('now')
        WHERE session_id = ?
          AND owner_email = ?
          AND open_request_id = ?
          AND (noticed_request_id IS NULL OR noticed_request_id != ?)`,
    )
    .bind(policy.openRequestId, sessionId, email, policy.openRequestId, policy.openRequestId)
    .run();
  if ((claim.meta?.changes ?? 0) !== 1) {
    return { woken: false, reason: "already_claimed" };
  }

  const label = session.name || sessionId.slice(0, 8);
  await inject(
    session.parent_id,
    `[Child idle: ${label} (${sessionId})]\nAll child work is done for request ${policy.openRequestId}.`,
    `child-wake:${sessionId}:${policy.openRequestId}`,
  );
  return { woken: true, reason: "woken", parentId: session.parent_id, requestId: policy.openRequestId };
}

export async function relayChildTurnToParent(
  env: Env,
  ownerEmail: string,
  childId: string,
  entryId: number,
  text: string,
  options: { isError?: boolean; inject?: (parentId: string, message: string, key: string) => Promise<void> } = {},
): Promise<{ delivered: boolean; parentId?: string; woken?: boolean }> {
  const email = ownerEmail.toLowerCase();
  const child = await env.DB
    .prepare("SELECT parent_id, name FROM sessions WHERE id = ? AND owner_email = ?")
    .bind(childId, email)
    .first<{ parent_id: string | null; name: string }>();
  if (!child?.parent_id) return { delivered: false };
  const parent = await env.DB
    .prepare("SELECT id FROM sessions WHERE id = ? AND owner_email = ?")
    .bind(child.parent_id, email)
    .first<{ id: string }>();
  if (!parent) return { delivered: false };

  const sendToParent =
    options.inject ??
    (async (targetId: string, message: string, key: string) => {
      const { sessionControl } = await import("./session-control");
      await (
        await sessionControl(env, { email, sub: `child:${childId}` } as Parameters<typeof sessionControl>[1], targetId)
      ).inject(message, key);
    });

  const summary = options.isError
    ? `DONE: Turn failed — ${text.replace(/\s+/g, " ").trim().slice(0, 320) || "unknown error"}`
    : summarizeChildTurn(text);
  await sendToParent(parent.id, parentMessage(childId, child.name, summary), `child-done:${childId}:${entryId}`);

  // DONE: already delivered a concrete turn summary to the parent — claim noticed_request_id
  // when this child is otherwise quiescent so maybeWakeParentOnce does not fire a redundant [Child idle] echo turn.
  const wake = await maybeWakeParentOnce(
    env.DB,
    email,
    childId,
    async () => undefined,
  ).catch(() => ({ woken: false }));
  return { delivered: true, parentId: parent.id, woken: wake.woken };
}

export async function relayDecisionOpenedToParent(
  db: D1Database,
  ownerEmail: string,
  childSessionId: string,
  decisionId: string,
  question: string,
  inject?: (parentId: string, message: string, key: string) => Promise<void>,
): Promise<{ relayed: boolean; parentId?: string }> {
  const email = ownerEmail.toLowerCase();
  const child = await db
    .prepare("SELECT parent_id, name FROM sessions WHERE id = ? AND owner_email = ?")
    .bind(childSessionId, email)
    .first<{ parent_id: string | null; name: string }>()
    .catch(() => null);
  if (!child?.parent_id) return { relayed: false };

  const parentPolicy = await loadChatPolicy(db, email, child.parent_id);
  if (parentPolicy.needs.some((item) => item.decisionId === decisionId)) {
    return { relayed: false, parentId: child.parent_id };
  }

  const nextNeeds: ChatPolicyNeed[] = [
    ...parentPolicy.needs,
    {
      decisionId,
      childId: childSessionId,
      childName: child.name || childSessionId.slice(0, 8),
      question: question.slice(0, 240),
      createdAt: new Date().toISOString(),
    },
  ].slice(-MAX_NEEDS);

  await db
    .prepare(
      `INSERT INTO chat_policies (
         session_id, owner_email, mode, child_model, child_reasoning, title_locked,
         mission_id, scope_json, open_request_id, noticed_request_id, needs_json, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(session_id) DO UPDATE SET
         needs_json = excluded.needs_json,
         updated_at = datetime('now')`,
    )
    .bind(
      child.parent_id,
      email,
      parentPolicy.mode,
      parentPolicy.childModel,
      parentPolicy.childReasoning,
      parentPolicy.titleLocked ? 1 : 0,
      parentPolicy.missionId,
      JSON.stringify(parentPolicy.scope),
      parentPolicy.openRequestId,
      parentPolicy.noticedRequestId,
      JSON.stringify(nextNeeds),
    )
    .run();

  if (inject) {
    const label = child.name || childSessionId.slice(0, 8);
    await inject(
      child.parent_id,
      `Needs the user (${label}): ${question.slice(0, 240)} [decision:${decisionId}]`,
      `decision-need:${decisionId}`,
    ).catch(() => undefined);
  }
  return { relayed: true, parentId: child.parent_id };
}

export async function relayDecisionResolvedToParent(
  db: D1Database,
  ownerEmail: string,
  childSessionId: string,
  decisionId: string,
  question: string,
  resolution: string,
  inject?: (parentId: string, message: string, key: string) => Promise<void>,
): Promise<{ cleared: boolean; parentId?: string }> {
  const email = ownerEmail.toLowerCase();
  const child = await db
    .prepare("SELECT parent_id, name FROM sessions WHERE id = ? AND owner_email = ?")
    .bind(childSessionId, email)
    .first<{ parent_id: string | null; name: string }>()
    .catch(() => null);
  if (!child?.parent_id) return { cleared: false };

  const parentPolicy = await loadChatPolicy(db, email, child.parent_id);
  const hadNeed = parentPolicy.needs.some((item) => item.decisionId === decisionId);
  const nextNeeds = parentPolicy.needs.filter((item) => item.decisionId !== decisionId);
  if (hadNeed) {
    await db
      .prepare("UPDATE chat_policies SET needs_json = ?, updated_at = datetime('now') WHERE session_id = ? AND owner_email = ?")
      .bind(JSON.stringify(nextNeeds), child.parent_id, email)
      .run();
  }
  if (inject && hadNeed) {
    const label = child.name || childSessionId.slice(0, 8);
    await inject(
      child.parent_id,
      `Update (${label}): "${question.slice(0, 160)}" resolved as "${resolution.slice(0, 160)}" [decision:${decisionId}]`,
      `decision-update:${decisionId}`,
    ).catch(() => undefined);
  }
  return { cleared: hadNeed, parentId: child.parent_id };
}

export async function buildPolicyContextSection(
  db: D1Database,
  ownerEmail: string,
  sessionId: string,
): Promise<string> {
  const email = ownerEmail.toLowerCase();
  const policy = await readChatPolicy(db, email, sessionId);
  const lines: string[] = [];

  if (policy.mode === "coordinate") {
    lines.push("Chat policy (enforced by runtime): mode=coordinate. Only tools that read, ask or delegate are allowed. Coordinate, read, and delegate work using spawn_child.");
  } else if (policy.mode === "work") {
    lines.push("Chat policy (enforced by runtime): mode=work. You can change files and run commands only in this chat's own sandbox: the owner's machines, connectors and other chats are blocked. Merging or pushing to the default branch is blocked. Finish your task and report clearly; your turn receipt is sent to the parent chat automatically.");
  }
  if (policy.childModel) {
    lines.push(`Child model policy: spawned children automatically use ${policy.childModel}${policy.childReasoning ? ` (${policy.childReasoning})` : ""}.`);
  }
  if (policy.scope.length > 0) {
    lines.push(`Scope: ${policy.scope.join(", ")}`);
  }
  if (policy.missionId) {
    const mission = await db
      .prepare("SELECT title, goal, gate, proof, scope_json FROM missions WHERE id = ? AND owner_email = ?")
      .bind(policy.missionId, email)
      .first<{ title: string; goal: string; gate: string; proof: string; scope_json: string }>()
      .catch(() => null);
    if (mission) {
      lines.push(`Mission contract (${policy.missionId} · ${mission.title}):`);
      if (mission.goal) lines.push(`- Goal: ${mission.goal}`);
      if (mission.gate) lines.push(`- Gate: ${mission.gate}`);
      if (mission.proof) lines.push(`- Proof: ${mission.proof}`);
      const mScope = parseJsonStringArray(mission.scope_json);
      if (mScope.length > 0) lines.push(`- Mission scope: ${mScope.join(", ")}`);
    }
  }
  if (policy.needs.length > 0) {
    lines.push(`Open child decisions (${policy.needs.length}):`);
    for (const need of policy.needs.slice(-5)) {
      lines.push(`- ${need.childName}: ${need.question} (${need.decisionId})`);
    }
  }
  return lines.join("\n");
}

export function chatPolicyExtension(callbacks: {
  readPolicy: () => Promise<ChatPolicy>;
  readBriefing: () => Promise<string>;
}): Extension {
  return defineExtension({
    name: "myax.chat-policy",
    sections: [
      section("chat-policy", async () => {
        const text = (await callbacks.readBriefing()).trim();
        return text || undefined;
      }),
    ],
    hooks: [
      hook(ToolTask, {
        async beforeTool(call) {
          const policy = await callbacks.readPolicy();
          const verdict = isToolAllowedInMode(policy.mode, call.name, call.arguments);
          if (!verdict.allowed) {
            return { block: verdict.reason };
          }
          return undefined;
        },
      }),
    ],
  });
}
