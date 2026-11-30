import { Effect } from "effect";
import type { ToolDef } from "./types";
import { MAX_RESULTS, performWebSearch, type PublicWebSearchFetch } from "./web-search-program";
import { formatKilledByOwner } from "./killable-shell";

export * from "./web-search-program";

export type PublicWebSearchToolOptions = {
  fetch?: PublicWebSearchFetch;
  maxResults?: number;
};

export function createPublicWebSearchTool(options: PublicWebSearchToolOptions = {}): ToolDef {
  return {
    name: "web_search",
    description: "Search the public web. Returns titles, absolute URLs, and snippets. Discovery only.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        query: { type: "string", minLength: 1, maxLength: 512, description: "Public web search query." },
        maxResults: { type: "number", minimum: 1, maximum: MAX_RESULTS, description: "Maximum results to return. Defaults to 5 and never exceeds 10." },
      },
      required: ["query"],
    },
    execute: async (args, ctx) => {
      const startedAt = Date.now();
      if (ctx.signal?.aborted) return formatKilledByOwner({ tool: "web_search", elapsedMs: 0, terminated: true });
      const query = typeof args.query === "string" ? args.query.trim() : "";
      if (!query) return JSON.stringify({ results: [], truncated: false, error: "web_search_empty_query" });
      const fetch = options.fetch ?? searchFetchFor(ctx.env, { signal: ctx.signal });
      const maxResults = typeof args.maxResults === "number" ? args.maxResults : options.maxResults;
      const run = Effect.runPromise(performWebSearch(query, { fetch, maxResults }), ctx.signal ? { signal: ctx.signal } : undefined);
      try {
        return JSON.stringify(await run);
      } catch (error) {
        if (ctx.signal?.aborted) return formatKilledByOwner({ tool: "web_search", elapsedMs: Date.now() - startedAt, terminated: true });
        throw error;
      }
    },
  };
}

type SearchEnv = {
  AI?: { websearch?: (request: { gatewayId: string; query: string; limit?: number }) => Promise<Response> };
  WEBSEARCH?: { search?: (request: { query: string }) => Promise<unknown> };
  CLOUDFLARE_AI_GATEWAY_ID?: string;
  LLM_GATEWAY_URL?: string;
  LLM_GATEWAY_TOKEN?: string;
  LLM_GATEWAY_AUTH_HEADER?: string;
  LLM_GATEWAY_SERVICE_TOKEN_ID?: string;
  LLM_GATEWAY_SERVICE_TOKEN_SECRET?: string;
  LLM_SPECIAL_GATEWAY_URL?: string;
  LLM_SPECIAL_GATEWAY_TOKEN?: string;
};

type GatewayEndpoint = {
  url: string;
  headers: Record<string, string>;
};

export type SearchFetchOptions = {
  signal?: AbortSignal;
  httpFetch?: typeof fetch;
};

export const DEFAULT_WEB_SEARCH_GATEWAY = "default";
const ANTHROPIC_SEARCH_SYSTEM = "Run web_search once for the query, then write one brief factual sentence per top result citing the source.";
const ANTHROPIC_SEARCH_TIMEOUT_MS = 20_000;

function anthropicMessagesUrl(baseURL: string): string {
  const trimmed = baseURL.trim().replace(/\/+$/, "");
  const root = /\/openai$/i.test(trimmed) ? trimmed.replace(/\/openai$/i, "/anthropic") : /\/anthropic$/i.test(trimmed) ? trimmed : `${trimmed}/anthropic`;
  return `${root}/v1/messages`;
}

function anthropicGatewayEndpoints(env: SearchEnv): GatewayEndpoint[] {
  const endpoints: GatewayEndpoint[] = [];
  const primaryUrl = env.LLM_GATEWAY_URL?.trim();
  const primaryToken = env.LLM_GATEWAY_TOKEN?.trim();
  const serviceId = env.LLM_GATEWAY_SERVICE_TOKEN_ID?.trim();
  const serviceSecret = env.LLM_GATEWAY_SERVICE_TOKEN_SECRET?.trim();
  if (primaryUrl && (primaryToken || (serviceId && serviceSecret))) {
    const authHeader = env.LLM_GATEWAY_AUTH_HEADER?.trim() || "authorization";
    const authHeaders: Record<string, string> = primaryToken
      ? { [authHeader]: authHeader.toLowerCase() === "authorization" ? `Bearer ${primaryToken}` : primaryToken }
      : { "CF-Access-Client-Id": serviceId!, "CF-Access-Client-Secret": serviceSecret! };
    endpoints.push({
      url: anthropicMessagesUrl(primaryUrl),
      headers: {
        "content-type": "application/json",
        "anthropic-version": "2023-06-01",
        "X-Requested-With": "xmlhttprequest",
        ...authHeaders,
      },
    });
  }
  const specialUrl = env.LLM_SPECIAL_GATEWAY_URL?.trim();
  const specialToken = env.LLM_SPECIAL_GATEWAY_TOKEN?.trim();
  if (specialUrl && specialToken) {
    try {
      const parsed = new URL(specialUrl);
      if (parsed.protocol === "https:") {
        endpoints.push({
          url: `${parsed.origin}/anthropic/v1/messages`,
          headers: {
            "content-type": "application/json",
            "anthropic-version": "2023-06-01",
            "cf-access-token": specialToken,
            "X-Requested-With": "xmlhttprequest",
          },
        });
      }
    } catch {}
  }
  return endpoints;
}

type AnthropicCitation = {
  type?: unknown;
  url?: unknown;
  title?: unknown;
  cited_text?: unknown;
};

type AnthropicSearchItem = {
  type?: unknown;
  url?: unknown;
  title?: unknown;
  page_age?: unknown;
};

type AnthropicBlock = {
  type?: unknown;
  text?: unknown;
  content?: unknown;
  citations?: unknown;
};

export function parseAnthropicWebSearchResponse(payload: unknown): { items: Array<{ title: string; url: string; description: string }> } {
  const blocks = Array.isArray((payload as { content?: unknown })?.content) ? ((payload as { content: AnthropicBlock[] }).content) : [];
  const snippetsByUrl = new Map<string, string>();
  for (const block of blocks) {
    if (block?.type !== "text" || !Array.isArray(block.citations)) continue;
    for (const rawCite of block.citations as AnthropicCitation[]) {
      if (rawCite?.type !== "web_search_result_location" || typeof rawCite.url !== "string" || typeof rawCite.cited_text !== "string") continue;
      const clean = rawCite.cited_text.replace(/\s+/g, " ").trim();
      if (!clean) continue;
      const prev = snippetsByUrl.get(rawCite.url);
      if (!prev) snippetsByUrl.set(rawCite.url, clean);
      else if (prev.length < 320 && !prev.includes(clean)) snippetsByUrl.set(rawCite.url, `${prev} ${clean}`);
    }
  }
  const items: Array<{ title: string; url: string; description: string }> = [];
  const seen = new Set<string>();
  for (const block of blocks) {
    if (block?.type !== "web_search_tool_result" || !Array.isArray(block.content)) continue;
    for (const rawItem of block.content as AnthropicSearchItem[]) {
      if (typeof rawItem?.url !== "string" || seen.has(rawItem.url)) continue;
      seen.add(rawItem.url);
      const title = typeof rawItem.title === "string" ? rawItem.title.trim() : rawItem.url;
      const cited = snippetsByUrl.get(rawItem.url);
      const pageAge = typeof rawItem.page_age === "string" && rawItem.page_age.trim() ? `Updated ${rawItem.page_age.trim()}` : "";
      items.push({ title, url: rawItem.url, description: cited ?? pageAge });
    }
  }
  if (items.length === 0) {
    for (const block of blocks) {
      if (block?.type !== "text" || !Array.isArray(block.citations)) continue;
      for (const rawCite of block.citations as AnthropicCitation[]) {
        if (typeof rawCite?.url !== "string" || seen.has(rawCite.url)) continue;
        seen.add(rawCite.url);
        items.push({
          title: typeof rawCite.title === "string" && rawCite.title.trim() ? rawCite.title.trim() : rawCite.url,
          url: rawCite.url,
          description: typeof rawCite.cited_text === "string" ? rawCite.cited_text.replace(/\s+/g, " ").trim() : "",
        });
      }
    }
  }
  return { items };
}

async function fetchAnthropicWebSearch(
  endpoint: GatewayEndpoint,
  query: string,
  options: SearchFetchOptions,
): Promise<{ items: Array<{ title: string; url: string; description: string }> }> {
  const httpFetch = options.httpFetch ?? globalThis.fetch.bind(globalThis);
  const attempts: Array<{ model: string; forceTool: boolean }> = [
    { model: "claude-haiku-4-5", forceTool: true },
    { model: "claude-sonnet-5-5", forceTool: false },
  ];
  let lastError: unknown;
  for (const attempt of attempts) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ANTHROPIC_SEARCH_TIMEOUT_MS);
    const onAbort = () => controller.abort();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const payload: Record<string, unknown> = {
        model: attempt.model,
        max_tokens: 320,
        system: ANTHROPIC_SEARCH_SYSTEM,
        tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 1 }],
        messages: [{ role: "user", content: query }],
      };
      if (attempt.forceTool) payload.tool_choice = { type: "tool", name: "web_search" };
      const response = await httpFetch(endpoint.url, {
        method: "POST",
        headers: endpoint.headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!response.ok) {
        lastError = new Error(`gateway web search returned HTTP ${response.status}`);
        if (response.status === 400 || response.status === 404) continue;
        throw lastError;
      }
      const parsed = parseAnthropicWebSearchResponse(await response.json());
      if (parsed.items.length > 0) return parsed;
      lastError = new Error("gateway web search returned no results");
    } catch (error) {
      if (options.signal?.aborted) throw error;
      lastError = error;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
    }
  }
  throw lastError ?? new Error("gateway web search failed");
}

function searchViaAnthropicGateways(endpoints: GatewayEndpoint[], options: SearchFetchOptions): PublicWebSearchFetch {
  return async (query) => {
    let lastError: unknown;
    for (const endpoint of endpoints) {
      try {
        return await fetchAnthropicWebSearch(endpoint, query, options);
      } catch (error) {
        if (options.signal?.aborted) throw error;
        lastError = error;
      }
    }
    throw lastError ?? new Error("gateway web search failed");
  };
}

export function searchFetchFor(env: unknown, options: SearchFetchOptions = {}): PublicWebSearchFetch | undefined {
  const bindings = env as SearchEnv;
  const ai = bindings.AI;
  const gatewayEndpoints = anthropicGatewayEndpoints(bindings);
  const gatewayFallback = gatewayEndpoints.length > 0 ? searchViaAnthropicGateways(gatewayEndpoints, options) : undefined;

  if (typeof ai?.websearch === "function") {
    const gatewayId = bindings.CLOUDFLARE_AI_GATEWAY_ID?.trim() || DEFAULT_WEB_SEARCH_GATEWAY;
    return async (query) => {
      try {
        const response = await ai.websearch!({ gatewayId, query, limit: MAX_RESULTS });
        const body = await response.json() as { items?: unknown; ok?: boolean; error?: { code?: string; message?: string } };
        if (!response.ok || body.ok === false) throw new Error(body.error?.code ?? `web search returned HTTP ${response.status}`);
        return body;
      } catch (error) {
        if (gatewayFallback && !options.signal?.aborted) {
          return await gatewayFallback(query);
        }
        throw error;
      }
    };
  }
  if (gatewayFallback) return gatewayFallback;
  const legacy = bindings.WEBSEARCH;
  if (typeof legacy?.search === "function") return async (query) => await legacy.search!({ query }) as { items?: unknown };
  return undefined;
}

export const PUBLIC_WEB_SEARCH_TOOL = createPublicWebSearchTool();
