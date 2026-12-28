/**
 * Declarative Multi-Provider Signet Outbound Broker
 *
 * Generalizes Signet's zero-secret ContainerProxy outbound broker to Spore,
 * GitLab (public or self-hosted), and Cloudflare API:
 *
 * 1. Capability absence: sandboxes hold only non-secret placeholders; Worker stamps auth.
 * 2. Strict host + port pinning: non-default ports are rejected unless explicitly listed as host:port.
 * 3. Path-smuggling defense: rejects userinfo, traversal, backslashes, and percent-encoded
 *    unreserved ASCII characters (allowing exactly one %2F-encoded project segment on GitLab /projects/<id>).
 * 4. Strict per-mode allowlists (Cloudflare credential-returning routes blocked in EVERY mode;
 *    Spore git-upload-pack treated as read, git-receive-pack pkt-line protected-branch check in work mode).
 * 5. Fail-closed monotonic scope narrowing (sharedProviderLimit) across all providers.
 * 6. Sticky IFC taint (403 IFC_TAINT_BLOCKED) on writes; streaming bypass for SSE/git-upload-pack.
 */

import {
  extractAllowedReposFromScope,
  isSignetPolicyTainted,
  parseGitReceivePackRefs,
  readPushHead,
  scrubTokenReflection,
  type SignetAuditEntry,
  type SignetMode,
} from "./signet";

export type SignetProviderId = "cloudflare" | "gitlab" | "spore";
export const ALL_SIGNET_PROVIDERS: readonly SignetProviderId[] = ["spore", "gitlab", "cloudflare"];

export const SIGNET_PROVIDER_PLACEHOLDERS: Record<SignetProviderId, string> = {
  cloudflare: "signet_cf_placeholder_not_a_real_token",
  gitlab: "signet_gl_placeholder_not_a_real_token",
  spore: "signet_spore_placeholder_not_a_real_token",
};

export interface SignetProviderPolicy {
  provider: SignetProviderId;
  mode: SignetMode;
  sessionId?: string;
  /** Host allowlist (lowercase host, or explicit host:port when non-default port is intentional). */
  allowedHosts: string[];
  /**
   * Provider-specific scope allowlist:
   * - cloudflare: account/zone IDs (e.g. ["account:abc123", "zone:def456", "account:*"])
   * - gitlab: project paths / globs (e.g. ["group/repo", "group/*"])
   * - spore: repo slugs / globs (e.g. ["acoyfellow/*", "acoyfellow/my-ax"])
   */
  allowedScopes: string[];
  /** Env key in the Worker holding the real credential (never exposed to the sandbox). */
  envTokenKey: string;
  /** Optional auth header style (defaults to Bearer Authorization). */
  authHeader?: "authorization" | "private-token" | "basic-git";
  /** Sticky IFC taint bitmask / flag from Spore cell. */
  ifcTainted?: boolean;
  ifcMask?: number;
  allowDestructive?: boolean;
}

export type SignetProviderDecision =
  | {
      allow: true;
      provider: SignetProviderId;
      host: string;
      scope: string | null;
      action: string;
      injectAuth?: boolean;
    }
  | {
      allow: false;
      status: 400 | 403;
      provider: SignetProviderId;
      host: string;
      scope?: string | null;
      rule: string;
      reason: string;
    };

/** Rejects percent-encoded unreserved ASCII letters/digits/-/_/~ and traversal segments. */
export function hasSmuggledPathEncoding(
  rawPathname: string,
  options: { allowSingleGitlabProjectSlash?: boolean } = {},
): boolean {
  if (rawPathname.includes("\\") || rawPathname.includes("\0")) return true;
  if (/(?:^|\/)\.\.?(?:\/|$)/.test(rawPathname)) return true;
  if (/%2e/i.test(rawPathname) || /%5c/i.test(rawPathname) || /%00/i.test(rawPathname)) {
    return true;
  }

  // Check %2f: forbidden everywhere except optionally inside the single GitLab /api/v4/projects/<group%2Frepo> segment.
  let pathnameToCheck = rawPathname;
  if (options.allowSingleGitlabProjectSlash) {
    const m = rawPathname.match(/^(\/api\/v4\/projects\/)([^/]+)(\/.*)?$/i);
    if (m) {
      const encodedProject = m[2]!;
      const rest = m[3] ?? "";
      // Only check rest for %2f; inside encodedProject allow %2f/%2F (subgroups/repo) but not traversal/unreserved-encoding.
      if (/%2f/i.test(rest)) return true;
      pathnameToCheck = m[1]! + encodedProject.replace(/%2f/gi, "/") + rest;
    } else if (/%2f/i.test(rawPathname)) {
      return true;
    }
  } else if (/%2f/i.test(rawPathname)) {
    return true;
  }

  // Any percent-encoded unreserved ASCII character (A-Z, a-z, 0-9, -, _, ~).
  const matches = pathnameToCheck.matchAll(/%([0-9a-fA-F]{2})/g);
  for (const m of matches) {
    const code = parseInt(m[1]!, 16);
    const isUpper = code >= 0x41 && code <= 0x5a;
    const isLower = code >= 0x61 && code <= 0x7a;
    const isDigit = code >= 0x30 && code <= 0x39;
    const isUnreservedPunct = code === 0x2d || code === 0x5f || code === 0x7e;
    if (isUpper || isLower || isDigit || isUnreservedPunct) return true;
  }
  return false;
}

function scopeMatchesPattern(candidate: string, pattern: string): boolean {
  if (candidate === pattern) return true;
  if (pattern.endsWith("/*")) {
    const prefix = pattern.slice(0, -1);
    return candidate.startsWith(prefix) && candidate.length > prefix.length;
  }
  if (pattern.endsWith(":*")) {
    const prefix = pattern.slice(0, -1);
    return candidate.startsWith(prefix) && candidate.length > prefix.length;
  }
  return false;
}

function matchGlobScope(target: string, patterns: readonly string[]): boolean {
  const norm = target.trim().toLowerCase();
  if (!norm) return false;
  for (const raw of patterns) {
    const pat = raw.trim().toLowerCase();
    if (!pat) continue;
    if (scopeMatchesPattern(norm, pat)) return true;
  }
  return false;
}

function isHostAndPortAllowed(
  url: URL,
  allowedHosts: readonly string[],
  allowHttpForLocalTest: boolean,
): { ok: true; host: string } | { ok: false; rule: "host-not-allowed" | "port-not-allowed"; host: string } {
  const hostname = url.hostname.toLowerCase();
  const explicitHostPort = url.port ? `${hostname}:${url.port}` : hostname;
  const normalizedAllowed = new Set(allowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean));

  if (url.port) {
    // Non-default port: ONLY allowed if explicitly configured as host:port or in local HTTP test mode
    if (normalizedAllowed.has(explicitHostPort)) {
      return { ok: true, host: explicitHostPort };
    }
    if (allowHttpForLocalTest && url.protocol === "http:" && normalizedAllowed.has(hostname)) {
      return { ok: true, host: hostname };
    }
    if (normalizedAllowed.has(hostname)) {
      return { ok: false, rule: "port-not-allowed", host: explicitHostPort };
    }
    return { ok: false, rule: "host-not-allowed", host: explicitHostPort };
  }

  if (!normalizedAllowed.has(hostname)) {
    return { ok: false, rule: "host-not-allowed", host: hostname };
  }
  return { ok: true, host: hostname };
}

function toBase64(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

// ---------------------------------------------------------------------------
// Cloudflare API strict per-mode allowlists
// ---------------------------------------------------------------------------

/** Any path containing these segments mints or returns credentials — denied in EVERY mode including GET. */
const CF_CREDENTIAL_SEGMENTS = new Set([
  "token",
  "tokens",
  "service_tokens",
  "temp-access-credentials",
  "credentials",
  "secrets",
  "secret",
  "keys",
  "api_keys",
]);

/** Safe read-only top-level resource prefixes under /client/v4/accounts/<id>/... */
const CF_ACCOUNT_READ_ALLOWLIST = new Set([
  "workers",
  "d1",
  "storage",
  "r2",
  "pages",
  "queues",
  "vectorize",
  "ai",
  "analytics_engine",
  "alerting",
  "logs",
  "diagnostics",
]);

/** Safe read-only top-level resource prefixes under /client/v4/zones/<id>/... */
const CF_ZONE_READ_ALLOWLIST = new Set([
  "dns_records",
  "workers",
  "rulesets",
  "analytics",
  "settings",
  "custom_hostnames",
]);

/** Explicitly allowed write routes in `full` mode ONLY (never in `work` or `readonly`). */
function isCloudflareFullWriteAllowed(root: string, subPath: readonly string[], method: string): boolean {
  if (method === "DELETE") return false;
  const s0 = subPath[0] ?? "";
  const s1 = subPath[1] ?? "";
  if (root === "accounts") {
    if (s0 === "workers" && s1 === "scripts") {
      return subPath.length === 3 && subPath[3] === undefined;
    }
    if (s0 === "workers" && s1 === "deployments") return true;
    if (s0 === "storage" && s1 === "kv") return true;
    if (s0 === "r2" && s1 === "buckets" && subPath.length <= 3) return true;
    if (s0 === "d1" && s1 === "database") {
      return method === "POST" && subPath.length === 2;
    }
    if (s0 === "queues" && subPath.length <= 3) return true;
    return false;
  }
  if (root === "zones") {
    if (s0 === "workers" && s1 === "routes") return true;
    return false;
  }
  return false;
}

const PROTECTED_BRANCH_REFS = new Set(["refs/heads/main", "refs/heads/master"]);

export function evaluateProviderRequest(
  request: Pick<Request, "method" | "url">,
  policy: SignetProviderPolicy,
  options: { bodyBytes?: Uint8Array | null; allowHttpForLocalTest?: boolean } = {},
): SignetProviderDecision {
  const method = request.method.toUpperCase();
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return { allow: false, status: 400, provider: policy.provider, host: "", rule: "invalid-url", reason: "Malformed request URL." };
  }

  const hostCheck = isHostAndPortAllowed(url, policy.allowedHosts, options.allowHttpForLocalTest === true);
  if (!hostCheck.ok) {
    return {
      allow: false,
      status: 403,
      provider: policy.provider,
      host: hostCheck.host,
      rule: hostCheck.rule,
      reason:
        hostCheck.rule === "port-not-allowed"
          ? `Non-default port on '${hostCheck.host}' is blocked by Signet.`
          : `Host '${hostCheck.host}' is not allowed for provider '${policy.provider}'.`,
    };
  }
  const host = hostCheck.host;

  if (url.protocol !== "https:" && !(options.allowHttpForLocalTest && url.protocol === "http:")) {
    return { allow: false, status: 403, provider: policy.provider, host, rule: "https-required", reason: "Signet requires HTTPS." };
  }
  if (url.username || url.password) {
    return { allow: false, status: 403, provider: policy.provider, host, rule: "userinfo-blocked", reason: "URL userinfo credentials are not permitted." };
  }
  if (hasSmuggledPathEncoding(url.pathname, { allowSingleGitlabProjectSlash: policy.provider === "gitlab" })) {
    return { allow: false, status: 403, provider: policy.provider, host, rule: "path-smuggling", reason: "Encoded or traversal path segments are blocked by Signet." };
  }

  const segments = url.pathname.split("/").filter(Boolean);
  const lowerSegs = segments.map((s) => s.toLowerCase());

  // Spore git-upload-pack is a POST used for read-only git clone/fetch!
  const isSporeGitUploadPack =
    policy.provider === "spore" &&
    method === "POST" &&
    segments.length === 3 &&
    lowerSegs[2] === "git-upload-pack";
  const isRead = method === "GET" || method === "HEAD" || isSporeGitUploadPack;

  const tainted = isSignetPolicyTainted({ ifcTainted: policy.ifcTainted, ifcMask: policy.ifcMask });
  if (!isRead && tainted) {
    return {
      allow: false,
      status: 403,
      provider: policy.provider,
      host,
      rule: "ifc-taint-blocked",
      reason: `${policy.provider} write (${method} ${url.pathname}) blocked: execution context is IFC-tainted (IFC_TAINT_BLOCKED).`,
    };
  }
  if (!isRead && policy.mode === "readonly") {
    return {
      allow: false,
      status: 403,
      provider: policy.provider,
      host,
      rule: "readonly-write-blocked",
      reason: `${policy.provider} writes are blocked in readonly mode.`,
    };
  }

  // --- SPORE (explicit route allowlist) ---
  if (policy.provider === "spore") {
    const svc = url.searchParams.get("service");
    const isGitInfoUpload =
      method === "GET" && segments.length === 4 && lowerSegs[2] === "info" && lowerSegs[3] === "refs" && svc === "git-upload-pack";
    const isGitInfoReceive =
      method === "GET" && segments.length === 4 && lowerSegs[2] === "info" && lowerSegs[3] === "refs" && svc === "git-receive-pack";
    const isGitReceivePack = method === "POST" && segments.length === 3 && lowerSegs[2] === "git-receive-pack";
    const isGitSmart = isGitInfoUpload || isGitInfoReceive || isSporeGitUploadPack || isGitReceivePack;

    if (policy.authHeader === "basic-git" && !isGitSmart) {
      if (method === "GET" || method === "HEAD") {
        return {
          allow: true,
          provider: "spore",
          host,
          scope: null,
          action: "public.read",
          injectAuth: false,
        };
      }
      return {
        allow: false,
        status: 403,
        provider: "spore",
        host,
        rule: "spore-git-token-route-forbidden",
        reason: "Spore git credentials are confined strictly to Git Smart HTTP routes.",
      };
    }
    if (lowerSegs[0] === "admin" || lowerSegs[0] === "account" || lowerSegs[0] === "api") {
      return {
        allow: false,
        status: 403,
        provider: "spore",
        host,
        rule: "spore-admin-blocked",
        reason: `Spore route '/${lowerSegs[0]}' is outside repository scope and blocked by Signet.`,
      };
    }
    if (segments.length >= 2) {
      const owner = lowerSegs[0]!;
      const repoName = lowerSegs[1]!.replace(/\.git$/, "");
      const repoSlug = `${owner}/${repoName}`;
      if (!matchGlobScope(repoSlug, policy.allowedScopes)) {
        return {
          allow: false,
          status: 403,
          provider: "spore",
          host,
          scope: repoSlug,
          rule: "scope-not-allowed",
          reason: `Spore repository '${repoSlug}' is not in this chat's allowlist.`,
        };
      }

      if (isGitInfoReceive && (policy.mode === "readonly" || tainted)) {
        return {
          allow: false,
          status: 403,
          provider: "spore",
          host,
          scope: repoSlug,
          rule: tainted ? "ifc-taint-blocked" : "readonly-write-blocked",
          reason: "Spore git-receive-pack negotiation is blocked in readonly/tainted sessions.",
        };
      }

      const sub = lowerSegs.slice(2);
      const SPORE_FORBIDDEN_SUBPATHS = new Set(["exec", "settings", "visibility", "secrets", "tokens", "credentials", "members", "hooks"]);
      if (sub.some((s) => SPORE_FORBIDDEN_SUBPATHS.has(s))) {
        return {
          allow: false,
          status: 403,
          provider: "spore",
          host,
          scope: repoSlug,
          rule: "spore-route-forbidden",
          reason: `Spore route '/${repoSlug}/${sub.join("/")}' is blocked by Signet.`,
        };
      }

      if (method === "DELETE") {
        if (!policy.allowDestructive || policy.mode !== "full") {
          return {
            allow: false,
            status: 403,
            provider: "spore",
            host,
            scope: repoSlug,
            rule: "spore-repo-delete-blocked",
            reason: `DELETE on Spore path '/${repoSlug}/${sub.join("/")}' is blocked by Signet.`,
          };
        }
        return { allow: true, provider: "spore", host, scope: repoSlug, action: "spore.repo.delete" };
      }

      if (isGitInfoUpload || isSporeGitUploadPack) {
        return { allow: true, provider: "spore", host, scope: repoSlug, action: "spore.git.read" };
      }
      if (isGitInfoReceive) {
        return { allow: true, provider: "spore", host, scope: repoSlug, action: "spore.git.write" };
      }
      if (isGitReceivePack) {
        if (policy.mode === "work") {
          if (!options.bodyBytes) {
            return {
              allow: false,
              status: 403,
              provider: "spore",
              host,
              scope: repoSlug,
              rule: "spore-push-uninspected",
              reason: "Spore git-receive-pack push must be inspected for protected branches in work mode.",
            };
          }
          const parsed = parseGitReceivePackRefs(options.bodyBytes);
          if (!parsed.ok) {
            return {
              allow: false,
              status: 403,
              provider: "spore",
              host,
              scope: repoSlug,
              rule: "spore-push-parse-failed",
              reason: parsed.reason,
            };
          }
          const blockedRef = parsed.refs.find((ref) => PROTECTED_BRANCH_REFS.has(ref.toLowerCase()));
          if (blockedRef) {
            return {
              allow: false,
              status: 403,
              provider: "spore",
              host,
              scope: repoSlug,
              rule: "protected-branch-blocked",
              reason: `Direct push to '${blockedRef}' on Spore repo '${repoSlug}' is blocked in work mode. Push a feature branch instead.`,
            };
          }
        }
        return { allow: true, provider: "spore", host, scope: repoSlug, action: "spore.git.write" };
      }

      if (isRead) {
        return { allow: true, provider: "spore", host, scope: repoSlug, action: "spore.read" };
      }
      if (policy.mode !== "full") {
        return {
          allow: false,
          status: 403,
          provider: "spore",
          host,
          scope: repoSlug,
          rule: "spore-write-not-allowed",
          reason: `Spore write (${method} /${repoSlug}/${sub.join("/")}) is not on the work-mode allowlist.`,
        };
      }
      return { allow: true, provider: "spore", host, scope: repoSlug, action: "spore.write" };
    }
    return { allow: false, status: 403, provider: "spore", host, rule: "spore-unscoped-route", reason: "Spore calls must target an allowlisted owner/repo." };
  }

  // --- GITLAB API (strict allowlist) ---
  if (policy.provider === "gitlab") {
    if (lowerSegs[0] !== "api" || lowerSegs[1] !== "v4") {
      return { allow: false, status: 403, provider: "gitlab", host, rule: "gitlab-route-blocked", reason: "Only /api/v4/* routes are allowed for GitLab." };
    }
    if (lowerSegs[2] === "user" && isRead && lowerSegs.length === 3) {
      return { allow: true, provider: "gitlab", host, scope: null, action: "gitlab.user.read" };
    }
    if (lowerSegs[2] === "projects" && segments[3]) {
      let decodedProject: string;
      try {
        decodedProject = decodeURIComponent(segments[3]).trim().toLowerCase();
      } catch {
        return { allow: false, status: 400, provider: "gitlab", host, rule: "invalid-url", reason: "Invalid URL encoding in GitLab project segment." };
      }
      if (!decodedProject || decodedProject.includes("..") || !matchGlobScope(decodedProject, policy.allowedScopes)) {
        return { allow: false, status: 403, provider: "gitlab", host, scope: decodedProject, rule: "scope-not-allowed", reason: `GitLab project '${decodedProject}' is not in this chat's allowlist.` };
      }

      const subPath = lowerSegs.slice(4);
      const s0 = subPath[0] ?? "";
      const GL_FORBIDDEN_SUBS = new Set([
        "variables",
        "deploy_tokens",
        "deploy_keys",
        "access_tokens",
        "hooks",
        "members",
        "transfer",
        "protected_branches",
        "protected_tags",
        "runners",
      ]);
      if (subPath.some((seg) => GL_FORBIDDEN_SUBS.has(seg))) {
        return {
          allow: false,
          status: 403,
          provider: "gitlab",
          host,
          scope: decodedProject,
          rule: "gitlab-secret-or-admin-blocked",
          reason: `GitLab route '/projects/${decodedProject}/${subPath.join("/")}' is blocked in every mode.`,
        };
      }

      if (method === "DELETE") {
        return {
          allow: false,
          status: 403,
          provider: "gitlab",
          host,
          scope: decodedProject,
          rule: "gitlab-delete-blocked",
          reason: `GitLab DELETE on '${decodedProject}/${subPath.join("/")}' is blocked by Signet.`,
        };
      }

      const GL_SAFE_READ_SUBS = new Set(["", "issues", "merge_requests", "repository", "pipelines", "jobs", "releases", "labels", "milestones"]);
      if (isRead) {
        if (!GL_SAFE_READ_SUBS.has(s0)) {
          return {
            allow: false,
            status: 403,
            provider: "gitlab",
            host,
            scope: decodedProject,
            rule: "gitlab-route-not-allowed",
            reason: `GitLab read route '${s0}' is not on Signet's allowlist.`,
          };
        }
        return { allow: true, provider: "gitlab", host, scope: decodedProject, action: "gitlab.project.read" };
      }

      if (policy.mode === "work") {
        const isSafeIssueOrMrWrite =
          (s0 === "issues" || s0 === "merge_requests") &&
          !subPath.includes("merge") &&
          (method === "POST" || method === "PUT");
        if (!isSafeIssueOrMrWrite) {
          return {
            allow: false,
            status: 403,
            provider: "gitlab",
            host,
            scope: decodedProject,
            rule: "gitlab-write-not-allowed",
            reason: `GitLab write (${method} /projects/${decodedProject}/${subPath.join("/")}) is blocked in work mode.`,
          };
        }
        return { allow: true, provider: "gitlab", host, scope: decodedProject, action: "gitlab.project.write" };
      }

      const GL_FULL_WRITE_SUBS = new Set(["issues", "merge_requests", "releases", "repository", "labels", "milestones"]);
      if (!GL_FULL_WRITE_SUBS.has(s0)) {
        return {
          allow: false,
          status: 403,
          provider: "gitlab",
          host,
          scope: decodedProject,
          rule: "gitlab-write-not-allowed",
          reason: `GitLab write (${method} /projects/${decodedProject}/${subPath.join("/")}) is not on Signet's allowlist.`,
        };
      }
      return { allow: true, provider: "gitlab", host, scope: decodedProject, action: "gitlab.project.write" };
    }
    return { allow: false, status: 403, provider: "gitlab", host, rule: "gitlab-unscoped-route", reason: "GitLab API calls must target an allowlisted project." };
  }

  // --- CLOUDFLARE API (strict per-mode allowlist) ---
  if (policy.provider === "cloudflare") {
    if (lowerSegs[0] !== "client" || lowerSegs[1] !== "v4") {
      return { allow: false, status: 403, provider: "cloudflare", host, rule: "cf-route-blocked", reason: "Only /client/v4/* routes are allowed for Cloudflare API." };
    }
    // Block ANY credential-minting or credential-returning route in EVERY mode (including GET and full)
    if (lowerSegs.some((seg) => CF_CREDENTIAL_SEGMENTS.has(seg))) {
      return {
        allow: false,
        status: 403,
        provider: "cloudflare",
        host,
        rule: "cf-credential-route-blocked",
        reason: "Cloudflare routes that mint or return credentials/tokens/secrets are blocked in every mode.",
      };
    }

    const root = lowerSegs[2] ?? "";
    const targetId = lowerSegs[3] ?? "";
    if ((root === "accounts" || root === "zones") && targetId) {
      const scopeKey = `${root === "accounts" ? "account" : "zone"}:${targetId}`;
      const allowed = matchGlobScope(scopeKey, policy.allowedScopes) || matchGlobScope(targetId, policy.allowedScopes);
      if (!allowed) {
        return { allow: false, status: 403, provider: "cloudflare", host, scope: scopeKey, rule: "scope-not-allowed", reason: `Cloudflare ${scopeKey} is not in this chat's allowlist.` };
      }
      const subPath = lowerSegs.slice(4);
      const s0 = subPath[0] ?? "";

      if (isRead) {
        const readAllow = root === "accounts" ? CF_ACCOUNT_READ_ALLOWLIST : CF_ZONE_READ_ALLOWLIST;
        if (!s0 || !readAllow.has(s0)) {
          return {
            allow: false,
            status: 403,
            provider: "cloudflare",
            host,
            scope: scopeKey,
            rule: "cf-route-not-allowed",
            reason: `Cloudflare read route '${s0 || "/"}' is not on Signet's allowlist.`,
          };
        }
        return { allow: true, provider: "cloudflare", host, scope: scopeKey, action: `cf.${root}.read` };
      }

      // Writes: blocked in work mode; only explicitly allowlisted non-credential operational writes pass in full mode
      if (policy.mode !== "full") {
        return {
          allow: false,
          status: 403,
          provider: "cloudflare",
          host,
          scope: scopeKey,
          rule: "cf-write-requires-full",
          reason: `Cloudflare write (${method} /${root}/${targetId}/${subPath.join("/")}) is blocked in ${policy.mode} mode.`,
        };
      }
      if (!isCloudflareFullWriteAllowed(root, subPath, method)) {
        return {
          allow: false,
          status: 403,
          provider: "cloudflare",
          host,
          scope: scopeKey,
          rule: "cf-write-not-allowed",
          reason: `Cloudflare write (${method} /${root}/${targetId}/${subPath.join("/")}) is not on Signet's allowed write list.`,
        };
      }
      return { allow: true, provider: "cloudflare", host, scope: scopeKey, action: `cf.${root}.write` };
    }
    return { allow: false, status: 403, provider: "cloudflare", host, rule: "cf-unscoped-route", reason: "Cloudflare API calls must target an allowlisted account or zone." };
  }

  return { allow: false, status: 403, provider: policy.provider, host, rule: "provider-unknown", reason: "Unknown Signet provider." };
}

export interface SignetProviderHandlerOptions {
  fetcher?: (req: Request) => Promise<Response>;
  onAudit?: (entry: SignetAuditEntry) => void;
  allowHttpForLocalTest?: boolean;
}

export function createSignetProviderHandler(options: SignetProviderHandlerOptions = {}) {
  const runFetch = options.fetcher ?? ((req: Request) => fetch(req));

  return async function signetProviderOutboundHandler(
    request: Request,
    env: unknown,
    ctx: { containerId?: string; params?: unknown },
  ): Promise<Response> {
    const envRecord = (env && typeof env === "object" ? env : {}) as Record<string, unknown>;
    const policy = ctx?.params as SignetProviderPolicy | undefined;
    if (!policy || !policy.provider) {
      return Response.json(
        { ok: false, broker: "signet", rule: "provider-unconfigured", error: "Signet provider policy missing." },
        { status: 403, headers: { "cache-control": "no-store" } },
      );
    }

    const sessionId = policy.sessionId ?? ctx?.containerId ?? "unknown";
    const url = new URL(request.url);
    const method = request.method.toUpperCase();

    let pushHeadBytes: Uint8Array | null = null;
    let forwardBody: ReadableStream<Uint8Array> | null = request.body;
    const needsSporePushInspect =
      policy.provider === "spore" &&
      method === "POST" &&
      url.pathname.toLowerCase().endsWith("/git-receive-pack") &&
      policy.mode === "work";
    if (needsSporePushInspect && request.body) {
      const inspected = await readPushHead(request.body);
      pushHeadBytes = inspected.head;
      forwardBody = inspected.body;
    }

    const decision = evaluateProviderRequest(request, policy, {
      bodyBytes: pushHeadBytes,
      allowHttpForLocalTest: options.allowHttpForLocalTest,
    });

    if (!decision.allow) {
      options.onAudit?.({
        ts: Date.now(),
        sessionId,
        method,
        host: decision.host,
        path: url.pathname,
        repo: decision.scope ?? null,
        decision: "DENY",
        rule: decision.rule,
        status: decision.status,
      });
      return Response.json(
        {
          ok: false,
          broker: "signet",
          provider: policy.provider,
          rule: decision.rule,
          code: decision.rule === "ifc-taint-blocked" ? "IFC_TAINT_BLOCKED" : decision.rule.toUpperCase().replace(/-/g, "_"),
          error: decision.reason,
        },
        {
          status: decision.status,
          headers: {
            "cache-control": "no-store",
            "x-signet-decision": "DENY",
            "x-signet-rule": decision.rule,
            "x-signet-provider": policy.provider,
          },
        },
      );
    }

    const rawToken = envRecord[policy.envTokenKey];
    const realToken = typeof rawToken === "string" && rawToken.trim() ? rawToken.trim() : null;
    if (!realToken) {
      return Response.json(
        { ok: false, broker: "signet", provider: policy.provider, rule: "missing-broker-token", error: "Signet provider token not configured." },
        { status: 503, headers: { "cache-control": "no-store" } },
      );
    }

    const upstreamHeaders = new Headers(request.headers);
    upstreamHeaders.delete("authorization");
    upstreamHeaders.delete("private-token");
    upstreamHeaders.delete("proxy-authorization");
    upstreamHeaders.delete("cookie");
    upstreamHeaders.delete("x-forwarded-for");

    if (decision.injectAuth !== false) {
      if (policy.authHeader === "private-token") {
        upstreamHeaders.set("private-token", realToken);
      } else if (policy.authHeader === "basic-git") {
        upstreamHeaders.set("authorization", `Basic ${toBase64(`crew-passport:${realToken}`)}`);
      } else {
        upstreamHeaders.set("authorization", `Bearer ${realToken}`);
      }
    }

    const upstreamInit: RequestInit = { method, headers: upstreamHeaders, redirect: "manual" };
    if (method !== "GET" && method !== "HEAD") {
      upstreamInit.body = forwardBody;
      (upstreamInit as RequestInit & { duplex?: "half" }).duplex = "half";
    }

    const upstreamRes = await runFetch(new Request(request.url, upstreamInit));

    const safeHeaders = new Headers();
    let redactedCount = 0;
    upstreamRes.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (lower === "set-cookie" || lower === "authorization" || lower === "private-token") return;
      const scrubbed = scrubTokenReflection(value, realToken);
      redactedCount += scrubbed.redactedCount;
      safeHeaders.set(key, scrubbed.text);
    });
    safeHeaders.set("x-signet-decision", "ALLOW");
    safeHeaders.set("x-signet-provider", policy.provider);
    safeHeaders.set("x-signet-action", decision.action);

    const contentType = (upstreamRes.headers.get("content-type") ?? "").toLowerCase();
    // Never buffer event streams (e.g. Spore MCP SSE) or git-upload-pack streams
    const isStream = contentType.includes("text/event-stream") || contentType.includes("x-git-upload-pack-result");
    const isTextLike = !isStream && (contentType.includes("json") || contentType.includes("text/") || contentType.includes("xml"));
    let responseBody: BodyInit | null = upstreamRes.body;
    if (isTextLike) {
      const raw = await upstreamRes.arrayBuffer();
      const scrubbed = scrubTokenReflection(new TextDecoder().decode(raw), realToken);
      redactedCount += scrubbed.redactedCount;
      responseBody = scrubbed.redactedCount > 0 ? scrubbed.text : raw;
      safeHeaders.delete("content-length");
    }

    options.onAudit?.({
      ts: Date.now(),
      sessionId,
      method,
      host: decision.host,
      path: url.pathname,
      repo: decision.scope,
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

// ---------------------------------------------------------------------------
// Fail-closed monotonic scope extraction & intersection (mirrors sharedRepoLimit)
// ---------------------------------------------------------------------------

/** Returns true if a scope entry explicitly names ANY provider prefix (even if malformed). */
export function providerPrefixOf(raw: string): SignetProviderId | null {
  const entry = raw.trim().toLowerCase();
  if (entry.startsWith("cf:") || entry.startsWith("account:") || entry.startsWith("zone:")) return "cloudflare";
  if (entry.startsWith("gitlab:") || /^https?:\/\/[^/]*gitlab[^/]*\//i.test(entry)) return "gitlab";
  if (entry.startsWith("spore:") || /^https?:\/\/spore\.customer0\.dev\//i.test(entry)) return "spore";
  return null;
}

export function hasAnyProviderScopeEntry(scope: readonly string[]): boolean {
  return scope.some((entry) => providerPrefixOf(entry) !== null);
}

/**
 * Extract scopes for one provider from a chat's `scope` array.
 * - `invalid: true` when an entry starts with this provider's prefix but fails to parse
 *   (e.g. `gitlab:repo`, `cf:accounts:abc`, `spore:bad`) -> callers MUST fail closed (`[]`).
 */
export function extractProviderScopesDetailed(
  provider: SignetProviderId,
  scope: readonly string[],
): { scopes: string[]; invalid: boolean } {
  const out = new Set<string>();
  let invalid = false;
  for (const raw of scope) {
    const entry = raw.trim().toLowerCase();
    if (!entry) continue;
    const prefix = providerPrefixOf(entry);
    if (prefix !== provider) continue;

    if (provider === "cloudflare") {
      const m = entry.match(/^(?:cf:)?(account|zone):([a-z0-9._-]+|\*)$/);
      if (m) out.add(`${m[1]}:${m[2]}`);
      else invalid = true;
    } else if (provider === "gitlab") {
      if (entry.startsWith("gitlab:")) {
        const rest = entry.slice(7).replace(/^\/+|\/+$/g, "");
        if (/^[a-z0-9._-]+(?:\/[a-z0-9._-]+|\/\*)+$/.test(rest)) out.add(rest);
        else invalid = true;
      } else {
        try {
          const u = new URL(entry);
          const path = u.pathname.replace(/^\/+|\/+$|\.git$/g, "").toLowerCase();
          if (path.includes("/")) out.add(path);
          else invalid = true;
        } catch {
          invalid = true;
        }
      }
    } else if (provider === "spore") {
      if (entry.startsWith("spore:")) {
        const rest = entry.slice(6).replace(/^\/+|\/+$|\.git$/g, "");
        if (/^[a-z0-9._-]+\/(?:[a-z0-9._-]+|\*)$/.test(rest)) out.add(rest);
        else invalid = true;
      } else {
        try {
          const u = new URL(entry);
          const segs = u.pathname.split("/").filter(Boolean);
          if (segs.length >= 2) {
            out.add(`${segs[0]!.toLowerCase()}/${segs[1]!.replace(/\.git$/i, "").toLowerCase()}`);
          } else {
            invalid = true;
          }
        } catch {
          invalid = true;
        }
      }
    }
  }
  return { scopes: [...out], invalid };
}

export function extractProviderScopesFromScope(
  provider: SignetProviderId,
  scope: readonly string[],
): string[] {
  const res = extractProviderScopesDetailed(provider, scope);
  return res.invalid ? [] : res.scopes;
}

export function intersectProviderScopes(a: readonly string[], b: readonly string[]): string[] {
  const normA = [...new Set(a.map((v) => v.trim().toLowerCase()).filter(Boolean))];
  const normB = [...new Set(b.map((v) => v.trim().toLowerCase()).filter(Boolean))];
  const out = new Set<string>();
  for (const x of normA) {
    if (normB.some((y) => scopeMatchesPattern(x, y))) out.add(x);
  }
  for (const y of normB) {
    if (normA.some((x) => scopeMatchesPattern(y, x))) out.add(y);
  }
  return [...out];
}

/**
 * Fail-closed monotonic provider limit across makers (creator + target parent):
 * - Returns `null` ONLY when NO maker restricts ANY provider (neither GitHub nor Spore/GitLab/Cloudflare).
 * - If ANY maker has a malformed prefix for this provider -> returns `[]` (blocked).
 * - If ANY maker restricts ANY provider (e.g. GitHub repo or Spore repo) and does NOT grant this provider ->
 *   this provider defaults to `[]` (none), NEVER `null` (unlimited)!
 */
export function sharedProviderLimit(
  provider: SignetProviderId,
  makers: ReadonlyArray<{ scope: readonly string[] }>,
): string[] | null {
  const makerLimits: string[][] = [];
  for (const maker of makers) {
    const hasGithubLimit = extractAllowedReposFromScope(maker.scope).length > 0;
    const hasAnyOtherProvider = hasAnyProviderScopeEntry(maker.scope);
    const detailed = extractProviderScopesDetailed(provider, maker.scope);

    if (detailed.invalid) return [];
    if (detailed.scopes.length > 0) {
      makerLimits.push(detailed.scopes);
    } else if (hasGithubLimit || hasAnyOtherProvider) {
      // Maker is restricted to some other provider(s) -> this provider is explicitly [] (none)
      makerLimits.push([]);
    }
  }
  if (makerLimits.length === 0) return null;
  return makerLimits.reduce((a, b) => intersectProviderScopes(a, b));
}

/** Format canonical scope strings for persistence in chat_policies.scope. */
export function formatProviderScopeEntries(provider: SignetProviderId, scopes: readonly string[]): string[] {
  return scopes.map((s) => (provider === "cloudflare" ? `cf:${s}` : `${provider}:${s}`));
}

export const SIGNET_SPORE_DEFAULT_HOST = "spore.customer0.dev";

export function resolveSporeSignetPolicyForChat(
  policy: { sessionId: string; mode: "coordinate" | "work" | "full"; scope: readonly string[] },
  env: { SPORE_ALLOWED_REPOS?: string; SPORE_HOST?: string },
  extra: { ifcMask?: number; ifcTainted?: boolean } = {},
): SignetProviderPolicy {
  const mode: SignetMode = policy.mode === "coordinate" ? "readonly" : policy.mode;
  const host = (env.SPORE_HOST ?? SIGNET_SPORE_DEFAULT_HOST).trim().toLowerCase() || SIGNET_SPORE_DEFAULT_HOST;
  const detailed = extractProviderScopesDetailed("spore", policy.scope);
  const hasGithubLimit = extractAllowedReposFromScope(policy.scope).length > 0;
  const hasOtherProvider = hasAnyProviderScopeEntry(policy.scope);

  let allowedScopes: string[];
  if (detailed.invalid) {
    allowedScopes = [];
  } else if (detailed.scopes.length > 0) {
    allowedScopes = detailed.scopes;
  } else if (hasGithubLimit || hasOtherProvider) {
    // Chat is scoped to another provider without granting Spore -> fail closed!
    allowedScopes = [];
  } else {
    const rawEnv = (env.SPORE_ALLOWED_REPOS ?? "")
      .split(",")
      .map((v) => v.trim().toLowerCase())
      .filter((v) => /^[a-z0-9._-]+\/(?:[a-z0-9._-]+|\*)$/.test(v));
    allowedScopes = [...new Set(rawEnv)];
  }

  const ifcMask = typeof extra.ifcMask === "number" ? extra.ifcMask : 0;
  const ifcTainted = extra.ifcTainted === true || ifcMask !== 0;

  return {
    provider: "spore",
    mode,
    sessionId: policy.sessionId,
    allowedHosts: [host],
    allowedScopes,
    envTokenKey: "SPORE_CREW_PASSPORT",
    authHeader: "basic-git",
    ...(ifcTainted ? { ifcTainted: true, ifcMask } : {}),
  };
}
