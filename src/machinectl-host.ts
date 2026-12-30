// machinectl-host.ts — per-user bridge from an Access-authenticated MCP caller
// to one outbound-connected laptop daemon.
//
// The laptop connects over WebSocket and publishes a tool catalog. MCP clients
// POST initialize/tools/list/tools/call to the same Durable Object. Tool calls
// are forwarded over the existing socket, then receipt-logged to AUDIT_KV.

import { isCurrentGeneration, laptopAnnounced, laptopConnected, laptopDisconnected, MACHINE_NAME_KEY, MACHINE_USER_KEY, TOOLS_KEY } from "./fsm/machine-connection";
import { callOpId } from "./rpc/op-id";
import { DurableObject } from "cloudflare:workers";
import { laptopBusyResult } from "./machinectl-output";
import { MachineTerminals, MAX_MACHINE_TERMINALS, type PtyUpFrame } from "./machine-terminal";
import { MachinePreviews, MachineSockets, previewPort, previewRequestHeaders, type HttpUpFrame, type WsUpFrame } from "./machine-preview";
import { isWebSocketUpgrade, terminalDimensions, terminalSessionName } from "./terminal-protocol";
import { announceMachinesChanged } from "./machines-live";
import { buildMachineOfflineEvent, parseLaptopEventFrame, planMachineHelloEvent } from "./machine-events";
import { emitOwnerMcpEventInWorker } from "./mcp-events-delivery";
import type { NormalizedMcpEvent } from "./mcp-events";
import type { Env } from "./types";
import type { UserAgent } from "./user-agent";

interface PublishedTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

type LaptopFrame =
  | { type: "hello"; machineName: string; tools: PublishedTool[] }
  | { type: "event"; eventType: string; payload?: Record<string, unknown> }
  | { type: "result"; id: string; ok: true; content: string; metrics?: { toolExecMs?: number; resultBytes?: number } }
  | { type: "result"; id: string; ok: false; error: string; metrics?: { toolExecMs?: number; resultBytes?: number } }
  | PtyUpFrame
  | HttpUpFrame
  | WsUpFrame
  | { type: "ping" }
  | { type: "pong" };

type HostEnv = Partial<Env> & { AUDIT_KV?: KVNamespace; USER_AGENT?: DurableObjectNamespace<UserAgent> };
type SocketAttachment = { connectedAt: number; generation: string };
type PendingCall = {
  resolve: (result: ToolResult) => void;
  timer: ReturnType<typeof setTimeout>;
  tool: string;
  opId: string;
  dispatchedAt: number;
};
type ToolResult = { ok: true; content: string } | { ok: false; error: string };

const TOOL_LIMIT = 64;
const CATALOG_BYTE_LIMIT = 128 * 1024;
const ARGS_BYTE_LIMIT = 128 * 1024;
const RESULT_BYTE_LIMIT = 512 * 1024;
const RESULT_MEDIA_BYTE_LIMIT = 64 * 1024 * 1024;
const MAX_PENDING_CALLS = 8;
const CALL_TIMEOUT_MS = 60 * 1000;

export function timedOutCallError(tool: string, timeoutMs: number): string {
  return `Tool call timed out after ${timeoutMs}ms: ${tool}. It may still finish on the laptop; a cancel was sent. Check its effect before retrying, because a retry can run it twice.`;
}

export function cancelLaptopCall(socket: Pick<WebSocket, "send">, id: string): void {
  try {
    socket.send(JSON.stringify({ type: "cancel", id }));
  } catch (error) {
    console.error("machinectl_cancel_failed", { id, err: error instanceof Error ? error.message : String(error) });
  }
}
const AUDIT_TTL_SECONDS = 60 * 60 * 24 * 30;

function text(value: string, isError = false) {
  return { content: [{ type: "text", text: value }], ...(isError ? { isError: true } : {}) };
}

function rpc(id: unknown, result: unknown) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function rpcError(id: unknown, code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function byteLength(value: unknown): number {
  return new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value)).byteLength;
}

function safeText(value: string, maxBytes: number): string {
  if (byteLength(value) <= maxBytes) return value;
  return value.slice(0, maxBytes) + "\n... (truncated by relay)";
}

function resultByteLimit(tool: string): number {
  return tool === "screenshot" || tool === "screen_record" ? RESULT_MEDIA_BYTE_LIMIT : RESULT_BYTE_LIMIT;
}

function validateTools(tools: unknown): tools is PublishedTool[] {
  if (!Array.isArray(tools) || tools.length > TOOL_LIMIT || byteLength(tools) > CATALOG_BYTE_LIMIT) return false;
  return tools.every((tool) => {
    if (!tool || typeof tool !== "object") return false;
    const value = tool as Record<string, unknown>;
    return typeof value.name === "string" && /^[a-zA-Z0-9_.-]{1,80}$/.test(value.name) &&
      typeof value.description === "string" && value.description.length <= 2_000 &&
      !!value.inputSchema && typeof value.inputSchema === "object";
  });
}

function summarizeArgs(tool: string, args: Record<string, unknown>) {
  const allowedKeys = tool === "pty_open"
    ? ["session", "cols", "rows"]
    : tool === "http_preview"
    ? ["port", "method"]
    : tool === "shell"
    ? ["cwd", "timeoutMs"]
    : tool === "mouse"
      ? ["action", "x", "y", "delta"]
      : tool === "keyboard"
        ? ["action", "key", "modifiers"]
        : tool === "screenshot"
          ? ["format", "quality", "maxWidth", "fullResolution", "display", "region"]
          : tool === "screen_record"
            ? ["durationSec", "display", "showClicks", "captureAudio"]
          : tool === "input_sequence"
            ? []
      : tool === "harness_start" || tool === "pi_start"
        ? ["harnessId", "cwd", "model", "thinking", "continueRecent"]
        : ["harness_status", "harness_stop", "harness_abort", "harness_control", "pi_status", "pi_stop", "pi_abort", "pi_command"].includes(tool)
          ? ["harnessId", "id", "command"]
          : ["harness_prompt", "harness_steer", "harness_follow_up", "pi_prompt", "pi_steer", "pi_follow_up"].includes(tool)
            ? ["harnessId", "id"]
            : tool === "harness_logs"
              ? ["harnessId", "id", "tailChars"]
              : tool === "harness_list"
                ? ["harnessId", "limit"]
                : tool.startsWith("cmux_")
                  ? ["workspaceId", "surfaceId", "lines"]
                  : [];
  const summary: Record<string, unknown> = {};
  for (const key of allowedKeys) {
    if (key in args) summary[key] = args[key];
  }
  return {
    keys: Object.keys(args),
    byteLength: byteLength(args),
    safe: summary,
    contentRedacted: Object.keys(args).some((key) => !allowedKeys.includes(key)),
  };
}

export class MachineHost extends DurableObject<HostEnv> {
  private readonly pending = new Map<string, PendingCall>();
  private cachedTools?: PublishedTool[];
  private cachedMachineName?: string;
  private cachedMachineUser?: string;
  private readonly terminals = new MachineTerminals(this.ctx, () => this.laptop());
  private readonly previews = new MachinePreviews(() => this.laptop());
  private readonly sockets = new MachineSockets(() => this.laptop());

  constructor(ctx: DurableObjectState, env: HostEnv) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/connect") return this.acceptLaptopConnection(request);
    if (url.pathname === "/terminal") return this.openTerminal(request, url);
    if (url.pathname === "/preview") return this.preview(request);
    if (url.pathname === "/preview-ws") return this.previewWs(request, url);
    if (url.pathname === "/mcp") return this.mcp(request);
    if (url.pathname === "/invoke") return this.invoke(request);
    if (url.pathname === "/cancel" && request.method === "POST") return this.cancelByOpId(request);
    if (url.pathname === "/disconnect" && request.method === "POST") return this.disconnectAll();
    if (url.pathname === "/status") {
      const connected = this.socket() !== null;
      const [tools, machineName] = connected ? await Promise.all([this.tools(), this.machineName()]) : [[], null];
      return Response.json({ connected, machineName, tools });
    }
    return new Response("not found", { status: 404 });
  }

  private async openTerminal(request: Request, url: URL): Promise<Response> {
    if (!isWebSocketUpgrade(request.headers.get("Upgrade"))) return new Response("Expected websocket upgrade", { status: 426 });
    const session = terminalSessionName(url.searchParams.get("session"));
    if (!session) return new Response("invalid session name", { status: 400 });
    if (!this.socket()) return new Response("No laptop is currently connected.", { status: 409 });
    if (this.terminals.size >= MAX_MACHINE_TERMINALS) return new Response("too many open terminals", { status: 429 });
    const { cols, rows } = terminalDimensions({ cols: url.searchParams.get("cols"), rows: url.searchParams.get("rows") });
    const pair = new WebSocketPair();
    this.terminals.open(pair[1], { cols, rows, session });
    this.ctx.waitUntil(this.auditTerminal(request.headers.get("X-Machinectl-User"), { session, cols, rows }));
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  private previewWs(request: Request, url: URL): Response {
    if (!isWebSocketUpgrade(request.headers.get("Upgrade"))) return new Response("WebSocket upgrade required", { status: 426 });
    const port = previewPort(url.searchParams.get("port"));
    const path = url.searchParams.get("path");
    if (!port || !path?.startsWith("/")) return new Response("invalid preview-ws target", { status: 400 });
    const pair = new WebSocketPair();
    if (!this.sockets.attach(port, path, pair[1])) return new Response("machine offline", { status: 502 });
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  private async preview(request: Request): Promise<Response> {
    const port = previewPort(request.headers.get("X-Machinectl-Preview-Port"));
    const path = request.headers.get("X-Machinectl-Preview-Path");
    if (!port || !path?.startsWith("/")) return new Response("invalid preview target", { status: 400 });
    const { method } = request;
    const response = await this.previews.request({ port, method, path, headers: previewRequestHeaders(request.headers), body: request.body });
    // One receipt per page or change. Every script and image on a page would drown them out.
    if (request.headers.has("X-Machinectl-Preview-Page") || !["GET", "HEAD", "OPTIONS"].includes(method)) {
      this.ctx.waitUntil(this.auditPreview(request.headers.get("X-Machinectl-User"), { port, method }, response.status));
    }
    return response;
  }

  private async auditPreview(user: string | null, args: { port: number; method: string }, status: number): Promise<void> {
    try {
      const machineName = (await this.machineName()) ?? "unknown";
      await this.audit(user ?? await this.machineUser(), machineName, "http_preview", args, status < 500 ? { ok: true, content: "" } : { ok: false, error: `HTTP ${status}` });
    } catch (error) {
      console.error("machinectl_receipt_failed", error);
    }
  }

  private async auditTerminal(user: string | null, args: { session: string; cols: number; rows: number }): Promise<void> {
    try {
      const machineName = (await this.machineName()) ?? "unknown";
      await this.audit(user ?? await this.machineUser(), machineName, "pty_open", args, { ok: true, content: "" });
    } catch (error) {
      console.error("machinectl_receipt_failed", error);
    }
  }

  private async cancelByOpId(request: Request): Promise<Response> {
    const body = (await request.json<{ opId?: string }>().catch(() => ({}))) as { opId?: string };
    const opId = typeof body.opId === "string" ? body.opId.trim() : "";
    if (!opId) return Response.json({ ok: false, cancelled: false }, { status: 400 });
    const socket = this.socket();
    let cancelled = false;
    for (const [id, entry] of this.pending.entries()) {
      if (entry.opId !== opId) continue;
      clearTimeout(entry.timer);
      this.pending.delete(id);
      if (socket) cancelLaptopCall(socket, id);
      entry.resolve({ ok: false, error: `Killed by owner (${entry.tool}). Cancel sent to laptop; verify side effects before retrying.` });
      cancelled = true;
    }
    return Response.json({ ok: true, cancelled });
  }

  private async disconnectAll(): Promise<Response> {
    const sockets = this.ctx.getWebSockets("laptop");
    for (const socket of sockets) {
      try { socket.close(4401, "machine revoked"); } catch { /* already gone */ }
      await this.clearActiveSocket(socket, "Machine revoked while executing the tool call.");
    }
    return Response.json({ ok: true, closed: sockets.length });
  }

  private socket(): WebSocket | null {
    // A replacement connection can briefly coexist with its closing
    // predecessor. Always select the newest still-open socket rather than an
    // arbitrary tagged socket, or status/invocation can target a dead relay.
    return this.ctx.getWebSockets("laptop")
      .filter((socket) => socket.readyState === WebSocket.OPEN)
      .sort((a, b) => {
        const left = (a.deserializeAttachment() as SocketAttachment | null)?.connectedAt ?? 0;
        const right = (b.deserializeAttachment() as SocketAttachment | null)?.connectedAt ?? 0;
        return right - left;
      })[0] ?? null;
  }

  private laptop(): { socket: WebSocket; generation: string } | null {
    const socket = this.socket();
    const generation = (socket?.deserializeAttachment() as SocketAttachment | null)?.generation;
    return socket && generation ? { socket, generation } : null;
  }

  private async acceptLaptopConnection(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected websocket upgrade", { status: 426 });
    }
    for (const old of this.ctx.getWebSockets("laptop")) {
      const generation = (old.deserializeAttachment() as SocketAttachment | null)?.generation;
      this.terminals.laptopGone(generation, "The machine reconnected. Reconnect to resume the session.");
      this.previews.laptopGone(generation, "The machine reconnected. Reload the preview.");
      try { old.close(1012, "new laptop connection replaced this one"); } catch { /* already gone */ }
    }
    const user = request.headers.get("X-Machinectl-User") ?? "unknown";
    const generation = crypto.randomUUID();
    this.cachedTools = undefined;
    this.cachedMachineName = undefined;
    this.cachedMachineUser = user;
    this.rejectPending("Laptop connection replaced while executing the tool call.");
    await laptopConnected(this.ctx.storage, generation, user);
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.serializeAttachment({ connectedAt: Date.now(), generation } satisfies SocketAttachment);
    this.ctx.acceptWebSocket(server, ["laptop"]);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: ArrayBuffer | string): Promise<void> {
    if (this.terminals.owns(ws)) return this.terminals.fromBrowser(ws, message);
    let frame: LaptopFrame;
    try {
      frame = JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message)) as LaptopFrame;
    } catch {
      return;
    }
    const attachment = ws.deserializeAttachment() as SocketAttachment | null;
    if (frame?.type === "pty_out" || frame?.type === "pty_exit") return this.terminals.fromLaptop(attachment?.generation, frame);
    if (frame?.type === "http_res" || frame?.type === "http_res_data" || frame?.type === "http_res_end") return this.previews.fromLaptop(attachment?.generation, frame);
    if (!await isCurrentGeneration(this.ctx.storage, attachment?.generation)) return;
    if (frame.type === "hello") {
      if (frame.machineName.length > 128 || !validateTools(frame.tools)) {
        ws.close(1008, "invalid tool catalog");
        return;
      }
      const prevTools = this.cachedTools ?? await this.ctx.storage.get<PublishedTool[]>(TOOLS_KEY);
      if (!await laptopAnnounced(this.ctx.storage, attachment?.generation, frame.machineName, frame.tools)) return;
      this.cachedMachineName = frame.machineName;
      this.cachedTools = frame.tools;
      const event = planMachineHelloEvent(prevTools, frame.machineName, frame.tools);
      this.ctx.waitUntil(this.announce());
      if (event) {
        this.ctx.waitUntil(this.emitMachineEvent(event));
      }
      return;
    }
    if (frame.type === "event") {
      const event = parseLaptopEventFrame(frame, await this.machineName());
      if (!event) {
        console.warn("machinectl_event_dropped", {
          eventType: typeof frame.eventType === "string" ? frame.eventType.slice(0, 80) : null,
        });
        return;
      }
      this.ctx.waitUntil(this.emitMachineEvent(event));
      return;
    }
    if (frame.type === "ping") {
      ws.send(JSON.stringify({ type: "pong" }));
      return;
    }
    if (frame.type !== "result") return;
    const pending = this.pending.get(frame.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(frame.id);
    console.log("machinectl_tool_timing", { tool: pending.tool, roundTripMs: Date.now() - pending.dispatchedAt, toolExecMs: frame.metrics?.toolExecMs ?? null, resultBytes: frame.metrics?.resultBytes ?? (frame.ok ? byteLength(frame.content) : byteLength(frame.error)) });
    pending.resolve(frame.ok
      ? { ok: true, content: safeText(frame.content, resultByteLimit(pending.tool)) }
      : { ok: false, error: safeText(frame.error, 8_192) });
  }

  private async clearActiveSocket(ws: WebSocket, error: string): Promise<void> {
    const attachment = ws.deserializeAttachment() as SocketAttachment | null;
    this.terminals.laptopGone(attachment?.generation, "The machine disconnected. Reconnect to resume the session.");
    this.previews.laptopGone(attachment?.generation, "The machine disconnected. Reload the preview when it is back.");
    const [owner, machineName] = await Promise.all([this.machineUser(), this.machineName()]);
    if (await laptopDisconnected(this.ctx.storage, attachment?.generation)) {
      this.cachedTools = undefined;
      this.cachedMachineName = undefined;
      this.cachedMachineUser = undefined;
      this.rejectPending(error);
      this.ctx.waitUntil(announceMachinesChanged(this.env, owner));
      this.ctx.waitUntil(this.emitMachineEventForOwner(owner, buildMachineOfflineEvent(machineName, error)));
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    if (this.terminals.owns(ws)) return this.terminals.browserClosed(ws);
    await this.clearActiveSocket(ws, "Laptop disconnected while executing the tool call.");
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    if (this.terminals.owns(ws)) return this.terminals.browserClosed(ws);
    await this.clearActiveSocket(ws, "Laptop WebSocket failed while executing the tool call.");
  }

  private async announce(): Promise<void> {
    await announceMachinesChanged(this.env, await this.machineUser());
  }

  private async emitMachineEvent(event: NormalizedMcpEvent): Promise<void> {
    await this.emitMachineEventForOwner(await this.machineUser(), event);
  }

  private async emitMachineEventForOwner(ownerEmail: string, event: NormalizedMcpEvent): Promise<void> {
    try {
      await emitOwnerMcpEventInWorker(this.env, ownerEmail, event);
    } catch (error) {
      console.warn("machinectl_mcp_event_failed", {
        ownerEmail,
        eventType: event.eventType,
        err: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private rejectPending(error: string) {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      this.pending.delete(id);
      pending.resolve({ ok: false, error });
    }
  }

  private async tools(): Promise<PublishedTool[]> { return this.cachedTools ??= (await this.ctx.storage.get<PublishedTool[]>(TOOLS_KEY)) ?? []; }
  private async machineName(): Promise<string | null> { this.cachedMachineName ??= (await this.ctx.storage.get<string>(MACHINE_NAME_KEY)) ?? undefined; return this.cachedMachineName ?? null; }
  private async machineUser(): Promise<string> { this.cachedMachineUser ??= (await this.ctx.storage.get<string>(MACHINE_USER_KEY)) ?? "unknown"; return this.cachedMachineUser; }

  private async invoke(request: Request): Promise<Response> {
    if (request.method !== "POST") return new Response("POST required", { status: 405 });
    const bodyText = await request.text();
    if (byteLength(bodyText) > ARGS_BYTE_LIMIT) return new Response("request too large", { status: 413 });
    const body = await Promise.resolve().then(() => JSON.parse(bodyText) as { tool?: string; args?: Record<string, unknown>; opId?: unknown }).catch(() => null);
    if (!body?.tool) return Response.json({ ok: false, error: "tool is required" }, { status: 400 });
    const tools = this.socket() ? await this.tools() : [];
    if (!tools.some((candidate) => candidate.name === body.tool)) {
      return Response.json({ ok: false, error: `Tool not available on the connected laptop: ${body.tool}` });
    }
    if (this.pending.size >= MAX_PENDING_CALLS) return Response.json(laptopBusyResult());
    const result = await this.callLaptop(body.tool, body.args ?? {}, callOpId(request.headers.get("X-Machinectl-Op-Id") ?? (typeof body.opId === "string" ? body.opId : null), undefined));
    const machineName = (await this.machineName()) ?? "unknown";
    const user = request.headers.get("X-Machinectl-User") ?? await this.machineUser();
    this.ctx.waitUntil(this.audit(user, machineName, body.tool, body.args ?? {}, result).catch((error) => console.error("machinectl_receipt_failed", error)));
    return Response.json(result);
  }

  private async mcp(request: Request): Promise<Response> {
    if (request.method !== "POST") return new Response("POST required", { status: 405 });
    const bodyText = await request.text();
    if (byteLength(bodyText) > ARGS_BYTE_LIMIT) return new Response("request too large", { status: 413 });
    const body = await Promise.resolve().then(() => JSON.parse(bodyText) as { id?: unknown; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } }).catch(() => null);
    if (!body?.method) return Response.json(rpcError(null, -32600, "Invalid request"), { status: 400 });
    if (body.method === "initialize") return Response.json(rpc(body.id, { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "machinectl", version: "0.1.0" } }), { headers: { "mcp-session-id": "machinectl-access-session" } });
    if (body.method === "notifications/initialized") return new Response(null, { status: 204 });
    if (body.method === "ping") return Response.json(rpc(body.id, {}));
    const socket = this.socket();
    const tools = socket ? await this.tools() : [];
    if (body.method === "tools/list") return Response.json(rpc(body.id, { tools }));
    if (body.method !== "tools/call") return Response.json(rpcError(body.id, -32601, "Method not found"), { status: 404 });
    const tool = body.params?.name;
    const args = body.params?.arguments ?? {};
    if (!tool || !tools.some((candidate) => candidate.name === tool)) {
      return Response.json(rpc(body.id, text(`Tool not available on the connected laptop: ${tool ?? "(missing)"}`, true)));
    }
    if (this.pending.size >= MAX_PENDING_CALLS) return Response.json(rpc(body.id, { ...text(JSON.stringify(laptopBusyResult()), true), structuredContent: laptopBusyResult() }));
    const result = await this.callLaptop(tool, args, callOpId(request.headers.get("X-Machinectl-Op-Id"), body.params));
    const machineName = (await this.machineName()) ?? "unknown";
    const user = request.headers.get("X-Machinectl-User") ?? await this.machineUser();
    this.ctx.waitUntil(this.audit(user, machineName, tool, args, result).catch((error) => console.error("machinectl_receipt_failed", error)));
    return Response.json(rpc(body.id, result.ok ? text(result.content) : text(result.error, true)));
  }

  private callLaptop(tool: string, args: Record<string, unknown>, opId: string): Promise<ToolResult> {
    const socket = this.socket();
    if (!socket) return Promise.resolve({ ok: false, error: "No laptop is currently connected." });
    const id = crypto.randomUUID();
    return new Promise<ToolResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        cancelLaptopCall(socket, id);
        resolve({ ok: false, error: timedOutCallError(tool, CALL_TIMEOUT_MS) });
      }, CALL_TIMEOUT_MS);
      this.pending.set(id, { resolve, timer, tool, opId, dispatchedAt: Date.now() });
      try {
        socket.send(JSON.stringify({ type: "call", id, opId, tool, args }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        const error = `Failed forwarding tool call to laptop: ${(err as Error).message}`;
        resolve({ ok: false, error });
        // send() may fail before a close/error callback is delivered. Clear
        // current status immediately so discovery does not keep reporting a
        // dead operational relay as connected.
        try { socket.close(1011, "forwarding failed"); } catch { /* already closed */ }
        void this.clearActiveSocket(socket, error);
      }
    });
  }

  private async audit(user: string, machineName: string, tool: string, args: Record<string, unknown>, result: ToolResult): Promise<void> {
    if (!this.env.AUDIT_KV) return;
    const timestamp = Date.now();
    const receipt = {
      schema: "machinectl.audit-receipt.v1",
      timestamp: new Date(timestamp).toISOString(),
      user,
      machineName,
      tool,
      request: summarizeArgs(tool, args),
      result: {
        ok: result.ok,
        byteLength: byteLength(result.ok ? result.content : result.error),
        contentStored: false,
      },
    };
    await this.env.AUDIT_KV.put(`machinectl:${user}:${timestamp}:${crypto.randomUUID()}`, JSON.stringify(receipt), { expirationTtl: AUDIT_TTL_SECONDS });
  }
}
