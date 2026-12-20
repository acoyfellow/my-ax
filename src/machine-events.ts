import { containsDecisionMarker } from "./decision-forgery-guard";
import type { NormalizedMcpEvent } from "./mcp-events";

export const MACHINE_EVENT_SOURCE = "machinectl";
export const LAPTOP_EVENT_MAX_PAYLOAD_BYTES = 8 * 1024;
const ALLOWED_LAPTOP_EVENT_RE = /^cmux\.pi\.[a-z0-9][a-z0-9._-]{0,63}$/i;

export interface LaptopEventFrame {
  type: "event";
  eventType: unknown;
  payload?: unknown;
}

export interface MachinePublishedTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolCatalogDiff {
  changed: boolean;
  added: string[];
  removed: string[];
  updated: string[];
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(",")}]`;
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(rec[k])}`).join(",")}}`;
}

function toolSignature(tool: MachinePublishedTool): string {
  return stableJson({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  });
}

export function diffToolCatalog(
  prevTools: readonly MachinePublishedTool[],
  nextTools: readonly MachinePublishedTool[],
): ToolCatalogDiff {
  const prevByName = new Map(prevTools.map((tool) => [tool.name, toolSignature(tool)]));
  const nextByName = new Map(nextTools.map((tool) => [tool.name, toolSignature(tool)]));

  const added: string[] = [];
  const removed: string[] = [];
  const updated: string[] = [];

  for (const [name, nextSig] of nextByName) {
    const prevSig = prevByName.get(name);
    if (prevSig === undefined) {
      added.push(name);
    } else if (prevSig !== nextSig) {
      updated.push(name);
    }
  }
  for (const name of prevByName.keys()) {
    if (!nextByName.has(name)) {
      removed.push(name);
    }
  }

  added.sort();
  removed.sort();
  updated.sort();
  return {
    changed: added.length > 0 || removed.length > 0 || updated.length > 0,
    added,
    removed,
    updated,
  };
}

function makeEventId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

export function buildMachineOnlineEvent(
  machineName: string,
  tools: readonly MachinePublishedTool[],
  timestamp = new Date().toISOString(),
): NormalizedMcpEvent {
  const toolNames = tools.map((t) => t.name).sort();
  return {
    eventId: makeEventId("mevt_on"),
    eventType: "machine.online",
    source: MACHINE_EVENT_SOURCE,
    summary: `Machine "${machineName}" is online with ${toolNames.length} tool${toolNames.length === 1 ? "" : "s"}.`,
    timestamp,
    data: {
      machineName,
      toolCount: toolNames.length,
      tools: toolNames,
    },
  };
}

export function buildMachineOfflineEvent(
  machineName: string | null,
  reason: string,
  timestamp = new Date().toISOString(),
): NormalizedMcpEvent {
  const label = machineName && machineName.trim() ? machineName.trim() : "unknown";
  return {
    eventId: makeEventId("mevt_off"),
    eventType: "machine.offline",
    source: MACHINE_EVENT_SOURCE,
    summary: `Machine "${label}" went offline (${reason}).`,
    timestamp,
    data: {
      machineName: machineName && machineName.trim() ? machineName.trim() : null,
      reason,
    },
  };
}

export function buildMachineCatalogChangedEvent(
  machineName: string,
  tools: readonly MachinePublishedTool[],
  diff: ToolCatalogDiff,
  timestamp = new Date().toISOString(),
): NormalizedMcpEvent {
  const toolNames = tools.map((t) => t.name).sort();
  return {
    eventId: makeEventId("mevt_cat"),
    eventType: "catalog.changed",
    source: MACHINE_EVENT_SOURCE,
    summary: `Machine "${machineName}" tool catalog changed (+${diff.added.length}/-${diff.removed.length}/~${diff.updated.length}, ${toolNames.length} total).`,
    timestamp,
    data: {
      machineName,
      toolCount: toolNames.length,
      added: diff.added,
      removed: diff.removed,
      updated: diff.updated,
      tools: toolNames,
    },
  };
}

export function planMachineHelloEvent(
  prevTools: readonly MachinePublishedTool[] | undefined,
  machineName: string,
  nextTools: readonly MachinePublishedTool[],
  timestamp = new Date().toISOString(),
): NormalizedMcpEvent | null {
  if (prevTools === undefined) {
    return buildMachineOnlineEvent(machineName, nextTools, timestamp);
  }
  const diff = diffToolCatalog(prevTools, nextTools);
  if (!diff.changed) return null;
  return buildMachineCatalogChangedEvent(machineName, nextTools, diff, timestamp);
}

function neutralizeDecisionText(text: string): string {
  const stripped = text.replace(/\[decision([^\]]*)\]/gi, "[untrusted-decision$1]");
  return containsDecisionMarker(stripped) ? stripped.replace(/decision/gi, "untrusted_decision") : stripped;
}

function sanitizeEventValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return null;
  if (typeof value === "string") return neutralizeDecisionText(value);
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (Array.isArray(value)) return value.map((item) => sanitizeEventValue(item, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[neutralizeDecisionText(k)] = sanitizeEventValue(v, depth + 1);
    }
    return out;
  }
  return undefined;
}

export function isAllowedLaptopEventType(eventType: unknown): eventType is string {
  return typeof eventType === "string" && ALLOWED_LAPTOP_EVENT_RE.test(eventType.trim());
}

export function parseLaptopEventFrame(
  frame: Pick<LaptopEventFrame, "eventType" | "payload">,
  machineName: string | null,
  timestamp = new Date().toISOString(),
): NormalizedMcpEvent | null {
  if (!isAllowedLaptopEventType(frame.eventType)) return null;
  const eventType = frame.eventType.trim().toLowerCase();

  let rawPayload: Record<string, unknown> = {};
  if (frame.payload !== undefined) {
    if (!frame.payload || typeof frame.payload !== "object" || Array.isArray(frame.payload)) {
      return null;
    }
    const serialized = JSON.stringify(frame.payload);
    if (new TextEncoder().encode(serialized).byteLength > LAPTOP_EVENT_MAX_PAYLOAD_BYTES) {
      return null;
    }
    rawPayload = frame.payload as Record<string, unknown>;
  }

  const sanitizedPayload = sanitizeEventValue(rawPayload) as Record<string, unknown>;
  const label = machineName && machineName.trim() ? machineName.trim() : "unknown";
  const summaryRaw =
    typeof sanitizedPayload.summary === "string" && sanitizedPayload.summary.trim()
      ? sanitizedPayload.summary.trim()
      : typeof sanitizedPayload.message === "string" && sanitizedPayload.message.trim()
        ? sanitizedPayload.message.trim()
        : `Machine "${label}" emitted ${eventType}.`;

  return {
    eventId: makeEventId("mevt_lp"),
    eventType,
    source: MACHINE_EVENT_SOURCE,
    summary: neutralizeDecisionText(summaryRaw).slice(0, 500),
    timestamp,
    data: {
      machineName: machineName && machineName.trim() ? machineName.trim() : null,
      ...sanitizedPayload,
    },
  };
}
