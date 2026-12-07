import type { Hono } from "hono";
import type { AppEnv } from "../app-env";
import { resolveAssayRelaySecret, verifyAssayRelayToken } from "../assay-relay";
import { gatewayConfig } from "../llm";

const ALLOWED_RELAY_PATHS = new Set<string>([
  "v1/messages",
  "v1/chat/completions",
  "v1/responses",
]);

function extractRelayToken(req: Request): string {
  const auth = req.headers.get("authorization") ?? "";
  if (auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  const apiKey = req.headers.get("x-api-key") ?? "";
  if (apiKey.trim()) return apiKey.trim();
  const assayHeader = req.headers.get("x-assay-relay-token") ?? "";
  return assayHeader.trim();
}

export function registerAssayRelayRoutes(app: Hono<AppEnv>) {
  app.post("/api/assay/relay/*", async (c) => {
    const secret = resolveAssayRelaySecret(c.env);
    if (!secret) {
      return c.json({ error: { code: "RELAY_UNAVAILABLE", message: "Assay relay signing secret is not configured" } }, 503);
    }
    const token = extractRelayToken(c.req.raw);
    const claims = token ? await verifyAssayRelayToken(secret, token) : null;
    if (!claims) {
      return c.json({ error: { code: "UNAUTHORIZED", message: "Valid per-run assay relay token is required" } }, 401);
    }

    const suffix = c.req.path.replace(/^\/api\/assay\/relay\/+/, "").replace(/\/+$/, "");
    if (!ALLOWED_RELAY_PATHS.has(suffix)) {
      return c.json({ error: { code: "NOT_FOUND", message: `Unsupported assay relay path: ${suffix}` } }, 404);
    }

    let gateway: { baseURL: string; headers: Record<string, string> };
    try {
      gateway = gatewayConfig(c.env);
    } catch (err) {
      return c.json(
        { error: { code: "GATEWAY_UNAVAILABLE", message: err instanceof Error ? err.message : String(err) } },
        503,
      );
    }

    const upstreamBase = gateway.baseURL.replace(/\/+$/, "");
    const targetUrl = `${upstreamBase}/${suffix}`;
    const body = await c.req.raw.arrayBuffer();
    const forwardHeaders = new Headers(gateway.headers);
    const contentType = c.req.header("content-type");
    if (contentType) forwardHeaders.set("content-type", contentType);
    const anthropicVersion = c.req.header("anthropic-version");
    if (anthropicVersion) forwardHeaders.set("anthropic-version", anthropicVersion);
    const accept = c.req.header("accept");
    if (accept) forwardHeaders.set("accept", accept);

    const startedAt = Date.now();
    const upstreamResponse = await fetch(targetUrl, {
      method: "POST",
      headers: forwardHeaders,
      body,
    });
    const latencyMs = Date.now() - startedAt;

    try {
      c.env.USAGE?.writeDataPoint({
        indexes: [claims.sub],
        blobs: ["assay-relay", suffix, claims.missionId ?? "workspace", String(upstreamResponse.status)],
        doubles: [latencyMs, body.byteLength],
      });
    } catch {
      void 0;
    }

    const responseHeaders = new Headers();
    const upstreamCt = upstreamResponse.headers.get("content-type");
    if (upstreamCt) responseHeaders.set("content-type", upstreamCt);
    responseHeaders.set("cache-control", "no-store");
    return new Response(upstreamResponse.body, {
      status: upstreamResponse.status,
      headers: responseHeaders,
    });
  });
}
