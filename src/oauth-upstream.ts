// One request to a connector's sign-in server, answered with JSON or with a sentence the user can act on.

const UPSTREAM_WAIT_MS = 15_000;

/** The other server let us down. The message is safe to show: it names the address and status, never a page body or a secret. */
export class OAuthUpstreamError extends Error {}

const short = (value: unknown, max: number) => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";

export async function requestOAuthJson(step: string, url: URL, init: RequestInit, waitMs = UPSTREAM_WAIT_MS): Promise<Record<string, unknown>> {
  const where = `${url.origin}${url.pathname}`;
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(waitMs) });
    text = await response.text();
  } catch (error) {
    const slow = error instanceof Error && error.name === "TimeoutError";
    throw new OAuthUpstreamError(`${step} failed: ${where} ${slow ? "did not answer in time" : "could not be reached"}.`);
  }
  let body: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
  } catch { /* an HTML page or nothing at all */ }
  if (!response.ok) {
    // OAuth servers explain a refusal in these two fields. Anything else, such as an HTML page, helps nobody.
    const why = [short(body?.error, 80), short(body?.error_description, 160)].filter(Boolean).join(": ");
    throw new OAuthUpstreamError(`${step} failed: ${where} returned HTTP ${response.status}${why ? ` (${why})` : ""}.`);
  }
  if (!body) throw new OAuthUpstreamError(`${step} failed: ${where} returned HTTP ${response.status} without the JSON a sign-in server should send.`);
  return body;
}
