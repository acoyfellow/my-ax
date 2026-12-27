import { SESSION_SQL, sessionWrite, type SessionStoreDb } from "./domain/Session/Session.store";
import { normalizeTargetParentId, reparentSession, resolveCreateParentId } from "./session-reparent";
import { childAgentSettingsPatch, childTaskMessage } from "./agent-tree";
import { capChildToolMode, inheritChildPolicyOnSpawn, parseChatToolMode, readChatPolicy, resolveInheritedChildModel, writeChatPolicy } from "./chat-policy";
import { Effect } from "effect";
import { deleteOwnedArtifact, listOwnedArtifacts, renameOwnedArtifact, updateOwnedArtifactSource } from "./artifacts";
import { resolveBridgeOrigin } from "./bridge-origin";
import { SkillService } from "./commands/skills";
import { probeMcp } from "./mcp-probe";
import { makeOAuthClientStore } from "./oauth-store";
import { SavedRecipeService } from "./saved-recipes";
import type { ToolContext, ToolDef } from "./types";

type Args = Record<string, unknown>;

const text = (value: unknown) => (typeof value === "string" ? value : "");
const ok = (body: Record<string, unknown>) => JSON.stringify({ ok: true, ...body });

function unknownAction(kind: string, action: unknown): never {
  throw new Error(`unknown ${kind} action: ${String(action)}`);
}

export const MANAGE_WIDGETS_TOOL: ToolDef = {
  name: "manage_widgets",
  description: "List, rename, change the source of, or delete the owner's saved widgets (Svelte artifacts). Create new ones with create_svelte_artifact and read source with get_artifact. update_source keeps the same id, so every place the widget is shown picks up the change. Ask the owner before delete.",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "rename", "update_source", "delete"] },
      id: { type: "string", description: "Widget id" },
      title: { type: "string", description: "New title, for rename" },
      source: { type: "string", description: "Complete new Svelte 5 source, for update_source" },
    },
    required: ["action"],
  },
  execute: async (args: Args, ctx: ToolContext) => {
    const id = text(args.id);
    if (args.action === "list") return ok({ widgets: await listOwnedArtifacts(ctx.env, ctx.identity) });
    if (args.action === "rename") return ok({ renamed: await renameOwnedArtifact(ctx.env, ctx.identity, id, text(args.title)) });
    if (args.action === "update_source") {
      const updated = await updateOwnedArtifactSource(ctx.env, ctx.identity, id, text(args.source));
      if (!updated) return JSON.stringify({ ok: false, error: "widget not found" });
      return ok({ kind: "svelte-artifact", ...updated });
    }
    if (args.action === "delete") return ok({ deleted: await deleteOwnedArtifact(ctx.env, ctx.identity, id) });
    return unknownAction("widget", args.action);
  },
};

export const MANAGE_SKILLS_TOOL: ToolDef = {
  name: "manage_skills",
  description: "List, get, create, update, or delete the owner's skills. A skill is saved instructions the owner calls with /name. Ask the owner before delete.",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "get", "create", "update", "delete"] },
      id: { type: "string", description: "Skill id, for get, update and delete" },
      name: { type: "string", description: "Slash name, lowercase with hyphens" },
      description: { type: "string" },
      instructions: { type: "string", description: "Full instructions in markdown" },
    },
    required: ["action"],
  },
  execute: async (args: Args, ctx: ToolContext) => {
    const skills = new SkillService(ctx.env.DB, ctx.identity.email);
    const id = text(args.id);
    const draft = {
      ...(typeof args.name === "string" ? { name: args.name } : {}),
      ...(typeof args.description === "string" ? { description: args.description } : {}),
      ...(typeof args.instructions === "string" ? { instructions: args.instructions } : {}),
    };
    if (args.action === "list") return ok({ skills: await skills.list() });
    if (args.action === "get") return ok({ skill: await skills.get(id) });
    if (args.action === "create") return ok({ skill: await skills.create(draft) });
    if (args.action === "update") return ok({ skill: await skills.update(id, draft) });
    if (args.action === "delete") {
      await skills.remove(id);
      return ok({ deleted: id });
    }
    return unknownAction("skill", args.action);
  },
};

export const MANAGE_RECIPES_TOOL: ToolDef = {
  name: "manage_recipes",
  description: "List, get, create, update, or delete the owner's saved recipes (reusable codemode scripts). A new recipe waits for the owner's approval before it can run. Ask the owner before delete.",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "get", "create", "update", "delete"] },
      id: { type: "string", description: "Recipe id, for get, update and delete" },
      recipe: { type: "object", description: "For create and update: { name, description, code, inputSchema? }" },
    },
    required: ["action"],
  },
  execute: async (args: Args, ctx: ToolContext) => {
    const recipes = new SavedRecipeService(ctx.env, ctx.identity.email);
    const id = text(args.id);
    if (args.action === "list") return ok({ recipes: await recipes.list() });
    if (args.action === "get") return ok({ recipe: await recipes.get(id) });
    if (args.action === "create") return ok({ recipe: await recipes.create(args.recipe) });
    if (args.action === "update") return ok({ recipe: await recipes.update(id, args.recipe) });
    if (args.action === "delete") return ok({ deleted: await recipes.delete(id) });
    return unknownAction("recipe", args.action);
  },
};

function connectorStore(ctx: ToolContext) {
  const binding = ctx.env.OAUTH_CLIENT;
  if (!binding) throw new Error("connector store is not configured");
  const origin = resolveBridgeOrigin(ctx.env.BRIDGE_BASE_URL);
  if (!origin) throw new Error("BRIDGE_BASE_URL is not set, so connectors can't be managed from chat. Use Settings, Connections.");
  return makeOAuthClientStore(binding, origin);
}

export const MANAGE_CONNECTORS_TOOL: ToolDef = {
  name: "manage_connectors",
  description: "List, add, rename, or remove the owner's own MCP connectors. add probes the URL first; if the server needs OAuth, tell the owner to finish sign-in in Settings, Connections. Ask the owner before remove.",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "add", "rename", "remove"] },
      id: { type: "string", description: "Connector id, for rename and remove" },
      url: { type: "string", description: "MCP server URL, for add" },
      displayName: { type: "string", description: "New name, for rename" },
    },
    required: ["action"],
  },
  execute: async (args: Args, ctx: ToolContext) => {
    const store = connectorStore(ctx);
    const email = ctx.identity.email;
    if (args.action === "list") return ok({ connectors: await store.listUserMcps(email) });
    if (args.action === "add") {
      const probe = await Effect.runPromise(probeMcp(text(args.url)));
      if (!probe.ok) return JSON.stringify({ ok: false, error: probe.detail });
      return ok({ connector: await store.addUserMcp(email, probe.connector) });
    }
    if (args.action === "rename") return ok({ connector: await store.renameUserMcp(email, text(args.id), text(args.displayName)) });
    if (args.action === "remove") {
      await store.removeUserMcp(email, text(args.id));
      return ok({ removed: text(args.id) });
    }
    return unknownAction("connector", args.action);
  },
};

export const MANAGE_CONVERSATIONS_TOOL: ToolDef = {
  name: "manage_conversations",
  description: "List, rename, move/reparent, or create the owner's conversations at any nesting level (top-level root, sibling of this chat, child, or under any owned parentId). To delete one, ask the owner to do it from the sidebar.",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "rename", "move", "create"] },
      id: { type: "string", description: "Conversation id for rename or move. Omit to target this conversation." },
      name: { type: "string", description: "Conversation name for rename or create." },
      parentId: { type: ["string", "null"], description: "For move or create: target parent conversation id, or null/empty string for top level (no parent)." },
      relation: { type: "string", enum: ["root", "sibling", "child"], description: "For create (when parentId is omitted): root (top-level, default), sibling (same parent as this chat), or child (under this chat)." },
      task: { type: "string", description: "For create: optional opening message to inject and start running immediately." },
      model: { type: "string", description: "For create: optional model id to pin." },
      reasoning: { type: "string", description: "For create: optional reasoning level (low, medium, or high)." },
      mode: { type: "string", enum: ["full", "coordinate", "work"], description: "For create: optional tool policy mode." },
      limit: { type: "number", description: "For list: max rows, default 50" },
    },
    required: ["action"],
  },
  execute: async (args: Args, ctx: ToolContext) => {
    const email = ctx.identity.email;
    if (args.action === "list") {
      const limit = Math.max(1, Math.min(Number(args.limit) || 50, 200));
      const rows = await ctx.env.DB.prepare("SELECT id, name, status, pinned, parent_id AS parentId, updated_at FROM sessions WHERE owner_email = ? ORDER BY updated_at DESC LIMIT ?")
        .bind(email, limit).all();
      return ok({ conversations: rows.results ?? [] });
    }
    if (args.action === "rename") {
      const id = text(args.id) || ctx.sessionId || "";
      const name = text(args.name).trim().slice(0, 200);
      if (!name) throw new Error("name is required");
      const result = await sessionWrite(ctx.env.DB as unknown as SessionStoreDb, SESSION_SQL.S08_NAME, [name, id, email]);
      return ok({ renamed: (result.meta?.changes ?? 0) > 0, id, name });
    }
    if (args.action === "move") {
      const id = text(args.id) || ctx.sessionId || "";
      if (!id) throw new Error("conversation id is required");
      if (!Object.prototype.hasOwnProperty.call(args, "parentId")) {
        throw new Error("parentId is required (pass null or empty string for top level)");
      }
      const target = normalizeTargetParentId(args.parentId);
      if (target === undefined) throw new Error("parentId must be a conversation id string or null");
      const res = await reparentSession(ctx.env.DB as unknown as SessionStoreDb, email, id, target);
      if (!res.ok) return JSON.stringify({ ok: false, error: res.message, code: res.code });
      return ok({ moved: res.moved, id: res.id, previousParentId: res.previousParentId, parentId: res.parentId });
    }
    if (args.action === "create") {
      const explicitMode = typeof args.mode === "string" ? parseChatToolMode(args.mode) ?? undefined : undefined;
      if (args.mode !== undefined && !explicitMode) {
        return JSON.stringify({ ok: false, error: "mode must be full, coordinate, or work" });
      }
      const resolved = await resolveCreateParentId(
        ctx.env.DB as unknown as SessionStoreDb,
        email,
        ctx.sessionId,
        { parentId: args.parentId, relation: args.relation },
      );
      if (!resolved.ok) return JSON.stringify({ ok: false, error: resolved.message, code: resolved.code });
      if (resolved.parentId && explicitMode) {
        const parentPolicy = await readChatPolicy(ctx.env.DB, resolved.ownerEmail, resolved.parentId);
        const cap = capChildToolMode(parentPolicy.mode, explicitMode);
        if (!cap.ok) return JSON.stringify({ ok: false, error: cap.error });
      }
      const id = crypto.randomUUID();
      const rawTask = text(args.task).trim();
      const name = (text(args.name).replace(/\s+/g, " ").trim() || rawTask.replace(/\s+/g, " ") || `Session ${id.slice(0, 8)}`).slice(0, 200);
      const reqModel = typeof args.model === "string" && args.model.trim() ? args.model.trim() : undefined;
      const reqReasoning = typeof args.reasoning === "string" && args.reasoning.trim() ? args.reasoning.trim() : undefined;
      const policyBase = resolved.parentId ?? ctx.sessionId;
      const inherited = reqModel || reqReasoning
        ? await resolveInheritedChildModel(ctx.env.DB, email.toLowerCase(), policyBase, reqModel, reqReasoning)
        : { choice: undefined, reasoning: undefined, error: undefined };
      if (inherited.error) return JSON.stringify({ ok: false, error: inherited.error });
      if (resolved.parentId) {
        await sessionWrite(ctx.env.DB as unknown as SessionStoreDb, SESSION_SQL.S05_OPEN, [id, name, resolved.ownerEmail, resolved.parentId]);
        await inheritChildPolicyOnSpawn(ctx.env.DB, resolved.ownerEmail, resolved.parentId, id, explicitMode).catch(() => null);
      } else {
        await sessionWrite(ctx.env.DB as unknown as SessionStoreDb, SESSION_SQL.S01_OPEN, [id, name, resolved.ownerEmail]);
        if (explicitMode) {
          await writeChatPolicy(ctx.env.DB, resolved.ownerEmail, id, { mode: explicitMode }).catch(() => null);
        }
      }
      if (inherited.choice || inherited.reasoning) {
        const { openPiChat } = await import("./pi-engine/routes");
        const chat = await openPiChat(ctx.env, email, id);
        if (inherited.choice) await chat.setModel(inherited.choice.provider, inherited.choice.id);
        if (inherited.reasoning) await chat.applyThinkingLevel(inherited.reasoning);
        const settingsPatch = childAgentSettingsPatch(inherited.choice, inherited.reasoning);
        if (settingsPatch) await chat.setAgentSettings(settingsPatch);
      }
      if (rawTask) {
        const { sessionControl } = await import("./session-control");
        const opening = resolved.parentId ? childTaskMessage(resolved.parentId, rawTask) : rawTask;
        await (await sessionControl(ctx.env, ctx.identity, id)).inject(opening, `conv:${id}:init`);
      }
      return ok({
        id,
        name,
        parentId: resolved.parentId,
        relation: resolved.relation,
        started: Boolean(rawTask),
        ...(inherited.choice ? { model: inherited.choice.id } : {}),
        ...(inherited.reasoning ? { reasoning: inherited.reasoning } : {}),
      });
    }
    return unknownAction("conversation", args.action);
  },
};

export const MANAGE_TOOLS: ToolDef[] = [MANAGE_WIDGETS_TOOL, MANAGE_SKILLS_TOOL, MANAGE_RECIPES_TOOL, MANAGE_CONNECTORS_TOOL, MANAGE_CONVERSATIONS_TOOL];
