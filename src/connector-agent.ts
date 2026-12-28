import { Agent } from "agents";
import type { AccessIdentity } from "./auth";
import type { ConnectorExploreResult } from "./connector-explore";
import { makeOAuthClientStore } from "./oauth-store";
import { healthFromDiscovery, summarizeConnectorError, type ConnectorHealth } from "./connector-health";
import { getBuiltinConnectors, type Connector } from "./connectors";
import { resolveBridgeOrigin } from "./bridge-origin";
import { safePublicHttpUrl } from "./public-url";
import { checkMcpAppApproval } from "./mcp-app-approval";
import type { Env } from "./types";

type ConnectorAgentState = { identity?: AccessIdentity; tokenDigests?: Record<string, string> };

export const ASSAY_EXPECTED_TOOLS = [
  "assay_start",
  "assay_status",
  "assay_warden_check",
  "assay_lessons_match",
  "assay_dispatch_spore",
] as const;

export const ASSAY_RETIRED_TOOLS = [
  "terraloop_arm",
  "terraloop_lock",
  "terraloop_gate",
  "terraloop_status",
  "terraloop_override",
  "accrete_run",
] as const;

const TRANSIENT_MCP_DISCONNECT_RE =
  /\b(not connected|transport closed|connection closed|session expired|session not found|unknown session|invalid session|mcp-session-id|econnreset|broken pipe|socket closed|stream closed|server disconnected)\b/i;

export function isTransientMcpDisconnectError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === "AbortError") return false;
  const name = err instanceof Error ? err.name : "";
  if (name === "AbortError") return false;
  const message = err instanceof Error ? err.message : String(err ?? "");
  if (/killed by owner|aborted/i.test(message)) return false;
  return TRANSIENT_MCP_DISCONNECT_RE.test(message);
}

export async function callMcpWithReconnectRetry<T>(params: {
  serverId: string;
  signal?: AbortSignal;
  invoke: (serverId: string) => Promise<T>;
  reconnect: (serverId: string) => Promise<string | null>;
  onRetry?: (info: { previousServerId: string; nextServerId: string; error: string }) => void;
}): Promise<T> {
  try {
    return await params.invoke(params.serverId);
  } catch (err) {
    if (params.signal?.aborted || !isTransientMcpDisconnectError(err)) throw err;
    const nextServerId = await params.reconnect(params.serverId);
    if (!nextServerId || params.signal?.aborted) throw err;
    params.onRetry?.({
      previousServerId: params.serverId,
      nextServerId,
      error: err instanceof Error ? err.message : String(err),
    });
    return await params.invoke(nextServerId);
  }
}

/** Answering Amber is the owner's decision, so no agent, app or explorer call may do it. */
export function isAmberAnswerTool(serverName: string, toolName: string): boolean {
  return /amber[^a-z0-9]*answer/i.test(toolName) || (/^answer$/i.test(toolName.trim()) && /amber/i.test(serverName));
}

async function digestToken(token: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(bytes).slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export class ConnectorAgent extends Agent<Env, ConnectorAgentState> {
  initialState: ConnectorAgentState = {};
  private readonly activeCalls = new Map<string, AbortController>();

  async seedIdentity(identity: AccessIdentity): Promise<void> {
    if (this.state.identity?.email !== identity.email) this.setState({ identity });
  }

  private identity(): AccessIdentity | undefined {
    return this.state.identity;
  }

  private async ensureNativeMcp(): Promise<void> {
    const identity = this.identity();
    if (!identity) return;
    try {
      await this.hydrateNativeMcp(identity);
    } catch (err) {
      console.error("native_mcp_hydration_failed", { err: err instanceof Error ? err.message : String(err) });
    }
  }

  private async hydrateNativeMcp(identity: AccessIdentity): Promise<void> {
    const workerOrigin = resolveBridgeOrigin(this.env.BRIDGE_BASE_URL);
    if (!workerOrigin) {
      console.error("native_mcp_hydration_skipped_invalid_bridge_base_url", { bridgeBaseUrl: this.env.BRIDGE_BASE_URL ? "set" : "empty" });
      return;
    }
    const store = makeOAuthClientStore(this.env.OAUTH_CLIENT, workerOrigin);
    const register = async (mcp: Connector) => {
      const id = mcp.id;
      const upstream = mcp.upstream;
      const existingEntry = Object.entries(this.getMcpServers().servers).find(([, server]) => server.name === id);
      const isNoAuth = mcp.auth.kind === "none";
      const token = isNoAuth ? null : await store.getValidAccessToken(identity.email, id).catch(() => null);
      if (!isNoAuth && !token) {
        if (existingEntry) await this.mcp.removeServer(existingEntry[0]).catch(() => undefined);
        if (this.state.tokenDigests?.[id]) {
          const nextDigests = { ...this.state.tokenDigests };
          delete nextDigests[id];
          this.setState({ ...this.state, tokenDigests: nextDigests });
        }
        return;
      }
      const recordHealth = (health: ConnectorHealth) =>
        store.recordConnectorHealth(identity.email, id, health).catch((err) => {
          console.error("mcp_health_record_failed", { server: id, err: summarizeConnectorError(err) });
        });
      const toolCountFor = (serverId: string) => this.mcp.listTools().filter((catalogTool) => catalogTool.serverId === serverId).length;
      const tokenDigest = !isNoAuth && token ? await digestToken(token) : null;
      const storedDigest = this.state.tokenDigests?.[id];
      const tokenChanged = !isNoAuth && tokenDigest !== null && storedDigest !== undefined && storedDigest !== tokenDigest;
      if (existingEntry) {
        const state = String(existingEntry[1].state ?? "");
        const healthyState = state !== "authenticating" && state !== "failed";
        const discovered = toolCountFor(existingEntry[0]) > 0;
        if (discovered && healthyState && !tokenChanged) return;
        await this.mcp.removeServer(existingEntry[0]).catch(() => undefined);
      }
      if (!safePublicHttpUrl(upstream, { httpsOnly: true })) {
        console.error("mcp_hydrate_skipped_invalid_upstream", { server: id });
        await recordHealth({ outcome: "failed", error: "upstream URL is not a public https URL", checkedAt: new Date().toISOString() });
        return;
      }
      try {
        const headers: Record<string, string> = {};
        if (!isNoAuth && token) headers.Authorization = `Bearer ${token}`;
        if (mcp.auth.kind === "bearer" && mcp.auth.box) headers["x-spore-box"] = mcp.auth.box;
        const transport = Object.keys(headers).length === 0
          ? { type: "streamable-http" as const }
          : { type: "streamable-http" as const, headers };
        const result = await this.addMcpServer(id, upstream, { id, transport });
        const checkedAt = new Date().toISOString();
        if (result.state === "authenticating") {
          if (this.state.tokenDigests?.[id]) {
            const nextDigests = { ...this.state.tokenDigests };
            delete nextDigests[id];
            this.setState({ ...this.state, tokenDigests: nextDigests });
          }
          await recordHealth({ outcome: "failed", error: "upstream asked for a new sign-in", checkedAt });
        } else {
          if (tokenDigest) {
            this.setState({ ...this.state, tokenDigests: { ...(this.state.tokenDigests ?? {}), [id]: tokenDigest } });
          }
          await recordHealth(healthFromDiscovery(toolCountFor(result.id), checkedAt));
        }
      } catch (err) {
        const error = summarizeConnectorError(err);
        console.error("mcp_hydrate_failed", { server: id, err: error });
        await recordHealth({ outcome: "failed", error, checkedAt: new Date().toISOString() });
      }
    };
    const configured = Object.values(getBuiltinConnectors(this.env));
    try { configured.push(...await store.listUserMcps(identity.email)); }
    catch (err) { console.error("mcp_list_user_mcps_failed", { err: err instanceof Error ? err.message : String(err) }); }
    const configuredIds = new Set(configured.map((mcp) => mcp.id));
    for (const [serverId, server] of Object.entries(this.getMcpServers().servers)) {
      if (!configuredIds.has(server.name)) await this.mcp.removeServer(serverId).catch(() => undefined);
    }
    for (const mcp of configured) await register(mcp);
  }

  async connectorCatalog(): Promise<
    Array<{
      name: string;
      serverId: string;
      toolName: string;
      description: string;
      inputSchema: unknown;
      meta?: Record<string, unknown>;
      annotations?: Record<string, unknown>;
    }>
  > {
    await this.ensureNativeMcp();
    const servers = this.getMcpServers().servers;
    const agentTools = this.mcp.listTools().filter((catalogTool) => !isAmberAnswerTool(servers[catalogTool.serverId]?.name ?? "", catalogTool.name));
    return agentTools.map((catalogTool) => {
      const extra = catalogTool as unknown as { _meta?: Record<string, unknown>; annotations?: Record<string, unknown> };
      return {
        name: `${(servers[catalogTool.serverId]?.name ?? catalogTool.serverId).replace(/[^a-zA-Z0-9_]/g, "_")}__${catalogTool.name}`.slice(0, 64),
        serverId: catalogTool.serverId,
        toolName: catalogTool.name,
        description: String(catalogTool.description ?? catalogTool.name),
        inputSchema: catalogTool.inputSchema ?? { type: "object", properties: {} },
        ...(extra._meta && typeof extra._meta === "object" ? { meta: extra._meta } : {}),
        ...(extra.annotations && typeof extra.annotations === "object" ? { annotations: extra.annotations } : {}),
      };
    });
  }

  private findServerIdByName(serverName: string): string | undefined {
    const entries = Object.entries(this.getMcpServers().servers);
    const exact = entries.find(([, server]) => server.name === serverName);
    if (exact) return exact[0];
    const norm = (v: string) => v.replace(/[^a-zA-Z0-9]/g, "_").toLowerCase();
    const target = norm(serverName);
    return entries.find(([, server]) => norm(server.name) === target)?.[0];
  }

  async connectorToolAnnotations(serverName: string, toolName: string): Promise<Record<string, unknown> | null> {
    await this.ensureNativeMcp();
    const serverId = this.findServerIdByName(serverName);
    if (!serverId) return null;
    const match = this.mcp.listTools().find((t) => t.serverId === serverId && t.name === toolName);
    if (!match) return null;
    const annotations = (match as unknown as { annotations?: Record<string, unknown> }).annotations;
    return annotations && typeof annotations === "object" ? annotations : null;
  }

  async connectorReadResourceByName(serverName: string, uri: string): Promise<unknown> {
    await this.ensureNativeMcp();
    const serverId = this.findServerIdByName(serverName);
    if (!serverId) throw new Error(`MCP "${serverName}" is not connected`);
    return callMcpWithReconnectRetry({
      serverId,
      invoke: (activeServerId) => this.mcp.readResource({ serverId: activeServerId, uri }),
      reconnect: (staleServerId) => this.forceReconnectServer(staleServerId, serverName),
    });
  }

  async connectorExplore(): Promise<ConnectorExploreResult> {
    await this.ensureNativeMcp();
    const servers = this.getMcpServers().servers;
    const nameOf = (serverId: string) => servers[serverId]?.name ?? serverId;
    const group = <T extends { serverId: string }>(items: T[]) => {
      const byServer: Record<string, T[]> = {};
      for (const item of items) (byServer[nameOf(item.serverId)] ??= []).push(item);
      return byServer;
    };
    const tools = group(this.mcp.listTools().map((tool) => ({ serverId: tool.serverId, name: tool.name, description: String(tool.description ?? ""), inputSchema: tool.inputSchema ?? { type: "object", properties: {} } })));
    const resources = group(this.mcp.listResources().map((resource) => ({ serverId: resource.serverId, uri: String(resource.uri), name: String(resource.name ?? resource.uri), description: String(resource.description ?? ""), mimeType: resource.mimeType ? String(resource.mimeType) : null })));
    const prompts = group(this.mcp.listPrompts().map((prompt) => ({ serverId: prompt.serverId, name: prompt.name, description: String(prompt.description ?? ""), arguments: (prompt.arguments ?? []).map((argument) => ({ name: argument.name, description: String(argument.description ?? ""), required: Boolean(argument.required) })) })));
    const serverIdByName: Record<string, string> = {};
    for (const [serverId, server] of Object.entries(servers)) serverIdByName[server.name] = serverId;
    return { servers: Object.entries(servers).map(([serverId, server]) => ({ id: server.name, serverId, state: String(server.state), error: server.error ? String(server.error) : null })), tools, resources, prompts, serverIdByName };
  }

  private async forceReconnectServer(serverId: string, preferredName?: string): Promise<string | null> {
    const identity = this.identity();
    if (!identity) return null;
    const serversBefore = this.getMcpServers().servers;
    const targetName = preferredName ?? serversBefore[serverId]?.name;
    await this.mcp.removeServer(serverId).catch(() => undefined);
    if (targetName) {
      for (const [existingId, server] of Object.entries(this.getMcpServers().servers)) {
        if (server.name === targetName) {
          await this.mcp.removeServer(existingId).catch(() => undefined);
        }
      }
    }
    await this.hydrateNativeMcp(identity);
    const serversAfter = this.getMcpServers().servers;
    if (targetName) {
      const match = Object.entries(serversAfter).find(([, server]) => server.name === targetName);
      if (match) return match[0];
    }
    return serversAfter[serverId] ? serverId : null;
  }

  async connectorCallByName(serverName: string, toolName: string, args: Record<string, unknown>): Promise<string> {
    await this.ensureNativeMcp();
    const serverId = this.findServerIdByName(serverName);
    if (!serverId) throw new Error(`MCP "${serverName}" is not connected`);
    return this.connectorCall(serverId, toolName, args);
  }

  async connectorCall(serverId: string, toolName: string, args: Record<string, unknown>, callId?: string): Promise<string> {
    await this.ensureNativeMcp();
    if (isAmberAnswerTool(this.getMcpServers().servers[serverId]?.name ?? "", toolName)) {
      throw new Error("Only the owner can answer an Amber question, on its decision card.");
    }
    return this.runConnectorCall(serverId, toolName, args, callId);
  }

  /** Only for an answer the owner gave on a decision card. */
  async connectorAnswerAmber(args: { id: string; answer: unknown }): Promise<string> {
    await this.ensureNativeMcp();
    const serverId = this.findServerIdByName("amber");
    if (!serverId) throw new Error('MCP "amber" is not connected');
    return this.runConnectorCall(serverId, "amber_answer", args);
  }

  async connectorAppApproval(call: string, approvalId: string | null): Promise<string | null> {
    return checkMcpAppApproval(this.ctx.storage.kv, call, approvalId);
  }

  private async runConnectorCall(serverId: string, toolName: string, args: Record<string, unknown>, callId?: string): Promise<string> {
    const id = callId ?? crypto.randomUUID();
    const controller = new AbortController();
    this.activeCalls.set(id, controller);
    try {
      const result = await callMcpWithReconnectRetry({
        serverId,
        signal: controller.signal,
        invoke: (activeServerId) =>
          this.mcp.callTool({ serverId: activeServerId, name: toolName, arguments: args }, { signal: controller.signal }),
        reconnect: (staleServerId) => this.forceReconnectServer(staleServerId),
        onRetry: ({ previousServerId, nextServerId, error }) => {
          console.warn("mcp_call_reconnected_retry", {
            toolName,
            previousServerId,
            nextServerId,
            error,
          });
        },
      });
      return JSON.stringify(result);
    } finally {
      this.activeCalls.delete(id);
    }
  }

  async cancelConnectorCall(callId: string): Promise<boolean> {
    const controller = this.activeCalls.get(callId);
    if (!controller) return false;
    this.activeCalls.delete(callId);
    controller.abort(new DOMException("Killed by owner", "AbortError"));
    return true;
  }

}
