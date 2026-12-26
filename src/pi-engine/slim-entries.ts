export const SLIM_TEXT_LIMIT = 300;
export const SLIM_THINKING_LIMIT = 1200;
export const SLIM_ENTRY_WINDOW = 60;

type Block = Record<string, unknown>;
type ModelMessage = Record<string, unknown>;
export type SlimmableEntry = { id: number; kind: string; model?: ModelMessage[]; [key: string]: unknown };

function clip(text: string): { text: string; clipped: boolean } {
  if (text.length <= SLIM_TEXT_LIMIT) return { text, clipped: false };
  return { text: text.slice(0, SLIM_TEXT_LIMIT), clipped: true };
}

const WIDGET_FIELD_LIMIT = 400;

function widgetFields(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.kind !== "string") return null;
  const kept: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(record)) {
    if (typeof field === "string" && field.length <= WIDGET_FIELD_LIMIT) kept[key] = field;
    else if (typeof field === "number" || typeof field === "boolean") kept[key] = field;
  }
  return kept;
}

const DECISION_OPTION_LIMIT = 4;
const DECISION_OPTION_CHARS = 200;

function decisionFields(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.ok !== true || typeof record.decisionId !== "string" || !record.decisionId.startsWith("run-decision-")) return null;
  const options = Array.isArray(record.options)
    ? record.options.filter((option): option is string => typeof option === "string").slice(0, DECISION_OPTION_LIMIT).map((option) => option.slice(0, DECISION_OPTION_CHARS))
    : [];
  return { ok: true, awaiting: record.awaiting === true, decisionId: record.decisionId, options };
}

const MCP_APP_TEXT_LIMIT = 16_384;

function clipToolOutput(text: string): { text: string; clipped: boolean } {
  if (text.length <= SLIM_TEXT_LIMIT) return { text, clipped: false };
  const mcpIdx = text.lastIndexOf('{"__myax_mcp_app__"');
  if (mcpIdx >= 0) {
    const marker = text.slice(mcpIdx).trim();
    if (marker.length <= 2_000) {
      try {
        const parsed = JSON.parse(marker) as Record<string, unknown>;
        if (parsed && parsed.__myax_mcp_app__ === true) {
          const lead = text.slice(0, mcpIdx).trim();
          const budget = Math.max(0, MCP_APP_TEXT_LIMIT - marker.length - 4);
          if (lead.length <= budget) return { text, clipped: false };
          return { text: `${lead.slice(0, budget)}\n\n${marker}`, clipped: true };
        }
      } catch {}
    }
  }
  const trimmed = text.trimStart();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(text);
      const decision = decisionFields(parsed);
      if (decision) return { text: JSON.stringify(decision), clipped: true };
      const widget = widgetFields(parsed);
      if (widget) return { text: JSON.stringify(widget), clipped: true };
    } catch {}
  }
  return clip(text);
}

const CARD_ARGUMENT_LIMIT = 2_048;

function slimArguments(args: unknown): { value: unknown; clipped: boolean } {
  if (!args || typeof args !== "object" || Array.isArray(args)) return { value: args, clipped: false };
  let clipped = false;
  const value: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(args as Record<string, unknown>)) {
    if (typeof field === "string") {
      // The open tab reads live cards from here, and half a card cannot be read.
      const result = key === "cosm" && field.length <= CARD_ARGUMENT_LIMIT ? { text: field, clipped: false } : clip(field);
      clipped ||= result.clipped;
      value[key] = result.text;
    } else value[key] = field;
  }
  return { value, clipped };
}

function slimBlock(block: Block, role: unknown): { block: Block; clipped: boolean } {
  if (block.type === "thinking") {
    const { thinkingSignature: _signature, ...rest } = block;
    const thinking = typeof rest.thinking === "string" ? rest.thinking : "";
    if (thinking.length <= SLIM_THINKING_LIMIT) return { block: rest, clipped: false };
    return { block: { ...rest, thinking: thinking.slice(0, SLIM_THINKING_LIMIT) }, clipped: true };
  }
  // A tool's picture is already drawn from the link in its text, so nothing is missing from the row.
  if (block.type === "image" && role === "toolResult") return { block: { type: "image", mimeType: block.mimeType, omitted: true }, clipped: false };
  if (block.type === "image") return { block: { type: "image", mimeType: block.mimeType, omitted: true, ...(typeof block.uploadKey === "string" ? { uploadKey: block.uploadKey } : {}) }, clipped: true };
  if (block.type === "text" && role === "toolResult" && typeof block.text === "string") {
    const result = clipToolOutput(block.text);
    return { block: { ...block, text: result.text }, clipped: result.clipped };
  }
  if (block.type === "toolCall") {
    const result = slimArguments(block.arguments);
    return { block: { ...block, arguments: result.value }, clipped: result.clipped };
  }
  return { block, clipped: false };
}

const DISPLAY_FIELDS = ["role", "timestamp", "stopReason", "errorMessage", "isError", "toolCallId", "toolName"] as const;

function displayFields(message: ModelMessage): ModelMessage {
  const kept: ModelMessage = {};
  for (const field of DISPLAY_FIELDS) if (message[field] !== undefined) kept[field] = message[field];
  return kept;
}

function slimMessage(message: ModelMessage): { message: ModelMessage; clipped: boolean } {
  if (!Array.isArray(message.content)) return { message: { ...displayFields(message), content: message.content }, clipped: false };
  let clipped = false;
  const content = (message.content as Block[]).map((block) => {
    const result = slimBlock(block, message.role);
    clipped ||= result.clipped;
    return result.block;
  });
  return { message: { ...displayFields(message), content }, clipped };
}

export function slimEntry<T extends SlimmableEntry>(entry: T): T & { clipped?: true } {
  if (!entry.model) {
    return (entry.data !== undefined ? { id: entry.id, kind: entry.kind, data: entry.data } : { id: entry.id, kind: entry.kind }) as T;
  }
  let clipped = false;
  const model = entry.model.map((message) => {
    const result = slimMessage(message);
    clipped ||= result.clipped;
    return result.message;
  });
  const voiceId=(entry.data as {voiceId?:unknown}|undefined)?.voiceId;
  const slim = { id: entry.id, kind: entry.kind, model, ...(entry.kind==='voice.user' && typeof voiceId==='string' && /^voice-[a-f0-9-]{36}$/.test(voiceId) ? {data:{voiceId}} : {}) } as T;
  return clipped ? { ...slim, clipped: true } : slim;
}

export function slimEntries<T extends SlimmableEntry>(entries: readonly T[], window = SLIM_ENTRY_WINDOW): { entries: T[]; olderCount: number } {
  const start = Math.max(0, entries.length - window);
  return { entries: entries.slice(start).map(slimEntry), olderCount: start };
}

type SlimmableEvent = { entry?: unknown; entries?: unknown; message?: unknown; [key: string]: unknown };

function slimPartial(message: unknown): unknown {
  if (!message || typeof message !== "object") return message;
  return slimEntry({ id: 0, kind: "pi.partial", model: [message as ModelMessage] }).model?.[0] ?? message;
}

export function slimEvent<T extends SlimmableEvent>(event: T): T {
  let slim: SlimmableEvent = event;
  if (slim.entry && typeof slim.entry === "object") slim = { ...slim, entry: slimEntry(slim.entry as SlimmableEntry) };
  if (Array.isArray(slim.entries)) slim = { ...slim, entries: slimEntries(slim.entries as SlimmableEntry[]).entries };
  if (slim.message && typeof slim.message === "object" && (slim.message as ModelMessage).role) slim = { ...slim, message: slimPartial(slim.message) };
  return slim as T;
}
