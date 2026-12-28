import { loadChatPolicy, writeChatPolicy } from "../chat-policy";
import { readD1 } from "../d1-read";
import { cloneSporeStateAtTurn } from "../spore/cell";
import { SESSION_SQL, sessionWrite, type SessionStoreDb } from "../domain/Session/Session.store";
import type { Hono } from "hono";
import { readQueuedMessage } from "./message-queue";
import { readTransfer, TRANSFER_MAX_BYTES, type ChatTransfer, type TransferEntry } from "./chat-transfer";
import { getAgentByName } from "agents-pi";
import * as rpc from "../rpc/contract";
import type { AppEnv } from "../app-env";
import type { PiChatAgent } from "./pi-chat-agent";
import { PI_ENGINE_MODEL_CHOICES } from "./gateway-models";
import { parseForkPoint, type ForkEntry } from "./fork";
import { dropLeadingNonUserRows, IMPORTED_CONTEXT_ROW_LIMIT, transcriptRowsToPiEntries, type TranscriptRow } from "./think-convert";
import { copyWorkspaceDisk, listWorkspaceSnapshots, workspaceDiskState } from "../workspace";
import type { AccessIdentity } from "../auth";

const IMPORT_TIMEOUT_MS = 300_000;

export const PI_CHAT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{7,62}$/;

export function piChatObjectName(ownerEmail: string, chatId: string): string {
  return `${ownerEmail.toLowerCase()}/${chatId}`;
}

type PiEnv = { PI_CHAT: DurableObjectNamespace<PiChatAgent> };

export async function openPiChat(env: AppEnv["Bindings"], ownerEmail: string, chatId: string) {
  const email = ownerEmail.toLowerCase();
  return rpc.command("PiChat.open", async () => {
    const stub = await getAgentByName((env as unknown as PiEnv).PI_CHAT, piChatObjectName(email, chatId));
    await stub.bind({ email }, chatId);
    return stub;
  });
}

async function ownedUnboundPiChat(c: { env: AppEnv["Bindings"]; get: (key: "identity") => { email: string } }, chatId: string) {
  if (!PI_CHAT_ID_PATTERN.test(chatId)) throw new Error("invalid chat id");
  const email = c.get("identity").email.toLowerCase();
  const owned = c.env.DB.prepare("SELECT id FROM sessions WHERE id = ? AND owner_email = ? AND engine = 'pi'").bind(chatId, email).first();
  const opened = rpc.query("PiChat.resolve", () => getAgentByName((c.env as unknown as PiEnv).PI_CHAT, piChatObjectName(email, chatId)));
  const [row, stub] = await Promise.all([owned, opened]);
  return row ? { stub, email } : null;
}

async function ownedPiChat(c: { env: AppEnv["Bindings"]; get: (key: "identity") => { email: string } }, chatId: string) {
  const owned = await ownedUnboundPiChat(c, chatId);
  if (!owned) return null;
  await owned.stub.bind({ email: owned.email }, chatId);
  return owned.stub;
}

export async function seedPiChatEntries(env: AppEnv["Bindings"], email: string, chatId: string, entries: readonly ForkEntry[]): Promise<number> {
  const owner = email.toLowerCase();
  return rpc.command("PiChat.seedFromFork", async () => {
    const target = await getAgentByName((env as unknown as PiEnv).PI_CHAT, piChatObjectName(owner, chatId));
    await target.bind({ email: owner }, chatId);
    return target.seedFromFork(entries);
  });
}

export async function forkPiChat(env: AppEnv["Bindings"], email: string, sourceId: string, sourceName: string, atMessageId: string): Promise<{ sessionId: string; name: string; messageCount: number }> {
  const owner = email.toLowerCase();
  const entryId = parseForkPoint(atMessageId);
  if (entryId === null) throw new Error("Fork point was not found in this conversation.");
  const entries = await rpc.query("PiChat.forkEntriesAt", async () => {
    const source = await getAgentByName((env as unknown as PiEnv).PI_CHAT, piChatObjectName(owner, sourceId));
    await source.bind({ email: owner }, sourceId);
    return source.forkEntriesAt(entryId);
  });
  const forkId = crypto.randomUUID();
  const name = `Fork · ${sourceName}`.slice(0, 200);
  const { mode, scope } = await loadChatPolicy(env.DB, owner, sourceId);
  if (mode !== "full" || scope.length > 0) await writeChatPolicy(env.DB, owner, forkId, { mode, scope });
  await sessionWrite(env.DB as unknown as SessionStoreDb, SESSION_SQL.S01_OPEN, [forkId, name, owner]);
  try {
    const messageCount = await rpc.command("PiChat.seedFromFork", async () => {
      const target = await getAgentByName((env as unknown as PiEnv).PI_CHAT, piChatObjectName(owner, forkId));
      await target.bind({ email: owner }, forkId);
      return target.seedFromFork(entries);
    });
    const [spore] = await Promise.all([
      cloneSporeStateAtTurn(env.DB, owner, sourceId, forkId, entryId).catch((error: unknown) => {
        console.error("pi_fork_spore_clone_failed", { err: String(error) });
        return null;
      }),
      copyWorkspaceDisk(env, { email: owner } as AccessIdentity, { kind: "chat", chatId: sourceId }, { kind: "chat", chatId: forkId }).catch((error: unknown) => console.error("pi_fork_disk_copy_failed", { err: String(error) })),
    ]);
    return { sessionId: forkId, name, messageCount, ...(spore ? { spore } : {}) };
  } catch (error) {
    await sessionWrite(env.DB as unknown as SessionStoreDb, SESSION_SQL.S02_DELETE, [forkId, owner]).catch(() => undefined);
    throw error;
  }
}

export async function convertThinkChatToPi(env: AppEnv["Bindings"], identity: AccessIdentity, sessionId: string, options: { force?: boolean } = {}): Promise<{ sessionId: string; entries: number }> {
  const owner = identity.email.toLowerCase();
  const row = await env.DB.prepare("SELECT engine FROM sessions WHERE id = ? AND owner_email = ?").bind(sessionId, owner).first<{ engine: string | null }>();
  if (!row) throw new Error("conversation not found");
  if (row.engine === "pi" && !options.force) return { sessionId, entries: 0 };
  const rows = await env.DB.prepare("SELECT ts, role, tool, is_error, content, meta_json FROM (SELECT id, ts, role, tool, is_error, content, meta_json FROM conversation_entries WHERE session_id = ? AND owner_email = ? ORDER BY id DESC LIMIT ?) ORDER BY id ASC").bind(sessionId, owner, IMPORTED_CONTEXT_ROW_LIMIT).all<TranscriptRow>();
  const entries = transcriptRowsToPiEntries(dropLeadingNonUserRows(rows.results ?? []));
  const seeded = await rpc.command("PiChat.seedFromThink", async () => {
    const target = await getAgentByName((env as unknown as PiEnv).PI_CHAT, piChatObjectName(owner, sessionId));
    await target.bind({ email: owner }, sessionId);
    return target.replaceFromImport(entries);
  });
  await sessionWrite(env.DB as unknown as SessionStoreDb, SESSION_SQL.S03_ENGINE, [sessionId, owner]);
  return { sessionId, entries: seeded };
}

export function registerPiEngineRoutes(app: Hono<AppEnv>) {
  app.post("/api/pi/convert-think/:id", async (c) => {
    try {
      const result = await convertThinkChatToPi(c.env, c.get("identity"), c.req.param("id"), { force: c.req.query("force") === "1" });
      return c.json({ ok: true, command: "POST /api/pi/convert-think/:id", result });
    } catch (error) {
      return c.json({ ok: false, command: "POST /api/pi/convert-think/:id", error: { code: "CONVERT_FAILED", message: error instanceof Error ? error.message : String(error) } }, 500);
    }
  });

  app.post("/api/pi/chats", async (c) => {
    const email = c.get("identity").email.toLowerCase();
    const body = await c.req.json<{ name?: string }>().catch(() => ({} as { name?: string }));
    const chatId = crypto.randomUUID();
    const name = (body.name ?? "").trim().slice(0, 120) || "Pi chat";
    await sessionWrite(c.env.DB as unknown as SessionStoreDb, SESSION_SQL.S01_OPEN, [chatId, name, email]);
    return c.json({ ok: true, result: { chatId, engine: "pi" } });
  });

  app.post("/api/pi/chats/:id/messages", async (c) => {
    const stub = await ownedPiChat(c, c.req.param("id")).catch(() => null);
    if (!stub) return c.json({ ok: false, error: { code: "NOT_FOUND", message: "chat not found" } }, 404);
    const body = await c.req.json<{ text?: string; operationId?: string }>();
    const text = (body.text ?? "").trim();
    if (!text) return c.json({ ok: false, error: { code: "EMPTY", message: "text is required" } }, 400);
    const receipt = await stub.submit(text, body.operationId);
    const title = text.replace(/\s+/g, " ").slice(0, 80);
    await sessionWrite(c.env.DB as unknown as SessionStoreDb, SESSION_SQL.S04_TOUCH, [title, c.req.param("id")]);
    return c.json({ ok: true, result: receipt });
  });

  app.get("/api/pi/chats/:id/operations/:op", async (c) => {
    const stub = await ownedPiChat(c, c.req.param("id")).catch(() => null);
    if (!stub) return c.json({ ok: false, error: { code: "NOT_FOUND", message: "chat not found" } }, 404);
    const result = await stub.wait(c.req.param("op"));
    return c.json({ ok: true, result });
  });

  app.post("/api/pi/chats/:id/model", async (c) => {
    const stub = await ownedPiChat(c, c.req.param("id")).catch(() => null);
    if (!stub) return c.json({ ok: false, error: { code: "NOT_FOUND", message: "chat not found" } }, 404);
    const body = await c.req.json<{ provider?: string; id?: string }>().catch(() => ({} as { provider?: string; id?: string }));
    const choice = PI_ENGINE_MODEL_CHOICES.find((model) => model.provider === body.provider && model.id === body.id);
    if (!choice) return c.json({ ok: false, error: { code: "UNKNOWN_MODEL", message: "unknown model" } }, 400);
    await stub.setModel(choice.provider, choice.id);
    return c.json({ ok: true, result: choice });
  });

  app.get("/api/sessions/:id/engine", async (c) => {
    const email = c.get("identity").email.toLowerCase();
    const row = await c.env.DB.prepare("SELECT engine FROM sessions WHERE id = ? AND owner_email = ?").bind(c.req.param("id"), email).first<{ engine: string }>();
    if (!row) return c.json({ ok: false, error: { code: "NOT_FOUND", message: "session not found" } }, 404);
    return c.json({ ok: true, result: { engine: row.engine === "pi" ? "pi" : "think" } });
  });

  app.get("/api/pi/models", (c) => c.json({ ok: true, result: { models: PI_ENGINE_MODEL_CHOICES } }));

  app.get("/api/pi/chats/:id/live", async (c) => {
    const chatId = c.req.param("id");
    if (!PI_CHAT_ID_PATTERN.test(chatId)) return c.json({ ok: false, error: { code: "NOT_FOUND", message: "chat not found" } }, 404);
    const email = c.get("identity").email.toLowerCase();
    const ownership = readD1("live_owner", () => c.env.DB.prepare("SELECT id, engine FROM sessions WHERE id = ? AND owner_email = ?").bind(chatId, email).first<{ id: string; engine: string | null }>());
    const loading = rpc.query("PiChat.slimLive", () => getAgentByName((c.env as unknown as PiEnv).PI_CHAT, piChatObjectName(email, chatId)).then((stub) => stub.slimLiveFor({ email }, chatId)));
    const [row, view] = await Promise.all([ownership, loading.catch(() => null)]);
    if (!row) return c.json({ ok: false, error: { code: "NOT_FOUND", message: "chat not found" } }, 404);
    if (row.engine !== "pi") {
      return c.json({
        ok: true,
        result: {
          engine: "think",
          entries: [],
          busy: false,
          compacting: false,
          model: "",
          partial: null,
          tools: [],
          queued: 0,
          entryTimes: {},
          olderCount: 0,
        },
      } as Record<string, unknown>);
    }
    if (!view) return c.json({ ok: false, error: { code: "NOT_FOUND", message: "chat not found" } }, 404);
    return c.json({ ok: true, result: JSON.parse(JSON.stringify(view)) } as Record<string, unknown>);
  });

  app.get("/api/pi/chats/:id/entries", async (c) => {
    const stub = await ownedPiChat(c, c.req.param("id")).catch(() => null);
    if (!stub) return c.json({ ok: false, error: { code: "NOT_FOUND", message: "chat not found" } }, 404);
    const before = Number(c.req.query("before") ?? Number.MAX_SAFE_INTEGER);
    const limit = Number(c.req.query("limit") ?? 80);
    const page: unknown = JSON.parse(JSON.stringify(await stub.entriesPage(Number.isFinite(before) ? before : Number.MAX_SAFE_INTEGER, Number.isFinite(limit) ? limit : 80)));
    return c.json({ ok: true, result: page } as Record<string, unknown>);
  });

  app.get("/api/pi/chats/:id/export", async (c) => {
    const chatId = c.req.param("id");
    const email = c.get("identity").email.toLowerCase();
    const row = await c.env.DB.prepare("SELECT name, created_at, updated_at, pinned FROM sessions WHERE id = ? AND owner_email = ? AND engine = 'pi'").bind(chatId, email).first<{ name: string | null; created_at: string | null; updated_at: string | null; pinned: number | null }>();
    const stub = row ? await ownedPiChat(c, chatId).catch(() => null) : null;
    if (!row || !stub) return c.json({ ok: false, error: { code: "NOT_FOUND", message: "chat not found" } }, 404);
    const entries: TransferEntry[] = JSON.parse(JSON.stringify(await rpc.query("PiChat.exportEntries", () => stub.exportEntries())));
    const transfer: ChatTransfer = { version: 1, id: chatId, name: row.name ?? "Chat", createdAt: row.created_at, updatedAt: row.updated_at, pinned: row.pinned === 1, entries };
    return c.json({ ok: true, result: transfer } as Record<string, unknown>);
  });

  app.post("/api/pi/chats/import", async (c) => {
    if (Number(c.req.header("content-length") ?? 0) > TRANSFER_MAX_BYTES) return c.json({ ok: false, error: { code: "TOO_LARGE", message: "chat export is too large" } }, 413);
    const transfer = readTransfer(await c.req.json().catch(() => null));
    if (!transfer || !PI_CHAT_ID_PATTERN.test(transfer.id)) return c.json({ ok: false, error: { code: "BAD_EXPORT", message: "not a chat export" } }, 400);
    const email = c.get("identity").email.toLowerCase();
    const existing = await c.env.DB.prepare("SELECT owner_email FROM sessions WHERE id = ?").bind(transfer.id).first<{ owner_email: string }>();
    if (existing) return c.json({ ok: false, error: { code: "EXISTS", message: "a chat with this id already exists" } }, 409);
    await sessionWrite(c.env.DB as unknown as SessionStoreDb, SESSION_SQL.S20_IMPORT_OPEN, [
      transfer.id,
      transfer.name,
      email,
      transfer.pinned ? 1 : 0,
      transfer.createdAt,
      transfer.updatedAt,
    ]);
    try {
      const imported = await rpc.command("PiChat.importTransfer", async () => {
        const target = await getAgentByName((c.env as unknown as PiEnv).PI_CHAT, piChatObjectName(email, transfer.id));
        await target.bind({ email }, transfer.id);
        return target.importTransfer(transfer.entries);
      }, IMPORT_TIMEOUT_MS);
      return c.json({ ok: true, result: { chatId: transfer.id, entries: imported } });
    } catch (error) {
      await sessionWrite(c.env.DB as unknown as SessionStoreDb, SESSION_SQL.S02_DELETE, [transfer.id, email]).catch(() => undefined);
      return c.json({ ok: false, error: { code: "IMPORT_FAILED", message: error instanceof Error ? error.message : String(error) } }, 500);
    }
  });

  app.get("/api/pi/chats/:id/entries/:entryId", async (c) => {
    const stub = await ownedPiChat(c, c.req.param("id")).catch(() => null);
    if (!stub) return c.json({ ok: false, error: { code: "NOT_FOUND", message: "chat not found" } }, 404);
    const entry: unknown = JSON.parse(JSON.stringify(await stub.fullEntry(Number(c.req.param("entryId")))));
    if (!entry) return c.json({ ok: false, error: { code: "NOT_FOUND", message: "entry not found" } }, 404);
    return c.json({ ok: true, result: { entry } } as Record<string, unknown>);
  });

  app.get("/api/pi/chats/:id", async (c) => {
    const stub = await ownedPiChat(c, c.req.param("id")).catch(() => null);
    if (!stub) return c.json({ ok: false, error: { code: "NOT_FOUND", message: "chat not found" } }, 404);
    const busy: boolean = await stub.busy();
    const sandboxId: string = await stub.sandboxId();
    const entries: unknown = JSON.parse(await stub.transcriptJson());
    return c.json({ ok: true, result: { busy, sandboxId, entries } } as Record<string, unknown>);
  });

  app.post("/api/pi/chats/:id/workspace/recycle", async (c) => {
    const stub = await ownedPiChat(c, c.req.param("id")).catch(() => null);
    if (!stub) return c.json({ ok: false, error: { code: "NOT_FOUND", message: "chat not found" } }, 404);
    try {
      const result = await stub.recycleWorkspace();
      return c.json({ ok: true, result });
    } catch (error) {
      return c.json({ ok: false, error: { code: "RECYCLE_FAILED", message: error instanceof Error ? error.message : String(error) } }, 502);
    }
  });

  app.get("/api/pi/chats/:id/workspace/snapshots", async (c) => {
    const chatId = c.req.param("id");
    const stub = await ownedPiChat(c, chatId).catch(() => null);
    if (!stub) return c.json({ ok: false, error: { code: "NOT_FOUND", message: "chat not found" } }, 404);
    const snapshots = await listWorkspaceSnapshots(c.env, c.get("identity"), 20, { kind: "chat", chatId });
    return c.json({ ok: true, result: { snapshots } });
  });

  app.get("/api/pi/chats/:id/workspace/disk", async (c) => {
    const chatId = c.req.param("id");
    const stub = await ownedPiChat(c, chatId).catch(() => null);
    if (!stub) return c.json({ ok: false, error: { code: "NOT_FOUND", message: "chat not found" } }, 404);
    const state = await workspaceDiskState(c.env, c.get("identity"), { kind: "chat", chatId });
    return c.json({ ok: true, result: state });
  });

  // A failed lookup must stay a 500 here: the tab retries those, but treats "not found" as final.
  app.post("/api/pi/chats/:id/queue", async (c) => {
    const stub = await ownedPiChat(c, c.req.param("id"));
    if (!stub) return c.json({ ok: false, error: { code: "NOT_FOUND", message: "chat not found" } }, 404);
    const message = readQueuedMessage(await c.req.json().catch(() => null));
    if (!message) return c.json({ ok: false, error: { code: "INVALID", message: "a queued message needs an id and text or an image" } }, 400);
    const result = await rpc.command("PiChat.queueMessage", () => stub.queueMessage(message));
    if (result.rejected) return c.json({ ok: false, error: { code: "REJECTED", message: result.rejected } }, 422);
    return c.json({ ok: true, result: JSON.parse(JSON.stringify(result)) } as Record<string, unknown>);
  });

  app.delete("/api/pi/chats/:id/queue", async (c) => {
    const stub = await ownedPiChat(c, c.req.param("id"));
    if (!stub) return c.json({ ok: false, error: { code: "NOT_FOUND", message: "chat not found" } }, 404);
    const body = await c.req.json<{ ids?: unknown }>().catch(() => null);
    const ids = Array.isArray(body?.ids) ? body.ids.filter((id): id is string => typeof id === "string") : [];
    const result = await rpc.command("PiChat.unqueueMessages", () => stub.unqueueMessages(ids));
    return c.json({ ok: true, result: JSON.parse(JSON.stringify(result)) } as Record<string, unknown>);
  });

  app.post("/api/pi/chats/:id/abort", async (c) => {
    const stub = await ownedPiChat(c, c.req.param("id")).catch(() => null);
    if (!stub) return c.json({ ok: false, error: { code: "NOT_FOUND", message: "chat not found" } }, 404);
    await stub.abortAll();
    return c.json({ ok: true, result: { aborted: true } });
  });

  app.post("/api/pi/chats/:id/tools/stop", async (c) => {
    const stub = await ownedPiChat(c, c.req.param("id")).catch(() => null);
    if (!stub) return c.json({ ok: false, error: { code: "NOT_FOUND", message: "chat not found" } }, 404);
    const body = await c.req.json<{ callIds?: unknown }>().catch(() => null);
    const callIds = Array.isArray(body?.callIds) ? body.callIds.filter((id): id is string => typeof id === "string" && id.length > 0).slice(0, 50) : [];
    if (!callIds.length) return c.json({ ok: false, error: { code: "BAD_REQUEST", message: "callIds is required" } }, 400);
    const tools = await rpc.command("PiChat.stopTools", () => stub.stopTools(callIds));
    return c.json({ ok: true, result: { tools: { ...tools } } });
  });

  app.post("/api/pi/chats/:id/crash", async (c) => {
    const stub = await ownedPiChat(c, c.req.param("id")).catch(() => null);
    if (!stub) return c.json({ ok: false, error: { code: "NOT_FOUND", message: "chat not found" } }, 404);
    await stub.crash().catch(() => undefined);
    return c.json({ ok: true, result: { crashed: true } });
  });
}
