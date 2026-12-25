import { applyCosmPatchToNode, readCosmTile, toCompactCosm, type CosmTileNode } from "../cosm-tile";
import { createCosmAuraBridge, MAX_WIRE_BYTES, type CosmAuraBridge, type CosmAuraSnapshot } from "./vendor/cosm-aura-bridge.js";
import type { ReflexReading } from "./vendor/cosm-reflex.js";

/** A finished or running tool call as the chat view holds it. */
export interface LiveTool {
  id: string;
  name: string;
  arguments?: unknown;
  state: "pending" | "done" | "error";
  result?: unknown;
}

export interface LiveMessage {
  sessionId?: string | null;
  parts?: ReadonlyArray<{ kind: string; tool?: LiveTool }>;
}

/** What the glow should do about the last alarming card. Null when all is ordinary. */
export interface CosmReflexAlert {
  kind: string;
  reason: string;
  hue?: number;
  intensity?: number;
  tempo?: number;
  bleed?: number;
}

/** Long enough to notice, short enough that a settled chat looks settled. */
export const REFLEX_HOLD_MS = 6_000;
/** More finished calls than this at once is a conversation loading, not work happening. */
const LIVE_BURST = 4;
const SCAN_MESSAGES = 6;
const RECENT_CALLS = 8;
/** Below this many failures in the recent calls, trying again is ordinary work. */
const MIN_FAILURES = 3;
/** The chat view cuts long arguments here, so two different calls can look the same. */
const CUT_ARGUMENT_CHARS = 300;
/** Asking the same thing again is how these work. */
const REPEATS_BY_DESIGN = /wait|poll|observe|screenshot|status|snapshot/i;

function shortHash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

function argumentsOf(tool: LiveTool): Record<string, unknown> {
  return tool.arguments && typeof tool.arguments === "object" ? (tool.arguments as Record<string, unknown>) : {};
}

/** Same value for the same call, and a fresh one whenever we cannot be sure it was the same. */
export function callFingerprint(tool: LiveTool): string {
  let json = "";
  try { json = JSON.stringify(tool.arguments ?? {}); } catch { return shortHash(tool.id); }
  const cut = Object.values(argumentsOf(tool)).some((v) => typeof v === "string" && v.length >= CUT_ARGUMENT_CHARS);
  return shortHash(cut || REPEATS_BY_DESIGN.test(tool.name) ? tool.id : `${tool.name} ${json}`);
}

export function readReflexAlert(reading: ReflexReading): CosmReflexAlert | null {
  if (!reading.patch) return null;
  const alert: CosmReflexAlert = { kind: reading.kind, reason: reading.reason };
  for (const [, key, raw] of reading.patch.matchAll(/\b(hue|intensity|tempo|bleed)=([\d.]+)/g)) {
    const value = Number(raw);
    if (Number.isFinite(value)) alert[key as "hue" | "intensity" | "tempo" | "bleed"] = value;
  }
  return alert;
}

export interface CosmLiveFeed {
  /** Call whenever the open chat changes. Only calls that finish while it is open are fed. */
  observe(sessionId: string, messages: readonly LiveMessage[]): void;
  cosm(): CosmAuraSnapshot | null;
  alert(): CosmReflexAlert | null;
  frames(): number;
  subscribe(listener: () => void): () => void;
}

/** Turns the open chat's tile cards and finished tool calls into COSM/2 cards for the aura bridge. */
export function createCosmLiveFeed(env: { later?: (task: () => void, ms: number) => unknown; cancel?: (timer: unknown) => void } = {}): CosmLiveFeed {
  const later = env.later ?? ((task, ms) => setTimeout(task, ms));
  const cancel = env.cancel ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const listeners = new Set<() => void>();
  let session: string | null = null;
  let primed = false;
  let seen = new Set<string>();
  let tiles = new Map<string, CosmTileNode>();
  let recent: boolean[] = [];
  let rev = 0;
  let alert: CosmReflexAlert | null = null;
  let hold: unknown = null;
  let bridge: CosmAuraBridge;

  const tell = () => { for (const listener of listeners) listener(); };
  const calm = () => {
    if (hold !== null) cancel(hold);
    hold = null;
    alert = null;
  };
  const start = () => {
    calm();
    rev = 0;
    recent = [];
    seen = new Set();
    tiles = new Map();
    primed = false;
    bridge = createCosmAuraBridge({
      reflex: true,
      onReflex: (reading) => {
        const next = readReflexAlert(reading);
        // An ordinary card does not cut an alarm short, and a milder one does not replace a worse one.
        if (!next || (alert?.kind === "security" && next.kind !== "security")) return;
        calm();
        alert = next;
        hold = later(() => { hold = null; alert = null; tell(); }, REFLEX_HOLD_MS);
      },
    });
  };
  start();

  const tileCard = (tool: LiveTool): string | null => {
    const args = argumentsOf(tool);
    if (/"ok"\s*:\s*false/.test(typeof tool.result === "string" ? tool.result.slice(0, 200) : "")) return null;
    const target = typeof args.sessionId === "string" ? args.sessionId : "";
    if (tool.name === "set_tile_panel" && typeof args.cosm === "string") {
      const read = readCosmTile(args.cosm);
      if (read.error) return null;
      tiles.set(target, read.node);
      return toCompactCosm(read.node);
    }
    const patch = tool.name === "update_tile_state" ? (args.patch as { cosmPatch?: unknown } | undefined)?.cosmPatch : null;
    const card = tiles.get(target);
    return typeof patch === "string" && card ? toCompactCosm(applyCosmPatchToNode(card, patch)) : null;
  };

  const activityCard = (tool: LiveTool): string => {
    const failed = tool.state === "error";
    recent.push(failed);
    if (recent.length > RECENT_CALLS) recent.shift();
    const failures = recent.filter(Boolean).length;
    return toCompactCosm({
      type: "col",
      children: [
        { type: "heading", text: tool.name.slice(0, 64) },
        { type: "row", children: [
          { type: "metric", id: "state", label: "state", value: failed ? "failed" : "ok" },
          { type: "metric", id: "call", label: "call", value: callFingerprint(tool) },
        ] },
        ...(failures >= MIN_FAILURES ? [{ type: "text" as const, text: `error rate ${Math.round((failures / recent.length) * 100)}%` }] : []),
      ],
    });
  };

  const cardFor = (tool: LiveTool): string => {
    const args = argumentsOf(tool);
    if (tool.state === "done") {
      const tile = tileCard(tool);
      if (tile) return tile;
      if (/(^|__)cosmic_render$/.test(tool.name) && typeof args.cosm === "string" && args.cosm.length <= MAX_WIRE_BYTES) return args.cosm;
    }
    return activityCard(tool);
  };

  return {
    observe(sessionId, messages) {
      if (sessionId !== session) {
        const had = rev > 0 || alert !== null;
        session = sessionId;
        start();
        if (had) tell();
      }
      if (!messages.length) return;
      const fresh: LiveTool[] = [];
      for (const message of primed ? messages.slice(-SCAN_MESSAGES) : messages) {
        if (message.sessionId && message.sessionId !== sessionId) continue;
        for (const part of message.parts ?? []) {
          const tool = part.kind === "tool" ? part.tool : undefined;
          if (!tool || tool.state === "pending" || seen.has(tool.id)) continue;
          seen.add(tool.id);
          fresh.push(tool);
        }
      }
      if (!primed || fresh.length > LIVE_BURST) {
        primed = true;
        // Remember the cards already on screen so a later patch has something to change.
        for (const tool of fresh) if (tool.state === "done") tileCard(tool);
        return;
      }
      if (!fresh.length) return;
      for (const tool of fresh) bridge.applySync({ rev: ++rev, wire: cardFor(tool) });
      tell();
    },
    cosm: () => bridge.getState().cosm,
    alert: () => alert,
    frames: () => rev,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** The open chat's feed, shared by the message box and the page behind it. */
export const cosmLiveFeed = createCosmLiveFeed();
