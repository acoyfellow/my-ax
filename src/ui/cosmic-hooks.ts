import type { LiveMessage, LiveTool } from "./cosm-live-feed";
import type { CosmicRect } from "./cosmic-program-runner";
import type { CosmicPulse } from "./cosmic-circuit";

export type CosmicHookName =
  | "open" | "close" | "send" | "reply-start" | "reply-end" | "tool-start" | "tool-end"
  | "question" | "answer" | "stop" | "return";

/** One thing that just happened in the open chat, handed to each Cosmic program once. Never carries message text. */
export interface CosmicHook {
  name: CosmicHookName;
  id: string;
  /** Where it happened. Page programs get page coordinates, composer programs get their own canvas's. */
  rect: CosmicRect | null;
  /** How long a tool or reply took, how long the owner was away, or how long a closing page has left. */
  ms?: number;
  /** Characters sent or written, or how many messages an opened chat holds. */
  size?: number;
  tool?: string;
  /** False when a tool or reply failed or was stopped. */
  ok?: boolean;
  /** Numeric output of the local handwired 16->8 circuit (never carries raw text). */
  pulse?: CosmicPulse;
}

interface ChatMessage extends LiveMessage {
  content?: string;
  parts?: ReadonlyArray<{ kind: string; tool?: LiveTool; text?: string }>;
}

export interface CosmicChatView {
  session: string;
  /** The chat's messages are on screen. */
  visible: boolean;
  /** Connected and caught up. Whatever turns up before this is history, not news. */
  settled: boolean;
  busy: boolean;
  streaming: boolean;
  failed: boolean;
  messages: ReadonlyArray<ChatMessage>;
  /** Id of the question waiting for an answer, if any. */
  question: string | null;
}

export type CosmicHookReader = () => CosmicHook[];

export interface CosmicHooks {
  view(next: CosmicChatView): void;
  note(name: CosmicHookName, detail?: Partial<Omit<CosmicHook, "name" | "rect">>): void;
  /** The page went to the background or came back. */
  shown(visible: boolean): void;
  /** Each reader sees every hook once, whatever the others have read. */
  reader(): CosmicHookReader;
  /** Characters a second the reply is arriving at, 0 when nothing is being written. */
  replySpeed(): number;
}

/** A program that was paused, hidden or just installed must not replay old news. */
const FRESH_MS = 1_500;
/** A chat's program loads after the chat opens, so its opening waits longer. */
const OPEN_FRESH_MS = 8_000;
/** Reconnecting delivers everything missed at once shortly after the socket opens. */
const CATCH_UP_MS = 800;
const SCAN_MESSAGES = 6;
const LOG_LIMIT = 48;
const SPEED_WINDOW_MS = 1_200;
/** Glancing at another tab is not leaving. */
const AWAY_MS = 3_000;

function rectOf(el: Element | null | undefined): CosmicRect | null {
  const box = el?.getBoundingClientRect?.();
  if (!box || !(box.width > 2 && box.height > 2)) return null;
  return { x: box.left, y: box.top, w: box.width, h: box.height, r: 12 };
}

/** A reply being written keeps its text in parts; a finished one also has it as content. */
function textLength(message: ChatMessage | undefined): number {
  let parts = 0;
  for (const part of message?.parts ?? []) parts += part.text?.length ?? 0;
  return Math.max(parts, message?.content?.length ?? 0);
}

/** Falls back from the exact element to the nearest thing that is on the page. */
export function locateCosmicHook(hook: Pick<CosmicHook, "name" | "id">): CosmicRect | null {
  if (typeof document === "undefined") return null;
  const last = (selector: string) => { const all = document.querySelectorAll(selector); return rectOf(all[all.length - 1]); };
  const composer = () => last(".grok-composer");
  switch (hook.name) {
    case "send": return last(".msg-user") ?? composer();
    case "reply-start":
    case "reply-end": return last(".msg-assistant") ?? composer();
    case "tool-start":
    case "tool-end": return last(`[data-tool-id=${JSON.stringify(hook.id)}]`) ?? last(".msg-assistant") ?? composer();
    case "question": return last("[data-decision-banner], [data-question-prompt]") ?? composer();
    default: return composer();
  }
}

export function createCosmicHooks(env: { now?: () => number; locate?: typeof locateCosmicHook } = {}): CosmicHooks {
  const now = env.now ?? (() => performance.now());
  const locate = env.locate ?? locateCosmicHook;
  let log: Array<{ seq: number; at: number; hook: CosmicHook; placed: boolean }> = [];
  let seq = 0;
  let session: string | null = null;
  let opened = false;
  let settledAt: number | null = null;
  let tools = new Map<string, { state: string; at: number }>();
  let asked = new Set<string>();
  let reply: { at: number; chars: number; stopped: boolean } | null = null;
  let samples: Array<[number, number]> = [];
  let hiddenAt: number | null = null;

  const note: CosmicHooks["note"] = (name, detail = {}) => {
    seq++;
    if (name === "stop" && reply) reply.stopped = true;
    log.push({ seq, at: now(), hook: { ...detail, name, id: detail.id ?? `${name}-${seq}`, rect: null }, placed: false });
    if (log.length > LOG_LIMIT) log.shift();
  };

  const readTools = (messages: CosmicChatView["messages"], quiet: boolean) => {
    for (const message of messages.slice(-SCAN_MESSAGES)) for (const part of message.parts ?? []) {
      const tool = part.kind === "tool" ? part.tool : undefined;
      if (!tool) continue;
      const known = tools.get(tool.id);
      if (known?.state === tool.state) continue;
      tools.set(tool.id, { state: tool.state, at: known?.at ?? now() });
      if (quiet) continue;
      const about = { id: tool.id, tool: tool.name.slice(0, 64) };
      if (!known) note("tool-start", about);
      if (tool.state !== "pending") note("tool-end", { ...about, ok: tool.state === "done", ms: Math.round(now() - (known?.at ?? now())) });
    }
  };

  return {
    note,
    view(next) {
      if (next.session !== session) {
        session = next.session;
        opened = false;
        settledAt = null;
        log = [];
        tools = new Map();
        asked = new Set();
        reply = null;
        samples = [];
      }
      if (next.visible && !opened) {
        opened = true;
        note("open", { size: next.messages.length });
      }
      const at = now();
      const chars = textLength(next.messages[next.messages.length - 1]);
      if (!opened || !next.settled) {
        settledAt = null;
        samples = [];
        readTools(next.messages, true);
        if (next.question) asked.add(next.question);
        return;
      }
      const first = settledAt === null;
      if (first) settledAt = at;
      const quiet = at - settledAt! < CATCH_UP_MS;

      if (next.streaming && next.busy) {
        if (!reply) {
          reply = { at, chars, stopped: false };
          if (!first) note("reply-start");
        }
        reply.chars = Math.max(reply.chars, chars);
        if (samples.length && chars < samples[samples.length - 1][1]) samples = [];
        samples.push([at, chars]);
        while (samples.length > 2 && at - samples[1][0] > SPEED_WINDOW_MS) samples.shift();
      }
      readTools(next.messages, quiet);
      if (reply && !next.busy) {
        note("reply-end", { ok: !next.failed && !reply.stopped, ms: Math.round(at - reply.at), size: Math.max(reply.chars, chars) });
        reply = null;
        samples = [];
      }
      if (next.question && !asked.has(next.question)) {
        asked.add(next.question);
        if (!quiet) note("question", { id: next.question });
      }
    },
    shown(visible) {
      if (!visible) { hiddenAt ??= now(); return; }
      const away = hiddenAt === null ? 0 : now() - hiddenAt;
      hiddenAt = null;
      if (away >= AWAY_MS) note("return", { ms: Math.round(away) });
    },
    reader() {
      let read = 0;
      return () => {
        if (seq === read) return [];
        const at = now();
        const fresh = log.filter((entry) => entry.seq > read && at - entry.at <= (entry.hook.name === "open" ? OPEN_FRESH_MS : FRESH_MS));
        read = seq;
        return fresh.map((entry) => {
          // Measured on the first frame after it happened, once the message or card is on the page.
          if (!entry.placed) { entry.placed = true; entry.hook.rect = locate(entry.hook); }
          return { ...entry.hook, rect: entry.hook.rect && { ...entry.hook.rect } };
        });
      };
    },
    replySpeed() {
      if (samples.length < 2) return 0;
      const [from, start] = samples[0];
      const end = samples[samples.length - 1][1];
      const at = now();
      if (at - samples[samples.length - 1][0] > SPEED_WINDOW_MS) return 0;
      return Math.round(((end - start) * 1_000) / Math.max(300, at - from));
    },
  };
}

/** The open chat's hooks, read by the composer and page programs. */
export const cosmicHooks = createCosmicHooks();
