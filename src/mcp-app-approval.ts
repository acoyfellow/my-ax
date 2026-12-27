const PREFIX = "mcp-app-approval:";
const TTL_MS = 10 * 60_000;

type Approval = { call: string; expires: number };
export type ApprovalKv = {
  get<T>(key: string): T | undefined;
  put(key: string, value: unknown): void;
  delete(key: string): unknown;
  list<T>(options: { prefix: string }): Iterable<[string, T]>;
};

/**
 * An approval is an id this server made for one exact call. It works once, for
 * ten minutes. Returns null when approved, else a new id for the owner to approve.
 */
export function checkMcpAppApproval(kv: ApprovalKv, call: string, approvalId: string | null, now = Date.now()): string | null {
  const key = `${PREFIX}${approvalId}`;
  const saved = approvalId ? kv.get<Approval>(key) : undefined;
  if (saved) kv.delete(key);
  if (saved && saved.expires > now && saved.call === call) return null;
  for (const [old, approval] of [...kv.list<Approval>({ prefix: PREFIX })]) if (approval.expires <= now) kv.delete(old);
  const next = crypto.randomUUID();
  kv.put(`${PREFIX}${next}`, { call, expires: now + TTL_MS } satisfies Approval);
  return next;
}
