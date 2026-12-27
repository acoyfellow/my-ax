import { withRetry } from "./rpc/retry";

const TRANSIENT_D1 = /D1 DB is overloaded|D1 DB exceeded its CPU time limit and was reset|D1 DB storage operation exceeded timeout|D1 DB reset because its code was updated|Network connection lost|storage caused object to be reset|Cannot resolve D1 DB due to transient issue|D1 read \w+ timed out/i;

export function isTransientD1Error(error: unknown): boolean {
  return TRANSIENT_D1.test(error instanceof Error ? error.message : String(error));
}

// For small indexed SELECTs only. Never wrap a write, or a query heavy enough to
// have caused the overload: repeating that one would keep the database down.
export async function readD1<T>(op: string, start: () => Promise<T>, timing: { baseBackoffMs?: number; maxBackoffMs?: number; random?: () => number } = {}): Promise<T> {
  const random = timing.random ?? Math.random;
  const outcome = await withRetry<T>({
    op: `d1.${op}`,
    start,
    timeoutMs: 30_000,
    budgetMs: 35_000,
    maxAttempts: 3,
    baseBackoffMs: timing.baseBackoffMs ?? 500,
    maxBackoffMs: timing.maxBackoffMs ?? 1_500,
    random: () => 0.5 + random() / 2,
    isRetryable: isTransientD1Error,
  });
  if (outcome.ok) return outcome.value;
  throw outcome.error ?? new Error(`D1 read ${op} timed out`);
}
