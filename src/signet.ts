import { inspectGraphqlOperation, resolveGraphqlNodeRepos } from "./signet-graphql";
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
 * 8. Reads outside the allowlist go through anonymously: every credential is stripped and none is added, so
 *    they reach exactly what a signed-out visitor could. Writes outside the allowlist are always denied.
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
export const SIGNET_ASSAY_PLACEHOLDER_TOKEN = "mar1_signet_broker_placeholder_not_a_real_token";
export const SIGNET_OVERRIDE_HEADER = "x-signet-override";
export const SIGNET_MAX_OVERRIDE_TTL_SECS = 600;

export const SIGNET_IFC_LABELS = {
  CLEAN: 0,
  SECRET: 1,
  UNTRUSTED: 2,
  PRIVATE: 4,
} as const;

export type SignetMode = "readonly" | "work" | "full";

export interface SignetPolicy {
  /** Repos that get the real token: "owner/repo" or "owner/*". Empty = the token is never used; public reads still work. */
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
  /** Sticky IFC taint flag (matches cap-os / Spore IFC posture). Blocks all credentialed writes. */
  ifcTainted?: boolean;
  /** Optional bitmask matching SIGNET_IFC_LABELS; any non-zero value taints writes. */
  ifcMask?: number;
  /** Optional Ed25519 public JWK for verifying host-minted single-use destructive override tokens. */
  overridePublicKeyJwk?: JsonWebKey;
}

export interface SignetDecisionAllow {
  allow: true;
  host: SignetGitHubHost;
  repo: string | null;
  action: string;
  /** "none" = anonymous: the real token must never be attached. */
  authKind: "bearer" | "basic-git" | "none";
  refs?: string[];
}

export interface SignetDecisionDeny {
  allow: false;
  status: 400 | 403;
  rule: string;
  reason: string;
  host?: string;
  repo?: string | null;
  pendingNodeIds?: string[];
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
  // Only the path decides which repo is reached. Encoded slashes in a query (?ref=feat%2Fx, ?q=repo%3Aa%2Fb) are normal.
  const lower = afterScheme.toLowerCase();
  if (
    lower.includes("%2e") ||
    lower.includes("%2f") ||
    lower.includes("%5c") ||
    lower.includes("%00")
  ) {
    return true;
  }
  // Letters, digits, "-" and "_" never need encoding. GitHub decodes them, so "%6dain" would reach it as "main" after
  // being checked here as something else.
  if (/%(?:2d|5f|7e|3[0-9]|[46][1-9a-f]|[57][0-9a])/.test(lower)) return true;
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

/** Most bytes read while looking for the end of a push's branch list. A real list is far smaller. */
const MAX_PUSH_HEAD_BYTES = 1024 * 1024;

/**
 * Reads only the branch list at the front of a push, then hands on the whole body as a stream.
 * A push can be larger than a Worker's memory, so the pack behind the list must never be collected.
 */
export async function readPushHead(body: ReadableStream<Uint8Array>): Promise<{ head: Uint8Array; body: ReadableStream<Uint8Array> }> {
  const reader = body.getReader();
  let head: Uint8Array = new Uint8Array();
  let ended = false;
  while (head.length < MAX_PUSH_HEAD_BYTES) {
    const next = await reader.read();
    if (next.done) { ended = true; break; }
    const joined = new Uint8Array(head.length + next.value.length);
    joined.set(head);
    joined.set(next.value, head.length);
    head = joined;
    const parsed = parseGitReceivePackRefs(head);
    if (parsed.ok || !/^(Empty|Truncated|Missing)/.test(parsed.reason)) break;
  }
  let headSent = false;
  return {
    head,
    body: new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (!headSent) {
          headSent = true;
          if (head.length > 0) controller.enqueue(head);
          if (ended) controller.close();
          return;
        }
        const next = await reader.read();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      },
      cancel: (reason) => reader.cancel(reason),
    }),
  };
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

export function isSignetPolicyTainted(policy: Pick<SignetPolicy, "ifcTainted" | "ifcMask">): boolean {
  return policy.ifcTainted === true || (typeof policy.ifcMask === "number" && policy.ifcMask !== 0);
}

/** Denials that only mean "this may not use the token", so an anonymous read is still fine. */
const ANONYMOUS_READ_RULES = new Set(["repo-not-allowed", "invalid-repo", "git-route-blocked", "api-route-blocked", "account-admin-blocked"]);
/** API routes that only ever describe the signed-in account. */
const ACCOUNT_API_ROUTES = new Set(["user", "applications", "authorizations"]);

function anonymousRead(request: Pick<Request, "method" | "url">, denied: SignetDecisionDeny): SignetDecisionAllow | null {
  if (!ANONYMOUS_READ_RULES.has(denied.rule)) return null;
  const method = request.method.toUpperCase();
  const url = new URL(request.url);
  const host = url.hostname.toLowerCase();
  if (!isAllowedHost(host) || host === "uploads.github.com") return null;
  const segments = url.pathname.split("/").filter(Boolean);
  const allow = (action: string): SignetDecisionAllow => ({ allow: true, host, repo: denied.repo ?? null, action, authKind: "none" });

  // Cloning is one GET and one POST. The POST only asks for objects; it cannot change anything.
  if (host === "github.com" && method === "POST") {
    return segments.length === 3 && segments[2] === "git-upload-pack" ? allow("public.git.read") : null;
  }
  if (method !== "GET" && method !== "HEAD") return null;
  if (host === "github.com" && segments[2] === "info" && segments[3] === "refs") {
    const services = url.searchParams.getAll("service");
    return services.length === 1 && services[0] === "git-upload-pack" ? allow("public.git.read") : null;
  }
  if (host === "api.github.com" && ACCOUNT_API_ROUTES.has((segments[0] ?? "").toLowerCase())) return null;
  return allow("public.read");
}

export function evaluateSignetRequest(
  request: Pick<Request, "method" | "url" | "headers">,
  policy: SignetPolicy,
  options: {
    bodyBytes?: Uint8Array | null;
    allowHttpForLocalTest?: boolean;
    resolvedNodes?: Readonly<Record<string, string | null>>;
  } = {},
): SignetDecision {
  const decision = evaluateBrokeredRequest(request, policy, options);
  return decision.allow ? decision : (anonymousRead(request, decision) ?? decision);
}

/** Decides what may use the real token. */
function evaluateBrokeredRequest(
  request: Pick<Request, "method" | "url" | "headers">,
  policy: SignetPolicy,
  options: { bodyBytes?: Uint8Array | null; allowHttpForLocalTest?: boolean; resolvedNodes?: Readonly<Record<string, string | null>> },
): SignetDecision {
  const mode: SignetMode = policy.mode ?? "work";
  const tainted = isSignetPolicyTainted(policy);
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

  if (url.port && !(options.allowHttpForLocalTest === true && url.protocol === "http:")) {
    return { allow: false, status: 403, rule: "port-not-allowed", reason: `Non-default port '${url.port}' is not allowed on GitHub hosts.` };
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
      if (tainted) {
        return {
          allow: false,
          status: 403,
          rule: "ifc-taint-blocked",
          reason: "Git push blocked: execution context is IFC-tainted (IFC_TAINT_BLOCKED).",
          host,
          repo,
        };
      }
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
    if (tainted) {
      return {
        allow: false,
        status: 403,
        rule: "ifc-taint-blocked",
        reason: "Release upload blocked: execution context is IFC-tainted (IFC_TAINT_BLOCKED).",
        host,
      };
    }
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
      if (url.search) {
        // GitHub merges address parameters into the request, so they could change what was checked.
        return { allow: false, status: 403, rule: "graphql-uninspected", reason: "GraphQL requests must not carry parameters in the address.", host };
      }
      if (!options.bodyBytes) {
        return { allow: false, status: 403, rule: "graphql-uninspected", reason: "GraphQL requests must include an inspectable JSON body.", host };
      }
      const gqlRes = inspectGraphqlOperation({
        bodyBytes: options.bodyBytes,
        mode,
        tainted,
        allowRepoDeletion,
        allowedRepos: policy.allowedRepos,
        dangerousMutations: DANGEROUS_GRAPHQL_MUTATIONS,
        normalizeRepoPair,
        matchRepoAllowlist,
        resolvedNodes: options.resolvedNodes,
      });
      if (!gqlRes.allow) {
        return {
          allow: false,
          status: gqlRes.status === 400 ? 400 : 403,
          rule: gqlRes.rule,
          reason: gqlRes.reason,
          host,
          ...(gqlRes.repo !== undefined ? { repo: gqlRes.repo } : {}),
          ...(gqlRes.pendingNodeIds ? { pendingNodeIds: gqlRes.pendingNodeIds } : {}),
        };
      }
      return { allow: true, host, repo: gqlRes.repo, action: gqlRes.action, authKind: "bearer" };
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
          if (tainted) {
            return {
              allow: false,
              status: 403,
              rule: "ifc-taint-blocked",
              reason: `Deleting repository '${repo}' blocked: execution context is IFC-tainted (IFC_TAINT_BLOCKED).`,
              host,
              repo,
            };
          }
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

      // Rules compare lower-case words, so "REFS" and "refs" are the same route.
      const route = segments.map((segment) => segment.toLowerCase());
      const sub = route[3]!;

      if (sub === "transfer") {
        return { allow: false, status: 403, rule: "repo-transfer-blocked", reason: "Repository transfer is blocked by Signet.", host, repo };
      }

      if (isReadMethod) {
        return { allow: true, host, repo, action: `repo.${sub}.read`, authKind: "bearer" };
      }

      if (tainted) {
        return {
          allow: false,
          status: 403,
          rule: "ifc-taint-blocked",
          reason: `Write method ${method} on /repos/${repo}/${sub} blocked: execution context is IFC-tainted (IFC_TAINT_BLOCKED).`,
          host,
          repo,
        };
      }

      if (mode === "readonly") {
        return { allow: false, status: 403, rule: "readonly-write-blocked", reason: `Write method ${method} is blocked in readonly mode.`, host, repo };
      }

      if (DANGEROUS_REPO_SUBPATHS.has(sub) && mode !== "full") {
        return { allow: false, status: 403, rule: "repo-admin-blocked", reason: `Admin route '/repos/${repo}/${sub}' is blocked in ${mode} mode.`, host, repo };
      }

      if (sub === "actions" && (route[4] === "secrets" || route[4] === "variables") && mode !== "full") {
        return { allow: false, status: 403, rule: "repo-secrets-blocked", reason: "Modifying Actions secrets/variables is blocked in work mode.", host, repo };
      }

      if (sub === "branches" && route.includes("protection") && mode !== "full") {
        return { allow: false, status: 403, rule: "branch-protection-blocked", reason: "Modifying branch protection is blocked in work mode.", host, repo };
      }

      if (sub === "git" && route[4] === "refs" && route[5] === "heads" && segments[6] && mode === "work") {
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

      const changesDefaultBranch =
        sub === "merges" || sub === "merge-upstream" || sub === "contents" ||
        (sub === "pulls" && route[5] === "merge") || (sub === "branches" && route.at(-1) === "rename");
      if (changesDefaultBranch && mode === "work") {
        return {
          allow: false,
          status: 403,
          rule: "protected-branch-blocked",
          reason: `${method} /repos/${repo}/${sub} can change a protected branch and is blocked in work mode. Push a branch and open a pull request.`,
          host,
          repo,
        };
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
  /** Optional durable nonce store for single-use Ed25519 overrides (D1/DO-backed in prod). */
  nonceStore?: SignetNonceStoreLike;
  allowHttpForLocalTest?: boolean;
}

export function createSignetHandler(options: SignetHandlerOptions = {}) {
  const runFetch = options.fetcher ?? ((req: Request) => fetch(req));
  const usedOverrideNonces = new Set<string>();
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
    let pushBody: ReadableStream<Uint8Array> | null = null;
    let inspectedBodyBytes: Uint8Array | null = null;
    const needsBodyInspection =
      method === "POST" &&
      ((url.hostname.toLowerCase() === "github.com" && url.pathname.endsWith("/git-receive-pack")) ||
        (url.hostname.toLowerCase() === "api.github.com" && url.pathname === "/graphql"));

    if (needsBodyInspection && url.pathname !== "/graphql" && request.body && !request.headers.get("content-encoding")) {
      const push = await readPushHead(request.body);
      inspectedBodyBytes = push.head;
      pushBody = push.body;
    } else if (needsBodyInspection) {
      rawBodyBytes = new Uint8Array(await request.arrayBuffer());
      inspectedBodyBytes = await maybeGunzip(rawBodyBytes, request.headers.get("content-encoding"));
    }

    let decision = evaluateSignetRequest(request, policy, {
      bodyBytes: inspectedBodyBytes,
      allowHttpForLocalTest: options.allowHttpForLocalTest,
    });

    if (!decision.allow && decision.rule === "graphql-node-resolution-required" && decision.pendingNodeIds?.length) {
      const lookupToken = resolveToken(envRecord, policy);
      if (!lookupToken) {
        return Response.json(
          { ok: false, broker: "signet", rule: "missing-broker-token", error: "Signet token not configured." },
          { status: 503, headers: { "cache-control": "no-store" } },
        );
      }
      const resolvedNodes = await resolveGraphqlNodeRepos(
        decision.pendingNodeIds,
        lookupToken,
        runFetch,
        request.url,
      );
      decision = evaluateSignetRequest(request, policy, {
        bodyBytes: inspectedBodyBytes,
        allowHttpForLocalTest: options.allowHttpForLocalTest,
        resolvedNodes,
      });
    }

    let effectiveDecision: SignetDecision = decision;
    const rawOverride = request.headers.get(SIGNET_OVERRIDE_HEADER)?.trim() ?? "";
    const OVERRIDABLE_RULES = new Set([
      "protected-branch-blocked",
      "repo-admin-blocked",
      "repo-secrets-blocked",
      "branch-protection-blocked",
      "repo-delete-blocked",
      "repo-delete-mode-blocked",
    ]);

    if (!effectiveDecision.allow && rawOverride && policy.overridePublicKeyJwk && OVERRIDABLE_RULES.has(effectiveDecision.rule)) {
      let bodySha256: string | null = null;
      if (method !== "GET" && method !== "HEAD") {
        if (rawBodyBytes === null && request.body) {
          rawBodyBytes = new Uint8Array(await request.arrayBuffer());
        }
        const buf = new Uint8Array(rawBodyBytes ? rawBodyBytes.byteLength : 0);
        if (rawBodyBytes) buf.set(rawBodyBytes);
        const digest = await crypto.subtle.digest("SHA-256", buf);
        bodySha256 = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
      }
      const check = await verifyAndConsumeSignetOverride(
        policy.overridePublicKeyJwk,
        rawOverride,
        {
          sessionId,
          repo: effectiveDecision.repo ?? "",
          method,
          path: url.pathname,
          rule: effectiveDecision.rule,
          bodySha256,
          ifcTainted: isSignetPolicyTainted(policy),
        },
        options.nonceStore ?? usedOverrideNonces,
      );
      if (check.ok) {
        effectiveDecision = {
          allow: true,
          host: (effectiveDecision.host ?? url.hostname.toLowerCase()) as SignetGitHubHost,
          repo: effectiveDecision.repo ?? null,
          action: `override:${check.claims.action}`,
          authKind: url.hostname.toLowerCase() === "github.com" ? "basic-git" : "bearer",
        };
      } else {
        effectiveDecision = {
          ...effectiveDecision,
          rule: check.rule,
          reason: check.reason,
        };
      }
    }

    if (!effectiveDecision.allow) {
      options.onAudit?.({
        ts: Date.now(),
        sessionId,
        method,
        host: url.hostname.toLowerCase(),
        path: url.pathname,
        repo: effectiveDecision.repo ?? null,
        decision: "DENY",
        rule: effectiveDecision.rule,
        status: effectiveDecision.status,
      });
      return Response.json(
        {
          ok: false,
          broker: "signet",
          rule: effectiveDecision.rule,
          code: effectiveDecision.rule === "ifc-taint-blocked" ? "IFC_TAINT_BLOCKED" : effectiveDecision.rule.toUpperCase().replace(/-/g, "_"),
          error: effectiveDecision.reason,
        },
        {
          status: effectiveDecision.status,
          headers: {
            "cache-control": "no-store",
            "x-signet-decision": "DENY",
            "x-signet-rule": effectiveDecision.rule,
          },
        },
      );
    }

    const anonymous = effectiveDecision.authKind === "none";
    const realToken = anonymous ? "" : resolveToken(envRecord, policy);
    if (!anonymous && !realToken) {
      return Response.json(
        { ok: false, broker: "signet", rule: "missing-broker-token", error: "Signet token not configured." },
        { status: 503, headers: { "cache-control": "no-store" } },
      );
    }

    const upstreamHeaders = new Headers(request.headers);
    upstreamHeaders.delete("authorization");
    upstreamHeaders.delete("proxy-authorization");
    upstreamHeaders.delete(SIGNET_OVERRIDE_HEADER);
    upstreamHeaders.delete("cookie");
    upstreamHeaders.delete("x-forwarded-for");

    if (!realToken) {
      if (!upstreamHeaders.has("user-agent")) upstreamHeaders.set("user-agent", "my-ax-signet/0.1");
    } else if (effectiveDecision.authKind === "basic-git") {
      upstreamHeaders.set("authorization", `Basic ${toBase64(`x-access-token:${realToken}`)}`);
    } else {
      upstreamHeaders.set("authorization", `Bearer ${realToken}`);
      if (!upstreamHeaders.has("user-agent")) {
        upstreamHeaders.set("user-agent", "my-ax-signet/0.1");
      }
    }

    if (url.pathname === "/graphql" && inspectedBodyBytes) {
      // Send exactly what was checked: repeated keys and odd encodings can read differently on GitHub's side.
      const { query, variables, operationName } = JSON.parse(new TextDecoder().decode(inspectedBodyBytes)) as Record<string, unknown>;
      rawBodyBytes = new TextEncoder().encode(JSON.stringify({ query, variables, operationName }));
      upstreamHeaders.delete("content-encoding");
      upstreamHeaders.delete("content-length");
      upstreamHeaders.set("content-type", "application/json");
    }

    const upstreamInit: RequestInit = {
      method,
      headers: upstreamHeaders,
      redirect: "manual",
    };
    if (method !== "GET" && method !== "HEAD") {
      upstreamInit.body = pushBody ?? (rawBodyBytes !== null ? (rawBodyBytes as unknown as BodyInit) : request.body);
      // Node's fetch refuses a streamed body without this; Workers ignore it.
      (upstreamInit as RequestInit & { duplex?: "half" }).duplex = "half";
    }

    const upstreamRes = await runFetch(new Request(request.url, upstreamInit));

    const safeHeaders = new Headers();
    let redactedCount = 0;
    upstreamRes.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (lower === "set-cookie" || lower === "authorization") return;
      const scrubbed = scrubTokenReflection(value, realToken ?? "");
      redactedCount += scrubbed.redactedCount;
      safeHeaders.set(key, scrubbed.text);
    });
    safeHeaders.set("x-signet-decision", "ALLOW");
    safeHeaders.set("x-signet-action", effectiveDecision.action);

    const contentType = (upstreamRes.headers.get("content-type") ?? "").toLowerCase();
    const isTextLike =
      contentType.includes("json") ||
      contentType.includes("text/") ||
      contentType.includes("xml") ||
      contentType.includes("javascript");

    let responseBody: BodyInit | null = upstreamRes.body;
    // An anonymous answer cannot contain the token, so it streams straight through.
    if (isTextLike && realToken) {
      const raw = await upstreamRes.arrayBuffer();
      const scrubbed = scrubTokenReflection(new TextDecoder().decode(raw), realToken);
      redactedCount += scrubbed.redactedCount;
      // Unless something was removed, pass the exact bytes on: decoding would damage text that is not UTF-8.
      responseBody = scrubbed.redactedCount > 0 ? scrubbed.text : raw;
      safeHeaders.delete("content-length");
    }

    options.onAudit?.({
      ts: Date.now(),
      sessionId,
      method,
      host: effectiveDecision.host,
      path: url.pathname,
      repo: effectiveDecision.repo,
      decision: "ALLOW",
      rule: effectiveDecision.action,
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
  extra: { ifcMask?: number; ifcTainted?: boolean; overridePublicKeyJwk?: JsonWebKey } = {},
): SignetPolicy {
  const mode: SignetMode = policy.mode === "coordinate" ? "readonly" : policy.mode;
  const fromScope = extractAllowedReposFromScope(policy.scope);
  const hasOtherProviderScope = policy.scope.some((raw) => {
    const e = raw.trim().toLowerCase();
    return (
      e.startsWith("spore:") ||
      e.startsWith("gitlab:") ||
      e.startsWith("cf:") ||
      e.startsWith("account:") ||
      e.startsWith("zone:") ||
      /^https?:\/\/spore\.customer0\.dev\//i.test(e) ||
      /^https?:\/\/[^/]*gitlab[^/]*\//i.test(e)
    );
  });
  let allowedRepos = fromScope;
  if (allowedRepos.length === 0 && !hasOtherProviderScope) {
    const rawEnv = [env.GITHUB_ALLOWED_REPOS, env.GITHUB_REPO]
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .flatMap((v) => v.split(","));
    allowedRepos = extractAllowedReposFromScope(rawEnv);
  }
  const ifcMask = typeof extra.ifcMask === "number" ? extra.ifcMask : 0;
  const ifcTainted = extra.ifcTainted === true || ifcMask !== 0;
  return {
    allowedRepos,
    mode,
    allowRepoDeletion: false,
    sessionId: policy.sessionId,
    ...(ifcTainted ? { ifcTainted: true, ifcMask } : {}),
    ...(extra.overridePublicKeyJwk ? { overridePublicKeyJwk: extra.overridePublicKeyJwk } : {}),
  };
}

// ---------------------------------------------------------------------------
// Gap 2: Host-minted Ed25519 single-use destructive override tokens
// Matches cap-os issueDestructiveToken posture (<=10 min TTL, single-use, exact binding).
// ---------------------------------------------------------------------------

export interface SignetOverrideClaims {
  v: 1;
  sessionId: string;
  repo: string;
  method: string;
  path: string;
  action: string;
  nonce: string;
  iat: number;
  exp: number;
}

function toB64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromB64Url(input: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
  const pad = input.length % 4 === 0 ? "" : "=".repeat(4 - (input.length % 4));
  const b64 = input.replace(/-/g, "+").replace(/_/g, "/") + pad;
  try {
    const bin = atob(b64);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export async function generateSignetOverrideKeyPair(): Promise<{
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  publicKeyJwk: JsonWebKey;
}> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const publicKeyJwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  return { privateKey: pair.privateKey, publicKey: pair.publicKey, publicKeyJwk };
}

/**
 * Host-only: mint a single-use Ed25519 capability override token.
 * NEVER call this inside an untrusted sandbox or agent process.
 */
export async function mintSignetOverride(
  privateKey: CryptoKey,
  input: {
    sessionId: string;
    repo: string;
    method: string;
    path: string;
    action: string;
    ttlSecs?: number;
    nowSecs?: number;
  },
): Promise<string> {
  const ttl = Math.floor(input.ttlSecs ?? 300);
  if (!Number.isFinite(ttl) || ttl < 1 || ttl > SIGNET_MAX_OVERRIDE_TTL_SECS) {
    throw new RangeError(`Signet override ttlSecs must be between 1 and ${SIGNET_MAX_OVERRIDE_TTL_SECS}.`);
  }
  const iat = Math.floor(input.nowSecs ?? Date.now() / 1000);
  const nonceBytes = new Uint8Array(16);
  crypto.getRandomValues(nonceBytes);
  const claims: SignetOverrideClaims = {
    v: 1,
    sessionId: input.sessionId.trim(),
    repo: input.repo.trim().toLowerCase(),
    method: input.method.trim().toUpperCase(),
    path: input.path.trim(),
    action: input.action.trim(),
    nonce: toB64Url(nonceBytes),
    iat,
    exp: iat + ttl,
  };
  const payloadB64 = toB64Url(new TextEncoder().encode(JSON.stringify(claims)));
  const sigBuf = await crypto.subtle.sign({ name: "Ed25519" }, privateKey, new TextEncoder().encode(payloadB64));
  return `sgo1.${payloadB64}.${toB64Url(new Uint8Array(sigBuf))}`;
}

export interface SignetNonceStoreLike {
  has(nonce: string): Promise<boolean> | boolean;
  consume(nonce: string, expSecs: number): Promise<boolean> | boolean;
}

export async function verifyAndConsumeSignetOverride(
  publicKeyJwk: JsonWebKey,
  token: string,
  expected: {
    sessionId: string;
    repo: string;
    method: string;
    path: string;
    rule: string;
    bodySha256?: string | null;
    ifcTainted?: boolean;
    nowSecs?: number;
  },
  usedNonces: Set<string> | SignetNonceStoreLike,
): Promise<{ ok: true; claims: SignetOverrideClaims } | { ok: false; rule: string; reason: string }> {
  if (expected.ifcTainted) {
    return {
      ok: false,
      rule: "ifc-taint-blocked",
      reason: "Override rejected: execution context is IFC-tainted (IFC_TAINT_BLOCKED).",
    };
  }
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "sgo1") {
    return { ok: false, rule: "override-invalid-format", reason: "Malformed Signet override token." };
  }
  const payloadBytes = fromB64Url(parts[1]!);
  const sigBytes = fromB64Url(parts[2]!);
  if (!payloadBytes || !sigBytes) {
    return { ok: false, rule: "override-invalid-encoding", reason: "Invalid Signet override encoding." };
  }
  let validSig = false;
  try {
    const pubKey = await crypto.subtle.importKey("jwk", publicKeyJwk, { name: "Ed25519" }, false, ["verify"]);
    validSig = await crypto.subtle.verify(
      { name: "Ed25519" },
      pubKey,
      sigBytes,
      new TextEncoder().encode(parts[1]!),
    );
  } catch {
    validSig = false;
  }
  if (!validSig) {
    return { ok: false, rule: "override-invalid-signature", reason: "Signet override signature verification failed." };
  }
  let claims: SignetOverrideClaims;
  try {
    claims = JSON.parse(new TextDecoder().decode(payloadBytes)) as SignetOverrideClaims;
  } catch {
    return { ok: false, rule: "override-invalid-payload", reason: "Unparseable Signet override payload." };
  }
  const now = Math.floor(expected.nowSecs ?? Date.now() / 1000);
  if (claims.v !== 1 || !claims.nonce || typeof claims.iat !== "number" || typeof claims.exp !== "number") {
    return { ok: false, rule: "override-invalid-claims", reason: "Incomplete Signet override claims." };
  }
  if (claims.exp - claims.iat > SIGNET_MAX_OVERRIDE_TTL_SECS || claims.exp <= claims.iat) {
    return { ok: false, rule: "override-ttl-exceeded", reason: "Signet override TTL exceeds 10-minute cap." };
  }
  if (now >= claims.exp) {
    return { ok: false, rule: "override-expired", reason: "Signet override token has expired." };
  }
  if (
    claims.sessionId !== expected.sessionId ||
    claims.repo !== expected.repo.toLowerCase() ||
    claims.method !== expected.method.toUpperCase() ||
    claims.path !== expected.path
  ) {
    return { ok: false, rule: "override-scope-mismatch", reason: "Signet override does not match target session/repo/method/path." };
  }
  if ((expected.rule === "repo-delete-blocked" || expected.rule === "repo-delete-mode-blocked") && claims.action !== "repo.delete") {
    return { ok: false, rule: "override-action-mismatch", reason: "Repository deletion override must explicitly specify action='repo.delete'." };
  }
  const shaMatch = claims.action.match(/:sha256:([a-f0-9]{12,64})$/i);
  if (shaMatch) {
    const expectedPrefix = shaMatch[1]!.toLowerCase();
    const actualHash = (expected.bodySha256 ?? "").trim().toLowerCase();
    if (!actualHash || !actualHash.startsWith(expectedPrefix)) {
      return {
        ok: false,
        rule: "override-body-mismatch",
        reason: "Signet override token is bound to a different request body hash.",
      };
    }
  }
  if (usedNonces instanceof Set) {
    if (usedNonces.has(claims.nonce)) {
      return { ok: false, rule: "override-replay-detected", reason: "Signet override token was already consumed (single-use)." };
    }
    usedNonces.add(claims.nonce);
  } else {
    if (await usedNonces.has(claims.nonce)) {
      return { ok: false, rule: "override-replay-detected", reason: "Signet override token was already consumed (single-use)." };
    }
    if (!(await usedNonces.consume(claims.nonce, claims.exp))) {
      return { ok: false, rule: "override-replay-detected", reason: "Signet override token was already consumed (single-use)." };
    }
  }
  return { ok: true, claims };
}

// ---------------------------------------------------------------------------
// Gap 3: Zero-secret Assay Relay outbound broker (zero mar1.* token in sandbox)
// ---------------------------------------------------------------------------

export interface SignetAssayPolicy {
  allowedOrigin: string;
  allowedPathPrefix?: string;
  ownerEmail: string;
  missionId?: string;
  sessionId?: string;
  ifcTainted?: boolean;
}

export interface SignetAssayHandlerOptions {
  fetcher?: (req: Request) => Promise<Response>;
  mintToken: (env: Record<string, unknown>, policy: SignetAssayPolicy) => Promise<string | null>;
  onAudit?: (entry: SignetAuditEntry) => void;
}

/** Headers that carry a login, or that only something asking to be brokered would send. */
const BROKERED_HEADER_RE = /^(?:(?:proxy-)?authorization$|cf-access-|x-signet-)/;

/**
 * A page load that asks for nothing from the broker: GET or HEAD on the relay's own host, outside the relay,
 * with no login and no placeholder. It goes on without a token, so it reaches what a signed-out visitor could.
 */
function isPlainPublicRead(request: Request, policy: SignetAssayPolicy): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  const sent = [request.url, ...[...request.headers].flat()];
  if ([...request.headers.keys()].some((name) => BROKERED_HEADER_RE.test(name))) return false;
  if (sent.some((text) => text.includes(SIGNET_PLACEHOLDER_TOKEN) || text.includes(SIGNET_ASSAY_PLACEHOLDER_TOKEN))) return false;
  let url: URL;
  let allowed: URL;
  try {
    url = new URL(request.url);
    allowed = new URL(policy.allowedOrigin);
  } catch {
    return false;
  }
  if (!/^https?:$/.test(url.protocol) || url.hostname !== allowed.hostname || url.port !== allowed.port) return false;
  // Any other spelling of the relay path still gets the strict checks.
  if (hasPathSmuggling(url.pathname, request.url)) return false;
  const relay = (policy.allowedPathPrefix ?? "/api/assay/relay").replace(/\/+$/, "").toLowerCase();
  const path = url.pathname.toLowerCase();
  return path !== relay && !path.startsWith(`${relay}/`);
}

export function createSignetAssayHandler(options: SignetAssayHandlerOptions) {
  const runFetch = options.fetcher ?? ((req: Request) => fetch(req));
  return async function signetAssayHandler(
    request: Request,
    env: unknown,
    ctx: { containerId?: string; className?: string; params?: unknown },
  ): Promise<Response> {
    const envRecord = (env && typeof env === "object" ? env : {}) as Record<string, unknown>;
    const policy = (ctx?.params && typeof ctx.params === "object" ? ctx.params : null) as SignetAssayPolicy | null;
    if (!policy?.allowedOrigin || !policy.ownerEmail) {
      return Response.json(
        { ok: false, broker: "signet-assay", rule: "assay-policy-missing", error: "Assay Signet policy missing." },
        { status: 403, headers: { "cache-control": "no-store", "x-signet-decision": "DENY" } },
      );
    }
    if (isPlainPublicRead(request, policy)) {
      const headers = new Headers(request.headers);
      headers.delete("authorization");
      headers.delete("proxy-authorization");
      const url = new URL(request.url);
      const answer = await runFetch(new Request(request.url, { method: request.method, headers, redirect: "manual" }));
      options.onAudit?.({
        ts: Date.now(),
        sessionId: policy.sessionId ?? ctx?.containerId ?? "unknown",
        method: request.method,
        host: url.hostname,
        path: url.pathname,
        repo: null,
        decision: "ALLOW",
        rule: "public.read",
        status: answer.status,
      });
      return answer;
    }
    if (policy.ifcTainted) {
      return Response.json(
        { ok: false, broker: "signet-assay", rule: "ifc-taint-blocked", code: "IFC_TAINT_BLOCKED", error: "Assay relay blocked: execution context is IFC-tainted." },
        { status: 403, headers: { "cache-control": "no-store", "x-signet-decision": "DENY", "x-signet-rule": "ifc-taint-blocked" } },
      );
    }
    let reqUrl: URL;
    let allowedUrl: URL;
    try {
      reqUrl = new URL(request.url);
      allowedUrl = new URL(policy.allowedOrigin);
    } catch {
      return Response.json(
        { ok: false, broker: "signet-assay", rule: "invalid-url", error: "Invalid Assay relay URL." },
        { status: 400, headers: { "cache-control": "no-store", "x-signet-decision": "DENY" } },
      );
    }
    const prefix = (policy.allowedPathPrefix ?? "/api/assay/relay").replace(/\/+$/, "");
    if (
      reqUrl.protocol !== "https:" ||
      reqUrl.origin.toLowerCase() !== allowedUrl.origin.toLowerCase() ||
      hasPathSmuggling(reqUrl.pathname, request.url) ||
      !(reqUrl.pathname === prefix || reqUrl.pathname.startsWith(`${prefix}/`))
    ) {
      return Response.json(
        { ok: false, broker: "signet-assay", rule: "assay-route-blocked", error: "Outbound Assay request outside allowlisted origin/path." },
        { status: 403, headers: { "cache-control": "no-store", "x-signet-decision": "DENY", "x-signet-rule": "assay-route-blocked" } },
      );
    }
    const realToken = await options.mintToken(envRecord, policy);
    if (!realToken) {
      return Response.json(
        { ok: false, broker: "signet-assay", rule: "missing-assay-secret", error: "Assay relay secret not configured." },
        { status: 503, headers: { "cache-control": "no-store" } },
      );
    }
    const headers = new Headers(request.headers);
    headers.delete("authorization");
    headers.delete("cookie");
    headers.delete("proxy-authorization");
    headers.set("authorization", `Bearer ${realToken}`);
    const upstreamReq = new Request(request.url, {
      method: request.method,
      headers,
      body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
      redirect: "manual",
    });
    const upstreamRes = await runFetch(upstreamReq);
    options.onAudit?.({
      ts: Date.now(),
      sessionId: policy.sessionId ?? ctx?.containerId ?? "unknown",
      method: request.method.toUpperCase(),
      host: reqUrl.hostname.toLowerCase(),
      path: reqUrl.pathname,
      repo: null,
      decision: "ALLOW",
      rule: "assay.relay",
      status: upstreamRes.status,
    });
    const outHeaders = new Headers(upstreamRes.headers);
    outHeaders.set("x-signet-decision", "ALLOW");
    outHeaders.set("x-signet-action", "assay.relay");
    for (const [k, v] of outHeaders.entries()) {
      if (v.includes(realToken)) outHeaders.set(k, v.split(realToken).join("[REDACTED_BY_SIGNET]"));
    }
    const ct = (outHeaders.get("content-type") ?? "").toLowerCase();
    if (ct.includes("json") || ct.startsWith("text/")) {
      const text = await upstreamRes.text();
      const scrubbed = scrubTokenReflection(text, realToken).text;
      outHeaders.delete("content-length");
      return new Response(scrubbed, { status: upstreamRes.status, statusText: upstreamRes.statusText, headers: outHeaders });
    }
    return new Response(upstreamRes.body, { status: upstreamRes.status, statusText: upstreamRes.statusText, headers: outHeaders });
  };
}

// ---------------------------------------------------------------------------
// In-isolate bounded audit ring buffer (metadata only, strictly zero secrets)
// ---------------------------------------------------------------------------

const SIGNET_AUDIT_RING_MAX = 100;
const signetAuditRing: SignetAuditEntry[] = [];

export function recordSignetAudit(entry: SignetAuditEntry): void {
  signetAuditRing.push({
    ts: entry.ts,
    sessionId: entry.sessionId,
    method: entry.method,
    host: entry.host,
    path: entry.path,
    repo: entry.repo,
    decision: entry.decision,
    rule: entry.rule,
    status: entry.status,
  });
  if (signetAuditRing.length > SIGNET_AUDIT_RING_MAX) {
    signetAuditRing.splice(0, signetAuditRing.length - SIGNET_AUDIT_RING_MAX);
  }
}

export function readSignetAuditLog(sessionId?: string, limit = 30): SignetAuditEntry[] {
  const cap = Math.max(1, Math.min(SIGNET_AUDIT_RING_MAX, Math.floor(limit)));
  const filtered = sessionId ? signetAuditRing.filter((e) => e.sessionId === sessionId) : signetAuditRing;
  return filtered.slice(-cap).reverse();
}
