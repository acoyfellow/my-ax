import { SESSION_SQL, sessionWrite, type SessionStoreDb } from "./domain/Session/Session.store";
import type { ToolContext, ToolDef } from "./types";
import { childAgentSettingsPatch, childTaskMessage, parseSpawnArgs, waitOutcome, waitSeconds } from "./agent-tree";
import { capChildToolMode, inheritChildPolicyOnSpawn, parseChatToolMode, readChatPolicy, resolveInheritedChildModel } from "./chat-policy";
import { resolveCreateParentId } from "./session-reparent";
import { formatKilledByOwner } from "./killable-shell";

const POLL_MS = 2000;

function sleepPoll(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(false);
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function ownedChild(ctx: ToolContext, childId: string): Promise<{ id: string; name: string } | null> {
  return ctx.env.DB.prepare("SELECT id, name FROM sessions WHERE id = ? AND owner_email = ? AND parent_id = ?")
    .bind(childId, ctx.identity.email.toLowerCase(), ctx.sessionId)
    .first<{ id: string; name: string }>();
}

async function lastAssistantText(ctx: ToolContext, childId: string): Promise<string> {
  const row = await ctx.env.DB.prepare("SELECT content FROM conversation_entries WHERE session_id = ? AND owner_email = ? AND role = 'assistant' ORDER BY sequence_number DESC LIMIT 1")
    .bind(childId, ctx.identity.email.toLowerCase())
    .first<{ content: string | null }>();
  return row?.content?.trim() ?? "";
}

export const SPAWN_CHILD_TOOL: ToolDef = {
  name: "spawn_child",
  description: "Start a child, sibling, top-level, or nested conversation for a side task. Defaults to making this conversation its parent; pass sibling: true to place it beside this conversation (same parent, or top-level if this chat has no parent), or pass parentId (conversation id or null for top-level) to nest it anywhere. It starts working on the task at once. When parented, a final DONE: line is sent to that parent.",
  parameters: {
    type: "object",
    properties: {
      task: { type: "string", description: "What the new conversation should do, in full; it does not see this conversation" },
      name: { type: "string", description: "Optional short title for the new conversation" },
      sibling: { type: "boolean", description: "When true, create as a sibling of this conversation (same parent, or top-level if none)." },
      parentId: { type: ["string", "null"], description: "Optional target parent conversation id, or null for a top-level conversation. Overrides sibling." },
      model: { type: "string", description: "Optional model id to pin on the conversation (e.g. claude-haiku-5-5, gpt-6-luna, @cf/zai-org/glm-5.3-flash)" },
      reasoning: { type: "string", description: "Optional reasoning effort for the conversation (low, medium, or high)" },
      mode: { type: "string", enum: ["full", "coordinate", "work"], description: "Optional tool policy mode for the conversation" },
    },
    required: ["task"],
  },
  execute: async (args, ctx) => {
    const request = parseSpawnArgs(args);
    const explicitMode = typeof args.mode === "string" ? parseChatToolMode(args.mode) ?? undefined : undefined;
    if (args.mode !== undefined && !explicitMode) {
      return JSON.stringify({ ok: false, error: "mode must be full, coordinate, or work" });
    }
    const email = ctx.identity.email.toLowerCase();
    const resolved = await resolveCreateParentId(
      ctx.env.DB as unknown as SessionStoreDb,
      email,
      ctx.sessionId,
      {
        parentId: args.parentId,
        sibling: args.sibling,
        relation: args.parentId === undefined && args.sibling !== true ? "child" : undefined,
      },
    );
    if (!resolved.ok) {
      return JSON.stringify({ ok: false, error: resolved.message });
    }
    if (resolved.parentId && explicitMode) {
      const parentPolicy = await readChatPolicy(ctx.env.DB, resolved.ownerEmail, resolved.parentId);
      const cap = capChildToolMode(parentPolicy.mode, explicitMode);
      if (!cap.ok) {
        return JSON.stringify({ ok: false, error: cap.error });
      }
    }
    const policyParentId = resolved.parentId ?? ctx.sessionId;
    const inherited = await resolveInheritedChildModel(ctx.env.DB, email, policyParentId, request.model, request.reasoning);
    if (inherited.error) {
      return JSON.stringify({ ok: false, error: inherited.error });
    }
    const choice = inherited.choice;
    const reasoning = inherited.reasoning;
    const childId = crypto.randomUUID();
    if (resolved.parentId) {
      await sessionWrite(ctx.env.DB as unknown as SessionStoreDb, SESSION_SQL.S05_OPEN, [childId, request.name, resolved.ownerEmail, resolved.parentId]);
    } else {
      await sessionWrite(ctx.env.DB as unknown as SessionStoreDb, SESSION_SQL.S01_OPEN, [childId, request.name, resolved.ownerEmail]);
    }
    const policy = resolved.parentId
      ? await inheritChildPolicyOnSpawn(ctx.env.DB, resolved.ownerEmail, resolved.parentId, childId, explicitMode).catch(() => null)
      : explicitMode
        ? await import("./chat-policy").then((m) => m.writeChatPolicy(ctx.env.DB, resolved.ownerEmail, childId, { mode: explicitMode })).catch(() => null)
        : null;
    if (choice || reasoning) {
      const { openPiChat } = await import("./pi-engine/routes");
      const chat = await openPiChat(ctx.env, ctx.identity.email, childId);
      if (choice) await chat.setModel(choice.provider, choice.id);
      if (reasoning) await chat.applyThinkingLevel(reasoning);
      const settingsPatch = childAgentSettingsPatch(choice, reasoning);
      if (settingsPatch) await chat.setAgentSettings(settingsPatch);
    }
    const { sessionControl } = await import("./session-control");
    const opening = resolved.parentId ? childTaskMessage(resolved.parentId, request.task) : request.task;
    await (await sessionControl(ctx.env, ctx.identity, childId)).inject(opening, `child:${childId}:task`);
    return JSON.stringify({
      ok: true,
      childId,
      id: childId,
      name: request.name,
      parentId: resolved.parentId,
      relation: resolved.relation,
      ...(choice ? { model: choice.id } : {}),
      ...(reasoning ? { reasoning } : {}),
      ...(policy ? { mode: policy.mode } : {}),
    });
  },
};

export const WAIT_CHILD_TOOL: ToolDef = {
  name: "wait_child",
  description: "Wait until a child conversation you started finishes its turn, up to seconds (default 120, at most 600), and return its last answer.",
  parameters: {
    type: "object",
    properties: {
      childId: { type: "string", description: "The id spawn_child returned" },
      seconds: { type: "number", description: "At most 600; default 120" },
    },
    required: ["childId"],
  },
  execute: async (args, ctx) => {
    const childId = typeof args.childId === "string" ? args.childId.trim() : "";
    const child = childId ? await ownedChild(ctx, childId) : null;
    if (!child) return JSON.stringify({ ok: false, error: "unknown child; only children this conversation started can be waited on" });
    const seconds = waitSeconds(args.seconds);
    const { sessionControl } = await import("./session-control");
    const control = await sessionControl(ctx.env, ctx.identity, childId);
    const startedAt = Date.now();
    const deadline = startedAt + seconds * 1000;
    let running = (await control.state()).sessionStatus === "running";
    while (running && Date.now() < deadline && !ctx.signal?.aborted) {
      const aborted = await sleepPoll(POLL_MS, ctx.signal);
      if (aborted) break;
      running = (await control.state()).sessionStatus === "running";
    }
    if (ctx.signal?.aborted) {
      return formatKilledByOwner({ tool: "wait_child", elapsedMs: Date.now() - startedAt, terminated: true });
    }
    const failure = running ? null : await control.failure().catch(() => null);
    const outcome = waitOutcome(child.name, running, await lastAssistantText(ctx, childId), seconds, failure);
    return JSON.stringify({ ok: true, childId, ...outcome });
  },
};
