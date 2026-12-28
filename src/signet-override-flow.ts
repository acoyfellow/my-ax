/**
 * 1-Tap Ed25519 Override Approval Bridge for Signet
 *
 * Bridges a recoverable Signet 403 denial to a structured human approval prompt
 * (for ask_user / Desk) and host-side single-use Ed25519 token minting.
 *
 * Security invariants:
 * - Never offers an override when the session is IFC-tainted (IFC taint always wins).
 * - Only explicitly overridable rules can generate a prompt; never host/scope/path-smuggling.
 * - Mints a single-use token bound to exact { sessionId, repo, method, path, action } with <= 300s TTL.
 */

import {
  mintSignetOverride,
  SIGNET_MAX_OVERRIDE_TTL_SECS,
  type SignetDecisionDeny,
} from "./signet";

export const SIGNET_OVERRIDABLE_RULES = new Set([
  "protected-branch-blocked",
  "repo-admin-blocked",
  "repo-secrets-blocked",
  "branch-protection-blocked",
  "repo-delete-blocked",
  "repo-delete-mode-blocked",
]);

export interface SignetOverrideProposal {
  ok: true;
  sessionId: string;
  repo: string;
  method: string;
  path: string;
  rule: string;
  action: string;
  ttlSecs: number;
  /** Ready to pass directly to ask_user / Desk approval card (zero secrets). */
  prompt: {
    title: string;
    question: string;
    options: ["Approve once (5m)", "Deny"];
  };
}

export type SignetOverrideProposalResult =
  | SignetOverrideProposal
  | { ok: false; reason: string };

export function buildSignetOverrideProposal(input: {
  sessionId: string;
  method: string;
  path: string;
  decision: SignetDecisionDeny;
  ifcTainted?: boolean;
  ttlSecs?: number;
}): SignetOverrideProposalResult {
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
    return {
      ok: false,
      reason: "Override requires a concrete target repository.",
    };
  }

  const ttlSecs = Math.max(30, Math.min(SIGNET_MAX_OVERRIDE_TTL_SECS, Math.floor(input.ttlSecs ?? 300)));
  const method = input.method.trim().toUpperCase();
  const path = input.path.trim();
  const action = input.decision.rule === "repo-delete-blocked" || input.decision.rule === "repo-delete-mode-blocked"
    ? "repo.delete"
    : input.decision.rule;

  return {
    ok: true,
    sessionId: input.sessionId.trim(),
    repo,
    method,
    path,
    rule: input.decision.rule,
    action,
    ttlSecs,
    prompt: {
      title: `Signet 1-shot override: ${repo}`,
      question: `Allow ONE ${method} ${path} on ${repo} (blocked by ${input.decision.rule})? Expires in ${Math.round(ttlSecs / 60)}m, single-use.`,
      options: ["Approve once (5m)", "Deny"],
    },
  };
}

/**
 * Host-only: settle a human decision ("Approve once (5m)" vs "Deny") into a single-use
 * Ed25519 sgo1.* capability token. Re-verifies ifcTainted at mint time.
 */
export async function settleSignetOverrideDecision(
  privateKey: CryptoKey,
  proposal: SignetOverrideProposal,
  choice: string,
  opts: { ifcTainted?: boolean; nowSecs?: number } = {},
): Promise<{ approved: true; token: string } | { approved: false; reason: string }> {
  if (opts.ifcTainted) {
    return { approved: false, reason: "Refused at mint time: session became IFC-tainted." };
  }
  if (choice !== "Approve once (5m)") {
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
