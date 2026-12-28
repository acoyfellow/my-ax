import type { Hono } from "hono";
import type { AppEnv } from "../app-env";
import type { ApiResponse } from "../types";
import * as rpc from "../rpc/contract";
import {
  buildMcpAppCsp,
  decorateMcpAppHtml,
  extractHtmlFromReadResourceResult,
  isMyaxHostToolCall,
  isReadOnlyMcpTool,
  myaxHostToolNeedsApproval,
  resolveMyaxHostTool,
  sanitizeMcpAppUri,
  sanitizeMcpServerName,
  toMcpCallToolResult,
  type MyaxHostToolName,
} from "../mcp-apps";
import type { CloudflareAlertFeed, CloudflareAlertSeverity } from "../cloudflare-alerts";

async function openConnector(c: { env: AppEnv["Bindings"]; get: (key: "identity") => AppEnv["Variables"]["identity"] }) {
  const { getConnectorAgent } = await import("../agent-stub");
  return rpc.command("Connector.open", () => getConnectorAgent(c.env, c.get("identity")));
}

async function checkApproval(agent: Awaited<ReturnType<typeof openConnector>>, call: unknown[], approvalId: string | null) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(call)));
  const digest = [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return rpc.command("Connector.appApproval", () => agent.connectorAppApproval(digest, approvalId));
}

const SAFE_SESSION_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

function str(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/**
 * Execute an allow-listed native host action on behalf of an MCP App. Runs as
 * the authenticated owner; never forwards to the third-party MCP server.
 */
async function runMyaxHostTool(
  c: { env: AppEnv["Bindings"]; get: (key: "identity") => AppEnv["Variables"]["identity"]; req: { url: string } },
  name: MyaxHostToolName,
  args: Record<string, unknown>,
  parentSessionId: string | null,
): Promise<Record<string, unknown>> {
  const alerts = await import("../cloudflare-alerts");
  const identity = c.get("identity");
  if (name === "myax:cloudflare_alerts_list") {
    const origin = new URL(c.req.url).origin;
    const auth = await alerts.resolveCloudflareAlertsAuth(c.env, identity.email.toLowerCase(), origin);
    const snapshot = await alerts.fetchCloudflareAlertsSnapshot(auth);
    return toMcpCallToolResult({ ok: true, snapshot } as Record<string, unknown>);
  }
  // myax:cloudflare_alerts_investigate
  const title = str(args.title, 300);
  if (!title) return toMcpCallToolResult({ ok: false, error: "title is required" }, true);
  const feed: CloudflareAlertFeed =
    args.feed === "workers_issues" || args.feed === "security_insights" ? args.feed : "alert_history";
  const severity: CloudflareAlertSeverity =
    args.severity === "critical" || args.severity === "high" || args.severity === "low" || args.severity === "info"
      ? args.severity
      : "medium";
  const started = await alerts.investigateCloudflareAlert(c.env, identity, {
    id: str(args.id, 200) || undefined,
    feed,
    severity,
    title,
    summary: str(args.summary, 2000) || title,
    source: str(args.source, 200) || "cloudflare",
    alertType: str(args.alertType, 120) || "alert",
    resolveUrl: /^https:\/\//i.test(str(args.resolveUrl, 1000)) ? str(args.resolveUrl, 1000) : null,
    parentSessionId,
    childModel: null,
  });
  return toMcpCallToolResult({ ok: true, ...(started as unknown as Record<string, unknown>) });
}

export function registerMcpAppRoutes(app: Hono<AppEnv>) {
  app.get("/api/mcp-apps/render", async (c) => {
    const server = sanitizeMcpServerName(c.req.query("server"));
    const uri = sanitizeMcpAppUri(c.req.query("uri"));
    const theme = c.req.query("theme") === "light" ? "light" : "dark";
    if (!server || !uri) {
      return c.text("Invalid MCP App server or ui:// resource URI.", 400);
    }
    try {
      const agent = await openConnector(c);
      const raw = await rpc.query("Connector.readResource", () => agent.connectorReadResourceByName(server, uri), 30_000);
      const extracted = extractHtmlFromReadResourceResult(raw);
      if (!extracted) {
        return c.text("MCP App resource returned no HTML content.", 404);
      }
      const html = decorateMcpAppHtml(extracted.html, theme);
      return c.html(html, 200, {
        "Content-Security-Policy": buildMcpAppCsp(extracted.csp),
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "no-store",
      });
    } catch (error) {
      return c.text(
        `Failed to load MCP App (${server}): ${error instanceof Error ? error.message : String(error)}`,
        502,
      );
    }
  });

  app.post("/api/mcp-apps/call", async (c) => {
    const body = await c.req
      .json<{ server?: unknown; method?: unknown; params?: unknown; approvalId?: unknown; sessionId?: unknown }>()
      .catch(() => ({} as Record<string, unknown>));
    const server = sanitizeMcpServerName(body.server);
    const method = typeof body.method === "string" ? body.method : "";
    const params = body.params && typeof body.params === "object" && !Array.isArray(body.params)
      ? (body.params as Record<string, unknown>)
      : {};
    const approvalId = str(body.approvalId, 64) || null;
    const sessionId = typeof body.sessionId === "string" && SAFE_SESSION_ID_RE.test(body.sessionId) ? body.sessionId : null;

    if (!server) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_SERVER", message: "Valid server name is required." }, next_actions: [] }, 400);
    }

    try {
      if (method === "tools/call" && isMyaxHostToolCall(params.name)) {
        const hostTool = resolveMyaxHostTool(params.name);
        if (!hostTool) {
          return c.json<ApiResponse>(
            { ok: false, command: c.req.path, error: { code: "HOST_TOOL_NOT_ALLOWED", message: `Host tool "${String(params.name).slice(0, 80)}" is not allow-listed.` }, next_actions: [] },
            403,
          );
        }
        const hostArgs = params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};
        const askId = myaxHostToolNeedsApproval(hostTool.name, false)
          ? await checkApproval(await openConnector(c), [sessionId, server, hostTool.name, hostArgs], approvalId)
          : null;
        if (askId) {
          return c.json<ApiResponse>(
            {
              ok: false,
              command: c.req.path,
              error: { code: "APPROVAL_REQUIRED", message: `MCP App "${server}" wants to run my-ax host action "${hostTool.name}". Approve to continue.` },
              result: { requiresApproval: true, approvalId: askId, server, toolName: hostTool.name, host: true },
              next_actions: [],
            },
            409,
          );
        }
        const result = await runMyaxHostTool(c, hostTool.name, hostArgs, sessionId);
        return c.json<ApiResponse>({ ok: true, command: c.req.path, result, next_actions: [] });
      }

      const agent = await openConnector(c);
      if (method === "resources/read") {
        const uri = sanitizeMcpAppUri(params.uri);
        if (!uri) {
          return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_URI", message: "Only ui:// resource URIs are permitted." }, next_actions: [] }, 400);
        }
        const resource = await rpc.query("Connector.readResource", () => agent.connectorReadResourceByName(server, uri), 30_000);
        return c.json<ApiResponse>({ ok: true, command: c.req.path, result: resource, next_actions: [] });
      }

      if (method === "tools/call") {
        const toolName = typeof params.name === "string" ? params.name.trim() : "";
        if (!toolName || toolName.length > 160) {
          return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_TOOL", message: "Tool name is required." }, next_actions: [] }, 400);
        }
        const annotations = await rpc.query("Connector.toolAnnotations", () => agent.connectorToolAnnotations(server, toolName), 15_000);
        const toolArgs = params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};
        const askId = isReadOnlyMcpTool(annotations)
          ? null
          : await checkApproval(agent, [sessionId, server, toolName, toolArgs], approvalId);
        if (askId) {
          return c.json<ApiResponse>(
            {
              ok: false,
              command: c.req.path,
              error: {
                code: "APPROVAL_REQUIRED",
                message: `MCP App wants to run "${toolName}" on "${server}". Approve to continue.`,
              },
              result: { requiresApproval: true, approvalId: askId, server, toolName },
              next_actions: [],
            },
            409,
          );
        }
        const raw = await rpc.command("Connector.call", () => agent.connectorCallByName(server, toolName, toolArgs), 60_000);
        let parsed: unknown = raw;
        try {
          parsed = JSON.parse(raw);
        } catch {}
        return c.json<ApiResponse>({ ok: true, command: c.req.path, result: parsed, next_actions: [] });
      }

      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "UNSUPPORTED_METHOD", message: `Unsupported MCP App method: ${method}` }, next_actions: [] }, 400);
    } catch (error) {
      return c.json<ApiResponse>(
        {
          ok: false,
          command: c.req.path,
          error: { code: "MCP_APP_CALL_FAILED", message: error instanceof Error ? error.message : String(error) },
          next_actions: [],
        },
        502,
      );
    }
  });
}
