import { SESSION_SQL, sessionWrite, type SessionStoreDb } from "./domain/Session/Session.store";
import type { ToolContext, ToolDef } from "./types";
import { childAgentSettingsPatch, childTaskMessage, parseSpawnArgs, waitOutcome, waitSeconds } from "./agent-tree";
import { inheritChildPolicyOnSpawn, parseChatToolMode, resolveInheritedChildModel } from "./chat-policy";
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
  description: "Start a child conversation for a side task. The child is an ordinary my.ax conversation on the same shared computer, with this conversation as its parent. It starts working on the task at once and you get its id back. When it ends a reply with a line starting DONE:, that line arrives here as a message. Use wait_child to wait for it.",
  parameters: {
    type: "object",
    properties: {
      task: { type: "string", description: "What the child should do, in full; it does not see this conversation" },
      name: { type: "string", description: "Optional short title for the child conversation" },
      model: { type: "string", description: "Optional model id to pin on the child conversation (e.g. claude-haiku-5-5, gpt-6-luna, @cf/zai-org/glm-5.3-flash)" },
      reasoning: { type: "string", description: "Optional reasoning effort for the child conversation (low, medium, or high)" },
      mode: { type: "string", enum: ["full", "coordinate", "work"], description: "Optional tool policy mode for the child conversation" },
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
    const parent = await ctx.env.DB.prepare("SELECT id FROM sessions WHERE id = ? AND owner_email = ?").bind(ctx.sessionId, email).first<{ id: string }>();
    if (!parent) return JSON.stringify({ ok: false, error: "this conversation is not owned by the caller" });
    const inherited = await resolveInheritedChildModel(ctx.env.DB, email, ctx.sessionId, request.model, request.reasoning);
    if (inherited.error) {
      return JSON.stringify({ ok: false, error: inherited.error });
    }
    const choice = inherited.choice;
    const reasoning = inherited.reasoning;
    const childId = crypto.randomUUID();
    await sessionWrite(ctx.env.DB as unknown as SessionStoreDb, SESSION_SQL.S05_OPEN, [childId, request.name, email, ctx.sessionId]);
    const policy = await inheritChildPolicyOnSpawn(ctx.env.DB, email, ctx.sessionId, childId, explicitMode).catch(() => null);
    if (choice || reasoning) {
      const { openPiChat } = await import("./pi-engine/routes");
      const chat = await openPiChat(ctx.env, ctx.identity.email, childId);
      if (choice) await chat.setModel(choice.provider, choice.id);
      if (reasoning) await chat.applyThinkingLevel(reasoning);
      const settingsPatch = childAgentSettingsPatch(choice, reasoning);
      if (settingsPatch) await chat.setAgentSettings(settingsPatch);
    }
    const { sessionControl } = await import("./session-control");
    await (await sessionControl(ctx.env, ctx.identity, childId)).inject(childTaskMessage(ctx.sessionId, request.task), `child:${childId}:task`);
    return JSON.stringify({
      ok: true,
      childId,
      name: request.name,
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
    const outcome = waitOutcome(child.name, running, await lastAssistantText(ctx, childId), seconds);
    return JSON.stringify({ ok: true, childId, ...outcome });
  },
};
