import type { Env, FederatedCredentialBinding, OidcTokenBinding } from "./types";

export const OIDC_MANAGED_API_KEY = "oidc-managed";
export const CLOUDFLARE_OIDC_ORIGIN = "https://oidc.cloudflare.com";
export const ANTHROPIC_DIRECT_BASE_URL = "https://api.anthropic.com";
export const OPENAI_DIRECT_BASE_URL = "https://api.openai.com/v1";

export type FederatedBindingKey = "ANTHROPIC" | "OPENAI" | "GOOGLE_CLOUD" | "AWS";

export type FederatedBindingsSummary = {
  anthropic: boolean;
  openai: boolean;
  googleCloud: boolean;
  aws: boolean;
};

export type VerifiedOidcClaims = {
  iss: string;
  sub: string;
  aud: string | string[];
  iat: number;
  exp: number;
  nbf?: number;
  jti?: string;
  execution?: string;
  preview_id?: string;
  [key: string]: unknown;
};

export type OidcVerifyResult = {
  claims: VerifiedOidcClaims;
  header: { alg: string; kid?: string; typ?: string };
  jwksUri: string;
};

export type WorkloadIdentityReport = {
  oidcTokenBound: boolean;
  verified: boolean;
  verifyError: string | null;
  accountId: string | null;
  workerId: string | null;
  sub: string | null;
  iss: string | null;
  federatedIssuer: string | null;
  aud: string | string[] | null;
  execution: string | null;
  alg: string | null;
  kid: string | null;
  jwksUri: string | null;
  federatedBindings: FederatedBindingsSummary;
};

type JwkKey = JsonWebKey & { kid?: string; alg?: string; use?: string };
type CachedJwks = { jwksUri: string; keys: JwkKey[]; fetchedAt: number };

const JWKS_CACHE_TTL_MS = 5 * 60_000;
const jwksCache = new Map<string, CachedJwks>();

export function clearOidcJwksCache(): void {
  jwksCache.clear();
}

export function getFederatedBinding(env: Env, key: FederatedBindingKey): FederatedCredentialBinding | undefined {
  const candidate = (env as unknown as Record<string, unknown>)[key];
  if (candidate && typeof (candidate as { fetch?: unknown }).fetch === "function") {
    return candidate as FederatedCredentialBinding;
  }
  return undefined;
}

export function hasFederatedBinding(env: Env, key: FederatedBindingKey): boolean {
  return getFederatedBinding(env, key) !== undefined;
}

export function hasFederatedAnthropic(env: Env): boolean {
  return hasFederatedBinding(env, "ANTHROPIC");
}

export function hasFederatedOpenAI(env: Env): boolean {
  return hasFederatedBinding(env, "OPENAI");
}

export function preferFederatedLlm(env: Env): boolean {
  const flag = env.PREFER_FEDERATED_LLM?.trim().toLowerCase();
  return flag === "1" || flag === "true" || flag === "yes";
}

export function hasOidcTokenBinding(env: Env): boolean {
  const candidate = (env as unknown as { OIDC_TOKEN?: unknown }).OIDC_TOKEN;
  return Boolean(candidate && typeof (candidate as { getToken?: unknown }).getToken === "function");
}

export function listFederatedBindings(env: Env): FederatedBindingsSummary {
  return {
    anthropic: hasFederatedBinding(env, "ANTHROPIC"),
    openai: hasFederatedBinding(env, "OPENAI"),
    googleCloud: hasFederatedBinding(env, "GOOGLE_CLOUD"),
    aws: hasFederatedBinding(env, "AWS"),
  };
}

export function createFederatedFetch(binding: FederatedCredentialBinding): typeof fetch {
  return (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const requestInit: RequestInit = {
      ...init,
      redirect: "manual",
    };
    return binding.fetch(input, requestInit);
  };
}

export function assertAllowedOidcTarget(input: RequestInfo | URL, allowedHosts: readonly string[]): URL {
  const raw = input instanceof Request ? input.url : input instanceof URL ? input.toString() : String(input);
  const url = new URL(raw);
  if (url.protocol !== "https:") {
    throw new Error("OIDC bearer fetch requires an https:// destination.");
  }
  if (url.port !== "") {
    throw new Error("OIDC bearer fetch rejects custom destination ports.");
  }
  if (url.username !== "" || url.password !== "") {
    throw new Error("OIDC bearer fetch rejects URL userinfo.");
  }
  const normalizedHost = url.hostname.toLowerCase();
  const normalizedAllowed = allowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean);
  if (normalizedAllowed.length === 0 || !normalizedAllowed.includes(normalizedHost)) {
    throw new Error(`OIDC bearer fetch blocked disallowed destination host: ${url.hostname}`);
  }
  return url;
}

export function createOidcBearerFetch(
  binding: OidcTokenBinding,
  options: {
    allowedHosts: readonly string[];
    extraHeaders?: Record<string, string>;
    fetcher?: typeof fetch;
  },
): typeof fetch {
  const fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = assertAllowedOidcTarget(input, options.allowedHosts);
    const token = await binding.getToken();
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    }
    if (options.extraHeaders) {
      for (const [key, value] of Object.entries(options.extraHeaders)) {
        headers.set(key, value);
      }
    }
    headers.set("Authorization", `Bearer ${token}`);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const body = method === "GET" || method === "HEAD" ? undefined : (init?.body ?? (input instanceof Request ? input.body : undefined));
    return fetcher(url.toString(), {
      ...init,
      method,
      headers,
      body,
      redirect: "manual",
    });
  };
}

function base64UrlToBytes(input: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) {
    throw new Error("Invalid base64url encoding in JWT.");
  }
  const padLen = (4 - (input.length % 4)) % 4;
  const base64 = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(padLen);
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function parseJwtParts(token: string): {
  header: { alg?: unknown; kid?: unknown; typ?: unknown };
  payload: Record<string, unknown>;
  signingInput: Uint8Array;
  signature: Uint8Array;
} {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new Error("Malformed compact JWT.");
  }
  const decoder = new TextDecoder();
  const header = JSON.parse(decoder.decode(base64UrlToBytes(parts[0]))) as { alg?: unknown; kid?: unknown; typ?: unknown };
  const payload = JSON.parse(decoder.decode(base64UrlToBytes(parts[1]))) as Record<string, unknown>;
  const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const signature = base64UrlToBytes(parts[2]);
  return { header, payload, signingInput, signature };
}

function isCloudflareOidcIssuer(issuer: string): boolean {
  return /^https:\/\/oidc\.cloudflare\.com\/accounts\/[a-f0-9]{32}(\/federated)?$/i.test(issuer);
}

async function fetchJwksForIssuer(
  issuer: string,
  fetcher: typeof fetch,
  forceRefresh: boolean,
  nowMs: number,
): Promise<CachedJwks> {
  const cached = jwksCache.get(issuer);
  if (!forceRefresh && cached && nowMs - cached.fetchedAt < JWKS_CACHE_TTL_MS) {
    return cached;
  }
  const cleanIssuer = issuer.replace(/\/+$/, "");
  const discoveryRes = await fetcher(`${cleanIssuer}/.well-known/openid-configuration`, { redirect: "manual" });
  if (!discoveryRes.ok) {
    throw new Error(`OIDC discovery failed (${discoveryRes.status}).`);
  }
  const discovery = (await discoveryRes.json()) as { issuer?: unknown; jwks_uri?: unknown };
  if (typeof discovery.jwks_uri !== "string" || !discovery.jwks_uri.startsWith("https://")) {
    throw new Error("OIDC discovery document missing valid https jwks_uri.");
  }
  if (typeof discovery.issuer === "string" && discovery.issuer.replace(/\/+$/, "") !== cleanIssuer) {
    throw new Error("OIDC discovery issuer mismatch.");
  }
  const jwksRes = await fetcher(discovery.jwks_uri, { redirect: "manual" });
  if (!jwksRes.ok) {
    throw new Error(`OIDC JWKS fetch failed (${jwksRes.status}).`);
  }
  const jwks = (await jwksRes.json()) as { keys?: unknown };
  if (!Array.isArray(jwks.keys)) {
    throw new Error("OIDC JWKS response missing keys array.");
  }
  const entry: CachedJwks = {
    jwksUri: discovery.jwks_uri,
    keys: jwks.keys as JwkKey[],
    fetchedAt: nowMs,
  };
  jwksCache.set(issuer, entry);
  return entry;
}

async function verifySignatureWithKey(
  alg: "ES256" | "RS256",
  jwk: JwkKey,
  signingInput: Uint8Array,
  signature: Uint8Array,
): Promise<boolean> {
  if (alg === "ES256") {
    if (jwk.kty !== "EC" || jwk.crv !== "P-256") return false;
    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    return crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      signature as BufferSource,
      signingInput as BufferSource,
    );
  }
  if (jwk.kty !== "RSA") return false;
  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  return crypto.subtle.verify(
    { name: "RSASSA-PKCS1-v1_5" },
    key,
    signature as BufferSource,
    signingInput as BufferSource,
  );
}

function audienceMatches(aud: unknown, expected: string): boolean {
  if (typeof aud === "string") return aud === expected;
  if (Array.isArray(aud)) return aud.some((item) => item === expected);
  return false;
}

export async function verifyCloudflareOidcToken(
  token: string,
  options: {
    expectedIssuer?: string;
    expectedAudience?: string;
    expectedSubject?: string;
    expectedExecution?: string;
    allowCustomIssuer?: boolean;
    clockSkewSeconds?: number;
    nowSeconds?: number;
    fetcher?: typeof fetch;
  } = {},
): Promise<OidcVerifyResult> {
  const { header, payload, signingInput, signature } = parseJwtParts(token);
  const alg = header.alg;
  if (alg !== "ES256" && alg !== "RS256") {
    throw new Error(`Unsupported OIDC JWT algorithm: ${String(alg)}`);
  }
  const kid = typeof header.kid === "string" ? header.kid : undefined;
  const iss = typeof payload.iss === "string" ? payload.iss.replace(/\/+$/, "") : "";
  if (!iss) throw new Error("OIDC JWT missing iss claim.");
  if (!options.allowCustomIssuer && !isCloudflareOidcIssuer(iss)) {
    throw new Error(`Untrusted OIDC issuer: ${iss}`);
  }
  if (options.expectedIssuer && iss !== options.expectedIssuer.replace(/\/+$/, "")) {
    throw new Error(`OIDC issuer mismatch: expected ${options.expectedIssuer}, got ${iss}`);
  }
  const sub = typeof payload.sub === "string" ? payload.sub : "";
  if (!sub) throw new Error("OIDC JWT missing sub claim.");
  if (options.expectedSubject && sub !== options.expectedSubject) {
    throw new Error(`OIDC subject mismatch: expected ${options.expectedSubject}, got ${sub}`);
  }
  if (options.expectedAudience && !audienceMatches(payload.aud, options.expectedAudience)) {
    throw new Error("OIDC audience mismatch.");
  }
  if (options.expectedExecution && payload.execution !== options.expectedExecution) {
    throw new Error(`OIDC execution mismatch: expected ${options.expectedExecution}, got ${String(payload.execution)}`);
  }

  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const skew = options.clockSkewSeconds ?? 30;
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) {
    throw new Error("OIDC JWT missing exp claim.");
  }
  if (nowSeconds - skew >= payload.exp) {
    throw new Error("OIDC JWT is expired.");
  }
  if (typeof payload.nbf === "number" && Number.isFinite(payload.nbf) && nowSeconds + skew < payload.nbf) {
    throw new Error("OIDC JWT is not yet valid.");
  }

  const fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
  const nowMs = nowSeconds * 1000;
  let jwks = await fetchJwksForIssuer(iss, fetcher, false, nowMs);
  let candidates = kid ? jwks.keys.filter((k) => k.kid === kid) : jwks.keys;
  if (candidates.length === 0) {
    jwks = await fetchJwksForIssuer(iss, fetcher, true, nowMs);
    candidates = kid ? jwks.keys.filter((k) => k.kid === kid) : jwks.keys;
  }
  if (candidates.length === 0) {
    throw new Error(`No matching JWKS key found for kid ${kid ?? "(none)"}.`);
  }

  let valid = false;
  for (const key of candidates) {
    if (await verifySignatureWithKey(alg, key, signingInput, signature)) {
      valid = true;
      break;
    }
  }
  if (!valid) {
    throw new Error("OIDC JWT cryptographic signature verification failed.");
  }

  return {
    claims: payload as VerifiedOidcClaims,
    header: {
      alg,
      ...(kid ? { kid } : {}),
      ...(typeof header.typ === "string" ? { typ: header.typ } : {}),
    },
    jwksUri: jwks.jwksUri,
  };
}

export function extractOidcCoordinates(iss: string | null, sub: string | null): {
  accountId: string | null;
  workerId: string | null;
  federatedIssuer: string | null;
} {
  const accountMatch = iss?.match(/\/accounts\/([a-f0-9]{32})(?:\/federated)?$/i);
  const accountId = accountMatch?.[1] ?? null;
  const workerMatch = sub?.match(/^worker:([^:]+)/);
  const workerId = workerMatch?.[1] ?? null;
  const federatedIssuer = accountId ? `${CLOUDFLARE_OIDC_ORIGIN}/accounts/${accountId}/federated` : null;
  return { accountId, workerId, federatedIssuer };
}

export async function inspectWorkloadIdentity(
  env: Env,
  options?: {
    expectedAudience?: string;
    allowCustomIssuer?: boolean;
    fetcher?: typeof fetch;
  },
): Promise<WorkloadIdentityReport> {
  const federatedBindings = listFederatedBindings(env);
  const configuredAccountId = env.CLOUDFLARE_ACCOUNT_ID?.trim() || null;
  const fallbackIss = configuredAccountId ? `${CLOUDFLARE_OIDC_ORIGIN}/accounts/${configuredAccountId}` : null;
  const fallbackFederatedIss = configuredAccountId ? `${CLOUDFLARE_OIDC_ORIGIN}/accounts/${configuredAccountId}/federated` : null;

  if (!hasOidcTokenBinding(env)) {
    return {
      oidcTokenBound: false,
      verified: false,
      verifyError: null,
      accountId: configuredAccountId,
      workerId: null,
      sub: null,
      iss: fallbackIss,
      federatedIssuer: fallbackFederatedIss,
      aud: null,
      execution: null,
      alg: null,
      kid: null,
      jwksUri: null,
      federatedBindings,
    };
  }

  try {
    const token = await env.OIDC_TOKEN!.getToken();
    const verified = await verifyCloudflareOidcToken(token, {
      expectedAudience: options?.expectedAudience,
      allowCustomIssuer: options?.allowCustomIssuer,
      fetcher: options?.fetcher,
    });
    const coords = extractOidcCoordinates(verified.claims.iss, verified.claims.sub);
    return {
      oidcTokenBound: true,
      verified: true,
      verifyError: null,
      accountId: coords.accountId ?? configuredAccountId,
      workerId: coords.workerId,
      sub: verified.claims.sub,
      iss: verified.claims.iss,
      federatedIssuer: coords.federatedIssuer ?? fallbackFederatedIss,
      aud: verified.claims.aud,
      execution: typeof verified.claims.execution === "string" ? verified.claims.execution : null,
      alg: verified.header.alg,
      kid: verified.header.kid ?? null,
      jwksUri: verified.jwksUri,
      federatedBindings,
    };
  } catch (error) {
    return {
      oidcTokenBound: true,
      verified: false,
      verifyError: error instanceof Error ? error.message : String(error),
      accountId: configuredAccountId,
      workerId: null,
      sub: null,
      iss: fallbackIss,
      federatedIssuer: fallbackFederatedIss,
      aud: null,
      execution: null,
      alg: null,
      kid: null,
      jwksUri: null,
      federatedBindings,
    };
  }
}

export type ProviderProbeResult = {
  bound: boolean;
  ok: boolean;
  status: number | null;
  modelCount: number | null;
  error: string | null;
};

export type OidcProbeReport = {
  identity: WorkloadIdentityReport;
  providers: {
    anthropic: ProviderProbeResult;
    openai: ProviderProbeResult;
  };
};

async function probeModelsEndpoint(
  binding: FederatedCredentialBinding | undefined,
  url: string,
  headers?: Record<string, string>,
): Promise<ProviderProbeResult> {
  if (!binding) {
    return { bound: false, ok: false, status: null, modelCount: null, error: null };
  }
  try {
    const res = await binding.fetch(url, {
      method: "GET",
      headers,
      redirect: "manual",
    });
    const body = await res.json().catch(() => null) as { data?: unknown } | null;
    const modelCount = Array.isArray(body?.data) ? body.data.length : null;
    return {
      bound: true,
      ok: res.ok,
      status: res.status,
      modelCount,
      error: res.ok ? null : `HTTP ${res.status}`,
    };
  } catch (error) {
    return {
      bound: true,
      ok: false,
      status: null,
      modelCount: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function probeOidcBindings(
  env: Env,
  options?: { expectedAudience?: string; allowCustomIssuer?: boolean; fetcher?: typeof fetch },
): Promise<OidcProbeReport> {
  const [identity, anthropic, openai] = await Promise.all([
    inspectWorkloadIdentity(env, options),
    probeModelsEndpoint(
      getFederatedBinding(env, "ANTHROPIC"),
      `${ANTHROPIC_DIRECT_BASE_URL}/v1/models`,
      { "anthropic-version": "2023-06-01" },
    ),
    probeModelsEndpoint(
      getFederatedBinding(env, "OPENAI"),
      `${OPENAI_DIRECT_BASE_URL}/models`,
    ),
  ]);
  return { identity, providers: { anthropic, openai } };
}
