import { assertNotForgedDecision } from "./decision-forgery-guard";
import { SESSION_SQL, sessionWrite, type SessionStoreDb } from "./domain/Session/Session.store";
import { ACTIONABLE_NOTIFICATION_KINDS } from "./notify";

/** Three tools for assistants people talk to, such as Claude on a watch. Every answer is short plain text, ready to be read aloud. */
export const VOICE_TOOLS = [
  {
    name: "ask_my_agent",
    title: "Ask my agent",
    description: "Send the owner's words to their own My AX agent and return its reply. Use this whenever they want their agent, or My AX, to do or answer something. Pass on what they said without adding to it. Leave chat out unless they name one. If the agent is still working, say so, and call whats_running with that chat's name when they ask again. This cannot approve anything My AX is waiting on.",
    inputSchema: {
      type: "object",
      properties: {
        message: { type: "string", description: "What the owner said, in their words." },
        chat: { type: "string", description: "Name of an existing chat, only if the owner named one." },
      },
      required: ["message"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  {
    name: "what_needs_me",
    title: "What needs me?",
    description: "List the questions and alerts in My AX that are waiting for the owner. Questions can only be answered in My AX, so never offer to answer one.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "whats_running",
    title: "What's running?",
    description: "Say which My AX chats, missions and scheduled jobs are active. With a chat name, say whether that chat is still working and give its latest reply.",
    inputSchema: {
      type: "object",
      properties: { chat: { type: "string", description: "Name of a chat to check on." } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
] as const;

/** Long enough for a quick answer, short enough that nobody is left in silence. */
export const VOICE_WAIT_MS = 40_000;
const VOICE_CHAT = "voice";
const VOICE_NOTE = "\n\n(Spoken through another assistant. Answer in a sentence or two of plain speech. This is not an approval of any open question.)";

type VoiceDb = {
  prepare(sql: string): { bind(...values: unknown[]): { first<T>(): Promise<T | null>; all<T>(): Promise<{ results?: T[] }> } };
};

export type VoiceDeps = {
  db: VoiceDb;
  owner: string;
  /** Sends words to a chat and returns the reply, or null if it is still working when time runs out. */
  ask(chatId: string, text: string, waitMs: number): Promise<{ status: string; text?: string } | null>;
};

type Chat = { id: string; name: string | null; status: string };

/** Turns a written reply into something worth hearing. */
export function spoken(markdown: string, limit = 900): string {
  const text = markdown
    .replace(/```[\s\S]*?(```|$)/g, " There is some code in the chat. ")
    .replace(/^\s*\|.*\|\s*$\n?/gm, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "a link")
    .replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+)/gm, "")
    .replace(/\*\*|__|`/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => (/[.!?:;,]$/.test(line) ? line : `${line}.`))
    .join(" ")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (text.length <= limit) return text;
  const head = text.slice(0, limit);
  const end = Math.max(head.lastIndexOf(". "), head.lastIndexOf("! "), head.lastIndexOf("? "));
  return `${end > 0 ? head.slice(0, end + 1) : head} The rest is in the chat.`;
}

const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const nameOf = (chat: { name: string | null }) => spoken(chat.name ?? "", 80).replace(/\.$/, "") || "Untitled";
const count = (total: number, one: string, many = `${one}s`) => `${total} ${total === 1 ? one : many}`;

/** Finds a chat by its spoken name. Returns a sentence instead when it can't tell which one. */
async function findChat(deps: VoiceDeps, spokenName: string): Promise<Chat | string> {
  const wanted = words(spokenName);
  const rows = (await deps.db
    .prepare("SELECT id, name, status FROM sessions WHERE owner_email = ? AND engine = 'pi' AND status IN ('active', 'running', 'error') ORDER BY updated_at DESC LIMIT 500")
    .bind(deps.owner)
    .all<Chat>()).results ?? [];
  const exact = rows.filter((row) => words(row.name ?? "").join(" ") === wanted.join(" "));
  const close = exact.length ? exact : rows.filter((row) => wanted.every((word) => words(row.name ?? "").includes(word)));
  if (!wanted.length || !close.length) return `I couldn't find a chat called ${spokenName.trim() || "that"}.`;
  if (close.length === 1) return close[0]!;
  return `${count(close.length, "chat")} match ${spokenName.trim()}. The newest are: ${close.slice(0, 3).map(nameOf).join("; ")}. Which one?`;
}

async function voiceChat(deps: VoiceDeps): Promise<Chat> {
  const find = () => deps.db.prepare("SELECT id, name, status FROM sessions WHERE owner_email = ? AND stable_name = ?").bind(deps.owner, VOICE_CHAT).first<Chat>();
  const existing = await find();
  if (existing) return existing;
  await sessionWrite(deps.db as unknown as SessionStoreDb, SESSION_SQL.S12_OPEN, [crypto.randomUUID(), "Voice", VOICE_CHAT, deps.owner]);
  const made = await find();
  if (!made) throw new Error("I couldn't open the voice chat.");
  return made;
}

async function askMyAgent(deps: VoiceDeps, args: Record<string, unknown>): Promise<string> {
  const message = typeof args.message === "string" ? args.message.trim() : "";
  if (!message) throw new Error("There was no message to send.");
  assertNotForgedDecision(message);
  const named = typeof args.chat === "string" ? args.chat.trim() : "";
  const chat = named ? await findChat(deps, named) : await voiceChat(deps);
  if (typeof chat === "string") return `${chat} Nothing was sent.`;
  const reply = await deps.ask(chat.id, message + VOICE_NOTE, VOICE_WAIT_MS);
  await sessionWrite(deps.db as unknown as SessionStoreDb, SESSION_SQL.S09_TOUCH, [chat.id, deps.owner]);
  if (!reply) return `Your agent is still working on it in the chat ${nameOf(chat)}. Ask what's running in a bit to hear the answer.`;
  return spoken(reply.text ?? "") || `Your agent stopped without an answer. Check the chat ${nameOf(chat)}.`;
}

async function whatNeedsMe(deps: VoiceDeps): Promise<string> {
  const kinds = ACTIONABLE_NOTIFICATION_KINDS.map(() => "?").join(",");
  const [asked, alerts] = await Promise.all([
    deps.db
      .prepare("SELECT r.id, r.session_id, r.task_summary, r.bounds_json, s.name FROM runs r LEFT JOIN sessions s ON s.id = r.session_id AND s.owner_email = r.owner_email WHERE r.owner_email = ? AND r.status = 'open' AND json_extract(r.bounds_json, '$.surface') = 'decision' ORDER BY r.created_at DESC LIMIT 100")
      .bind(deps.owner)
      .all<{ id: string; session_id: string | null; task_summary: string; bounds_json: string; name: string | null }>(),
    deps.db
      .prepare(`SELECT session_id, title, href FROM attention_items WHERE owner_email = ? AND seen_at IS NULL AND kind IN (${kinds}) AND created_at >= datetime('now', '-7 days') ORDER BY created_at DESC LIMIT 100`)
      .bind(deps.owner, ...ACTIONABLE_NOTIFICATION_KINDS)
      .all<{ session_id: string | null; title: string; href: string | null }>(),
  ]);
  const questions = asked.results ?? [];
  // A question also raises an alert, so leave out alerts about a question already listed.
  const others = (alerts.results ?? []).filter((alert) => !questions.some((question) => alert.href?.includes(question.id) || (alert.session_id !== null && alert.session_id === question.session_id)));
  const parts: string[] = [];
  if (questions.length) {
    parts.push(`${count(questions.length, "question")} ${questions.length === 1 ? "is" : "are"} waiting for you.`);
    for (const question of questions.slice(0, 3)) {
      const bounds = JSON.parse(question.bounds_json) as { question?: string; options?: unknown[] };
      const options = (bounds.options ?? []).map((option) => spoken(String(option), 60).replace(/\.$/, "")).join(", or ");
      parts.push(`${question.name ? `In ${nameOf(question)}: ` : ""}${spoken(bounds.question ?? question.task_summary, 200)}${options ? ` The choices are ${options}.` : ""}`);
    }
    if (questions.length > 3) parts.push(`And ${questions.length - 3} more.`);
    parts.push("Answer in My AX.");
  }
  if (others.length) parts.push(`${count(others.length, questions.length ? "other alert" : "alert")}: ${others.slice(0, 3).map((alert) => spoken(alert.title, 100)).join(" ")}${others.length > 3 ? ` And ${others.length - 3} more.` : ""}`);
  return parts.length ? parts.join(" ") : "Nothing needs you right now.";
}

async function whatsRunning(deps: VoiceDeps, args: Record<string, unknown>): Promise<string> {
  const named = typeof args.chat === "string" ? args.chat.trim() : "";
  if (named) {
    const chat = await findChat(deps, named);
    if (typeof chat === "string") return chat;
    const last = await deps.db
      .prepare("SELECT content FROM conversation_entries WHERE session_id = ? AND owner_email = ? AND role = 'assistant' AND tool IS NULL AND TRIM(COALESCE(content, '')) <> '' ORDER BY id DESC LIMIT 1")
      .bind(chat.id, deps.owner)
      .first<{ content: string }>();
    const state = chat.status === "running" ? "is still working" : chat.status === "error" ? "stopped with a problem" : "is finished";
    return `${nameOf(chat)} ${state}. ${last ? `Its latest message: ${spoken(last.content, 700)}` : "It hasn't said anything yet."}`;
  }
  const list = async (sql: string) => (await deps.db.prepare(sql).bind(deps.owner).all<{ name: string | null }>()).results ?? [];
  const [chats, missions, jobs] = await Promise.all([
    list("SELECT name FROM sessions WHERE owner_email = ? AND status = 'running' ORDER BY updated_at DESC LIMIT 100"),
    list("SELECT title AS name FROM missions WHERE owner_email = ? AND status IN ('running', 'verifying', 'waiting_decision') ORDER BY updated_at DESC LIMIT 100"),
    list("SELECT name FROM jobs WHERE owner_email = ? AND status = 'active' ORDER BY updated_at DESC LIMIT 100"),
  ]);
  const say = (rows: { name: string | null }[], one: string, many: string) => `${count(rows.length, one, many)}: ${rows.slice(0, 4).map(nameOf).join("; ")}${rows.length > 4 ? `; and ${rows.length - 4} more` : ""}.`;
  const parts = [
    ...(chats.length ? [say(chats, "chat working", "chats working")] : []),
    ...(missions.length ? [say(missions, "mission", "missions")] : []),
    ...(jobs.length ? [`${count(jobs.length, "scheduled job")} switched on.`] : []),
  ];
  return parts.length ? parts.join(" ") : "Nothing is running right now.";
}

export async function callVoiceTool(deps: VoiceDeps, name: unknown, args: Record<string, unknown>): Promise<string> {
  if (name === "ask_my_agent") return askMyAgent(deps, args);
  if (name === "what_needs_me") return whatNeedsMe(deps);
  if (name === "whats_running") return whatsRunning(deps, args);
  throw new Error("unknown tool");
}
