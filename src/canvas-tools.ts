import { asBrowserRunRuntime } from "./browser-run-runtime";
import { createSvelteArtifact } from "./artifacts";
import { recordComputer } from "./computer-records";
import { getUserAgent } from "./agent-stub";
import { SESSION_SQL, sessionWrite, type SessionStoreDb } from "./domain/Session/Session.store";
import {
  addCanvasCardWithMeta,
  cleanIsoTimestamp,
  closeAllCanvasCards,
  defaultCanvasCardSize,
  isSafeEmbedUrl,
  isSafeMcpAppRenderUrl,
  nextTerminalCardId,
  parseCanvasBoard,
  removeCanvasCard,
  reorderCanvasCards,
  sanitizeCanvasCards,
  serializeCanvasBoard,
  updateCanvasCard,
  type CanvasBoardState,
  type CanvasCard,
  type CanvasCardKind,
} from "./canvas-board";
import { parseBentoSpec } from "./bento-tile-size";
import type { AccessIdentity } from "./auth";
import type { Env, ToolContext, ToolDef } from "./types";

type CanvasRow = {
  id: string;
  canvas_json: string | null;
};

async function ownedCanvasRow(env: Env, ownerEmail: string, sessionId: string): Promise<CanvasRow | null> {
  return env.DB.prepare("SELECT id, canvas_json FROM sessions WHERE id = ? AND owner_email = ?")
    .bind(sessionId, ownerEmail.toLowerCase())
    .first<CanvasRow>();
}

async function broadcastCanvasUpdate(
  env: Env,
  ownerEmail: string,
  sessionId: string,
  cards: readonly CanvasCard[],
  options: { open?: boolean } = {},
): Promise<void> {
  try {
    const meta = await enrichSessionCanvasMeta(env, ownerEmail, cards);
    await (await getUserAgent(env, ownerEmail)).announceSessionCanvas(sessionId, cards, {
      ...options,
      artifactHashes: meta.artifactHashes,
      cardDates: meta.cardDates,
    });
  } catch {}
}

export async function broadcastArtifactUpdated(
  env: Env,
  ownerEmail: string,
  artifactId: string,
  sourceHash: string,
): Promise<void> {
  try {
    await (await getUserAgent(env, ownerEmail)).announceArtifactUpdated(artifactId, sourceHash, new Date().toISOString());
  } catch {}
}

export async function broadcastPersonalAppUpdated(
  env: Env,
  ownerEmail: string,
  slug: string,
): Promise<void> {
  try {
    await (await getUserAgent(env, ownerEmail)).announcePersonalAppUpdated(slug, new Date().toISOString());
  } catch {}
}

export async function readSessionCanvas(
  env: Env,
  identity: AccessIdentity,
  sessionId: string,
): Promise<{ sessionId: string; cards: readonly CanvasCard[] } | null> {
  const row = await ownedCanvasRow(env, identity.email, sessionId);
  if (!row) return null;
  return { sessionId: row.id, cards: parseCanvasBoard(row.canvas_json).cards };
}

const PAPP_URL_RE = /^\/p\/([a-z0-9-]+)(?:\/|$)/i;
const MISSION_URL_RE = /\/missions\/(msn_[^/?#]+)\/board(?:[/?#]|$)/;

/**
 * Derive real timestamps and mission status for cards saved before cards carried
 * their own dates. Read-only enrichment; never invents a date or status.
 */
export async function enrichSessionCanvasMeta(
  env: Env,
  ownerEmail: string,
  cards: readonly CanvasCard[],
): Promise<{
  artifactHashes: Record<string, string>;
  cardDates: Record<string, string>;
  missionStatuses: Record<string, string>;
}> {
  const email = ownerEmail.trim().toLowerCase();
  const artifactHashes: Record<string, string> = {};
  const cardDates: Record<string, string> = {};
  const missionStatuses: Record<string, string> = {};

  const widgetIds = [...new Set(cards.map((c) => (c.kind === "widget" && c.artifactId ? c.artifactId : "")).filter(Boolean))];
  const pappSlugs = new Map<string, string[]>();
  const missionIds = new Map<string, string[]>();
  for (const c of cards) {
    if (c.id.startsWith("papp:")) {
      const slug = c.id.slice(5);
      if (slug) pappSlugs.set(slug, [...(pappSlugs.get(slug) ?? []), c.id]);
    } else if (c.kind === "app" && c.url) {
      const m = PAPP_URL_RE.exec(c.url);
      if (m?.[1]) pappSlugs.set(m[1], [...(pappSlugs.get(m[1]) ?? []), c.id]);
    }
    const mm = c.kind === "app" && c.url ? MISSION_URL_RE.exec(c.url) : null;
    if (mm?.[1]) missionIds.set(mm[1], [...(missionIds.get(mm[1]) ?? []), c.id]);
  }

  await Promise.all([
    (async () => {
      if (widgetIds.length === 0) return;
      try {
        const ph = widgetIds.map(() => "?").join(", ");
        const rows = await env.DB.prepare(
          `SELECT id, source_hash, updated_at, created_at FROM artifacts WHERE owner_email = ? AND id IN (${ph})`,
        ).bind(email, ...widgetIds).all<{ id: string; source_hash: string; updated_at?: string; created_at?: string }>();
        const byId = new Map((rows.results ?? []).map((r) => [r.id, r]));
        for (const c of cards) {
          if (c.kind !== "widget" || !c.artifactId) continue;
          const row = byId.get(c.artifactId);
          if (!row) continue;
          if (row.source_hash) artifactHashes[row.id] = row.source_hash;
          const iso = cleanIsoTimestamp(row.updated_at ?? row.created_at);
          if (iso && (!c.updatedAt || iso > c.updatedAt)) cardDates[c.id] = iso;
        }
      } catch {}
    })(),
    (async () => {
      const slugs = [...pappSlugs.keys()];
      if (slugs.length === 0) return;
      try {
        const ph = slugs.map(() => "?").join(", ");
        const rows = await env.DB.prepare(
          `SELECT slug, updated_at, created_at FROM personal_apps WHERE owner_email = ? AND slug IN (${ph})`,
        ).bind(email, ...slugs).all<{ slug: string; updated_at?: string; created_at?: string }>();
        for (const row of rows.results ?? []) {
          const iso = cleanIsoTimestamp(row.updated_at ?? row.created_at);
          if (!iso) continue;
          for (const cid of pappSlugs.get(row.slug) ?? []) {
            if (!cardDates[cid] || iso > cardDates[cid]) cardDates[cid] = iso;
          }
        }
      } catch {}
    })(),
    (async () => {
      const mids = [...missionIds.keys()];
      if (mids.length === 0) return;
      try {
        const ph = mids.map(() => "?").join(", ");
        const rows = await env.DB.prepare(
          `SELECT id, status, updated_at, created_at FROM missions WHERE owner_email = ? AND id IN (${ph})`,
        ).bind(email, ...mids).all<{ id: string; status?: string; updated_at?: string; created_at?: string }>();
        for (const row of rows.results ?? []) {
          const iso = cleanIsoTimestamp(row.updated_at ?? row.created_at);
          for (const cid of missionIds.get(row.id) ?? []) {
            if (iso && !cardDates[cid]) cardDates[cid] = iso;
            if (row.status) missionStatuses[cid] = row.status;
          }
        }
      } catch {}
    })(),
  ]);

  return { artifactHashes, cardDates, missionStatuses };
}

export async function saveSessionCanvas(
  env: Env,
  identity: AccessIdentity,
  sessionId: string,
  rawCards: unknown,
  options: { open?: boolean } = {},
): Promise<{ sessionId: string; cards: readonly CanvasCard[] } | null> {
  const row = await ownedCanvasRow(env, identity.email, sessionId);
  if (!row) return null;
  const next: CanvasBoardState = { cards: sanitizeCanvasCards(rawCards) };
  const { state, json } = serializeCanvasBoard(next);
  await sessionWrite(env.DB as unknown as SessionStoreDb, SESSION_SQL.S19_CANVAS, [
    json,
    sessionId,
    identity.email.toLowerCase(),
  ]);
  await broadcastCanvasUpdate(env, identity.email, sessionId, state.cards, options);
  return { sessionId, cards: state.cards };
}

function targetSessionId(args: Record<string, unknown>, ctx: ToolContext): string {
  const explicit = typeof args.sessionId === "string" ? args.sessionId.trim() : "";
  return explicit || ctx.sessionId;
}

export const CANVAS_BOARD_TOOL: ToolDef = {
  name: "canvas_board",
  description:
    "Inspect and control this conversation's right-hand canvas board (terminals, computers, live interactive browsers, and Svelte widgets). The board is curated per conversation and starts empty until you or the owner places panels on it. Actions: list, add, update, reorder, close, close_all. Every change syncs live to the open drawer.",
  parameters: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["list", "add", "update", "reorder", "close", "close_all"],
        description: "Operation to perform on the right-hand board.",
      },
      sessionId: {
        type: "string",
        description: "Target conversation id. Omit to control the current conversation's board.",
      },
      id: {
        type: "string",
        description: "Card id or title for update or close.",
      },
      kind: {
        type: "string",
        enum: ["terminal", "computer", "browser", "embed", "widget", "mcp_app"],
        description: "Panel type when action is add. Use 'embed' for lightweight HTTPS iframe previews (no computer container needed); use 'browser' for full interactive computer Chromium.",
      },
      title: {
        type: "string",
        description: "Panel title for add or update.",
      },
      size: {
        type: "string",
        description: "Grid size spec like '2x4', '3x6', '4x8', 'fullx4' (cols 1-8, rows 1-48).",
      },
      collapsed: {
        type: "boolean",
        description: "Collapse or expand a panel when action is update.",
      },
      pinned: {
        type: "boolean",
        description: "Keep this panel at the top of Now so it never auto-moves to Earlier.",
      },
      archived: {
        type: "boolean",
        description: "Move this panel into the folded Earlier shelf without deleting it (false brings it back to Now).",
      },
      status: {
        type: "string",
        enum: ["waiting", "checked", "done", "plain"],
        description: "Panel status. Use 'waiting' when owner input is needed; 'checked' ONLY alongside real proof lines.",
      },
      statusText: {
        type: "string",
        description: "Short status line (e.g. the question waiting on the owner).",
      },
      proof: {
        type: "array",
        items: { type: "string" },
        description: "Real verification lines proving what was checked (up to 6). Required for status='checked'.",
      },
      computerId: {
        type: "string",
        description: "Named computer slug when kind is computer or live browser (defaults to desk when url is given; created if needed).",
      },
      recordingId: {
        type: "string",
        description: "Optional legacy replay id when kind is browser.",
      },
      url: {
        type: "string",
        description: "Initial URL to open in a live interactive browser panel.",
      },
      artifactId: {
        type: "string",
        description: "Existing Svelte widget artifact id when kind is widget.",
      },
      source: {
        type: "string",
        description: "Optional Svelte 5 component source to compile and place immediately when kind is widget.",
      },
      order: {
        type: "array",
        items: { type: "string" },
        description: "Ordered list of card ids when action is reorder.",
      },
      open: {
        type: "boolean",
        description: "Whether to slide open the right-hand drawer (defaults to true on add).",
      },
    },
    required: ["action"],
  },
  execute: async (args, ctx) => {
    const action = typeof args.action === "string" ? args.action.trim() : "";
    const sessionId = targetSessionId(args, ctx);
    const current = await readSessionCanvas(ctx.env, ctx.identity, sessionId);
    if (!current) {
      return JSON.stringify({ ok: false, error: "Conversation not found or not owned" });
    }
    let state: CanvasBoardState = { cards: current.cards };

    if (action === "list") {
      return JSON.stringify({ ok: true, sessionId, count: state.cards.length, cards: state.cards });
    }

    if (action === "close_all") {
      const saved = await saveSessionCanvas(ctx.env, ctx.identity, sessionId, closeAllCanvasCards().cards, {
        open: typeof args.open === "boolean" ? args.open : undefined,
      });
      return JSON.stringify({ ok: true, action, sessionId, count: saved?.cards.length ?? 0, cards: saved?.cards ?? [] });
    }

    if (action === "close") {
      const target = typeof args.id === "string" ? args.id.trim() : typeof args.title === "string" ? args.title.trim() : "";
      if (!target) return JSON.stringify({ ok: false, error: "id or title is required for close" });
      const res = removeCanvasCard(state, target);
      if (!res.removed) return JSON.stringify({ ok: false, error: `No panel matched "${target}"`, cards: state.cards });
      const saved = await saveSessionCanvas(ctx.env, ctx.identity, sessionId, res.state.cards);
      return JSON.stringify({ ok: true, action, removed: res.removed, count: saved?.cards.length ?? 0, cards: saved?.cards ?? [] });
    }

    if (action === "update") {
      const target = typeof args.id === "string" ? args.id.trim() : "";
      if (!target) return JSON.stringify({ ok: false, error: "id is required for update" });
      const touchesContent =
        args.title !== undefined ||
        args.status !== undefined ||
        args.statusText !== undefined ||
        args.proof !== undefined ||
        args.archived === false;
      const res = updateCanvasCard(state, target, {
        title: args.title,
        size: args.size,
        collapsed: args.collapsed,
        pinned: args.pinned,
        archived: args.archived,
        status: args.status,
        statusText: args.statusText,
        proof: args.proof,
        ...(touchesContent ? { updatedAt: new Date().toISOString() } : {}),
      });
      if (!res.updated) return JSON.stringify({ ok: false, error: `No panel matched "${target}"`, cards: state.cards });
      const saved = await saveSessionCanvas(ctx.env, ctx.identity, sessionId, res.state.cards);
      return JSON.stringify({ ok: true, action, updated: res.updated, cards: saved?.cards ?? [] });
    }

    if (action === "reorder") {
      const order = Array.isArray(args.order) ? args.order.filter((x): x is string => typeof x === "string") : [];
      if (!order.length) return JSON.stringify({ ok: false, error: "order array is required for reorder" });
      const next = reorderCanvasCards(state, order);
      const saved = await saveSessionCanvas(ctx.env, ctx.identity, sessionId, next.cards);
      return JSON.stringify({ ok: true, action, cards: saved?.cards ?? [] });
    }

    if (action === "add") {
      const kind = args.kind as CanvasCardKind;
      if (kind !== "terminal" && kind !== "computer" && kind !== "browser" && kind !== "widget" && kind !== "app" && kind !== "mcp_app" && kind !== "embed") {
        return JSON.stringify({ ok: false, error: "kind must be terminal, computer, browser, embed, widget, app, or mcp_app" });
      }
      const parsedSize = typeof args.size === "string" ? parseBentoSpec(args.size) : null;
      const size = parsedSize ?? defaultCanvasCardSize(kind);
      const explicitTitle = typeof args.title === "string" && args.title.trim() ? args.title.trim() : undefined;
      let card: CanvasCard;

      if (kind === "terminal") {
        const nextTerm = nextTerminalCardId(state.cards);
        card = { id: nextTerm.id, kind: "terminal", title: explicitTitle ?? nextTerm.title, size };
      } else if (kind === "computer") {
        const rawSlug = typeof args.computerId === "string" ? args.computerId.trim() : "";
        if (!rawSlug) return JSON.stringify({ ok: false, error: "computerId is required when kind is computer" });
        const comp = await recordComputer(ctx.env, ctx.identity, rawSlug, explicitTitle ?? rawSlug);
        card = {
          id: `computer:${comp.computer_id}`,
          kind: "computer",
          title: explicitTitle ?? comp.title ?? comp.computer_id,
          computerId: comp.computer_id,
          size,
        };
      } else if (kind === "browser") {
        const recordingId = typeof args.recordingId === "string" ? args.recordingId.trim() : "";
        const url = typeof args.url === "string" ? args.url.trim() : "";
        const requestedComputer = typeof args.computerId === "string" ? args.computerId.trim() : "";
        if (!recordingId && !url && !requestedComputer) {
          return JSON.stringify({ ok: false, error: "computerId, url, or recordingId is required when kind is browser" });
        }
        if (recordingId) {
          card = {
            id: `browser:${recordingId}`,
            kind: "browser",
            title: explicitTitle ?? "Browser replay",
            recordingId,
            ...(url ? { url } : {}),
            size,
          };
        } else if (!requestedComputer && asBrowserRunRuntime(ctx.env.BROWSER)?.acquire) {
          // Tier 2 default: zero-container Browser Run Live View (no Ubuntu cold wake).
          const runtime = asBrowserRunRuntime(ctx.env.BROWSER)!;
          const acquired = await runtime.acquire!({ keepAlive: 600_000 });
          const liveSessionId = acquired.sessionId;
          if (url && runtime.devtools?.newTarget) {
            try {
              await runtime.devtools.newTarget(liveSessionId, url);
            } catch {}
          }
          card = {
            id: `browser:live:${liveSessionId.slice(0, 12)}`,
            kind: "browser",
            title: explicitTitle ?? (url || "Live Browser"),
            liveSessionId,
            ...(url ? { url } : {}),
            size,
          };
        } else {
          const targetId = requestedComputer || "browser";
          const comp = await recordComputer(ctx.env, ctx.identity, targetId, targetId === "browser" ? "Browser" : targetId);
          card = {
            id: `browser:${comp.computer_id}`,
            kind: "browser",
            title: explicitTitle ?? (url || (comp.computer_id === "browser" ? "Browser" : `Browser (${comp.computer_id})`)),
            computerId: comp.computer_id,
            ...(url ? { url } : {}),
            size,
          };
        }
      } else if (kind === "app") {
        const liveUrl =
          typeof args.url === "string" && args.url.trim()
            ? args.url.trim()
            : `/api/sessions/${encodeURIComponent(sessionId)}/live/`;
        card = {
          id: `app:${sessionId.slice(0, 8)}`,
          kind: "app",
          title: explicitTitle ?? "Live App",
          url: liveUrl,
          size,
        };
      } else if (kind === "embed") {
        const rawUrl = typeof args.url === "string" ? args.url.trim() : "";
        if (!isSafeEmbedUrl(rawUrl)) {
          return JSON.stringify({ ok: false, error: "embed requires an https:// URL or same-origin /path" });
        }
        const rawId = typeof args.id === "string" && args.id.trim() ? args.id.trim() : `embed:${rawUrl.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 48)}`;
        card = { id: rawId, kind: "embed", title: explicitTitle ?? rawUrl, url: rawUrl, size };
      } else if (kind === "mcp_app") {
        const url = typeof args.url === "string" ? args.url.trim() : "";
        if (!isSafeMcpAppRenderUrl(url)) {
          return JSON.stringify({ ok: false, error: "mcp_app requires a same-origin /api/mcp-apps/render?... url" });
        }
        const rawId = typeof args.id === "string" && args.id.trim() ? args.id.trim() : `mcp-app:${Date.now()}`;
        card = { id: rawId, kind: "mcp_app", title: explicitTitle ?? "MCP App", url, size };
      } else {
        let artifactId = typeof args.artifactId === "string" ? args.artifactId.trim() : "";
        let title = explicitTitle ?? "Widget";
        if (!artifactId && typeof args.source === "string" && args.source.trim()) {
          const compiled = await createSvelteArtifact(ctx.env, ctx.identity, sessionId, {
            title,
            source: args.source,
          });
          artifactId = compiled.artifactId;
          title = compiled.title;
        }
        if (!artifactId) {
          return JSON.stringify({ ok: false, error: "artifactId or Svelte source is required when kind is widget" });
        }
        card = { id: `widget:${artifactId}`, kind: "widget", title, artifactId, size };
      }

      const enrichedCard: CanvasCard = {
        ...card,
        updatedAt: new Date().toISOString(),
        ...(args.pinned === true ? { pinned: true } : {}),
        ...(args.archived === true ? { archived: true } : {}),
        ...(typeof args.status === "string" ? { status: args.status as CanvasCard["status"] } : {}),
        ...(typeof args.statusText === "string" ? { statusText: args.statusText } : {}),
        ...(Array.isArray(args.proof) ? { proof: args.proof.map(String) } : {}),
      };
      const added = addCanvasCardWithMeta(state, enrichedCard);
      const shouldOpen = typeof args.open === "boolean" ? args.open : true;
      const saved = await saveSessionCanvas(ctx.env, ctx.identity, sessionId, added.state.cards, { open: shouldOpen });
      return JSON.stringify({
        ok: true,
        action,
        added: added.card,
        replaced: added.replaced,
        ...(added.evicted ? { evicted: { id: added.evicted.id, title: added.evicted.title } } : {}),
        count: saved?.cards.length ?? 0,
        cards: saved?.cards ?? [],
      });
    }

    return JSON.stringify({ ok: false, error: `Unknown action: ${action}` });
  },
};
