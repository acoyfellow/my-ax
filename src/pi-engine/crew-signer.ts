const ENC = new TextEncoder();

export interface AgentSigningKeyRecord {
  agentId: string;
  privateKeyJwk: JsonWebKey;
  publicKeyJwk?: JsonWebKey;
  box?: string;
  createdAt: number;
}

export interface VerdictPayloadInput {
  agentId: string;
  box: string;
  fullSha: string;
  decision: string;
  receiptHash: string;
  nonce: string;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(str: string): Uint8Array<ArrayBuffer> {
  const clean = str.replace(/-/g, "+").replace(/_/g, "/");
  const pad = clean.length % 4 === 0 ? "" : "=".repeat(4 - (clean.length % 4));
  const bin = atob(clean + pad);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => canonicalizeValue(item));
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    out[key] = canonicalizeValue((value as Record<string, unknown>)[key]);
  }
  return out;
}

export function canonicalJsonString(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

export function isValidEd25519PrivateJwk(jwk: unknown): jwk is JsonWebKey {
  if (!jwk || typeof jwk !== "object" || Array.isArray(jwk)) return false;
  const rec = jwk as Record<string, unknown>;
  return (
    rec.kty === "OKP"
    && rec.crv === "Ed25519"
    && typeof rec.d === "string"
    && rec.d.length >= 32
    && typeof rec.x === "string"
    && rec.x.length >= 32
  );
}

export function isValidEd25519PublicJwk(jwk: unknown): jwk is JsonWebKey {
  if (!jwk || typeof jwk !== "object" || Array.isArray(jwk)) return false;
  const rec = jwk as Record<string, unknown>;
  return (
    rec.kty === "OKP"
    && rec.crv === "Ed25519"
    && typeof rec.x === "string"
    && rec.x.length >= 32
  );
}

export function buildVerdictSigningPayload(input: VerdictPayloadInput): string {
  return canonicalJsonString({
    v: 1,
    kind: "spore.verdict",
    agentId: input.agentId.trim(),
    box: input.box.trim().toLowerCase(),
    fullSha: input.fullSha.trim().toLowerCase(),
    decision: input.decision.trim().toUpperCase(),
    receiptHash: input.receiptHash.trim(),
    nonce: input.nonce.trim(),
  });
}

export async function generateAgentEd25519KeyPair(): Promise<{
  publicKeyJwk: JsonWebKey;
  privateKeyJwk: JsonWebKey;
}> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const publicKeyJwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  const privateKeyJwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  return { publicKeyJwk, privateKeyJwk };
}

export async function signAgentEd25519Payload(
  privateKeyJwk: JsonWebKey,
  payloadStr: string,
): Promise<string> {
  if (!isValidEd25519PrivateJwk(privateKeyJwk)) {
    throw new Error("Invalid Ed25519 private key JWK");
  }
  const key = await crypto.subtle.importKey("jwk", privateKeyJwk, { name: "Ed25519" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("Ed25519", key, ENC.encode(payloadStr));
  return toBase64Url(new Uint8Array(sig));
}

export async function verifyAgentEd25519Signature(
  publicKeyJwk: JsonWebKey,
  payloadStr: string,
  signatureB64Url: string,
): Promise<boolean> {
  if (!isValidEd25519PublicJwk(publicKeyJwk)) return false;
  if (!signatureB64Url || typeof signatureB64Url !== "string") return false;
  try {
    const key = await crypto.subtle.importKey("jwk", publicKeyJwk, { name: "Ed25519" }, false, ["verify"]);
    const sigBytes = fromBase64Url(signatureB64Url);
    return await crypto.subtle.verify("Ed25519", key, sigBytes, ENC.encode(payloadStr));
  } catch {
    return false;
  }
}

export async function signSporeVerdictArgs(params: {
  args: Record<string, unknown>;
  signingKey: AgentSigningKeyRecord;
  defaultBox?: string;
}): Promise<Record<string, unknown>> {
  const args = { ...params.args };
  const requestedAgentId = typeof args.agent_id === "string"
    ? args.agent_id.trim()
    : typeof args.agentId === "string"
      ? args.agentId.trim()
      : "";
  if (requestedAgentId && requestedAgentId !== params.signingKey.agentId) {
    throw new Error(`Refusing to sign verdict for spoofed agentId "${requestedAgentId}"; passport belongs to "${params.signingKey.agentId}"`);
  }
  const box = (
    (typeof args.box === "string" && args.box.trim())
    || params.signingKey.box
    || params.defaultBox
    || ""
  ).trim().toLowerCase();
  const fullSha = (
    (typeof args.full_sha === "string" && args.full_sha.trim())
    || (typeof args.fullSha === "string" && args.fullSha.trim())
    || ""
  ).trim().toLowerCase();
  const decision = (typeof args.decision === "string" ? args.decision.trim().toUpperCase() : "");
  const receiptHash = (
    (typeof args.receipt_hash === "string" && args.receipt_hash.trim())
    || (typeof args.receiptHash === "string" && args.receiptHash.trim())
    || ""
  ).trim();
  if (!box || !fullSha || !decision || !receiptHash) {
    return args;
  }
  const nonce = (typeof args.nonce === "string" && args.nonce.trim()) || crypto.randomUUID();
  const payload = buildVerdictSigningPayload({
    agentId: params.signingKey.agentId,
    box,
    fullSha,
    decision,
    receiptHash,
    nonce,
  });
  const signature = await signAgentEd25519Payload(params.signingKey.privateKeyJwk, payload);
  return {
    ...args,
    box,
    full_sha: fullSha,
    decision,
    receipt_hash: receiptHash,
    nonce,
    signature,
  };
}
