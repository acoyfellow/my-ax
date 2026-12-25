import { Effect } from "effect";
import { createSvelteArtifact, readOwnedSvelteArtifact } from "./artifacts";
import { databaseLayer } from "./effect/database";
import { SESSION_SQL, sessionWrite, type SessionStoreDb } from "./domain/Session/Session.store";
import { setSessionPinned } from "./session-pinning-program";
import { parsePinSizeValue } from "./session-pin-size";
import { getUserAgent } from "./agent-stub";
import { mergeTileState, parseTileState, type TileStateObject } from "./tile-panel";
import { compileCosmTileSvelte } from "./cosm-tile";
import type { AccessIdentity } from "./auth";
import type { Env, ToolContext, ToolDef } from "./types";

type TileRow = {
  id: string;
  name: string | null;
  tile_artifact_id: string | null;
  tile_state_json: string | null;
};

async function ownedTileRow(env: Env, ownerEmail: string, sessionId: string): Promise<TileRow | null> {
  return env.DB.prepare(
    "SELECT id, name, tile_artifact_id, tile_state_json FROM sessions WHERE id = ? AND owner_email = ?",
  ).bind(sessionId, ownerEmail.toLowerCase()).first<TileRow>();
}

async function broadcastTileUpdate(env: Env, ownerEmail: string, sessionId: string, tileArtifactId: string | null, tileState: TileStateObject): Promise<void> {
  try {
    await (await getUserAgent(env, ownerEmail)).announceSessionTile(sessionId, tileArtifactId, tileState);
  } catch {}
}

export async function readSessionTilePanel(env: Env, identity: AccessIdentity, sessionId: string) {
  const row = await ownedTileRow(env, identity.email, sessionId);
  if (!row) return null;
  const state = parseTileState(row.tile_state_json);
  const artifact = row.tile_artifact_id ? await readOwnedSvelteArtifact(env, identity, row.tile_artifact_id) : null;
  return {
    sessionId: row.id,
    name: row.name,
    artifactId: artifact?.id ?? null,
    title: artifact?.title ?? null,
    source: artifact?.source ?? null,
    state,
  };
}

export async function saveSessionTilePanel(
  env: Env,
  identity: AccessIdentity,
  sessionId: string,
  input: { source: string; title?: string; state?: unknown; pin?: boolean; size?: string },
) {
  const row = await ownedTileRow(env, identity.email, sessionId);
  if (!row) return null;
  const artifact = await createSvelteArtifact(env, identity, sessionId, {
    title: (input.title ?? "").trim() || `${row.name || "Chat"} tile`,
    source: input.source,
  });
  const current = parseTileState(row.tile_state_json);
  const merged = input.state !== undefined ? mergeTileState(current, input.state) : { state: current, json: JSON.stringify(current) };
  await sessionWrite(env.DB as unknown as SessionStoreDb, SESSION_SQL.S17_TILE, [
    artifact.artifactId,
    merged.json,
    sessionId,
    identity.email.toLowerCase(),
  ]);
  if (input.pin) {
    await Effect.runPromise(setSessionPinned(identity.email, sessionId, true).pipe(Effect.provide(databaseLayer(env.DB)))).catch(() => undefined);
  }
  if (input.size) {
    const parsedSize = parsePinSizeValue(input.size);
    if (parsedSize) {
      await sessionWrite(env.DB as unknown as SessionStoreDb, SESSION_SQL.S11_PIN, [parsedSize, sessionId, identity.email.toLowerCase()]).catch(() => undefined);
    }
  }
  await broadcastTileUpdate(env, identity.email, sessionId, artifact.artifactId, merged.state);
  return { sessionId, artifactId: artifact.artifactId, title: artifact.title, state: merged.state };
}

export async function patchSessionTileState(env: Env, identity: AccessIdentity, sessionId: string, patch: unknown) {
  const row = await ownedTileRow(env, identity.email, sessionId);
  if (!row) return null;
  const merged = mergeTileState(parseTileState(row.tile_state_json), patch);
  await sessionWrite(env.DB as unknown as SessionStoreDb, SESSION_SQL.S18_TILE_STATE, [
    merged.json,
    sessionId,
    identity.email.toLowerCase(),
  ]);
  await broadcastTileUpdate(env, identity.email, sessionId, row.tile_artifact_id, merged.state);
  return { sessionId, artifactId: row.tile_artifact_id, state: merged.state };
}

export async function clearSessionTilePanel(env: Env, identity: AccessIdentity, sessionId: string): Promise<boolean> {
  const row = await ownedTileRow(env, identity.email, sessionId);
  if (!row) return false;
  await sessionWrite(env.DB as unknown as SessionStoreDb, SESSION_SQL.S17_TILE, [
    null,
    null,
    sessionId,
    identity.email.toLowerCase(),
  ]);
  await broadcastTileUpdate(env, identity.email, sessionId, null, {});
  return true;
}

function targetSessionId(args: Record<string, unknown>, ctx: ToolContext): string {
  const explicit = typeof args.sessionId === "string" ? args.sessionId.trim() : "";
  return explicit || ctx.sessionId;
}

export const SET_TILE_PANEL_TOOL: ToolDef = {
  name: "set_tile_panel",
  description: "Compile and attach a live Svelte 5 micro-panel inside a conversation's sidebar tile (this conversation by default, or any owned sessionId such as a child from spawn_child). Exact safe inner box budgets (zero scrolling, overflow hidden): small ~104x24px, medium ~232x30px, large ~232x74px, xlarge ~232x170px. Pass optional bg (background color or CSS gradient for the entire tile card) and fg (font color for the entire tile card and panel body), or include bg/fg in state. Inside the Svelte component, read window.myAxTile.state and window.myAxTile.session, subscribe via $effect(() => window.myAxTile?.onUpdate((s) => { state = s; })), and optionally steer the chat with window.myAxTile.send(text) from a <button>. Use theme tokens var(--fg), var(--fg-mut), var(--brand), var(--good), var(--warn), var(--bad), var(--line), var(--seismo-box), var(--seismo-mac), var(--seismo-web).",
  parameters: {
    type: "object",
    properties: {
      sessionId: { type: "string", description: "Target conversation id. Omit to update the current conversation's tile." },
      title: { type: "string", description: "Short title for the compiled tile panel." },
      source: { type: "string", description: "Self-contained Svelte 5 component source for the sidebar tile body (omit when passing cosm)." },
      cosm: { type: "string", description: "Lightweight COSM card compiled into an accessible Svelte 5 tile with live cosmPatch updates. Either one element per line with indentation (col, row, h, t, b badge, m metric, prog, btn, hr, win, tgl; e.g. row #root gap=6 then indented b #status \"live\" good), or compact brackets: c[h Deploy;r[m p95 42;m errors 0]]. In brackets there are no badges or progress bars, and b means button." },
      state: { type: "object", description: "Initial JSON state object pushed live into window.myAxTile.state." },
      bg: { type: "string", description: "Optional full-tile background color or CSS gradient (e.g. '#111827', '#f6821f', 'linear-gradient(135deg, #111, #1e293b)'). Pass empty string to reset." },
      fg: { type: "string", description: "Optional full-tile font color (e.g. '#ffffff', '#0a0a0a'). Pass empty string to reset." },
      pin: { type: "boolean", description: "Pin the conversation to the sidebar tile grid so the panel is visible immediately." },
      size: { type: "string", enum: ["small", "medium", "large", "xlarge"], description: "Optional pinned tile size." },
    },
    required: [],
  },
  execute: async (args, ctx) => {
    const rawCosm = typeof args.cosm === "string" ? args.cosm : "";
    const rawSource = typeof args.source === "string" ? args.source : "";
    const title = typeof args.title === "string" ? args.title : undefined;
    const card = rawCosm.trim() ? compileCosmTileSvelte(rawCosm, title || "COSM Tile") : null;
    if (card?.error) return JSON.stringify({ ok: false, error: `Tile not changed: ${card.error}.`, ...(card.ignored.length ? { ignoredLines: card.ignored.slice(0, 10) } : {}) });
    const source = card ? card.source : rawSource;
    if (!source.trim()) return JSON.stringify({ ok: false, error: "source or cosm is required" });
    const id = targetSessionId(args, ctx);
    const stateObj =
      args.state && typeof args.state === "object" && !Array.isArray(args.state)
        ? { ...(args.state as Record<string, unknown>) }
        : {};
    if (args.bg !== undefined) stateObj.bg = args.bg;
    if (args.fg !== undefined) stateObj.fg = args.fg;
    const hasStatePatch = args.state !== undefined || args.bg !== undefined || args.fg !== undefined;
    const saved = await saveSessionTilePanel(ctx.env, ctx.identity, id, {
      source,
      title,
      state: hasStatePatch ? stateObj : undefined,
      pin: args.pin === true,
      size: typeof args.size === "string" ? args.size : undefined,
    });
    if (!saved) return JSON.stringify({ ok: false, error: "conversation not found or not owned" });
    return JSON.stringify({ ok: true, ...saved, ...(card?.ignored.length ? { ignoredLines: card.ignored.slice(0, 10) } : {}) });
  },
};

export const UPDATE_TILE_STATE_TOOL: ToolDef = {
  name: "update_tile_state",
  description: "Push a realtime JSON state patch (and/or full-tile bg background color and fg font color) to a conversation's sidebar tile panel without recompiling Svelte. Works on both custom Svelte panels and default pinned tiles. Every open sidebar updates immediately.",
  parameters: {
    type: "object",
    properties: {
      sessionId: { type: "string", description: "Target conversation id. Omit to update the current conversation's tile." },
      patch: { type: "object", description: "JSON key-value fields to merge into the tile's live state (supports cosmPatch: \"set #id text=...\" for COSM tiles)." },
      bg: { type: "string", description: "Optional full-tile background color or CSS gradient. Pass empty string to reset." },
      fg: { type: "string", description: "Optional full-tile font color. Pass empty string to reset." },
    },
  },
  execute: async (args, ctx) => {
    const id = targetSessionId(args, ctx);
    const patchObj =
      args.patch && typeof args.patch === "object" && !Array.isArray(args.patch)
        ? { ...(args.patch as Record<string, unknown>) }
        : {};
    if (args.bg !== undefined) patchObj.bg = args.bg;
    if (args.fg !== undefined) patchObj.fg = args.fg;
    const updated = await patchSessionTileState(ctx.env, ctx.identity, id, patchObj);
    if (!updated) return JSON.stringify({ ok: false, error: "conversation not found or not owned" });
    return JSON.stringify({ ok: true, ...updated });
  },
};

export const READ_TILE_PANEL_TOOL: ToolDef = {
  name: "read_tile_panel",
  description: "Read the current Svelte source and live JSON state of a conversation's sidebar tile panel (this conversation or any other owned sessionId).",
  parameters: {
    type: "object",
    properties: {
      sessionId: { type: "string", description: "Target conversation id. Omit to read the current conversation's tile." },
    },
  },
  execute: async (args, ctx) => {
    const id = targetSessionId(args, ctx);
    const panel = await readSessionTilePanel(ctx.env, ctx.identity, id);
    if (!panel) return JSON.stringify({ ok: false, error: "conversation not found or not owned" });
    return JSON.stringify({ ok: true, ...panel });
  },
};
