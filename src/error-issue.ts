import type { Env } from "./types";
import { isTransientClientError } from "./transient-client-errors";
import { errorFingerprint, errorReportTitle, parseErrorReportInput } from "./error-report";

/** Keep an error report in the owner's own database, one row per fingerprint. It is never sent anywhere else. */
export async function saveOwnerErrorReport(
  env: Env,
  ownerEmail: string,
  raw: unknown,
): Promise<{ fingerprint: string; created: boolean } | { skipped: "transient" } | { error: string }> {
  const input = parseErrorReportInput(raw);
  if (!input) return { error: "invalid error report" };
  if (isTransientClientError(input.message)) return { skipped: "transient" };
  const fingerprint = await errorFingerprint(input);
  const owner = ownerEmail.toLowerCase();
  const recent = await env.DB.prepare(
    "SELECT 1 FROM error_issue_fingerprints WHERE owner_email = ? AND fingerprint = ? AND last_seen_at >= datetime('now', '-1 day')",
  ).bind(owner, fingerprint).first();
  await env.DB.prepare(
    `INSERT INTO error_issue_fingerprints(owner_email, fingerprint, issue_number, issue_url, report_json)
     VALUES (?, ?, 0, '', ?)
     ON CONFLICT(owner_email, fingerprint) DO UPDATE SET report_json = excluded.report_json, last_seen_at = datetime('now')`,
  ).bind(owner, fingerprint, JSON.stringify(input)).run();
  if (recent) return { fingerprint, created: false };
  await import("./routes/desk").then((mod) => mod.ownerDeskUpsert(env, ownerEmail, {
    id: `error-${fingerprint}`,
    title: errorReportTitle(input),
    body: `${input.origin} ${input.message}`.slice(0, 800),
    status: "pending",
  })).catch(() => undefined);
  return { fingerprint, created: true };
}

export async function reportServerChatError(
  env: Env,
  ownerEmail: string,
  sessionId: string,
  error: unknown,
): Promise<void> {
  const err = error instanceof Error ? error : new Error(String(error));
  const cause = err.cause instanceof Error ? err.cause.message : typeof err.cause === "string" ? err.cause : undefined;
  await saveOwnerErrorReport(env, ownerEmail, {
    origin: "server",
    message: err.message,
    stack: err.stack,
    cause,
    sessionId,
    versionId: env.CF_VERSION_METADATA?.id,
  }).catch((reportError) => {
    console.error("error_report_failed", { sessionId, err: String(reportError) });
  });
}
