import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  clearOidcJwksCache,
  createFederatedFetch,
  createOidcBearerFetch,
  inspectWorkloadIdentity,
  OIDC_MANAGED_API_KEY,
  probeOidcBindings,
  verifyCloudflareOidcToken,
} from "./oidc-bindings";
import {
  installGatewayModels,
  PI_GATEWAY_PROVIDER_ID,
  PI_OPENAI_GATEWAY_PROVIDER_ID,
} from "./pi-engine/gateway-models";
import { availableModels, defaultModelId } from "./models";
import { resolveMyAxModel } from "./llm";
import type { Env, OidcTokenBinding } from "./types";

const ACCOUNT_ID = "0123456789abcdef0123456789abcdef";
const ISSUER = `https://oidc.cloudflare.com/accounts/${ACCOUNT_ID}`;
const WORKER_SUB = "worker:99999999-8888-7777-6666-555555555555";

function b64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function b64urlJson(value: unknown): string {
  return b64url(new TextEncoder().encode(JSON.stringify(value)));
}

async function mintSignedJwt(
  alg: "ES256" | "RS256",
  kid: string,
  claims: Record<string, unknown>,
  keyPair?: CryptoKeyPair,
): Promise<{ token: string; jwk: JsonWebKey & { kid: string; alg: string; use: string }; keyPair: CryptoKeyPair }> {
  const pair = keyPair ?? (alg === "ES256"
    ? await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])
    : await crypto.subtle.generateKey(
        { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
        true,
        ["sign", "verify"],
      ));
  const headerPart = b64urlJson({ typ: "JWT", alg, kid });
  const payloadPart = b64urlJson(claims);
  const signingInput = new TextEncoder().encode(`${headerPart}.${payloadPart}`);
  const sigBuf = alg === "ES256"
    ? await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, signingInput)
    : await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, pair.privateKey, signingInput);
  const token = `${headerPart}.${payloadPart}.${b64url(new Uint8Array(sigBuf))}`;
  const exported = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return { token, jwk: { ...exported, kid, alg, use: "sig" }, keyPair: pair };
}

function makeOidcDiscoveryFetch(keys: Array<JsonWebKey & { kid: string }>): typeof fetch {
  return async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return Response.json({ issuer: ISSUER, jwks_uri: `${ISSUER}/.well-known/jwks.json` });
    }
    if (url === `${ISSUER}/.well-known/jwks.json`) {
      return Response.json({ keys });
    }
    return new Response("not found", { status: 404 });
  };
}

beforeEach(() => {
  clearOidcJwksCache();
});

test("verifyCloudflareOidcToken verifies valid ES256 and RS256 Cloudflare OIDC JWTs and enforces claims", async () => {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: ISSUER,
    sub: WORKER_SUB,
    aud: "my-ax",
    iat: now,
    nbf: now,
    exp: now + 300,
    jti: "jti-1",
    execution: "deployed",
  };

  const es = await mintSignedJwt("ES256", "kid-es-1", claims);
  const rs = await mintSignedJwt("RS256", "kid-rs-1", claims);
  const fetcher = makeOidcDiscoveryFetch([es.jwk, rs.jwk]);

  const verifiedEs = await verifyCloudflareOidcToken(es.token, {
    expectedIssuer: ISSUER,
    expectedAudience: "my-ax",
    expectedSubject: WORKER_SUB,
    expectedExecution: "deployed",
    nowSeconds: now + 10,
    fetcher,
  });
  assert.equal(verifiedEs.header.alg, "ES256");
  assert.equal(verifiedEs.claims.sub, WORKER_SUB);

  const verifiedRs = await verifyCloudflareOidcToken(rs.token, {
    expectedAudience: "my-ax",
    nowSeconds: now + 10,
    fetcher,
  });
  assert.equal(verifiedRs.header.alg, "RS256");

  await assert.rejects(
    () => verifyCloudflareOidcToken(es.token, { expectedAudience: "other-aud", nowSeconds: now + 10, fetcher }),
    /audience mismatch/,
  );
  await assert.rejects(
    () => verifyCloudflareOidcToken(es.token, { expectedAudience: "my-ax", nowSeconds: now + 400, fetcher }),
    /expired/,
  );
  await assert.rejects(
    () => verifyCloudflareOidcToken(es.token, { expectedExecution: "preview", nowSeconds: now + 10, fetcher }),
    /execution mismatch/,
  );

  const tampered = es.token.slice(0, -4) + (es.token.endsWith("AAAA") ? "BBBB" : "AAAA");
  await assert.rejects(
    () => verifyCloudflareOidcToken(tampered, { expectedAudience: "my-ax", nowSeconds: now + 10, fetcher }),
    /signature verification failed/,
  );
});

test("verifyCloudflareOidcToken refreshes cached JWKS on key rotation and rejects alg:none", async () => {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: ISSUER, sub: WORKER_SUB, aud: "my-ax", iat: now, exp: now + 300 };
  const first = await mintSignedJwt("ES256", "kid-old", claims);
  const rotated = await mintSignedJwt("ES256", "kid-new", claims);

  let activeKeys = [first.jwk];
  const fetcher: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return Response.json({ issuer: ISSUER, jwks_uri: `${ISSUER}/.well-known/jwks.json` });
    }
    return Response.json({ keys: activeKeys });
  };

  await verifyCloudflareOidcToken(first.token, { expectedAudience: "my-ax", nowSeconds: now + 5, fetcher });
  activeKeys = [first.jwk, rotated.jwk];
  const verifiedRotated = await verifyCloudflareOidcToken(rotated.token, { expectedAudience: "my-ax", nowSeconds: now + 5, fetcher });
  assert.equal(verifiedRotated.header.kid, "kid-new");

  const noneToken = `${b64urlJson({ typ: "JWT", alg: "none" })}.${b64urlJson(claims)}.sig`;
  await assert.rejects(() => verifyCloudflareOidcToken(noneToken, { fetcher }), /Unsupported OIDC JWT algorithm/);
});

test("createOidcBearerFetch enforces host allowlist, HTTPS, no ports/userinfo, redirect:manual, and fresh tokens", async () => {
  let tokenCount = 0;
  const binding: OidcTokenBinding = {
    getToken: async () => `jwt-${++tokenCount}`,
  };
  let seenAuth = "";
  let seenRedirect: RequestRedirect | undefined;
  const secureFetch = createOidcBearerFetch(binding, {
    allowedHosts: ["api.internal.example"],
    fetcher: async (_input, init) => {
      seenAuth = new Headers(init?.headers).get("authorization") ?? "";
      seenRedirect = init?.redirect;
      return Response.json({ ok: true });
    },
  });

  await assert.rejects(() => secureFetch("http://api.internal.example/v1"), /https/);
  await assert.rejects(() => secureFetch("https://evil.example/v1"), /disallowed destination host/);
  await assert.rejects(() => secureFetch("https://api.internal.example:8443/v1"), /custom destination ports/);
  await assert.rejects(() => secureFetch("https://user:pass@api.internal.example/v1"), /userinfo/);
  assert.equal(tokenCount, 0);

  const res = await secureFetch("https://api.internal.example/v1/items", {
    headers: { Authorization: "Bearer spoofed" },
  });
  assert.equal(res.status, 200);
  assert.equal(seenAuth, "Bearer jwt-1");
  assert.equal(seenRedirect, "manual");
});

test("inspectWorkloadIdentity verifies live OIDC_TOKEN via JWKS and never leaks the raw JWT", async () => {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: ISSUER, sub: WORKER_SUB, aud: "my-ax", iat: now, exp: now + 300, execution: "deployed" };
  const minted = await mintSignedJwt("ES256", "kid-live", claims);
  const env = {
    CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
    OIDC_TOKEN: { getToken: async () => minted.token },
    ANTHROPIC: { fetch: async () => new Response("ok") },
  } as unknown as Env;

  const report = await inspectWorkloadIdentity(env, {
    expectedAudience: "my-ax",
    fetcher: makeOidcDiscoveryFetch([minted.jwk]),
  });
  assert.equal(report.oidcTokenBound, true);
  assert.equal(report.verified, true);
  assert.equal(report.accountId, ACCOUNT_ID);
  assert.equal(report.workerId, "99999999-8888-7777-6666-555555555555");
  assert.equal(report.federatedIssuer, `${ISSUER}/federated`);
  assert.equal(report.federatedBindings.anthropic, true);
  assert.equal(report.federatedBindings.openai, false);
  assert.ok(!JSON.stringify(report).includes(minted.token));
});

test("federated_credentials bindings enable Anthropic and OpenAI models without static keys or LLM_GATEWAY_URL", async () => {
  const seenUrls: string[] = [];
  const seenRedirects: Array<RequestRedirect | undefined> = [];
  const mockBinding = {
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrls.push(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      seenRedirects.push(init?.redirect);
      return new Response("data: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
    },
  };
  const env = {
    ANTHROPIC: mockBinding,
    OPENAI: mockBinding,
  } as unknown as Env;

  const avail = availableModels(env);
  assert.ok(avail.some((m) => m.id === "claude-opus-5-6"));
  assert.ok(avail.some((m) => m.id === "claude-opus-5-5"));
  assert.ok(avail.some((m) => m.id === "gpt-6.3-astra"));
  assert.equal(defaultModelId(env), "claude-opus-5-6");

  const resolvedClaude = resolveMyAxModel(env, "claude-opus-5-6");
  assert.equal(resolvedClaude.modelId, "claude-opus-5-6");
  const resolvedOpenAI = resolveMyAxModel(env, "gpt-6.3-astra");
  assert.equal(resolvedOpenAI.modelId, "gpt-6.3-astra");

  const models = createModels();
  assert.equal(installGatewayModels(models, env), true);
  const claude = models.getModel(PI_GATEWAY_PROVIDER_ID, "claude-opus-5-6");
  const astra = models.getModel(PI_OPENAI_GATEWAY_PROVIDER_ID, "gpt-6.3-astra");
  assert.equal(claude?.baseUrl, "https://api.anthropic.com");
  assert.equal(astra?.baseUrl, "https://api.openai.com/v1");

  const wrapped = createFederatedFetch(mockBinding);
  await wrapped("https://api.anthropic.com/v1/models", { headers: { "x-api-key": OIDC_MANAGED_API_KEY } });
  assert.deepEqual(seenUrls, ["https://api.anthropic.com/v1/models"]);
  assert.deepEqual(seenRedirects, ["manual"]);
});

test("PREFER_FEDERATED_LLM=1 prioritizes federated_credentials over LLM_GATEWAY_URL and probeOidcBindings tests live models endpoints", async () => {
  const env = {
    LLM_GATEWAY_URL: "https://gw.example/openai",
    LLM_GATEWAY_TOKEN: "static-token",
    PREFER_FEDERATED_LLM: "1",
    ANTHROPIC: {
      fetch: async () => Response.json({ data: [{ id: "claude-opus-5-5" }, { id: "claude-sonnet-5-5" }] }),
    },
    OPENAI: {
      fetch: async () => Response.json({ data: [{ id: "gpt-6.3-astra" }] }),
    },
  } as unknown as Env;

  const models = createModels();
  assert.equal(installGatewayModels(models, env), true);
  assert.equal(models.getModel(PI_GATEWAY_PROVIDER_ID, "claude-opus-5-5")?.baseUrl, "https://api.anthropic.com");
  assert.equal(models.getModel(PI_OPENAI_GATEWAY_PROVIDER_ID, "gpt-6.3-astra")?.baseUrl, "https://api.openai.com/v1");

  const probe = await probeOidcBindings(env);
  assert.equal(probe.providers.anthropic.bound, true);
  assert.equal(probe.providers.anthropic.ok, true);
  assert.equal(probe.providers.anthropic.modelCount, 2);
  assert.equal(probe.providers.openai.bound, true);
  assert.equal(probe.providers.openai.ok, true);
  assert.equal(probe.providers.openai.modelCount, 1);
});
