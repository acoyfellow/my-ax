/**
 * Declarative Multi-Provider Signet Outbound Broker
 *
 * Generalizes Signet's zero-secret ContainerProxy outbound broker beyond GitHub & Assay
 * to Cloudflare API, GitLab (public or self-hosted), and Spore — enforcing the same
 * Cloudflare OS invariants across every provider:
 *
 * 1. Capability absence: sandboxes hold only non-secret placeholders; Worker stamps auth.
 * 2. Path-smuggling defense: rejects userinfo, dot-segments, backslashes, and percent-encoded
 *    unreserved ASCII characters (%61..%7a, %41..%5a, %30..%39, '-', '_', '~').
 * 3. Per-chat scope allowlist + mode monotonicity (readonly / work / full).
 * 4. Sticky IFC taint: any tainted context blocks all credentialed writes with 403 IFC_TAINT_BLOCKED.
 * 5. Response token-reflection scrubbing ([REDACTED_BY_SIGNET]) + zero-secret audit receipts.
 */

import {
  isSignetPolicyTainted,
  scrubTokenReflection,
  type SignetAuditEntry,
  type SignetMode,
} from "./signet";

export type SignetProviderId = "cloudflare" | "gitlab" | "spore";

export const SIGNET_PROVIDER_PLACEHOLDERS: Record<SignetProviderId, string> = {
  cloudflare: "signet_cf_placeholder_not_a_real_token",
  gitlab: "signet_gl_placeholder_not_a_real_token",
  spore: "signet_spore_placeholder_not_a_real_token",
};

export interface SignetProviderPolicy {
  provider: SignetProviderId;
  mode: SignetMode;
  sessionId?: string;
  /** Host allowlist (lowercase, e.g. ["api.cloudflare.com"] or ["gitlab.com", "gitlab.example.org"]). */
  allowedHosts: string[];
  /**
   * Provider-specific scope allowlist:
   * - cloudflare: account IDs or zone IDs (e.g. ["account:abc123", "zone:def456"] or bare hex IDs)
   * - gitlab: project paths / globs (e.g. ["group/repo", "group/*"])
   * - spore: repo slugs / globs (e.g. ["acoyfellow/*", "acoyfellow/my-ax"])
   */
  allowedScopes: string[];
  /** Env key in the Worker holding the real credential (never exposed to the sandbox). */
  envTokenKey: string;
  /** Optional header name (defaults to "authorization" with Bearer). */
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
export function hasSmuggledPathEncoding(rawPathname: string): boolean {
  if (rawPathname.includes("\\") || rawPathname.includes("\0")) return true;
  if (/(?:^|\/)\.\.?(?:\/|$)/.test(rawPathname)) return true;
  if (/%2e/i.test(rawPathname) || /%2f/i.test(rawPathname) || /%5c/i.test(rawPathname) || /%00/i.test(rawPathname)) {
    return true;
  }
  // Any percent-encoded unreserved ASCII character (A-Z, a-z, 0-9, -, _, ~).
  const matches = rawPathname.matchAll(/%([0-9a-fA-F]{2})/g);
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

function matchGlobScope(target: string, patterns: readonly string[]): boolean {
  const norm = target.trim().toLowerCase();
  if (!norm) return false;
  for (const raw of patterns) {
    const pat = raw.trim().toLowerCase();
    if (!pat) continue;
    if (pat === norm) return true;
    if (pat.endsWith("/*")) {
      const prefix = pat.slice(0, -1);
      if (norm.startsWith(prefix) && norm.length > prefix.length) return true;
    }
  }
  return false;
}

function toBase64(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

export function evaluateProviderRequest(
  request: Pick<Request, "method" | "url">,
  policy: SignetProviderPolicy,
  options: { allowHttpForLocalTest?: boolean } = {},
): SignetProviderDecision {
  const method = request.method.toUpperCase();
  const isRead = method === "GET" || method === "HEAD";
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return { allow: false, status: 400, provider: policy.provider, host: "", rule: "invalid-url", reason: "Malformed request URL." };
  }

  const host = url.hostname.toLowerCase();
  const allowedHosts = new Set(policy.allowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean));
  if (!allowedHosts.has(host)) {
    return { allow: false, status: 403, provider: policy.provider, host, rule: "host-not-allowed", reason: `Host '${host}' is not allowed for provider '${policy.provider}'.` };
  }
  if (url.protocol !== "https:" && !(options.allowHttpForLocalTest && url.protocol === "http:")) {
    return { allow: false, status: 403, provider: policy.provider, host, rule: "https-required", reason: "Signet requires HTTPS." };
  }
  if (url.username || url.password) {
    return { allow: false, status: 403, provider: policy.provider, host, rule: "userinfo-blocked", reason: "URL userinfo credentials are not permitted." };
  }
  if (hasSmuggledPathEncoding(url.pathname)) {
    return { allow: false, status: 403, provider: policy.provider, host, rule: "path-smuggling", reason: "Encoded or traversal path segments are blocked by Signet." };
  }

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

  const segments = url.pathname.split("/").filter(Boolean);
  const lowerSegs = segments.map((s) => s.toLowerCase());

  // --- CLOUDFLARE API ---
  if (policy.provider === "cloudflare") {
    if (lowerSegs[0] !== "client" || lowerSegs[1] !== "v4") {
      return { allow: false, status: 403, provider: "cloudflare", host, rule: "cf-route-blocked", reason: "Only /client/v4/* routes are allowed for Cloudflare API." };
    }
    const root = lowerSegs[2] ?? "";
    const targetId = lowerSegs[3] ?? "";
    // Block account/user token creation & membership/billing admin routes outright
    if (root === "user" && lowerSegs[3] === "tokens") {
      return { allow: false, status: 403, provider: "cloudflare", host, rule: "cf-token-admin-blocked", reason: "Managing Cloudflare API tokens is blocked by Signet." };
    }
    if ((root === "accounts" || root === "zones") && targetId) {
      const scopeKey = `${root === "accounts" ? "account" : "zone"}:${targetId}`;
      const allowed = matchGlobScope(scopeKey, policy.allowedScopes) || matchGlobScope(targetId, policy.allowedScopes);
      if (!allowed) {
        return { allow: false, status: 403, provider: "cloudflare", host, scope: scopeKey, rule: "scope-not-allowed", reason: `Cloudflare ${scopeKey} is not in this chat's allowlist.` };
      }
      const sub = lowerSegs[4] ?? "";
      if (sub === "tokens" || sub === "members" || sub === "roles" || sub === "billing") {
        return { allow: false, status: 403, provider: "cloudflare", host, scope: scopeKey, rule: "cf-account-admin-blocked", reason: `Cloudflare admin route '${sub}' is blocked by Signet.` };
      }
      if (method === "DELETE" && !policy.allowDestructive) {
        return { allow: false, status: 403, provider: "cloudflare", host, scope: scopeKey, rule: "cf-delete-blocked", reason: `Cloudflare DELETE on ${scopeKey} is blocked by Signet.` };
      }
      if (!isRead && policy.mode === "work" && sub === "workers" && lowerSegs[5] === "scripts") {
        return { allow: false, status: 403, provider: "cloudflare", host, scope: scopeKey, rule: "cf-prod-deploy-blocked", reason: "Worker script deploys require full mode or an explicit override." };
      }
      return { allow: true, provider: "cloudflare", host, scope: scopeKey, action: isRead ? `cf.${root}.read` : `cf.${root}.write` };
    }
    return { allow: false, status: 403, provider: "cloudflare", host, rule: "cf-unscoped-route", reason: "Cloudflare API calls must target an allowlisted account or zone." };
  }

  // --- GITLAB API ---
  if (policy.provider === "gitlab") {
    if (lowerSegs[0] !== "api" || lowerSegs[1] !== "v4") {
      return { allow: false, status: 403, provider: "gitlab", host, rule: "gitlab-route-blocked", reason: "Only /api/v4/* routes are allowed for GitLab." };
    }
    if (lowerSegs[2] === "user" && isRead && lowerSegs.length === 3) {
      return { allow: true, provider: "gitlab", host, scope: null, action: "gitlab.user.read" };
    }
    if (lowerSegs[2] === "projects" && segments[3]) {
      const projectPath = decodeURIComponent(segments[3]).toLowerCase();
      if (!matchGlobScope(projectPath, policy.allowedScopes)) {
        return { allow: false, status: 403, provider: "gitlab", host, scope: projectPath, rule: "scope-not-allowed", reason: `GitLab project '${projectPath}' is not in this chat's allowlist.` };
      }
      if (segments.length === 4 && method === "DELETE" && !policy.allowDestructive) {
        return { allow: false, status: 403, provider: "gitlab", host, scope: projectPath, rule: "gitlab-project-delete-blocked", reason: "Deleting GitLab projects is blocked by Signet." };
      }
      const sub = lowerSegs[4] ?? "";
      if (!isRead && policy.mode === "work" && (sub === "protected_branches" || (sub === "merge_requests" && lowerSegs[6] === "merge"))) {
        return { allow: false, status: 403, provider: "gitlab", host, scope: projectPath, rule: "protected-branch-blocked", reason: `GitLab ${sub} mutation is blocked in work mode.` };
      }
      return { allow: true, provider: "gitlab", host, scope: projectPath, action: isRead ? "gitlab.project.read" : "gitlab.project.write" };
    }
    return { allow: false, status: 403, provider: "gitlab", host, rule: "gitlab-unscoped-route", reason: "GitLab API calls must target an allowlisted project." };
  }

  // --- SPORE ---
  if (policy.provider === "spore") {
    // Enforce NoGitTokenOffGitRoutes symmetry: when authHeader is basic-git, only Git Smart HTTP routes pass
    const isGitSmart =
      segments.length >= 3 &&
      ((lowerSegs[2] === "info" && lowerSegs[3] === "refs") || lowerSegs[2] === "git-upload-pack" || lowerSegs[2] === "git-receive-pack");
    if (policy.authHeader === "basic-git" && !isGitSmart) {
      return { allow: false, status: 403, provider: "spore", host, rule: "spore-git-token-route-forbidden", reason: "Spore git credentials are confined strictly to Git Smart HTTP routes." };
    }
    if (lowerSegs[0] === "admin" || lowerSegs[0] === "account") {
      return { allow: false, status: 403, provider: "spore", host, rule: "spore-admin-blocked", reason: "Spore admin/account routes are blocked by Signet." };
    }
    if (segments.length >= 2) {
      const owner = lowerSegs[0]!;
      const repoName = lowerSegs[1]!.replace(/\.git$/, "");
      const repoSlug = `${owner}/${repoName}`;
      if (!matchGlobScope(repoSlug, policy.allowedScopes)) {
        return { allow: false, status: 403, provider: "spore", host, scope: repoSlug, rule: "scope-not-allowed", reason: `Spore repository '${repoSlug}' is not in this chat's allowlist.` };
      }
      return { allow: true, provider: "spore", host, scope: repoSlug, action: isGitSmart ? "spore.git" : isRead ? "spore.read" : "spore.write" };
    }
    return { allow: false, status: 403, provider: "spore", host, rule: "spore-unscoped-route", reason: "Spore calls must target an allowlisted owner/repo." };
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
    const decision = evaluateProviderRequest(request, policy, { allowHttpForLocalTest: options.allowHttpForLocalTest });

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

    if (policy.authHeader === "private-token") {
      upstreamHeaders.set("private-token", realToken);
    } else if (policy.authHeader === "basic-git") {
      upstreamHeaders.set("authorization", `Basic ${toBase64(`crew-passport:${realToken}`)}`);
    } else {
      upstreamHeaders.set("authorization", `Bearer ${realToken}`);
    }

    const upstreamInit: RequestInit = { method, headers: upstreamHeaders, redirect: "manual" };
    if (method !== "GET" && method !== "HEAD") {
      upstreamInit.body = request.body;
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
    const isTextLike = contentType.includes("json") || contentType.includes("text/") || contentType.includes("xml");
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
// Monotonic scope extraction & intersection (mirrors sharedRepoLimit in chat-policy.ts)
// ---------------------------------------------------------------------------

/**
 * Extract provider-scoped entries from a chat's `scope` array:
 * - cloudflare: `cf:account:<id>`, `cf:zone:<id>`, `account:<id>`, `zone:<id>`
 * - gitlab: `gitlab:<group/repo>` or `gitlab:<group/*>` or `https://gitlab.../group/repo`
 * - spore: `spore:<owner/repo>` or `spore:<owner/*>` or `https://spore.customer0.dev/owner/repo`
 */
export function extractProviderScopesFromScope(
  provider: SignetProviderId,
  scope: readonly string[],
): string[] {
  const out = new Set<string>();
  for (const raw of scope) {
    const entry = raw.trim().toLowerCase();
    if (!entry) continue;
    if (provider === "cloudflare") {
      const m = entry.match(/^(?:cf:)?(account|zone):([a-z0-9._-]+|\*)$/);
      if (m) out.add(`${m[1]}:${m[2]}`);
    } else if (provider === "gitlab") {
      if (entry.startsWith("gitlab:")) {
        const rest = entry.slice(7).replace(/^\/+|\/+$/g, "");
        if (/^[a-z0-9._-]+(?:\/[a-z0-9._-]+|\/\*)+$/.test(rest)) out.add(rest);
      } else if (/^https?:\/\/[^/]*gitlab[^/]*\//i.test(entry)) {
        try {
          const u = new URL(entry);
          const path = u.pathname.replace(/^\/+|\/+$|\.git$/g, "").toLowerCase();
          if (path.includes("/")) out.add(path);
        } catch { /* ignore */ }
      }
    } else if (provider === "spore") {
      if (entry.startsWith("spore:")) {
        const rest = entry.slice(6).replace(/^\/+|\/+$|\.git$/g, "");
        if (/^[a-z0-9._-]+\/(?:[a-z0-9._-]+|\*)$/.test(rest)) out.add(rest);
      } else if (/^https?:\/\/spore\.customer0\.dev\//i.test(entry)) {
        try {
          const u = new URL(entry);
          const segs = u.pathname.split("/").filter(Boolean);
          if (segs.length >= 2) {
            out.add(`${segs[0]!.toLowerCase()}/${segs[1]!.replace(/\.git$/i, "").toLowerCase()}`);
          }
        } catch { /* ignore */ }
      }
    }
  }
  return [...out];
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

/**
 * Symmetric monotonic intersection of two provider scope lists:
 * - `["acoyfellow/*"] ∩ ["acoyfellow/my-ax"]` -> `["acoyfellow/my-ax"]`
 * - `["account:a1"] ∩ ["account:a2"]` -> `[]` (disjoint -> fail closed)
 */
export function intersectProviderScopes(
  a: readonly string[],
  b: readonly string[],
): string[] {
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
 * Mirrors `sharedRepoLimit(makers)` in `src/chat-policy.ts`:
 * - Returns `null` if none of the makers restricts this provider.
 * - Returns the narrowed shared scopes if one or more makers restrict this provider.
 * - Returns `[]` if makers have disjoint scopes (caller must refuse creating the child chat).
 */
export function sharedProviderLimit(
  provider: SignetProviderId,
  makers: ReadonlyArray<{ scope: readonly string[] }>,
): string[] | null {
  const limits = makers
    .map((maker) => extractProviderScopesFromScope(provider, maker.scope))
    .filter((scopes) => scopes.length > 0);
  if (limits.length === 0) return null;
  return limits.reduce((a, b) => intersectProviderScopes(a, b));
}
