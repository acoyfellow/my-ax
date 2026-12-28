export interface ScoutFindingInput {
  id: string;
  title: string;
  severity: "high" | "medium" | "low";
  detail: string;
  actual?: string;
  expected?: string;
  count: number;
}

export interface ParsedScoutReport {
  gitSha: string;
  pathname: string;
  search: string;
  sessionId: string | null;
  stateHash: string;
  findings: ScoutFindingInput[];
}

export interface ScoutAttentionPayload {
  title: string;
  body: string;
  href: string;
  dedupeKey: string;
  count: number;
  sessionId?: string;
}

const APP_PATH_RE = /^\/p\/([a-z0-9][a-z0-9-]{0,63})(?:\/live)?(?=\/|$)/i;
// A browser's list of failures. Text inside one error may hold "; " too, so split
// only where the next failure visibly begins.
const NEXT_PROBLEM_RE = /; (?=(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS) \S+ -> |(?:console|window|rejection): )/;
const REQUEST_RE = /^([A-Z]+) (\S+) -> (\w+)$/;
const ID_SEGMENT_RE = /\/(?:[0-9a-f]{8}-[0-9a-f-]{27,}|[0-9a-f]{16,}|[a-z]+_[0-9a-f]{8,}|\d+)(?=\/|$)/gi;

export function scoutAppSlug(pathname: string): string | null {
  return APP_PATH_RE.exec(pathname)?.[1].toLowerCase() ?? null;
}

function normalizeProblem(detail: string, app: string | null): string {
  const request = REQUEST_RE.exec(detail);
  if (!request) return detail;
  let path = request[2].split("?")[0].replace(ID_SEGMENT_RE, "/:id");
  if (app && scoutAppSlug(path) === app) path = path.replace(APP_PATH_RE, "") || "/";
  return `${request[1]} ${path} -> ${request[3]}`;
}

const VALID_ID_RE = /^[a-z0-9_.:-]{2,64}$/i;
const SESSION_ID_RE = /^[a-z0-9-]{8,64}$/i;

function cleanLine(value: unknown, max: number): string {
  return String(value ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
}

function shortFnv(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function safeRelativeHref(pathname: string, search: string): string {
  const path = pathname.startsWith("/") && !pathname.startsWith("//") && !pathname.startsWith("/\\") ? pathname : "/";
  const query = search.startsWith("?") ? search.slice(0, 200) : "";
  return `${path.slice(0, 160)}${query}`;
}

export function parseScoutReport(raw: unknown): ParsedScoutReport | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const rawFindings = Array.isArray(obj.findings) ? obj.findings : [];
  const findings: ScoutFindingInput[] = [];
  for (const item of rawFindings.slice(0, 12)) {
    if (!item || typeof item !== "object") continue;
    const f = item as Record<string, unknown>;
    const id = cleanLine(f.id, 64);
    if (!VALID_ID_RE.test(id)) continue;
    const severity = f.severity === "high" || f.severity === "medium" || f.severity === "low" ? f.severity : "high";
    const title = cleanLine(f.title || id, 120);
    const detail = cleanLine(f.detail || f.actual || title, 320);
    const count = Math.min(10_000, Math.max(1, Math.floor(Number(f.count) || 1)));
    findings.push({
      id,
      count,
      title,
      severity,
      detail,
      ...(typeof f.actual === "string" ? { actual: cleanLine(f.actual, 160) } : {}),
      ...(typeof f.expected === "string" ? { expected: cleanLine(f.expected, 160) } : {}),
    });
  }
  if (findings.length === 0) return null;

  const gitSha = cleanLine(obj.gitSha || "unknown", 40) || "unknown";
  const pathname = cleanLine(obj.pathname || "/", 160) || "/";
  const search = cleanLine(obj.search || "", 200);
  const stateHash = cleanLine(obj.stateHash || "", 32);
  let sessionId: string | null = null;
  if (search) {
    try {
      const candidate = new URLSearchParams(search).get("session")?.trim() ?? "";
      if (SESSION_ID_RE.test(candidate)) sessionId = candidate;
    } catch {}
  }

  return { gitSha, pathname, search, sessionId, stateHash, findings };
}

export function buildScoutAttentionPayloads(report: ParsedScoutReport): ScoutAttentionPayload[] {
  const href = safeRelativeHref(report.pathname, report.search);
  const versionTag = report.gitSha.slice(0, 12);
  const app = scoutAppSlug(report.pathname);
  const payloads = new Map<string, ScoutAttentionPayload>();
  for (const finding of report.findings) {
    if (finding.severity !== "high") continue;
    for (const part of finding.detail.split(NEXT_PROBLEM_RE)) {
      const detail = normalizeProblem(part, app);
      const detailKey = finding.id === "no_storage_write_storm"
        ? detail.split("last key: ").pop()?.split(":")[0].slice(0, 48)
        : detail.slice(0, 160);
      const dedupeKey = `scout:${versionTag}:${finding.id}:${shortFnv(`${app ?? ""}|${finding.id}|${detailKey}`)}`;
      const known = payloads.get(dedupeKey);
      if (known) {
        known.count += finding.count;
        continue;
      }
      payloads.set(dedupeKey, {
        title: `Scout caught ${finding.id}${app ? ` in ${app}` : ""}`,
        body: `${app ? `${app}: ` : ""}${detail.slice(0, 140)} (v:${versionTag}${report.stateHash ? ` · #${report.stateHash}` : ""})`,
        href,
        dedupeKey,
        count: finding.count,
        ...(report.sessionId ? { sessionId: report.sessionId } : {}),
      });
    }
  }
  return [...payloads.values()];
}

export function withScoutCount(body: string, count: number): string {
  return count > 1 ? `${count}× ${body}`.slice(0, 200) : body;
}

export function addScoutCount(storedBody: string, more: number): string {
  const known = /^(\d+)× /.exec(storedBody);
  return withScoutCount(known ? storedBody.slice(known[0].length) : storedBody, Number(known?.[1] ?? 1) + more);
}
