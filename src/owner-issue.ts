import type { Env } from "./types";

/** Read an issue from the repo this deploy uses, only when the repo's owner wrote it. Anyone can open an issue on a public repo. */
export async function readOwnerIssue(env: Env, number: number): Promise<{ ok: true; title: string } | { ok: false; error: string }> {
  const repo = env.GITHUB_REPO?.trim() || "acoyfellow/my-ax";
  const token = env.GITHUB_TOKEN?.trim();
  // A moved issue redirects to another repo; manual makes that a refusal.
  const response = await fetch(`https://api.github.com/repos/${repo}/issues/${number}`, {
    redirect: "manual",
    headers: { accept: "application/vnd.github+json", "user-agent": "my-ax", ...(token ? { authorization: `Bearer ${token}` } : {}) },
  }).catch(() => null);
  const issue = response?.ok ? await response.json<{ title?: unknown; user?: { login?: unknown } | null }>().catch(() => null) : null;
  if (!issue || typeof issue.title !== "string") return { ok: false, error: `Issue #${number} could not be read, so its author is unknown.` };
  const author = typeof issue.user?.login === "string" ? issue.user.login.toLowerCase() : "";
  if (!author || author !== repo.split("/")[0].toLowerCase()) return { ok: false, error: `Issue #${number} was not written by the repo owner. Ask the owner before working on it.` };
  return { ok: true, title: issue.title };
}
