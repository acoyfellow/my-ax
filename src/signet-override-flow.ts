/**
 * 1-Tap Ed25519 Override Approval Bridge for Signet
 *
 * Security invariants:
 * - Never offers an override when the session is IFC-tainted (IFC taint always wins).
 * - Repo deletion is NOT on the one-tap list.
 * - Binds the SHA-256 hash of the request body (and shows a scrubbed preview to the owner)
 *   so an approval for one payload can never be reused for different content.
 * - settleSignetOverrideDecision requires a verified, answered owner decision record
 *   (never trusts a plain unverified choice string).
 * - Supports a durable SignetNonceStore so replay protection survives Worker restarts.
 */

import {
  mintSignetOverride,
  SIGNET_MAX_OVERRIDE_TTL_SECS,
  type SignetDecisionDeny,
} from "./signet";

/** Repo deletion is intentionally excluded from one-tap overrides. */
export const SIGNET_OVERRIDABLE_RULES = new Set([
  "protected-branch-blocked",
  "repo-admin-blocked",
  "repo-secrets-blocked",
  "branch-protection-blocked",
]);

export interface SignetNonceStore {
  has(nonce: string): Promise<boolean> | boolean;
  consume(nonce: string, expSecs: number): Promise<boolean> | boolean;
}

export interface SignetVerifiedDecisionRecord {
  decisionId: string;
  ownerEmail: string;
  status: "open" | "answered" | "expired";
  choice: string | null;
  answeredBy: string | null;
}

export interface SignetOverrideProposal {
  ok: true;
  sessionId: string;
  repo: string;
  method: string;
  path: string;
  rule: string;
  action: string;
  bodySha256: string;
  bodyPreview: string;
  ttlSecs: number;
  prompt: {
    title: string;
    question: string;
    options: ["Approve once (5m)", "Deny"];
  };
}

export type SignetOverrideProposalResult =
  | SignetOverrideProposal
  | { ok: false; reason: string };

export async function sha256Hex(bytes: Uint8Array | string): Promise<string> {
  const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function buildSignetOverrideProposal(input: {
  sessionId: string;
  method: string;
  path: string;
  bodyBytes?: Uint8Array | string | null;
  decision: SignetDecisionDeny;
  ifcTainted?: boolean;
  ttlSecs?: number;
}): Promise<SignetOverrideProposalResult> {
  if (input.ifcTainted || input.decision.rule === "ifc-taint-blocked") {
    return {
      ok: false,
      reason: "Cannot request an override while the session is IFC-tainted (IFC_TAINT_BLOCKED).",
    };
  }
  if (!SIGNET_OVERRIDABLE_RULES.has(input.decision.rule)) {
    return {
      ok: false,
      reason: `Rule '${input.decision.rule}' is not eligible for a one-shot override.`,
    };
  }
  const repo = (input.decision.repo ?? "").trim().toLowerCase();
  if (!repo) {
    return { ok: false, reason: "Override requires a concrete target repository." };
  }

  const rawBody =
    input.bodyBytes instanceof Uint8Array
      ? input.bodyBytes
      : typeof input.bodyBytes === "string"
        ? new TextEncoder().encode(input.bodyBytes)
        : new Uint8Array(0);
  const bodySha256 = await sha256Hex(rawBody);
  const rawPreview = new TextDecoder().decode(rawBody.slice(0, 200)).replace(/\s+/g, " ").trim();
  const bodyPreview = rawPreview ? rawPreview : "(empty body)";

  const ttlSecs = Math.max(30, Math.min(SIGNET_MAX_OVERRIDE_TTL_SECS, Math.floor(input.ttlSecs ?? 300)));
  const method = input.method.trim().toUpperCase();
  const path = input.path.trim();

  return {
    ok: true,
    sessionId: input.sessionId.trim(),
    repo,
    method,
    path,
    rule: input.decision.rule,
    action: `${input.decision.rule}:sha256:${bodySha256.slice(0, 16)}`,
    bodySha256,
    bodyPreview,
    ttlSecs,
    prompt: {
      title: `Signet 1-shot override: ${repo}`,
      question: `Allow ONE ${method} ${path} on ${repo} (${input.decision.rule})? Body sha256=${bodySha256.slice(0, 12)}… preview: "${bodyPreview}". Expires in ${Math.round(ttlSecs / 60)}m, single-use.`,
      options: ["Approve once (5m)", "Deny"],
    },
  };
}

/**
 * Host-only: settle a VERIFIED persisted owner decision record into a single-use
 * Ed25519 sgo1.* capability token bound to { sessionId, repo, method, path, bodySha256 }.
 */
export async function settleSignetOverrideDecision(
  privateKey: CryptoKey,
  proposal: SignetOverrideProposal,
  decisionRecord: SignetVerifiedDecisionRecord,
  expectedOwnerEmail: string,
  opts: { ifcTainted?: boolean; nowSecs?: number } = {},
): Promise<{ approved: true; token: string } | { approved: false; reason: string }> {
  if (opts.ifcTainted) {
    return { approved: false, reason: "Refused at mint time: session became IFC-tainted." };
  }
  if (decisionRecord.status !== "answered") {
    return { approved: false, reason: `Decision '${decisionRecord.decisionId}' is not answered (status=${decisionRecord.status}).` };
  }
  const owner = expectedOwnerEmail.trim().toLowerCase();
  if (
    !owner ||
    decisionRecord.ownerEmail.trim().toLowerCase() !== owner ||
    (decisionRecord.answeredBy ?? "").trim().toLowerCase() !== owner
  ) {
    return { approved: false, reason: "Decision was not answered by the session owner." };
  }
  if (decisionRecord.choice !== "Approve once (5m)") {
    return { approved: false, reason: "Owner denied override request." };
  }
  const token = await mintSignetOverride(privateKey, {
    sessionId: proposal.sessionId,
    repo: proposal.repo,
    method: proposal.method,
    path: proposal.path,
    action: proposal.action,
    ttlSecs: proposal.ttlSecs,
    nowSecs: opts.nowSecs,
  });
  return { approved: true, token };
}
