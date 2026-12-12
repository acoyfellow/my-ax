export interface WorkRefs {
  repo?: string;
  branch?: string;
  sha?: string;
  sporeBox?: string;
  sporeReceiptId?: string;
  agentLoopId?: string;
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
}

export interface SessionUsageTotals {
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
}

const BLANK_REF_TOOLS = new Set([
  "blank_reply",
  "blank_task_complete",
  "blank_task_create",
]);

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function finiteNonNegative(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  return value;
}

function parseJsonCandidate(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced?.[1]) {
      try {
        const parsed = JSON.parse(fenced[1].trim());
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

function nestedRecord(root: Record<string, unknown>, key: string): Record<string, unknown> | null {
  const value = root[key];
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function pickString(sources: Array<Record<string, unknown> | null>, keys: readonly string[]): string | undefined {
  for (const source of sources) {
    if (!source) continue;
    for (const key of keys) {
      const value = nonEmptyString(source[key]);
      if (value) return value;
    }
  }
  return undefined;
}

export function sanitizeWorkRefs(input: unknown): WorkRefs {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const rec = input as Record<string, unknown>;
  const out: WorkRefs = {};
  const repo = nonEmptyString(rec.repo);
  const branch = nonEmptyString(rec.branch);
  const sha = nonEmptyString(rec.sha);
  const sporeBox = nonEmptyString(rec.sporeBox);
  const sporeReceiptId = nonEmptyString(rec.sporeReceiptId);
  const agentLoopId = nonEmptyString(rec.agentLoopId);
  const costUsd = finiteNonNegative(rec.costUsd);
  const inputTokens = finiteNonNegative(rec.inputTokens);
  const outputTokens = finiteNonNegative(rec.outputTokens);
  if (repo) out.repo = repo;
  if (branch) out.branch = branch;
  if (sha) out.sha = sha;
  if (sporeBox) out.sporeBox = sporeBox;
  if (sporeReceiptId) out.sporeReceiptId = sporeReceiptId;
  if (agentLoopId) out.agentLoopId = agentLoopId;
  if (costUsd !== undefined) out.costUsd = Number(costUsd.toFixed(6));
  if (inputTokens !== undefined) out.inputTokens = Math.round(inputTokens);
  if (outputTokens !== undefined) out.outputTokens = Math.round(outputTokens);
  return out;
}

export function mergeWorkRefs(base: WorkRefs | undefined, overlay: WorkRefs | undefined): WorkRefs {
  return sanitizeWorkRefs({ ...(base ?? {}), ...(overlay ?? {}) });
}

export function isBlankRefTargetTool(toolName: string): boolean {
  return BLANK_REF_TOOLS.has(toolName.trim());
}

export function extractWorkRefsFromToolResult(
  toolName: string,
  args: Record<string, unknown>,
  rawResult: string,
): Partial<WorkRefs> {
  if (isBlankRefTargetTool(toolName)) return {};
  const parsed = parseJsonCandidate(rawResult);
  const sources: Array<Record<string, unknown> | null> = [
    parsed,
    parsed ? nestedRecord(parsed, "receipt") : null,
    parsed ? nestedRecord(parsed, "verdict") : null,
    parsed ? nestedRecord(parsed, "result") : null,
    parsed ? nestedRecord(parsed, "refs") : null,
    args,
  ];
  const repo = pickString(sources, ["repo", "repository", "repoName", "repo_name"]);
  const branch = pickString(sources, ["branch", "headRef", "head_ref", "branchName"]);
  const sha = pickString(sources, ["sha", "fullSha", "full_sha", "headSha", "head_sha", "commit"]);
  const sporeBox = pickString(sources, ["sporeBox", "spore_box", "box", "boxName", "box_name"]);
  const sporeReceiptId = pickString(sources, [
    "sporeReceiptId",
    "spore_receipt_id",
    "receiptId",
    "receipt_id",
    "serverReceiptHash",
    "server_receipt_hash",
    "receiptHash",
    "receipt_hash",
    "entryHash",
    "entry_hash",
  ]);
  return sanitizeWorkRefs({ repo, branch, sha, sporeBox, sporeReceiptId });
}

export async function querySessionUsageForRefs(
  db: Pick<D1Database, "prepare">,
  ownerEmail: string,
  sessionId: string,
): Promise<SessionUsageTotals> {
  const email = ownerEmail.trim().toLowerCase();
  const chatId = sessionId.trim();
  if (!email || !chatId) return {};
  try {
    const childRows = await db
      .prepare("SELECT id FROM sessions WHERE parent_id = ? AND owner_email = ?")
      .bind(chatId, email)
      .all<{ id: string }>()
      .catch(() => ({ results: [] as Array<{ id: string }> }));
    const ids = [chatId, ...(childRows.results ?? []).map((row) => row.id).filter(Boolean)];
    const placeholders = ids.map(() => "?").join(", ");
    const row = await db
      .prepare(
        `SELECT
          COALESCE(SUM(COALESCE(cost_usd, 0)), 0) AS cost_usd,
          COALESCE(SUM(COALESCE(input_tokens, 0)), 0) AS input_tokens,
          COALESCE(SUM(COALESCE(output_tokens, 0)), 0) AS output_tokens
        FROM pi_spans
        WHERE owner_email = ? AND chat_id IN (${placeholders})`,
      )
      .bind(email, ...ids)
      .first<{ cost_usd: number | null; input_tokens: number | null; output_tokens: number | null }>();
    if (!row) return {};
    const out: SessionUsageTotals = {};
    if (typeof row.cost_usd === "number" && Number.isFinite(row.cost_usd)) {
      out.costUsd = Number(row.cost_usd.toFixed(6));
    }
    if (typeof row.input_tokens === "number" && Number.isFinite(row.input_tokens)) {
      out.inputTokens = Math.round(row.input_tokens);
    }
    if (typeof row.output_tokens === "number" && Number.isFinite(row.output_tokens)) {
      out.outputTokens = Math.round(row.output_tokens);
    }
    return out;
  } catch {
    return {};
  }
}

export function enrichBlankToolArgs(params: {
  toolName: string;
  args: Record<string, unknown>;
  capturedRefs?: WorkRefs;
  agentLoopId: string;
  usage?: SessionUsageTotals;
}): Record<string, unknown> {
  if (!isBlankRefTargetTool(params.toolName)) return params.args;
  const explicitRefs = sanitizeWorkRefs(params.args.refs);
  const receiptObj =
    params.args.receipt && typeof params.args.receipt === "object" && !Array.isArray(params.args.receipt)
      ? (params.args.receipt as Record<string, unknown>)
      : null;
  const receiptSha = receiptObj ? nonEmptyString(receiptObj.commit) : undefined;
  const merged = sanitizeWorkRefs({
    ...(params.capturedRefs ?? {}),
    ...(receiptSha ? { sha: receiptSha } : {}),
    ...explicitRefs,
    agentLoopId: params.agentLoopId.trim(),
    ...(params.usage?.costUsd !== undefined ? { costUsd: params.usage.costUsd } : {}),
    ...(params.usage?.inputTokens !== undefined ? { inputTokens: params.usage.inputTokens } : {}),
    ...(params.usage?.outputTokens !== undefined ? { outputTokens: params.usage.outputTokens } : {}),
  });
  return {
    ...params.args,
    refs: merged,
  };
}
