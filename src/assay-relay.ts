import { SIGNET_ASSAY_PLACEHOLDER_TOKEN } from "./signet";
import type { Env } from "./types";

const ASSAY_RELAY_SCOPE = "assay-relay";
const DEFAULT_TTL_SECS = 1800;
const MAX_TTL_SECS = 7200;

export interface AssayRelayClaims {
  sub: string;
  scope: typeof ASSAY_RELAY_SCOPE;
  iat: number;
  exp: number;
  jti: string;
  missionId?: string;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(input: string): Uint8Array | null {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function hmacSha256(secret: string, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`myax-assay-relay:v1:${secret}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return new Uint8Array(sig);
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

export function resolveAssayRelaySecret(env: Partial<Env>): string | null {
  const raw = (env.BRIDGE_JWT_SECRET ?? "").trim();
  return raw.length >= 16 ? raw : null;
}

export async function mintAssayRelayToken(
  secret: string,
  ownerEmail: string,
  options: { ttlSecs?: number; missionId?: string; nowMs?: number } = {},
): Promise<string> {
  const email = ownerEmail.trim().toLowerCase();
  if (!email) throw new Error("ownerEmail is required");
  if (!secret || secret.trim().length < 16) throw new Error("assay relay secret must be at least 16 characters");
  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000);
  const ttl = Math.max(60, Math.min(MAX_TTL_SECS, Math.trunc(options.ttlSecs ?? DEFAULT_TTL_SECS)));
  const claims: AssayRelayClaims = {
    sub: email,
    scope: ASSAY_RELAY_SCOPE,
    iat: nowSec,
    exp: nowSec + ttl,
    jti: crypto.randomUUID(),
    ...(options.missionId?.trim() ? { missionId: options.missionId.trim() } : {}),
  };
  const payloadB64 = toBase64Url(new TextEncoder().encode(JSON.stringify(claims)));
  const sig = await hmacSha256(secret.trim(), payloadB64);
  return `mar1.${payloadB64}.${toBase64Url(sig)}`;
}

export async function verifyAssayRelayToken(
  secret: string,
  token: string,
  nowMs = Date.now(),
): Promise<AssayRelayClaims | null> {
  if (!secret || secret.trim().length < 16) return null;
  const parts = token.trim().split(".");
  if (parts.length !== 3 || parts[0] !== "mar1") return null;
  const [, payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;
  const providedSig = fromBase64Url(sigB64);
  if (!providedSig) return null;
  const expectedSig = await hmacSha256(secret.trim(), payloadB64);
  if (!timingSafeEqual(providedSig, expectedSig)) return null;
  const payloadBytes = fromBase64Url(payloadB64);
  if (!payloadBytes) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(payloadBytes)) as Partial<AssayRelayClaims>;
    const nowSec = Math.floor(nowMs / 1000);
    if (
      parsed.scope !== ASSAY_RELAY_SCOPE ||
      typeof parsed.sub !== "string" ||
      !parsed.sub.trim() ||
      typeof parsed.exp !== "number" ||
      !Number.isFinite(parsed.exp) ||
      parsed.exp <= nowSec ||
      typeof parsed.iat !== "number" ||
      typeof parsed.jti !== "string"
    ) {
      return null;
    }
    return {
      sub: parsed.sub.trim().toLowerCase(),
      scope: ASSAY_RELAY_SCOPE,
      iat: parsed.iat,
      exp: parsed.exp,
      jti: parsed.jti,
      ...(typeof parsed.missionId === "string" ? { missionId: parsed.missionId } : {}),
    };
  } catch {
    return null;
  }
}

export async function buildAssaySandboxEnv(
  env: Partial<Env>,
  ownerEmail: string,
  options: { missionId?: string; ttlSecs?: number } = {},
): Promise<Record<string, string>> {
  const secret = resolveAssayRelaySecret(env);
  const baseUrl = (env.BRIDGE_BASE_URL ?? "").trim().replace(/\/+$/, "");
  if (!secret || !baseUrl || !ownerEmail.trim()) return {};
  const token = await mintAssayRelayToken(secret, ownerEmail, options);
  return {
    ASSAY_UPSTREAM_URL: `${baseUrl}/api/assay/relay`,
    ASSAY_RELAY_TOKEN: token,
  };
}

/**
 * Zero-secret sandbox env for Assay when Signet outbound brokering is active.
 * The container never receives a real mar1.* token; Signet stamps a fresh short-lived
 * token inside the Worker ContainerProxy only on requests to the exact relay origin/path.
 */
export function buildAssayBrokeredSandboxEnv(
  env: Partial<Env>,
  ownerEmail: string,
): { env: Record<string, string>; origin: string; host: string } | null {
  const secret = resolveAssayRelaySecret(env);
  const baseUrl = (env.BRIDGE_BASE_URL ?? "").trim().replace(/\/+$/, "");
  if (!secret || !baseUrl || !ownerEmail.trim()) return null;
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return null;
  }
  return {
    origin: parsed.origin,
    host: parsed.host.toLowerCase(),
    env: {
      ASSAY_UPSTREAM_URL: `${baseUrl}/api/assay/relay`,
      ASSAY_RELAY_TOKEN: SIGNET_ASSAY_PLACEHOLDER_TOKEN,
    },
  };
}
