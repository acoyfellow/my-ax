export const MAX_PROMPT_LINK_CHARS = 8_000;
export const LARGE_PASTE_THRESHOLD_BYTES = 32 * 1024;

const INVISIBLE_PROMPT_CHARS_RE =
  /[\u00AD\u034F\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]|\uDB40[\uDC00-\uDC7F]/g;

export interface SanitizedPromptResult {
  text: string;
  strippedCount: number;
  truncated: boolean;
}

export function stripInvisiblePromptChars(raw: string): SanitizedPromptResult {
  let strippedCount = 0;
  const cleaned = raw.replace(INVISIBLE_PROMPT_CHARS_RE, () => {
    strippedCount += 1;
    return "";
  });
  const chars = Array.from(cleaned);
  const truncated = chars.length > MAX_PROMPT_LINK_CHARS;
  const text = truncated ? chars.slice(0, MAX_PROMPT_LINK_CHARS).join("") : cleaned;
  return { text, strippedCount, truncated };
}

export interface ParsedPromptLink {
  prompt: string;
  strippedCount: number;
  truncated: boolean;
  model: string | null;
  repo: string | null;
  pr: string | null;
  isNewDraft: boolean;
  targetSessionId: string | null;
}

const SAFE_REF_RE = /^[a-zA-Z0-9._/:@#+-]{1,240}$/;

function sanitizeRefParam(value: string | null): string | null {
  if (!value) return null;
  const cleaned = stripInvisiblePromptChars(value).text.trim();
  if (!cleaned || !SAFE_REF_RE.test(cleaned)) return null;
  return cleaned;
}

export function parsePromptLink(href: string): ParsedPromptLink | null {
  let url: URL;
  try {
    url = new URL(href, "https://my-ax.invalid");
  } catch {
    return null;
  }
  const params = url.searchParams;
  const rawPrompt = params.get("prompt");
  const rawPr = params.get("pr");
  const rawRepo = params.get("repo");
  const rawModel = params.get("model");
  const isNewFlag = params.get("new") === "1" || url.pathname === "/new";

  if (rawPrompt === null && rawPr === null && !isNewFlag) return null;

  const repo = sanitizeRefParam(rawRepo);
  const pr = sanitizeRefParam(rawPr);
  const model = sanitizeRefParam(rawModel);
  const promptInput = rawPrompt ?? "";
  const sanitized = stripInvisiblePromptChars(promptInput);

  const prefixParts: string[] = [];
  if (repo) prefixParts.push(`Repo: ${repo}`);
  if (pr) prefixParts.push(`PR: ${pr}`);
  const combinedPrompt = prefixParts.length && sanitized.text.trim()
    ? `${prefixParts.join(" · ")}\n\n${sanitized.text}`
    : prefixParts.length
      ? `${prefixParts.join(" · ")}\n`
      : sanitized.text;

  if (!combinedPrompt.trim() && !isNewFlag) return null;

  const pathSessionMatch = /^\/s\/([^/?#]+)$/.exec(url.pathname);
  const targetSessionId = params.get("session")?.trim() || pathSessionMatch?.[1] || null;

  return {
    prompt: combinedPrompt,
    strippedCount: sanitized.strippedCount,
    truncated: sanitized.truncated,
    model,
    repo,
    pr,
    isNewDraft: isNewFlag && !targetSessionId,
    targetSessionId,
  };
}

export function stripPromptLinkParams(href: string): string {
  try {
    const url = new URL(href, "https://my-ax.invalid");
    for (const key of ["prompt", "model", "repo", "pr", "new"]) {
      url.searchParams.delete(key);
    }
    return url.pathname + url.search + url.hash;
  } catch {
    return "/";
  }
}

export function buildPromptLink(
  origin: string,
  options: { prompt: string; sessionId?: string | null; model?: string | null; repo?: string | null },
): string {
  const base = options.sessionId
    ? `${origin.replace(/\/$/, "")}/s/${encodeURIComponent(options.sessionId)}`
    : `${origin.replace(/\/$/, "")}/new`;
  const url = new URL(base);
  const clean = stripInvisiblePromptChars(options.prompt).text.trim();
  if (clean) url.searchParams.set("prompt", clean);
  if (options.model?.trim()) url.searchParams.set("model", options.model.trim());
  if (options.repo?.trim()) url.searchParams.set("repo", options.repo.trim());
  return url.toString();
}

export function isLargePasteText(text: string): boolean {
  if (!text) return false;
  return new TextEncoder().encode(text).byteLength >= LARGE_PASTE_THRESHOLD_BYTES;
}

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
