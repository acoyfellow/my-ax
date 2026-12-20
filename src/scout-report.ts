export interface ScoutFindingInput {
  id: string;
  title: string;
  severity: "high" | "medium" | "low";
  detail: string;
  actual?: string;
  expected?: string;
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
  sessionId?: string;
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
  for (const item of rawFindings.slice(0, 6)) {
    if (!item || typeof item !== "object") continue;
    const f = item as Record<string, unknown>;
    const id = cleanLine(f.id, 64);
    if (!VALID_ID_RE.test(id)) continue;
    const severity = f.severity === "high" || f.severity === "medium" || f.severity === "low" ? f.severity : "high";
    const title = cleanLine(f.title || id, 120);
    const detail = cleanLine(f.detail || f.actual || title, 320);
    findings.push({
      id,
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
  return report.findings
    .filter((f) => f.severity === "high")
    .map((finding) => {
      const detailKey = finding.id === "no_storage_write_storm"
        ? finding.detail.split("last key: ").pop()?.split(":")[0].slice(0, 48)
        : finding.detail.slice(0, 120);
      const fingerprint = shortFnv(`${finding.id}|${detailKey}`);
      return {
        title: `Scout caught ${finding.id}`,
        body: `${finding.detail} (v:${versionTag}${report.stateHash ? ` · #${report.stateHash}` : ""})`,
        href,
        dedupeKey: `scout:${versionTag}:${finding.id}:${fingerprint}`,
        ...(report.sessionId ? { sessionId: report.sessionId } : {}),
      };
    });
}
