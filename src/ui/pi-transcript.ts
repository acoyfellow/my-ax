import type { MessageQueueView } from "../pi-engine/message-queue";
const SAVED_ENTRY_LIMIT = 80;

export type PiToolState = "pending" | "done" | "error";

export type PiChatPart =
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string }
  | { kind: "tool"; tool: { id: string; name: string; arguments: Record<string, unknown>; state: PiToolState; result?: string; isError?: boolean } };

export type PiCompactionNote = {
  kind: "compacted" | "reset" | "stopped";
  entriesCount: number;
  summaryTokens: number;
  summaryText: string;
};

export type PiChatMessage = {
  voiceId?:string;
  id: string;
  role: "user" | "assistant" | "system" | "error";
  content: string;
  parts: PiChatPart[];
  reasoning?: string;
  attachments?: Array<{ key: string; mime?: string }>;
  images?: Array<{ uploadKey?: string; mime?: string }>;
  compaction?: PiCompactionNote;
  timestamp?: number;
  endedAt?: number;
  streaming: boolean;
};

type ModelMessage = Record<string, unknown>;
export type PiEntry = { id: number; kind: string; model?: ModelMessage[]; data?: unknown; clipped?: true };
export type PiSnapshot = {
  engine?: "pi" | "think";
  busy: boolean;
  compacting?: boolean;
  model: string;
  entries: PiEntry[];
  partial: ModelMessage | null;
  tools: Array<{ callId: string; output?: string }>;
  queued: number;
  messageQueue?: MessageQueueView;
  entryTimes?: Record<string, number>;
  olderCount?: number;
};

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((block) => (block && typeof block === "object" && (block as { type?: string }).type === "text" ? String((block as { text?: unknown }).text ?? "") : "")).join("");
}

function extractSummaryBody(raw: string): string {
  const match = /<summary>([\s\S]*?)<\/summary>/i.exec(raw);
  return (match ? match[1] : raw).trim();
}

function estimateRoughTokens(text: string): number {
  const trimmed = text.trim();
  return trimmed ? Math.ceil(trimmed.length / 4) : 0;
}

function imagesOf(content: unknown): Array<{ uploadKey?: string; mime?: string }> {
  if (!Array.isArray(content)) return [];
  return (content as Array<Record<string, unknown>>)
    .filter((block) => block?.type === "image")
    .map((block) => ({
      ...(typeof block.uploadKey === "string" && block.uploadKey ? { uploadKey: block.uploadKey } : {}),
      ...(typeof block.mimeType === "string" ? { mime: block.mimeType } : {}),
    }));
}

function assistantParts(message: ModelMessage): { parts: PiChatPart[]; reasoning: string } {
  const parts: PiChatPart[] = [];
  let reasoning = "";
  for (const block of Array.isArray(message.content) ? (message.content as Array<Record<string, unknown>>) : []) {
    if (block.type === "text" && typeof block.text === "string" && block.text) parts.push({ kind: "text", text: block.text });
    if (block.type === "thinking" && typeof block.thinking === "string") {
      reasoning += block.thinking;
      if (block.thinking.trim()) parts.push({ kind: "thinking", text: block.thinking });
    }
    if (block.type === "toolCall") {
      parts.push({ kind: "tool", tool: { id: String(block.id ?? ""), name: String(block.name ?? "tool"), arguments: (block.arguments as Record<string, unknown>) ?? {}, state: "pending" } });
    }
  }
  return { parts, reasoning };
}

const TOOL_NOT_RUN = "Didn't run. The reply failed before this tool could start.";
const NO_TOOL_RESULT = "No result. The turn moved on or ended before this tool returned.";

export function turnErrorText(message: { errorMessage?: unknown }): string {
  const text = typeof message.errorMessage === "string" ? message.errorMessage.trim() : "";
  return text || "This turn failed before the model replied. Try again, or pick another model.";
}

export class PiTranscript {
  private entries = new Map<number, PiEntry>();
  partial: ModelMessage | null = null;
  private streamError: string | null = null;
  busy = false;
  compacting = false;
  model = "";
  queued = 0;
  olderCount = 0;
  private liveOutput = new Map<string, string>();
  private entryTimes = new Map<number, number>();

  recordEntryTimes(times: Record<string, number> | undefined): void {
    if (!times) return;
    for (const [id, at] of Object.entries(times)) if (typeof at === "number") this.entryTimes.set(Number(id), at);
  }

  latestEntryId(): number {
    let latest = -1;
    for (const id of this.entries.keys()) latest = Math.max(latest, id);
    return latest;
  }

  applySnapshot(snapshot: PiSnapshot): void {
    this.streamError = null;
    this.recordEntryTimes(snapshot.entryTimes);
    this.entries.clear();
    for (const entry of snapshot.entries ?? []) this.entries.set(entry.id, entry);
    if (snapshot.olderCount !== undefined) this.olderCount = snapshot.olderCount;
    this.partial = snapshot.partial ?? null;
    this.busy = snapshot.busy === true;
    this.compacting = snapshot.compacting === true;
    this.model = snapshot.model ?? null;
    this.queued = snapshot.queued ?? 0;
    this.liveOutput.clear();
    for (const tool of snapshot.tools ?? []) if (tool.output) this.liveOutput.set(tool.callId, tool.output);
  }

  toSnapshot(): PiSnapshot {
    const entryTimes: Record<string, number> = {};
    for (const [id, at] of this.entryTimes) entryTimes[String(id)] = at;
    const ordered = [...this.entries.values()].sort((a, b) => a.id - b.id);
    const kept = ordered.slice(-SAVED_ENTRY_LIMIT);
    return { busy: false, model: this.model, entries: kept, partial: null, tools: [], queued: 0, entryTimes, olderCount: this.olderCount + ordered.length - kept.length };
  }

  oldestEntryId(): number | null {
    let oldest: number | null = null;
    for (const id of this.entries.keys()) if (oldest === null || id < oldest) oldest = id;
    return oldest;
  }

  prependEntries(entries: readonly PiEntry[], olderCount: number): void {
    for (const entry of entries) if (!this.entries.has(entry.id)) this.entries.set(entry.id, entry);
    this.olderCount = olderCount;
  }

  replaceEntry(entry: PiEntry): void {
    if (this.entries.has(entry.id)) this.entries.set(entry.id, entry);
  }

  clippedEntryIdsForMessage(messageId: string): number[] {
    const match = /^pi-(\d+)-/.exec(messageId);
    if (!match) return [];
    const first = Number(match[1]);
    const ordered = [...this.entries.values()].sort((a, b) => a.id - b.id);
    const ids: number[] = [];
    for (const entry of ordered) {
      if (entry.id < first) continue;
      if (entry.id > first && (entry.kind === "pi.user" || entry.kind === "voice.user")) break;
      if (entry.clipped) ids.push(entry.id);
    }
    return ids;
  }

  clippedEntryIdsForTool(callId: string): number[] {
    const ids: number[] = [];
    for (const entry of this.entries.values()) {
      if (!entry.clipped) continue;
      const mentions = (entry.model ?? []).some((message) => message.toolCallId === callId || (Array.isArray(message.content) && (message.content as Array<Record<string, unknown>>).some((block) => block.type === "toolCall" && block.id === callId)));
      if (mentions) ids.push(entry.id);
    }
    return ids;
  }

  markAborted(): void {
    this.busy = false;
    this.compacting = false;
    this.partial = null;
    this.queued = 0;
  }

  applyEvents(events: ReadonlyArray<Record<string, unknown>>): void {
    for (const event of events) {
      switch (event.type) {
        case "run_start": this.busy = true; break;
        case "run_end": this.busy = false; this.compacting = false; this.partial = null; break;
        case "compaction_start": this.compacting = true; break;
        case "compaction_end": this.compacting = false; break;
        case "partial_cleared": this.partial = null; break;
        case "message_start": {
          const message = event.message as ModelMessage | undefined;
          if (message?.role === "assistant") this.partial = message;
          break;
        }
        case "message_update": this.applyChanges((event.changes as Array<Record<string, unknown>>) ?? []); break;
        case "message_end":
        case "entry_appended":
        case "tool_execution_end": {
          const entry = event.entry as PiEntry | undefined;
          if (entry) this.entries.set(entry.id, entry);
          if ((event.type === "message_end" || event.type === "entry_appended") && entry?.model?.some((message) => message.role === "assistant")) this.partial = null;
          const ended = event.message as ModelMessage | undefined;
          if (event.type === "message_end" && !entry && ended?.role === "assistant" && ended.stopReason === "error") {
            this.streamError = turnErrorText(ended);
            this.partial = null;
          }
          break;
        }
        case "tool_execution_update": {
          const id = String(event.toolCallId ?? "");
          const output = event.output as { set?: string; trimStart?: number; append?: string } | undefined;
          if (output?.set !== undefined) this.liveOutput.set(id, output.set);
          else if (output) this.liveOutput.set(id, (this.liveOutput.get(id) ?? "").slice(output.trimStart ?? 0) + (output.append ?? ""));
          break;
        }
        case "inbox_update": this.queued = Array.isArray(event.items) ? event.items.length : 0; break;
        case "agent_changed": {
          const model = (event.agent as { model?: { modelId?: string } } | undefined)?.model?.modelId;
          if (model) this.model = model;
          break;
        }
      }
    }
  }

  private applyChanges(changes: Array<Record<string, unknown>>): void {
    if (!this.partial) this.partial = { role: "assistant", content: [] };
    const content = (Array.isArray(this.partial.content) ? [...(this.partial.content as Array<Record<string, unknown>>)] : []);
    for (const change of changes) {
      const index = Number(change.contentIndex ?? 0);
      if (change.type === "message") { this.partial = change.message as ModelMessage; return; }
      if (change.type === "text_start" || change.type === "thinking_start" || change.type === "toolcall_start" || change.type === "block") content[index] = { ...(change.block as Record<string, unknown>) };
      if (change.type === "text_delta") content[index] = { ...(content[index] ?? { type: "text", text: "" }), text: String(content[index]?.text ?? "") + String(change.delta ?? "") };
      if (change.type === "thinking_delta") content[index] = { ...(content[index] ?? { type: "thinking", thinking: "" }), thinking: String(content[index]?.thinking ?? "") + String(change.delta ?? "") };
    }
    this.partial = { ...this.partial, content };
  }

  messages(): PiChatMessage[] {
    const out: PiChatMessage[] = [];
    const tools = new Map<string, Extract<PiChatPart, { kind: "tool" }>["tool"]>();
    /** A call that can no longer be running must not look like it is. A result that still arrives replaces the note. */
    const closeWaiting = (note: string) => {
      for (const tool of tools.values()) {
        if (tool.state !== "pending") continue;
        tool.state = "error";
        tool.isError = true;
        tool.result = note;
      }
    };
    const ordered = [...this.entries.values()].sort((a, b) => a.id - b.id);
    let entriesSinceBoundary = 0;
    for (const entry of ordered) {
      const writtenAt = this.entryTimes.get(entry.id);
      if (entry.kind === "pi.compaction" || entry.kind === "pi.summary") {
        const firstModel = entry.model?.[0];
        const raw = firstModel ? textOf(firstModel.content) : "";
        const ts = writtenAt ?? (typeof firstModel?.timestamp === "number" ? firstModel.timestamp : undefined);
        out.push({
          id: `pi-${entry.id}-compaction`,
          role: "system",
          content: raw,
          parts: [],
          timestamp: ts,
          streaming: false,
          compaction: {
            kind: "compacted",
            entriesCount: entriesSinceBoundary,
            summaryTokens: estimateRoughTokens(raw),
            summaryText: extractSummaryBody(raw),
          },
        });
        entriesSinceBoundary = 0;
        continue;
      }
      if (entry.kind === "pi.reset") {
        const firstModel = entry.model?.[0];
        const raw = firstModel ? textOf(firstModel.content).trim() : "";
        const ts = writtenAt ?? (typeof firstModel?.timestamp === "number" ? firstModel.timestamp : undefined);
        out.push({
          id: `pi-${entry.id}-reset`,
          role: "system",
          content: raw,
          parts: [],
          timestamp: ts,
          streaming: false,
          compaction: {
            kind: "reset",
            entriesCount: entriesSinceBoundary,
            summaryTokens: 0,
            summaryText: raw,
          },
        });
        entriesSinceBoundary = 0;
        continue;
      }
      if (entry.kind === "pi.stopped") {
        closeWaiting("Turn stopped. Tool completion was not confirmed.");
        const previous = out[out.length - 1];
        if (previous?.role === "system" && previous.compaction?.kind === "stopped") {
          continue;
        }
        const data = entry.data as { stoppedAt?: unknown } | undefined;
        const ts = writtenAt ?? (typeof data?.stoppedAt === "number" ? data.stoppedAt : undefined);
        const stamp = ts ? new Date(ts).toISOString() : "";
        out.push({
          id: `pi-${entry.id}-stopped`,
          role: "system",
          content: stamp ? `User Stopped # ${stamp}` : "User Stopped",
          parts: [],
          timestamp: ts,
          streaming: false,
          compaction: {
            kind: "stopped",
            entriesCount: 0,
            summaryTokens: 0,
            summaryText: "",
          },
        });
        continue;
      }
      entriesSinceBoundary += 1;
      for (const [index, message] of (entry.model ?? []).entries()) {
        const id = `pi-${entry.id}-${index}`;
        const timestamp = typeof message.timestamp === "number" ? message.timestamp : undefined;
        if ((entry.kind === "pi.user" || entry.kind === "voice.user") && message.role === "user") {
          const images = imagesOf(message.content);
          const voiceId=(entry.data as {voiceId?:unknown}|undefined)?.voiceId;
          out.push({ id, ...(typeof voiceId==='string'?{voiceId}:{}), role: "user", content: textOf(message.content), parts: [], ...(images.length ? { images } : {}), timestamp, streaming: false });
        } else if (message.role === "assistant") {
          const { parts, reasoning } = assistantParts(message);
          closeWaiting(NO_TOOL_RESULT);
          for (const part of parts) if (part.kind === "tool") tools.set(part.tool.id, part.tool);
          if (message.stopReason === "error" || message.stopReason === "aborted") closeWaiting(TOOL_NOT_RUN);
          const previous = out[out.length - 1];
          if (previous?.role === "assistant" && !previous.streaming) {
            previous.parts.push(...parts);
            const ended = writtenAt ?? timestamp;
            if (ended !== undefined) previous.endedAt = ended;
            if (reasoning) previous.reasoning = (previous.reasoning ?? "") + reasoning;
          } else if (parts.length || reasoning) {
            out.push({ id, role: "assistant", content: "", parts, reasoning: reasoning || undefined, timestamp, endedAt: writtenAt, streaming: false });
          }
          if (message.stopReason === "error") {
            out.push({ id: `${id}-error`, role: "error", content: turnErrorText(message), parts: [], timestamp, streaming: false });
          }
        } else if (message.role === "toolResult") {
          const tool = tools.get(String(message.toolCallId ?? ""));
          const last = out[out.length - 1];
          const ended = writtenAt ?? (typeof message.timestamp === "number" ? message.timestamp : undefined);
          if (last?.role === "assistant" && ended !== undefined) last.endedAt = ended;
          if (tool) {
            tool.result = textOf(message.content);
            tool.isError = message.isError === true;
            tool.state = tool.isError ? "error" : "done";
          }
        }
      }
    }
    for (const [callId, output] of this.liveOutput) {
      const tool = tools.get(callId);
      if (tool && tool.state === "pending") tool.result = output;
    }
    if (!this.busy) closeWaiting(NO_TOOL_RESULT);
    if (this.partial) {
      const { parts, reasoning } = assistantParts(this.partial);
      const previous = out[out.length - 1];
      if (previous?.role === "assistant") {
        previous.parts.push(...parts);
        previous.streaming = true;
        if (reasoning) previous.reasoning = (previous.reasoning ?? "") + reasoning;
      } else {
        out.push({ id: "pi-partial", role: "assistant", content: "", parts, reasoning: reasoning || undefined, streaming: true });
      }
    }
    if (this.streamError && out[out.length - 1]?.role !== "error") {
      out.push({ id: "pi-stream-error", role: "error", content: this.streamError, parts: [], streaming: false });
    }
    return out;
  }
}
