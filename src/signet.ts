/**
 * Signet — Zero-Secret GitHub Outbound Broker for Cloudflare Sandbox SDK (@cloudflare/sandbox 0.12.x+).
 *
 * Stamps auth at the gate (inside the trusted Worker ContainerProxy) so the sandbox
 * container NEVER holds a real GITHUB_TOKEN / GH_TOKEN.
 *
 * Security guarantees:
 * 1. Fail-closed host, scheme, and path validation (blocks SSRF, userinfo, path traversal).
 * 2. Strict per-chat repo allowlist (`owner/repo` or `owner/*`, case-insensitive).
 * 3. Mode-enforced verb & route policy (`readonly` | `work` | `full`).
 * 4. Repo deletion, transfer, and account-admin mutations are ALWAYS denied by default.
 * 5. Git Smart HTTP `git-receive-pack` pkt-line inspection blocks pushes/deletes to protected branches in `work` mode.
 * 6. Strips any sandbox-supplied Authorization/Cookie headers; injects real token only on ALLOW.
 * 7. Scrubs accidental upstream reflection of the real token (raw, base64, URL-encoded) from responses.
 */

export const SIGNET_GITHUB_HOSTS = Object.freeze([
  "api.github.com",
  "github.com",
  "uploads.github.com",
  "raw.githubusercontent.com",
] as const);

export type SignetGitHubHost = (typeof SIGNET_GITHUB_HOSTS)[number];

/**
 * Non-secret placeholder placed in sandbox `GH_TOKEN` so `gh` CLI proceeds to make
 * HTTPS requests instead of aborting with "please run gh auth login".
 * Signet strips this header and stamps the real token only for allowed requests.
 */
export const SIGNET_PLACEHOLDER_TOKEN = "signet_broker_placeholder_not_a_real_token";

export type SignetMode = "readonly" | "work" | "full";

export interface SignetPolicy {
  /** Allowlisted repos: "owner/repo" or "owner/*". Empty = deny all repo requests (fail closed). */
  allowedRepos: string[];
  /** Matches my-ax ChatToolMode semantics. Default: "work". */
  mode?: SignetMode;
  /** Default false. Even in "full" mode, repo deletion is blocked unless explicitly true. */
  allowRepoDeletion?: boolean;
  /** Branches protected from git-receive-pack push/delete and REST ref delete in "work" mode. */
  protectedBranches?: string[];
  /** Allow GET /user and GET /rate_limit so `gh auth status` works. Default true. */
  allowReadUserProfile?: boolean;
  /** Optional chat/session id for audit correlation. */
  sessionId?: string;
}

export interface SignetDecisionAllow {
  allow: true;
  host: SignetGitHubHost;
  repo: string | null;
  action: string;
  authKind: "bearer" | "basic-git";
  refs?: string[];
}

export interface SignetDecisionDeny {
  allow: false;
  status: 400 | 403;
  rule: string;
  reason: string;
  host?: string;
  repo?: string | null;
}

export type SignetDecision = SignetDecisionAllow | SignetDecisionDeny;

export interface SignetAuditEntry {
  ts: number;
  sessionId: string;
  method: string;
  host: string;
  path: string;
  repo: string | null;
  decision: "ALLOW" | "DENY";
  rule: string;
  status: number;
  redactedCount?: number;
}

const DEFAULT_PROTECTED_BRANCHES = ["main", "master"];

const DANGEROUS_REPO_SUBPATHS = new Set([
  "hooks",
  "keys",
  "collaborators",
  "invitations",
  "transfer",
  "rulesets",
  "environments",
  "secret-scanning",
  "code-scanning",
  "dependabot",
  "vulnerability-alerts",
  "automated-security-fixes",
  "private-vulnerability-reporting",
  "pages",
]);

const DANGEROUS_GRAPHQL_MUTATIONS = [
  "deleteRepository",
  "transferRepository",
  "archiveRepository",
  "unarchiveRepository",
  "updateRepository",
  "deleteBranchProtectionRule",
  "updateBranchProtectionRule",
  "createDeployKey",
  "deleteDeployKey",
  "deleteRef",
  "createRepository",
];

const REPO_SEGMENT_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const REPO_PATTERN_RE = /^[A-Za-z0-9_.-]{1,100}\/(?:\*|[A-Za-z0-9_.-]{1,100})$/;

function isAllowedHost(hostname: string): hostname is SignetGitHubHost {
  return (SIGNET_GITHUB_HOSTS as readonly string[]).includes(hostname.toLowerCase());
}

export function matchRepoAllowlist(repo: string, allowedRepos: readonly string[]): boolean {
  const cleanRepo = repo.trim().toLowerCase();
  const slash = cleanRepo.indexOf("/");
  if (slash <= 0 || slash === cleanRepo.length - 1) return false;
  const owner = cleanRepo.slice(0, slash);
  for (const rawPattern of allowedRepos) {
    const pattern = rawPattern.trim().toLowerCase();
    if (!pattern) continue;
    if (pattern === cleanRepo) return true;
    if (pattern.endsWith("/*") && pattern.slice(0, -2) === owner) return true;
  }
  return false;
}

/**
 * Extract normalized GitHub repo patterns (`owner/repo` or `owner/*`) from chat policy scope strings
 * or comma-separated env config (e.g. "acoyfellow/hand", "https://github.com/acoyfellow/my-ax", "acoyfellow/*").
 */
export function extractAllowedReposFromScope(scope: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of scope) {
    const trimmed = String(raw ?? "").trim();
    if (!trimmed) continue;
    let candidate = trimmed;
    const ghUrl = /^https?:\/\/github\.com\/([^/\s?#]+)\/([^/\s?#]+?)(?:\.git)?(?:\/.*)?$/i.exec(trimmed);
    if (ghUrl) {
      candidate = `${ghUrl[1]}/${ghUrl[2]}`;
    } else if (trimmed.toLowerCase().startsWith("github.com/")) {
      const parts = trimmed.slice("github.com/".length).split("/").filter(Boolean);
      if (parts.length >= 2) candidate = `${parts[0]}/${parts[1]!.replace(/\.git$/i, "")}`;
    } else if (trimmed.toLowerCase().startsWith("repo:")) {
      candidate = trimmed.slice(5).trim().replace(/\.git$/i, "");
    } else {
      candidate = trimmed.replace(/\.git$/i, "");
    }
    if (!REPO_PATTERN_RE.test(candidate)) continue;
    const lower = candidate.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      out.push(lower);
    }
  }
  return out;
}

/**
 * Monotonic intersection of repo allowlists: a child can never widen beyond its parent.
 */
export function intersectAllowedRepos(parentRepos: readonly string[], childRepos: readonly string[]): string[] {
  if (parentRepos.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const rawChild of childRepos) {
    const c = rawChild.trim().toLowerCase();
    if (!REPO_PATTERN_RE.test(c)) continue;
    let allowed = false;
    if (c.endsWith("/*")) {
      const owner = c.slice(0, -2);
      allowed = parentRepos.some((p) => p.trim().toLowerCase() === `${owner}/*`);
    } else {
      allowed = matchRepoAllowlist(c, parentRepos);
    }
    if (allowed && !seen.has(c)) {
      seen.add(c);
      out.push(c);
    }
  }
  return out;
}

function hasPathSmuggling(rawPathname: string, rawUrl: string): boolean {
  const afterScheme = rawUrl.replace(/^https?:\/\/[^/?#]*/i, "").split(/[?#]/)[0] ?? "";
  if (
    afterScheme.includes("/../") ||
    afterScheme.endsWith("/..") ||
    afterScheme.includes("/./") ||
    afterScheme.includes("//")
  ) {
    return true;
  }
  if (rawPathname.includes("\\") || rawPathname.includes("\0") || rawPathname.includes("//")) {
    return true;
  }
  const lower = rawUrl.toLowerCase();
  if (
    lower.includes("%2e") ||
    lower.includes("%2f") ||
    lower.includes("%5c") ||
    lower.includes("%00")
  ) {
    return true;
  }
  const segments = rawPathname.split("/");
  for (const seg of segments) {
    if (seg === "." || seg === "..") return true;
  }
  return false;
}

export function parseGitReceivePackRefs(body: Uint8Array): { ok: true; refs: string[] } | { ok: false; reason: string } {
  if (!body || body.length < 4) {
    return { ok: false, reason: "Empty or truncated git-receive-pack body" };
  }
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const refs: string[] = [];
  let offset = 0;
  let packets = 0;

  while (offset + 4 <= body.length && packets < 2048) {
    const lenHex = decoder.decode(body.subarray(offset, offset + 4));
    if (!/^[0-9a-fA-F]{4}$/.test(lenHex)) {
      return { ok: false, reason: "Invalid pkt-line length header" };
    }
    const len = parseInt(lenHex, 16);
    if (len === 0) {
      return { ok: true, refs };
    }
    if (len < 4 || offset + len > body.length) {
      return { ok: false, reason: "Truncated pkt-line packet" };
    }
    const payload = decoder.decode(body.subarray(offset + 4, offset + len));
    const nul = payload.indexOf("\0");
    const cmdLine = (nul >= 0 ? payload.slice(0, nul) : payload).trim();
    const parts = cmdLine.split(" ");
    if (parts.length < 3 || !/^[0-9a-f]{40,64}$/i.test(parts[0]!) || !/^[0-9a-f]{40,64}$/i.test(parts[1]!)) {
      return { ok: false, reason: "Malformed git-receive-pack ref command" };
    }
    refs.push(parts[2]!);
    offset += len;
    packets += 1;
  }
  return { ok: false, reason: "Missing flush-pkt in git-receive-pack body" };
}

function isProtectedRef(ref: string, protectedBranches: readonly string[]): boolean {
  const clean = ref.trim();
  const branch = clean.startsWith("refs/heads/") ? clean.slice("refs/heads/".length) : clean;
  return protectedBranches.some((b) => b.toLowerCase() === branch.toLowerCase());
}

function normalizeRepoPair(owner: string, rawRepo: string, stripGitSuffix = false): string | null {
  const repo = stripGitSuffix && rawRepo.endsWith(".git") ? rawRepo.slice(0, -4) : rawRepo;
  if (!REPO_SEGMENT_RE.test(owner) || !REPO_SEGMENT_RE.test(repo)) return null;
  if (owner === "." || owner === ".." || repo === "." || repo === "..") return null;
  return `${owner}/${repo}`;
}

export async function maybeGunzip(bytes: Uint8Array, contentEncoding: string | null): Promise<Uint8Array | null> {
  if (!contentEncoding || !contentEncoding.toLowerCase().includes("gzip")) return bytes;
  if (typeof DecompressionStream !== "function") return null;
  try {
    const ds = new DecompressionStream("gzip");
    const writer = ds.writable.getWriter();
    await writer.write(bytes as unknown as BufferSource);
    await writer.close();
    const out = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(out);
  } catch {
    return null;
  }
}

export function evaluateSignetRequest(
  request: Pick<Request, "method" | "url" | "headers">,
  policy: SignetPolicy,
  options: { bodyBytes?: Uint8Array | null; allowHttpForLocalTest?: boolean } = {},
): SignetDecision {
  const mode: SignetMode = policy.mode ?? "work";
  const allowRepoDeletion = policy.allowRepoDeletion === true;
  const protectedBranches = policy.protectedBranches?.length ? policy.protectedBranches : DEFAULT_PROTECTED_BRANCHES;
  const allowReadUserProfile = policy.allowReadUserProfile !== false;
  const method = request.method.toUpperCase();

  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return { allow: false, status: 400, rule: "invalid-url", reason: "Malformed request URL." };
  }

  if (url.username || url.password) {
    return { allow: false, status: 403, rule: "userinfo-blocked", reason: "URLs with embedded credentials are not allowed." };
  }

  const validScheme = url.protocol === "https:" || (options.allowHttpForLocalTest === true && url.protocol === "http:");
  if (!validScheme) {
    return { allow: false, status: 403, rule: "scheme-blocked", reason: `Unsupported protocol: ${url.protocol}` };
  }

  const host = url.hostname.toLowerCase();
  if (!isAllowedHost(host)) {
    return { allow: false, status: 403, rule: "host-blocked", reason: `Host '${host}' is not an allowlisted GitHub host.`, host };
  }

  if (hasPathSmuggling(url.pathname, request.url)) {
    return { allow: false, status: 403, rule: "path-smuggling", reason: "Path traversal or encoded slash sequences are blocked.", host };
  }

  const segments = url.pathname.split("/").filter(Boolean);

  if (host === "github.com") {
    if (segments.length < 3) {
      return { allow: false, status: 403, rule: "git-route-blocked", reason: "Only repository Git HTTP and archive routes are allowed on github.com.", host };
    }
    const repo = normalizeRepoPair(segments[0]!, segments[1]!, true);
    if (!repo) {
      return { allow: false, status: 403, rule: "invalid-repo", reason: "Invalid owner/repo path.", host };
    }
    if (!matchRepoAllowlist(repo, policy.allowedRepos)) {
      return { allow: false, status: 403, rule: "repo-not-allowed", reason: `Repository '${repo}' is not in this chat's allowlist.`, host, repo };
    }

    const tail = segments.slice(2).join("/");

    if (method === "GET" && tail === "info/refs") {
      const service = url.searchParams.get("service") ?? "";
      if (service === "git-upload-pack") {
        return { allow: true, host, repo, action: "git.read", authKind: "basic-git" };
      }
      if (service === "git-receive-pack") {
        if (mode === "readonly") {
          return { allow: false, status: 403, rule: "readonly-git-push-blocked", reason: "Git push is blocked in readonly mode.", host, repo };
        }
        return { allow: true, host, repo, action: "git.push.discover", authKind: "basic-git" };
      }
      return { allow: false, status: 403, rule: "git-service-blocked", reason: `Unsupported git service '${service}'.`, host, repo };
    }

    if (method === "POST" && tail === "git-upload-pack") {
      return { allow: true, host, repo, action: "git.upload-pack", authKind: "basic-git" };
    }

    if (method === "POST" && tail === "git-receive-pack") {
      if (mode === "readonly") {
        return { allow: false, status: 403, rule: "readonly-git-push-blocked", reason: "Git push is blocked in readonly mode.", host, repo };
      }
      if (mode === "work") {
        if (!options.bodyBytes) {
          return { allow: false, status: 403, rule: "git-push-uninspected", reason: "Unable to inspect git-receive-pack ref updates in work mode.", host, repo };
        }
        const parsed = parseGitReceivePackRefs(options.bodyBytes);
        if (!parsed.ok) {
          return { allow: false, status: 403, rule: "git-push-parse-failed", reason: `Blocked unparseable git push in work mode: ${parsed.reason}`, host, repo };
        }
        const blockedRef = parsed.refs.find((r) => isProtectedRef(r, protectedBranches));
        if (blockedRef) {
          return {
            allow: false,
            status: 403,
            rule: "protected-branch-blocked",
            reason: `Push to protected ref '${blockedRef}' is blocked in work mode.`,
            host,
            repo,
          };
        }
        return { allow: true, host, repo, action: "git.receive-pack", authKind: "basic-git", refs: parsed.refs };
      }
      return { allow: true, host, repo, action: "git.receive-pack", authKind: "basic-git" };
    }

    if ((method === "GET" || method === "HEAD") && (segments[2] === "archive" || segments[2] === "releases")) {
      return { allow: true, host, repo, action: "git.download", authKind: "basic-git" };
    }

    return { allow: false, status: 403, rule: "git-route-blocked", reason: `Route '${method} /${segments.join("/")}' is not allowed on github.com.`, host, repo };
  }

  if (host === "raw.githubusercontent.com") {
    if (method !== "GET" && method !== "HEAD") {
      return { allow: false, status: 403, rule: "raw-write-blocked", reason: "raw.githubusercontent.com only permits GET/HEAD.", host };
    }
    if (segments.length < 3) {
      return { allow: false, status: 403, rule: "invalid-repo", reason: "Invalid raw.githubusercontent.com path.", host };
    }
    const repo = normalizeRepoPair(segments[0]!, segments[1]!);
    if (!repo || !matchRepoAllowlist(repo, policy.allowedRepos)) {
      return { allow: false, status: 403, rule: "repo-not-allowed", reason: `Repository '${repo ?? "unknown"}' is not in this chat's allowlist.`, host, repo };
    }
    return { allow: true, host, repo, action: "raw.read", authKind: "bearer" };
  }

  if (host === "uploads.github.com") {
    if (mode === "readonly") {
      return { allow: false, status: 403, rule: "readonly-write-blocked", reason: "Uploads are blocked in readonly mode.", host };
    }
    if (method === "POST" && segments[0] === "repos" && segments.length >= 5 && segments[3] === "releases") {
      const repo = normalizeRepoPair(segments[1]!, segments[2]!);
      if (!repo || !matchRepoAllowlist(repo, policy.allowedRepos)) {
        return { allow: false, status: 403, rule: "repo-not-allowed", reason: `Repository '${repo ?? "unknown"}' is not in this chat's allowlist.`, host, repo };
      }
      return { allow: true, host, repo, action: "release.upload", authKind: "bearer" };
    }
    return { allow: false, status: 403, rule: "uploads-route-blocked", reason: "Only release asset uploads for allowlisted repos are permitted.", host };
  }

  if (host === "api.github.com") {
    const isReadMethod = method === "GET" || method === "HEAD";

    if (isReadMethod && (url.pathname === "/user" || url.pathname === "/rate_limit" || url.pathname === "/meta" || url.pathname === "/octocat")) {
      if (url.pathname === "/user" && !allowReadUserProfile) {
        return { allow: false, status: 403, rule: "user-profile-blocked", reason: "Reading /user is disabled by policy.", host };
      }
      return { allow: true, host, repo: null, action: "api.meta.read", authKind: "bearer" };
    }

    if (
      segments[0] === "user" ||
      segments[0] === "users" ||
      segments[0] === "orgs" ||
      segments[0] === "applications" ||
      segments[0] === "authorizations" ||
      segments[0] === "gists"
    ) {
      return {
        allow: false,
        status: 403,
        rule: "account-admin-blocked",
        reason: `Route '${method} ${url.pathname}' is outside repository scope and blocked by Signet.`,
        host,
      };
    }

    if (method === "POST" && url.pathname === "/graphql") {
      if (!options.bodyBytes) {
        return { allow: false, status: 403, rule: "graphql-uninspected", reason: "GraphQL requests must include an inspectable JSON body.", host };
      }
      let parsed: { query?: unknown; variables?: Record<string, unknown> };
      try {
        parsed = JSON.parse(new TextDecoder().decode(options.bodyBytes));
      } catch {
        return { allow: false, status: 400, rule: "graphql-invalid-json", reason: "Invalid GraphQL JSON payload.", host };
      }
      const query = typeof parsed?.query === "string" ? parsed.query : "";
      if (!query.trim()) {
        return { allow: false, status: 400, rule: "graphql-empty", reason: "Empty GraphQL query.", host };
      }
      const isMutation = /\bmutation\b/i.test(query);
      if (isMutation && mode === "readonly") {
        return { allow: false, status: 403, rule: "readonly-graphql-mutation-blocked", reason: "GraphQL mutations are blocked in readonly mode.", host };
      }
      for (const dangerous of DANGEROUS_GRAPHQL_MUTATIONS) {
        const re = new RegExp(`\\b${dangerous}\\b`, "i");
        if (re.test(query)) {
          if (dangerous === "deleteRepository" && allowRepoDeletion && mode === "full") continue;
          return {
            allow: false,
            status: 403,
            rule: "graphql-dangerous-mutation",
            reason: `GraphQL operation '${dangerous}' is blocked by Signet.`,
            host,
          };
        }
      }
      const vars = parsed.variables && typeof parsed.variables === "object" ? parsed.variables : {};
      let gOwner = typeof vars.owner === "string" ? vars.owner : typeof vars.repoOwner === "string" ? vars.repoOwner : "";
      let gName = typeof vars.name === "string" ? vars.name : typeof vars.repo === "string" ? vars.repo : typeof vars.repoName === "string" ? vars.repoName : "";
      if (!gOwner || !gName) {
        const inlineMatch = query.match(/repository\s*\(\s*owner\s*:\s*"([^"]+)"\s*,\s*name\s*:\s*"([^"]+)"/i);
        if (inlineMatch) {
          gOwner = inlineMatch[1]!;
          gName = inlineMatch[2]!;
        }
      }
      if (gOwner && gName) {
        const repo = normalizeRepoPair(gOwner, gName);
        if (!repo || !matchRepoAllowlist(repo, policy.allowedRepos)) {
          return { allow: false, status: 403, rule: "repo-not-allowed", reason: `Repository '${repo ?? `${gOwner}/${gName}`}' is not in this chat's allowlist.`, host, repo };
        }
        return { allow: true, host, repo, action: isMutation ? "graphql.mutation" : "graphql.query", authKind: "bearer" };
      }
      if (isMutation) {
        return { allow: false, status: 403, rule: "graphql-unscoped-mutation", reason: "GraphQL mutation without explicit allowlisted owner/repo variables is blocked.", host };
      }
      if (/\bviewer\b/.test(query) && !/\brepository\b/i.test(query)) {
        return { allow: true, host, repo: null, action: "graphql.viewer", authKind: "bearer" };
      }
      return { allow: false, status: 403, rule: "graphql-unscoped-query", reason: "GraphQL query must target an allowlisted repository.", host };
    }

    if (segments[0] === "repos" && segments.length >= 3) {
      const repo = normalizeRepoPair(segments[1]!, segments[2]!);
      if (!repo) {
        return { allow: false, status: 403, rule: "invalid-repo", reason: "Invalid owner/repo in API path.", host };
      }
      if (!matchRepoAllowlist(repo, policy.allowedRepos)) {
        return { allow: false, status: 403, rule: "repo-not-allowed", reason: `Repository '${repo}' is not in this chat's allowlist.`, host, repo };
      }

      if (segments.length === 3) {
        if (method === "DELETE") {
          if (!allowRepoDeletion) {
            return {
              allow: false,
              status: 403,
              rule: "repo-delete-blocked",
              reason: `Deleting repository '${repo}' is blocked by Signet.`,
              host,
              repo,
            };
          }
          if (mode !== "full") {
            return { allow: false, status: 403, rule: "repo-delete-mode-blocked", reason: "Repository deletion requires full mode.", host, repo };
          }
          return { allow: true, host, repo, action: "repo.delete", authKind: "bearer" };
        }
        if (isReadMethod) {
          return { allow: true, host, repo, action: "repo.read", authKind: "bearer" };
        }
        if (mode !== "full") {
          return {
            allow: false,
            status: 403,
            rule: "repo-admin-blocked",
            reason: `Modifying repository settings (${method} /repos/${repo}) is blocked in ${mode} mode.`,
            host,
            repo,
          };
        }
        return { allow: true, host, repo, action: "repo.update", authKind: "bearer" };
      }

      const sub = segments[3]!.toLowerCase();

      if (sub === "transfer") {
        return { allow: false, status: 403, rule: "repo-transfer-blocked", reason: "Repository transfer is blocked by Signet.", host, repo };
      }

      if (isReadMethod) {
        return { allow: true, host, repo, action: `repo.${sub}.read`, authKind: "bearer" };
      }

      if (mode === "readonly") {
        return { allow: false, status: 403, rule: "readonly-write-blocked", reason: `Write method ${method} is blocked in readonly mode.`, host, repo };
      }

      if (DANGEROUS_REPO_SUBPATHS.has(sub) && mode !== "full") {
        return { allow: false, status: 403, rule: "repo-admin-blocked", reason: `Admin route '/repos/${repo}/${sub}' is blocked in ${mode} mode.`, host, repo };
      }

      if (sub === "actions" && (segments[4] === "secrets" || segments[4] === "variables") && mode !== "full") {
        return { allow: false, status: 403, rule: "repo-secrets-blocked", reason: "Modifying Actions secrets/variables is blocked in work mode.", host, repo };
      }

      if (sub === "branches" && segments.includes("protection") && mode !== "full") {
        return { allow: false, status: 403, rule: "branch-protection-blocked", reason: "Modifying branch protection is blocked in work mode.", host, repo };
      }

      if (sub === "git" && segments[4] === "refs" && segments[5] === "heads" && segments[6] && mode === "work") {
        const targetBranch = segments.slice(6).join("/");
        if (isProtectedRef(targetBranch, protectedBranches)) {
          return {
            allow: false,
            status: 403,
            rule: "protected-branch-blocked",
            reason: `Mutating protected branch ref '${targetBranch}' is blocked in work mode.`,
            host,
            repo,
          };
        }
      }

      return { allow: true, host, repo, action: `repo.${sub}.write`, authKind: "bearer" };
    }

    return { allow: false, status: 403, rule: "api-route-blocked", reason: `API route '${method} ${url.pathname}' is not allowed by Signet.`, host };
  }

  return { allow: false, status: 403, rule: "default-deny", reason: "Denied by default policy.", host };
}

function toBase64(input: string): string {
  if (typeof btoa === "function") return btoa(input);
  return Buffer.from(input, "utf8").toString("base64");
}

export function scrubTokenReflection(text: string, realToken: string): { text: string; redactedCount: number } {
  if (!text || !realToken || realToken.length < 8) return { text, redactedCount: 0 };
  let out = text;
  let count = 0;
  const variants = new Set<string>([
    realToken,
    toBase64(realToken),
    toBase64(`x-access-token:${realToken}`),
    encodeURIComponent(realToken),
  ]);
  for (const variant of variants) {
    if (!variant || variant.length < 8 || !out.includes(variant)) continue;
    const parts = out.split(variant);
    count += parts.length - 1;
    out = parts.join("[REDACTED_BY_SIGNET]");
  }
  return { text: out, redactedCount: count };
}

export interface SignetHandlerOptions {
  fetcher?: (request: Request) => Promise<Response>;
  onAudit?: (entry: SignetAuditEntry) => void;
  resolveToken?: (env: Record<string, unknown>, policy: SignetPolicy) => string | null;
  allowHttpForLocalTest?: boolean;
}

export function createSignetHandler(options: SignetHandlerOptions = {}) {
  const runFetch = options.fetcher ?? ((req: Request) => fetch(req));
  const resolveToken =
    options.resolveToken ??
    ((env: Record<string, unknown>) => {
      const t = typeof env?.GITHUB_TOKEN === "string" ? env.GITHUB_TOKEN.trim() : "";
      return t.length > 0 ? t : null;
    });

  return async function signetHandler(
    request: Request,
    env: unknown,
    ctx: { containerId?: string; className?: string; params?: unknown },
  ): Promise<Response> {
    const envRecord = (env && typeof env === "object" ? env : {}) as Record<string, unknown>;
    const policy: SignetPolicy =
      ctx?.params && typeof ctx.params === "object"
        ? (ctx.params as SignetPolicy)
        : { allowedRepos: [], mode: "readonly" };
    const sessionId = policy.sessionId ?? ctx?.containerId ?? "unknown";
    const method = request.method.toUpperCase();
    const url = new URL(request.url);

    let rawBodyBytes: Uint8Array | null = null;
    let inspectedBodyBytes: Uint8Array | null = null;
    const needsBodyInspection =
      method === "POST" &&
      ((url.hostname.toLowerCase() === "github.com" && url.pathname.endsWith("/git-receive-pack")) ||
        (url.hostname.toLowerCase() === "api.github.com" && url.pathname === "/graphql"));

    if (needsBodyInspection) {
      rawBodyBytes = new Uint8Array(await request.arrayBuffer());
      inspectedBodyBytes = await maybeGunzip(rawBodyBytes, request.headers.get("content-encoding"));
    }

    const decision = evaluateSignetRequest(request, policy, {
      bodyBytes: inspectedBodyBytes,
      allowHttpForLocalTest: options.allowHttpForLocalTest,
    });

    if (!decision.allow) {
      options.onAudit?.({
        ts: Date.now(),
        sessionId,
        method,
        host: url.hostname.toLowerCase(),
        path: url.pathname,
        repo: decision.repo ?? null,
        decision: "DENY",
        rule: decision.rule,
        status: decision.status,
      });
      return Response.json(
        {
          ok: false,
          broker: "signet",
          rule: decision.rule,
          error: decision.reason,
        },
        {
          status: decision.status,
          headers: {
            "cache-control": "no-store",
            "x-signet-decision": "DENY",
            "x-signet-rule": decision.rule,
          },
        },
      );
    }

    const realToken = resolveToken(envRecord, policy);
    if (!realToken) {
      return Response.json(
        { ok: false, broker: "signet", rule: "missing-broker-token", error: "Signet token not configured." },
        { status: 503, headers: { "cache-control": "no-store" } },
      );
    }

    const upstreamHeaders = new Headers(request.headers);
    upstreamHeaders.delete("authorization");
    upstreamHeaders.delete("proxy-authorization");
    upstreamHeaders.delete("cookie");
    upstreamHeaders.delete("x-forwarded-for");

    if (decision.authKind === "basic-git") {
      upstreamHeaders.set("authorization", `Basic ${toBase64(`x-access-token:${realToken}`)}`);
    } else {
      upstreamHeaders.set("authorization", `Bearer ${realToken}`);
      if (!upstreamHeaders.has("user-agent")) {
        upstreamHeaders.set("user-agent", "my-ax-signet/0.1");
      }
    }

    const upstreamInit: RequestInit = {
      method,
      headers: upstreamHeaders,
      redirect: "manual",
    };
    if (method !== "GET" && method !== "HEAD") {
      upstreamInit.body = rawBodyBytes !== null ? (rawBodyBytes as unknown as BodyInit) : request.body;
    }

    const upstreamRes = await runFetch(new Request(request.url, upstreamInit));

    const safeHeaders = new Headers();
    let redactedCount = 0;
    upstreamRes.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (lower === "set-cookie" || lower === "authorization") return;
      const scrubbed = scrubTokenReflection(value, realToken);
      redactedCount += scrubbed.redactedCount;
      safeHeaders.set(key, scrubbed.text);
    });
    safeHeaders.set("x-signet-decision", "ALLOW");
    safeHeaders.set("x-signet-action", decision.action);

    const contentType = (upstreamRes.headers.get("content-type") ?? "").toLowerCase();
    const isTextLike =
      contentType.includes("json") ||
      contentType.includes("text/") ||
      contentType.includes("xml") ||
      contentType.includes("javascript");

    let responseBody: BodyInit | null = upstreamRes.body;
    if (isTextLike) {
      const rawText = await upstreamRes.text();
      const scrubbed = scrubTokenReflection(rawText, realToken);
      redactedCount += scrubbed.redactedCount;
      responseBody = scrubbed.text;
      safeHeaders.delete("content-length");
    }

    options.onAudit?.({
      ts: Date.now(),
      sessionId,
      method,
      host: decision.host,
      path: url.pathname,
      repo: decision.repo,
      decision: "ALLOW",
      rule: decision.action,
      status: upstreamRes.status,
      redactedCount,
    });

    return new Response(responseBody, {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers: safeHeaders,
    });
  };
}

export type ChatToolModeLike = "full" | "coordinate" | "work";

/**
 * Monotonic child privilege cap:
 * - A `full` parent may spawn `coordinate`, `work`, or `full`.
 * - A `work` parent may spawn `coordinate` or `work` (never `full`).
 * - A `coordinate` parent may delegate `work` or `coordinate` (never `full`).
 */
export function maxChildToolMode(parentMode: ChatToolModeLike): ChatToolModeLike {
  return parentMode === "full" ? "full" : "work";
}

export function capChildToolMode(
  parentMode: ChatToolModeLike,
  requestedMode?: ChatToolModeLike,
): { ok: true; mode: ChatToolModeLike } | { ok: false; error: string; maxAllowedMode: ChatToolModeLike } {
  const maxAllowed = maxChildToolMode(parentMode);
  if (!requestedMode) {
    return { ok: true, mode: parentMode === "coordinate" ? "work" : parentMode };
  }
  if (requestedMode === "full" && maxAllowed !== "full") {
    return {
      ok: false,
      maxAllowedMode: maxAllowed,
      error: `Cannot spawn child with mode="full" from a mode="${parentMode}" parent (max allowed: "${maxAllowed}").`,
    };
  }
  return { ok: true, mode: requestedMode };
}

export function resolveSignetPolicyForChat(
  policy: { sessionId: string; mode: ChatToolModeLike; scope: readonly string[] },
  env: { GITHUB_ALLOWED_REPOS?: string; GITHUB_REPO?: string },
): SignetPolicy {
  const mode: SignetMode = policy.mode === "coordinate" ? "readonly" : policy.mode;
  const fromScope = extractAllowedReposFromScope(policy.scope);
  let allowedRepos = fromScope;
  if (allowedRepos.length === 0) {
    const rawEnv = [env.GITHUB_ALLOWED_REPOS, env.GITHUB_REPO]
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .flatMap((v) => v.split(","));
    allowedRepos = extractAllowedReposFromScope(rawEnv);
  }
  return {
    allowedRepos,
    mode,
    allowRepoDeletion: false,
    sessionId: policy.sessionId,
  };
}
