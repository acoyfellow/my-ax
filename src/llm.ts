/** Model resolution for the curated my-ax catalog. Model/provider routing is
 * deliberately invisible in the UI: users see model names, while the deploy
 * owner controls access through Workers AI and the configured gateway. */

import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { withZdrSafeRequests } from "./zdr-request";
import { createWorkersAI } from "workers-ai-provider";
import { wrapWorkersAiBinding } from "./pi-engine/workers-ai-compat";
import { createRetryFetch } from "./gateway-retry-fetch";
import type { Env } from "./types";
import { findModel, hasModelGateway, resolveAvailableModelId, type ModelEntry } from "./models";
import { createFederatedFetch, getFederatedBinding, OIDC_MANAGED_API_KEY, preferFederatedLlm } from "./oidc-bindings";

type GatewayEnv = {
  LLM_GATEWAY_URL?: string;
  LLM_GATEWAY_TOKEN?: string;
  LLM_GATEWAY_AUTH_HEADER?: string;
  LLM_GATEWAY_SERVICE_TOKEN_ID?: string;
  LLM_GATEWAY_SERVICE_TOKEN_SECRET?: string;
};

export function gatewayConfig(env: Env): { baseURL: string; headers: Record<string, string> } {
  const e = env as unknown as GatewayEnv;
  const baseURL = e.LLM_GATEWAY_URL?.trim();
  const token = e.LLM_GATEWAY_TOKEN?.trim();
  const serviceTokenId = e.LLM_GATEWAY_SERVICE_TOKEN_ID?.trim();
  const serviceTokenSecret = e.LLM_GATEWAY_SERVICE_TOKEN_SECRET?.trim();
  if (!baseURL) throw new Error("This model requires the configured model gateway.");
  if (!token && !(serviceTokenId && serviceTokenSecret)) throw new Error("This model requires gateway authentication.");
  const authHeader = e.LLM_GATEWAY_AUTH_HEADER?.trim() || "authorization";
  const tokenHeaders: Record<string, string> = token
    ? { [authHeader]: authHeader.toLowerCase() === "authorization" ? `Bearer ${token}` : token }
    : {
        "CF-Access-Client-Id": serviceTokenId!,
        "CF-Access-Client-Secret": serviceTokenSecret!,
      };
  return {
    baseURL,
    headers: {
      ...tokenHeaders,
      "X-Requested-With": "xmlhttprequest",
    },
  };
}

function anthropicGatewayURL(baseURL: string): string {
  // A gateway may publish sibling OpenAI + Anthropic protocol endpoints. A
  // gateway may use /openai and /anthropic; a direct Anthropic endpoint can
  // simply be configured as-is.
  return /\/openai\/?$/.test(baseURL) ? baseURL.replace(/\/openai\/?$/, "/anthropic") : baseURL;
}

function workersAiGatewayURL(baseURL: string): string {
  return /\/openai\/?$/.test(baseURL) ? baseURL.replace(/\/openai\/?$/, "/workers-ai/v1") : `${baseURL.replace(/\/$/, "")}/workers-ai/v1`;
}

function gatewayRouteURL(baseURL: string, route: ModelEntry["route"]): string {
  if (route === "gateway-anthropic") return anthropicGatewayURL(baseURL);
  if (route === "gateway-google") return /\/openai\/?$/.test(baseURL) ? baseURL.replace(/\/openai\/?$/, "/google-ai-studio/v1beta/openai") : `${baseURL.replace(/\/$/, "")}/google-ai-studio/v1beta/openai`;
  if (route === "gateway-workers-ai") return workersAiGatewayURL(baseURL);
  return baseURL;
}

export function withoutBlankAuthorization(fetcher: typeof fetch): typeof fetch {
  return (input, init) => {
    const headers = new Headers(init?.headers);
    if (/^Bearer\s*$/i.test(headers.get("authorization") ?? "")) headers.delete("authorization");
    return fetcher(input, { ...init, headers });
  };
}

export function modelGatewayConfig(env: Env, meta: ModelEntry) {
  if (meta.gateway !== "special") {
    const config = gatewayConfig(env);
    return { ...config, baseURL: gatewayRouteURL(config.baseURL, meta.route) };
  }
  const origin = env.LLM_SPECIAL_GATEWAY_URL?.trim();
  const token = env.LLM_SPECIAL_GATEWAY_TOKEN?.trim();
  if (!origin || !token) throw new Error("This model requires special gateway configuration and authentication.");
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new Error("The special gateway must be an HTTPS origin.");
  }
  return {
    baseURL: `${url.origin}${meta.route === "gateway-anthropic" ? "/anthropic" : "/openai/v1"}`,
    headers: { "cf-access-token": token, "X-Requested-With": "xmlhttprequest" },
  };
}

export function resolveMyAxModel(env: Env, requestedModel?: string) {
  // Heal stale/removed model ids to the default rather than throwing every
  // turn. A session pinned to a churned model would otherwise look like a
  // permanent connection error to the user.
  // No requestedModel -> resolveAvailableModelId heals to defaultModelId(env),
  // which prefers the gateway model on gateway installs (resilient route) and
  // the Workers-AI fallback otherwise. Do NOT hardcode DEFAULT_MODEL_ID here or
  // a gateway deploy would start every fresh turn on the brittle Workers-AI
  // route instead of the gateway.
  const modelId = resolveAvailableModelId(env, requestedModel);
  const meta = findModel(modelId)!;

  let model;
  if (meta.route === "workers-ai") {
    model = createWorkersAI({
      binding: env.AI ? wrapWorkersAiBinding(env.AI) : env.AI,
      ...(env.CLOUDFLARE_AI_GATEWAY_ID ? { gateway: { id: env.CLOUDFLARE_AI_GATEWAY_ID } } : {}),
    })(modelId as Parameters<ReturnType<typeof createWorkersAI>>[0]);
  } else if (meta.route === "gateway-anthropic") {
    const federatedAnthropic = meta.gateway !== "special" && (!hasModelGateway(env) || preferFederatedLlm(env)) ? getFederatedBinding(env, "ANTHROPIC") : undefined;
    if (federatedAnthropic) {
      model = createAnthropic({
        apiKey: OIDC_MANAGED_API_KEY,
        fetch: createRetryFetch({ fetch: createFederatedFetch(federatedAnthropic) }),
      })(meta.upstreamId ?? modelId);
    } else {
      const gateway = modelGatewayConfig(env, meta);
      model = createAnthropic({
        baseURL: gateway.baseURL,
        apiKey: meta.gateway === "special" ? env.LLM_SPECIAL_GATEWAY_TOKEN! : "",
        headers: gateway.headers,
        fetch: createRetryFetch({ fetch: globalThis.fetch.bind(globalThis) }),
      })(meta.upstreamId ?? modelId);
    }
  } else if (meta.route === "gateway-workers-ai" || meta.route === "gateway-google") {
    const gateway = modelGatewayConfig(env, meta);
    model = createOpenAI({
      baseURL: gateway.baseURL,
      apiKey: "",
      headers: gateway.headers,
      fetch: withoutBlankAuthorization(createRetryFetch({ fetch: globalThis.fetch.bind(globalThis) })),
    }).chat(meta.upstreamId ?? modelId);
  } else {
    const federatedOpenAI = meta.gateway !== "special" && (!hasModelGateway(env) || preferFederatedLlm(env)) ? getFederatedBinding(env, "OPENAI") : undefined;
    if (federatedOpenAI) {
      model = createOpenAI({
        apiKey: OIDC_MANAGED_API_KEY,
        fetch: withZdrSafeRequests(createRetryFetch({ fetch: createFederatedFetch(federatedOpenAI) })),
      }).responses(meta.upstreamId ?? modelId);
    } else {
      const gateway = modelGatewayConfig(env, meta);
      model = createOpenAI({
        baseURL: gateway.baseURL,
        apiKey: meta.gateway === "special" ? env.LLM_SPECIAL_GATEWAY_TOKEN! : "",
        headers: gateway.headers,
        fetch: withZdrSafeRequests(createRetryFetch({ fetch: globalThis.fetch.bind(globalThis) })),
      }).responses(meta.upstreamId ?? modelId);
    }
  }

  return { modelId, meta, model };
}
