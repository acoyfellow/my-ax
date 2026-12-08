import type { Hono } from "hono";
import type { AppEnv } from "../app-env";
import type { ApiResponse } from "../types";
import * as rpc from "../rpc/contract";
import {
  buildMcpAppCsp,
  decorateMcpAppHtml,
  extractHtmlFromReadResourceResult,
  isReadOnlyMcpTool,
  sanitizeMcpAppUri,
  sanitizeMcpServerName,
} from "../mcp-apps";

async function openConnector(c: { env: AppEnv["Bindings"]; get: (key: "identity") => AppEnv["Variables"]["identity"] }) {
  const { getConnectorAgent } = await import("../agent-stub");
  return rpc.command("Connector.open", () => getConnectorAgent(c.env, c.get("identity")));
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
      .json<{ server?: unknown; method?: unknown; params?: unknown; approved?: unknown }>()
      .catch(() => ({} as Record<string, unknown>));
    const server = sanitizeMcpServerName(body.server);
    const method = typeof body.method === "string" ? body.method : "";
    const params = body.params && typeof body.params === "object" && !Array.isArray(body.params)
      ? (body.params as Record<string, unknown>)
      : {};
    const approved = body.approved === true;

    if (!server) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_SERVER", message: "Valid server name is required." }, next_actions: [] }, 400);
    }

    try {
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
        if (!isReadOnlyMcpTool(annotations) && !approved) {
          return c.json<ApiResponse>(
            {
              ok: false,
              command: c.req.path,
              error: {
                code: "APPROVAL_REQUIRED",
                message: `MCP App wants to run "${toolName}" on "${server}". Approve to continue.`,
              },
              result: { requiresApproval: true, server, toolName },
              next_actions: [],
            },
            409,
          );
        }
        const toolArgs = params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};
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
