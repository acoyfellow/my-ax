import { isValidEd25519PrivateJwk, type AgentSigningKeyRecord } from "./pi-engine/crew-signer";
import type { WorkRefs } from "./pi-engine/run-refs";

export const BLANK_KEY_RE = /^blk\.[a-zA-Z0-9_-]{1,48}\.[a-f0-9]{12}\.[a-f0-9]{48}$/;
export const SPORE_CREW_TOKEN_RE = /^spk_[A-Za-z0-9._-]{12,}$/;

export interface BlankBoardPassport {
  url: string;
  key: string;
  board: string;
  keyId: string;
}

export interface SporeCrewPassport {
  url: string;
  token: string;
  agentId: string;
  box: string;
  signingKey: AgentSigningKeyRecord;
}

export interface BuilderWorkerLoopSpec {
  blankServer: string;
  sporeServer: string;
  repo: string;
  branchBox: string;
  agentHandle: string;
}

function isProtectedMainTarget(value: string): boolean {
  const clean = value.trim().toLowerCase();
  return clean === "main" || clean === "master" || clean.endsWith("--main") || clean.endsWith("/main");
}

function normalizeEndpointUrl(raw: string, allowLocalhost: boolean): string {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error("URL must be a valid http(s) URL");
  }
  const isLocal = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
  if (parsed.protocol !== "https:" && !(allowLocalhost && isLocal && parsed.protocol === "http:")) {
    throw new Error("URL must use https");
  }
  if (parsed.username || parsed.password) {
    throw new Error("URL must not embed credentials");
  }
  return parsed.toString();
}

export function validateBlankBoardPassport(
  input: { url: string; key: string },
  options: { allowLocalhost?: boolean } = {},
): BlankBoardPassport {
  const url = normalizeEndpointUrl(input.url, Boolean(options.allowLocalhost));
  const key = input.key.trim();
  if (!BLANK_KEY_RE.test(key)) {
    throw new Error("BLANK_KEY must match blk.<board>.<keyId>.<secret> (never pass admin/owner cookies)");
  }
  const [, board, keyId] = key.split(".") as [string, string, string, string];
  return { url, key, board, keyId };
}

export function validateSporeCrewPassport(
  input: {
    url: string;
    token: string;
    agentId: string;
    box: string;
    privateKeyJwk: JsonWebKey;
    publicKeyJwk?: JsonWebKey;
  },
  options: { allowLocalhost?: boolean } = {},
): SporeCrewPassport {
  const url = normalizeEndpointUrl(input.url, Boolean(options.allowLocalhost));
  const token = input.token.trim();
  if (!SPORE_CREW_TOKEN_RE.test(token)) {
    throw new Error("SPORE_CREW_TOKEN must start with spk_ (never pass owner cookies or admin tokens)");
  }
  const agentId = input.agentId.trim();
  if (!agentId) {
    throw new Error("Spore agentId is required");
  }
  const box = input.box.trim().toLowerCase();
  if (!box || isProtectedMainTarget(box)) {
    throw new Error(`Spore crew passport box "${box || "(empty)"}" must target a scoped branch box, never main`);
  }
  if (!isValidEd25519PrivateJwk(input.privateKeyJwk)) {
    throw new Error("Spore crew passport requires a valid Ed25519 private key JWK");
  }
  return {
    url,
    token,
    agentId,
    box,
    signingKey: {
      agentId,
      privateKeyJwk: input.privateKeyJwk,
      publicKeyJwk: input.publicKeyJwk,
      box,
      createdAt: Date.now(),
    },
  };
}

export function buildBuilderWorkerLoopPrompt(spec: BuilderWorkerLoopSpec): string {
  return [
    `You are the my-ax builder worker (${spec.agentHandle}) operating across Blank (${spec.blankServer}) and Spore (${spec.sporeServer}).`,
    `Scoped work target: repo=${spec.repo}, branchBox=${spec.branchBox}. Never attempt writes or pushes to main.`,
    "Execute one complete task cycle with zero manual handoff:",
    `1. Call mcp__${spec.blankServer}__blank_snapshot to inspect ready tasks on the board.`,
    `2. Claim one ready task with mcp__${spec.blankServer}__blank_task_claim using your assigned worker identity.`,
    `3. Perform code edits and run a real verification test inside your scoped Spore branch box via mcp__${spec.sporeServer}__* tools so Spore emits a real commit sha and proof receipt hash.`,
    `4. Record a signed verdict with mcp__${spec.sporeServer}__record_verdict (the Worker signs the canonical Ed25519 payload automatically using your scoped passport).`,
    `5. Post progress with mcp__${spec.blankServer}__blank_reply if needed and finish with mcp__${spec.blankServer}__blank_task_complete including commit, command, passed, summary, and refs (repo, branch, sha, sporeBox, sporeReceiptId; my-ax auto-attaches agentLoopId, costUsd, inputTokens, outputTokens).`,
    "If no ready task exists, reply briefly that the board has no ready tasks and stop.",
  ].join("\n");
}

export interface BuilderLoopStepResult {
  claimedThreadId: string;
  refs: WorkRefs;
  verdictRecorded: boolean;
  completed: boolean;
}
