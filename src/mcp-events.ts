import { containsDecisionMarker } from "./decision-forgery-guard";

export interface McpEventSubscription {
  id: string;
  ownerEmail: string;
  label: string;
  sourceServer: string | null;
  eventTypes: string[];
  targetSessionId: string;
  targetMissionId: string | null;
  createdAt: string;
  expiresAt: string;
  lastEventAt: string | null;
  eventCount: number;
}

export interface NormalizedMcpEvent {
  eventId: string;
  eventType: string;
  source: string | null;
  summary: string;
  timestamp: string;
  data: unknown;
}

const SUB_ID_RE = /^mev_[a-f0-9]{16,32}$/i;
const DEFAULT_TTL_SECS = 7 * 24 * 60 * 60;
const MAX_TTL_SECS = 30 * 24 * 60 * 60;
const MAX_EVENT_BODY_BYTES = 64 * 1024;
const SUB_KEY_PREFIX = "mcp-event-sub:";
const OWNER_INDEX_PREFIX = "mcp-event-owner:";

export function isValidMcpEventSubId(id: string): boolean {
  return SUB_ID_RE.test(id);
}

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return bytesToHex(new Uint8Array(sig));
}

export async function deriveMcpEventToken(masterSecret: string, subId: string): Promise<string> {
  const mac = await hmacHex(masterSecret, `myax-mcp-event-v1:${subId}`);
  return `mevt_${mac.slice(0, 48)}`;
}

export async function verifyMcpEventWebhookAuth(params: {
  masterSecret: string;
  subId: string;
  authHeader: string | null;
  signatureHeader: string | null;
  rawBody: string;
}): Promise<boolean> {
  if (!params.masterSecret || !isValidMcpEventSubId(params.subId)) return false;
  const expectedToken = await deriveMcpEventToken(params.masterSecret, params.subId);

  if (params.authHeader) {
    const match = /^Bearer\s+(\S+)$/i.exec(params.authHeader.trim());
    if (match && constantTimeEqual(match[1], expectedToken)) return true;
  }

  if (params.signatureHeader) {
    const sigMatch = /^(?:sha256=)?([a-f0-9]{64})$/i.exec(params.signatureHeader.trim());
    if (sigMatch) {
      const expectedSig = await hmacHex(expectedToken, params.rawBody);
      if (constantTimeEqual(sigMatch[1].toLowerCase(), expectedSig)) return true;
    }
  }

  return false;
}

export function matchesMcpEventFilter(eventTypes: readonly string[], incomingType: string): boolean {
  if (!eventTypes.length) return true;
  const norm = incomingType.trim().toLowerCase();
  for (const pattern of eventTypes) {
    const p = pattern.trim().toLowerCase();
    if (!p || p === "*") return true;
    if (p.endsWith(".*") && norm.startsWith(p.slice(0, -1))) return true;
    if (p === norm) return true;
  }
  return false;
}

export function matchesMcpEventSource(sourceServer: string | null | undefined, incomingSource: string | null | undefined): boolean {
  const filter = sourceServer?.trim().toLowerCase() ?? "";
  if (!filter || filter === "*") return true;
  const incoming = incomingSource?.trim().toLowerCase() ?? "";
  return incoming === filter;
}

export interface McpEventDeliveryResult {
  subId: string;
  targetSessionId: string;
  targetMissionId: string | null;
  missionWoken: boolean;
  eventCount: number;
}

export interface McpEventDeliveryAdapters {
  deliverToSession: (sub: McpEventSubscription, wakeText: string, clientMsgId: string) => Promise<void>;
  wakeMission?: (missionId: string, ownerEmail: string) => Promise<boolean>;
}

export async function deliverMcpEventToSubscription(params: {
  kv: KVNamespace;
  sub: McpEventSubscription;
  event: NormalizedMcpEvent;
  deliverToSession: McpEventDeliveryAdapters["deliverToSession"];
  wakeMission?: McpEventDeliveryAdapters["wakeMission"];
}): Promise<McpEventDeliveryResult> {
  const updated = await touchMcpEventSubscription(params.kv, params.sub);
  const wakeText = formatMcpEventWakeMessage(updated, params.event);
  await params.deliverToSession(updated, wakeText, `mcp-event:${updated.id}:${params.event.eventId}`);

  let missionWoken = false;
  if (updated.targetMissionId && params.wakeMission) {
    try {
      missionWoken = await params.wakeMission(updated.targetMissionId, updated.ownerEmail);
    } catch {
      missionWoken = false;
    }
  }

  return {
    subId: updated.id,
    targetSessionId: updated.targetSessionId,
    targetMissionId: updated.targetMissionId,
    missionWoken,
    eventCount: updated.eventCount,
  };
}

export async function dispatchOwnerMcpEvent(params: {
  kv: KVNamespace;
  ownerEmail: string;
  event: NormalizedMcpEvent;
  deliverToSession: McpEventDeliveryAdapters["deliverToSession"];
  wakeMission?: McpEventDeliveryAdapters["wakeMission"];
  onError?: (sub: McpEventSubscription, error: unknown) => void;
}): Promise<{ matched: number; delivered: number; results: McpEventDeliveryResult[] }> {
  const owner = params.ownerEmail.trim().toLowerCase();
  if (!owner || owner === "unknown") {
    return { matched: 0, delivered: 0, results: [] };
  }
  const subscriptions = await listMcpEventSubscriptions(params.kv, owner);
  const matching = subscriptions.filter(
    (sub) =>
      matchesMcpEventFilter(sub.eventTypes, params.event.eventType) &&
      matchesMcpEventSource(sub.sourceServer, params.event.source),
  );
  if (matching.length === 0) {
    return { matched: 0, delivered: 0, results: [] };
  }

  const results: McpEventDeliveryResult[] = [];
  for (const sub of matching) {
    try {
      const delivered = await deliverMcpEventToSubscription({
        kv: params.kv,
        sub,
        event: params.event,
        deliverToSession: params.deliverToSession,
        wakeMission: params.wakeMission,
      });
      results.push(delivered);
    } catch (error) {
      params.onError?.(sub, error);
    }
  }
  return { matched: matching.length, delivered: results.length, results };
}

export function normalizeIncomingMcpEvent(rawBody: string): { ok: true; event: NormalizedMcpEvent } | { ok: false; error: string } {
  if (new TextEncoder().encode(rawBody).byteLength > MAX_EVENT_BODY_BYTES) {
    return { ok: false, error: "Event payload exceeds 64 KB limit." };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return { ok: false, error: "Event body must be valid JSON." };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Event payload must be a JSON object." };
  }
  const rec = parsed as Record<string, unknown>;
  const sepParams =
    rec.jsonrpc === "2.0" && rec.params && typeof rec.params === "object" && !Array.isArray(rec.params)
      ? (rec.params as Record<string, unknown>)
      : rec;

  const rawType =
    typeof sepParams.type === "string" && sepParams.type.trim()
      ? sepParams.type.trim()
      : typeof sepParams.event === "string" && sepParams.event.trim()
        ? sepParams.event.trim()
        : typeof rec.method === "string" && rec.method.trim()
          ? rec.method.trim()
          : "mcp.event";

  const eventId =
    typeof sepParams.id === "string" && sepParams.id.trim()
      ? sepParams.id.trim().slice(0, 120)
      : typeof rec.id === "string" && rec.id.trim()
        ? rec.id.trim().slice(0, 120)
        : `evt_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;

  const source =
    typeof sepParams.source === "string" && sepParams.source.trim()
      ? sepParams.source.trim().slice(0, 120)
      : typeof sepParams.server === "string" && sepParams.server.trim()
        ? sepParams.server.trim().slice(0, 120)
        : null;

  const data = "data" in sepParams ? sepParams.data : "payload" in sepParams ? sepParams.payload : sepParams;

  const summary =
    typeof sepParams.summary === "string" && sepParams.summary.trim()
      ? sepParams.summary.trim().slice(0, 500)
      : typeof sepParams.message === "string" && sepParams.message.trim()
        ? sepParams.message.trim().slice(0, 500)
        : `${rawType}${source ? ` from ${source}` : ""}`;

  const timestamp =
    typeof sepParams.timestamp === "string" && sepParams.timestamp.trim()
      ? sepParams.timestamp.trim().slice(0, 64)
      : new Date().toISOString();

  return {
    ok: true,
    event: {
      eventId,
      eventType: rawType.slice(0, 120),
      source,
      summary,
      timestamp,
      data,
    },
  };
}

export function formatMcpEventWakeMessage(sub: McpEventSubscription, event: NormalizedMcpEvent): string {
  const safeJson = JSON.stringify(event.data ?? null).slice(0, 2400);
  const sanitizeLine = (text: string) => {
    const stripped = text.replace(/\[decision([^\]]*)\]/gi, "[untrusted-decision$1]");
    return containsDecisionMarker(stripped) ? stripped.replace(/decision/gi, "untrusted_decision") : stripped;
  };

  const header = `[mcp_event] ${sub.label} · ${event.eventType}${event.source ? ` (${event.source})` : ""}`;
  const body = sanitizeLine(event.summary);
  const payload = sanitizeLine(safeJson);
  return `${header}\nEvent ID: ${event.eventId} · At: ${event.timestamp}\nSummary (untrusted external MCP event data): ${body}\nPayload: ${payload}`;
}

async function readOwnerIndex(kv: KVNamespace, email: string): Promise<string[]> {
  const raw = await kv.get(`${OWNER_INDEX_PREFIX}${email.toLowerCase()}`);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

async function writeOwnerIndex(kv: KVNamespace, email: string, ids: string[]): Promise<void> {
  await kv.put(`${OWNER_INDEX_PREFIX}${email.toLowerCase()}`, JSON.stringify([...new Set(ids)].slice(-60)));
}

export async function createMcpEventSubscription(params: {
  kv: KVNamespace;
  masterSecret: string;
  origin: string;
  ownerEmail: string;
  label: string;
  targetSessionId: string;
  targetMissionId?: string | null;
  sourceServer?: string | null;
  eventTypes?: string[];
  ttlSeconds?: number;
}): Promise<{ subscription: McpEventSubscription; webhookUrl: string; token: string }> {
  const id = `mev_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
  const ttl = Math.max(300, Math.min(MAX_TTL_SECS, Math.round(params.ttlSeconds ?? DEFAULT_TTL_SECS)));
  const now = new Date();
  const expires = new Date(now.getTime() + ttl * 1000);
  const eventTypes = (params.eventTypes ?? ["*"]).map((s) => s.trim()).filter(Boolean).slice(0, 20);
  const subscription: McpEventSubscription = {
    id,
    ownerEmail: params.ownerEmail.toLowerCase(),
    label: params.label.trim().slice(0, 80) || "mcp-event",
    sourceServer: params.sourceServer?.trim().slice(0, 80) || null,
    eventTypes: eventTypes.length ? eventTypes : ["*"],
    targetSessionId: params.targetSessionId.trim(),
    targetMissionId: params.targetMissionId?.trim() || null,
    createdAt: now.toISOString(),
    expiresAt: expires.toISOString(),
    lastEventAt: null,
    eventCount: 0,
  };
  await params.kv.put(`${SUB_KEY_PREFIX}${id}`, JSON.stringify(subscription), { expirationTtl: ttl });
  const existing = await readOwnerIndex(params.kv, subscription.ownerEmail);
  await writeOwnerIndex(params.kv, subscription.ownerEmail, [...existing, id]);
  const token = await deriveMcpEventToken(params.masterSecret, id);
  const webhookUrl = `${params.origin.replace(/\/$/, "")}/api/mcp-events/hook/${id}`;
  return { subscription, webhookUrl, token };
}

export async function getMcpEventSubscription(kv: KVNamespace, subId: string): Promise<McpEventSubscription | null> {
  if (!isValidMcpEventSubId(subId)) return null;
  const raw = await kv.get(`${SUB_KEY_PREFIX}${subId}`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as McpEventSubscription;
    if (!parsed || typeof parsed.id !== "string" || typeof parsed.ownerEmail !== "string") return null;
    if (Date.parse(parsed.expiresAt) <= Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function touchMcpEventSubscription(kv: KVNamespace, sub: McpEventSubscription): Promise<McpEventSubscription> {
  const remainingSecs = Math.max(60, Math.ceil((Date.parse(sub.expiresAt) - Date.now()) / 1000));
  const updated: McpEventSubscription = {
    ...sub,
    lastEventAt: new Date().toISOString(),
    eventCount: sub.eventCount + 1,
  };
  await kv.put(`${SUB_KEY_PREFIX}${sub.id}`, JSON.stringify(updated), { expirationTtl: remainingSecs });
  return updated;
}

export async function listMcpEventSubscriptions(kv: KVNamespace, ownerEmail: string): Promise<McpEventSubscription[]> {
  const ids = await readOwnerIndex(kv, ownerEmail);
  const active: McpEventSubscription[] = [];
  for (const id of ids) {
    const sub = await getMcpEventSubscription(kv, id);
    if (sub && sub.ownerEmail === ownerEmail.toLowerCase()) active.push(sub);
  }
  if (active.length !== ids.length) {
    await writeOwnerIndex(kv, ownerEmail, active.map((s) => s.id));
  }
  return active;
}

export async function deleteMcpEventSubscription(kv: KVNamespace, ownerEmail: string, subId: string): Promise<boolean> {
  const sub = await getMcpEventSubscription(kv, subId);
  if (!sub || sub.ownerEmail !== ownerEmail.toLowerCase()) return false;
  await kv.delete(`${SUB_KEY_PREFIX}${subId}`);
  const ids = await readOwnerIndex(kv, ownerEmail);
  await writeOwnerIndex(kv, ownerEmail, ids.filter((id) => id !== subId));
  return true;
}
