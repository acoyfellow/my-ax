import assert from "node:assert/strict";
import test from "node:test";
import { openNewChatPolicy, sharedRepoLimit, writeChatPolicy } from "./chat-policy";
import { testDb } from "./domain/test-db";
import {
  createSignetHandler,
  evaluateSignetRequest,
  generateSignetOverrideKeyPair,
  resolveSignetPolicyForChat,
  SIGNET_IFC_LABELS,
  SIGNET_OVERRIDE_HEADER,
  type SignetAuditEntry,
  type SignetPolicy,
} from "./signet";
import {
  buildSignetOverrideProposal,
  settleSignetOverrideDecision,
} from "./signet-override-flow";
import {
  createSignetProviderHandler,
  evaluateProviderRequest,
  hasSmuggledPathEncoding,
  sharedProviderLimit,
  type SignetProviderPolicy,
} from "./signet-providers";

function pktLine(line: string): Uint8Array {
  const bytes = new TextEncoder().encode(line);
  const len = (bytes.length + 4).toString(16).padStart(4, "0");
  const flush = new TextEncoder().encode("0000");
  const out = new Uint8Array(bytes.length + 4 + flush.length);
  out.set(new TextEncoder().encode(len), 0);
  out.set(bytes, 4);
  out.set(flush, 4 + bytes.length);
  return out;
}

test("Finding #7: Port pinning blocks non-default ports on BOTH GitHub Signet and multi-provider Signet", () => {
  const ghPort = evaluateSignetRequest(
    { method: "GET", url: "https://api.github.com:8443/repos/acoyfellow/my-ax", headers: new Headers() },
    { allowedRepos: ["acoyfellow/my-ax"], mode: "work" },
  );
  assert.equal(ghPort.allow, false);
  assert.equal(ghPort.rule, "port-not-allowed");

  const glPolicy: SignetProviderPolicy = {
    provider: "gitlab",
    mode: "work",
    allowedHosts: ["gitlab.com"],
    allowedScopes: ["grp/repo"],
    envTokenKey: "GITLAB_TOKEN",
  };
  const glPort = evaluateProviderRequest(
    { method: "GET", url: "https://gitlab.com:9999/api/v4/user" },
    glPolicy,
  );
  assert.equal(glPort.allow, false);
  assert.equal(glPort.rule, "port-not-allowed");

  // Explicitly configured host:port is permitted when intentional
  const glExplicitPort = evaluateProviderRequest(
    { method: "GET", url: "https://gitlab.internal:8443/api/v4/user" },
    { ...glPolicy, allowedHosts: ["gitlab.internal:8443"] },
  );
  assert.equal(glExplicitPort.allow, true);
});

test("Finding #1: GitLab allows %2F-joined project segment while still blocking path smuggling elsewhere", () => {
  assert.equal(hasSmuggledPathEncoding("/api/v4/projects/grp%2Frepo/merge_requests", { allowSingleGitlabProjectSlash: true }), false);
  assert.equal(hasSmuggledPathEncoding("/api/v4/projects/grp%2Frepo/merge_requests%2F1", { allowSingleGitlabProjectSlash: true }), true);
  assert.equal(hasSmuggledPathEncoding("/api/v4/projects/grp%2F%72epo/merge_requests", { allowSingleGitlabProjectSlash: true }), true);

  const glPolicy: SignetProviderPolicy = {
    provider: "gitlab",
    mode: "work",
    allowedHosts: ["gitlab.com"],
    allowedScopes: ["grp/repo"],
    envTokenKey: "GITLAB_TOKEN",
  };
  const okProj = evaluateProviderRequest(
    { method: "GET", url: "https://gitlab.com/api/v4/projects/grp%2Frepo/merge_requests" },
    glPolicy,
  );
  assert.equal(okProj.allow, true);
  assert.equal(okProj.scope, "grp/repo");

  const blockedOther = evaluateProviderRequest(
    { method: "GET", url: "https://gitlab.com/api/v4/projects/other%2Frepo/merge_requests" },
    glPolicy,
  );
  assert.equal(blockedOther.allow, false);
  assert.equal(blockedOther.rule, "scope-not-allowed");
});

test("Finding #2: Cloudflare strict per-mode allowlist blocks ALL credential-minting/returning routes & work-mode prod mutations", () => {
  const cfWork: SignetProviderPolicy = {
    provider: "cloudflare",
    mode: "work",
    allowedHosts: ["api.cloudflare.com"],
    allowedScopes: ["account:acc1", "zone:z1"],
    envTokenKey: "CLOUDFLARE_API_TOKEN",
  };
  const cfFull: SignetProviderPolicy = { ...cfWork, mode: "full" };

  // Credential-minting / returning routes MUST be denied even in full mode AND on GET
  const credCases = [
    ["POST", "https://api.cloudflare.com/client/v4/accounts/acc1/access/service_tokens"],
    ["POST", "https://api.cloudflare.com/client/v4/accounts/acc1/r2/temp-access-credentials"],
    ["GET", "https://api.cloudflare.com/client/v4/accounts/acc1/cfd_tunnel/x/token"],
    ["GET", "https://api.cloudflare.com/client/v4/accounts/acc1/tokens"],
  ] as const;
  for (const [method, url] of credCases) {
    for (const pol of [cfWork, cfFull]) {
      const res = evaluateProviderRequest({ method, url }, pol);
      assert.equal(res.allow, false, `Expected DENY for ${method} ${url} in ${pol.mode}`);
      assert.equal(res.rule, "cf-credential-route-blocked");
    }
  }

  // Work mode MUST block all production mutations
  const prodMutations = [
    ["PUT", "https://api.cloudflare.com/client/v4/accounts/acc1/access/apps/x/policies/y"],
    ["POST", "https://api.cloudflare.com/client/v4/accounts/acc1/pages/projects/x/deployments"],
    ["PUT", "https://api.cloudflare.com/client/v4/accounts/acc1/workers/services/s/environments/production"],
    ["PUT", "https://api.cloudflare.com/client/v4/accounts/acc1/workers/dispatch/namespaces/n/scripts/s"],
    ["POST", "https://api.cloudflare.com/client/v4/accounts/acc1/d1/database/x/query"],
    ["PUT", "https://api.cloudflare.com/client/v4/zones/z1/dns_records/x"],
  ] as const;
  for (const [method, url] of prodMutations) {
    const res = evaluateProviderRequest({ method, url }, cfWork);
    assert.equal(res.allow, false, `Expected DENY for ${method} ${url} in work mode`);
  }

  // Safe allowlisted read passes + cf:account:* wildcard matches
  const okRead = evaluateProviderRequest(
    { method: "GET", url: "https://api.cloudflare.com/client/v4/accounts/acc999/workers/scripts" },
    { ...cfWork, allowedScopes: ["account:*"] },
  );
  assert.equal(okRead.allow, true);
});

test("Findings #3 & #4: Spore protects main/master, delete & settings in work mode; git-upload-pack works in readonly & tainted", async () => {
  const sporeWork: SignetProviderPolicy = {
    provider: "spore",
    mode: "work",
    allowedHosts: ["spore.customer0.dev"],
    allowedScopes: ["acoyfellow/*"],
    envTokenKey: "SPORE_CREW_PASSPORT",
  };

  // #4: git-upload-pack POST is treated as a read -> passes in readonly AND IFC-tainted sessions!
  const cloneReadonly = evaluateProviderRequest(
    { method: "POST", url: "https://spore.customer0.dev/acoyfellow/my-ax.git/git-upload-pack" },
    { ...sporeWork, mode: "readonly", ifcMask: SIGNET_IFC_LABELS.UNTRUSTED },
  );
  assert.equal(cloneReadonly.allow, true);
  assert.equal(cloneReadonly.action, "spore.git.read");

  // #3: DELETE & PATCH repo blocked in work mode
  const del = evaluateProviderRequest({ method: "DELETE", url: "https://spore.customer0.dev/acoyfellow/my-ax" }, sporeWork);
  assert.equal(del.allow, false);
  assert.equal(del.rule, "spore-repo-delete-blocked");

  const patch = evaluateProviderRequest({ method: "PATCH", url: "https://spore.customer0.dev/acoyfellow/my-ax" }, sporeWork);
  assert.equal(patch.allow, false);
  assert.equal(patch.rule, "spore-write-not-allowed");

  // #3: git-receive-pack pushing to main is blocked; feature branch passes
  const pushMainBody = pktLine("0000000000000000000000000000000000000000 1111111111111111111111111111111111111111 refs/heads/main\0report-status\n");
  const pushMain = evaluateProviderRequest(
    { method: "POST", url: "https://spore.customer0.dev/acoyfellow/my-ax.git/git-receive-pack" },
    sporeWork,
    { bodyBytes: pushMainBody },
  );
  assert.equal(pushMain.allow, false);
  assert.equal(pushMain.rule, "protected-branch-blocked");

  const pushFeatBody = pktLine("0000000000000000000000000000000000000000 1111111111111111111111111111111111111111 refs/heads/feat/signet\0report-status\n");
  const pushFeat = evaluateProviderRequest(
    { method: "POST", url: "https://spore.customer0.dev/acoyfellow/my-ax.git/git-receive-pack" },
    sporeWork,
    { bodyBytes: pushFeatBody },
  );
  assert.equal(pushFeat.allow, true);

  // Streaming bypass: SSE responses pass through without buffering
  const audits: SignetAuditEntry[] = [];
  let streamClosed = false;
  const handler = createSignetProviderHandler({
    onAudit: (e) => audits.push(e),
    fetcher: async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("data: ok\n\n"));
          },
          cancel() {
            streamClosed = true;
          },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
  });
  const sseRes = await handler(
    new Request("https://spore.customer0.dev/acoyfellow/my-ax/events", { method: "GET" }),
    { SPORE_CREW_PASSPORT: "spore_SYNTHETIC_SECRET" },
    { containerId: "c1", params: sporeWork },
  );
  assert.equal(sseRes.status, 200);
  const reader = sseRes.body!.getReader();
  const firstChunk = await reader.read();
  assert.equal(new TextDecoder().decode(firstChunk.value), "data: ok\n\n");
  await reader.cancel();
  assert.equal(streamClosed, true);
});

test("Findings #5 & #6: Fail-closed provider limits + openNewChatPolicy preserves & intersects Spore/GitLab/CF/GitHub scopes", async () => {
  // #5: Malformed prefixed entries fail closed ([], NOT null!)
  assert.deepEqual(sharedProviderLimit("gitlab", [{ scope: ["gitlab:repo"] }]), []);
  assert.deepEqual(sharedProviderLimit("cloudflare", [{ scope: ["cf:accounts:abc"] }]), []);
  assert.deepEqual(sharedProviderLimit("spore", [{ scope: ["spore:bad"] }]), []);

  // #5: A chat limited ONLY to a GitHub repo -> other providers default to [] (none, NOT null!)
  assert.deepEqual(sharedProviderLimit("spore", [{ scope: ["acoyfellow/my-ax"] }]), []);
  assert.deepEqual(sharedProviderLimit("cloudflare", [{ scope: ["acoyfellow/my-ax"] }]), []);

  // #5 reverse: A chat limited ONLY to Spore -> GitHub fails closed to [] (never falls back to GITHUB_ALLOWED_REPOS!)
  assert.deepEqual(sharedRepoLimit([{ scope: ["spore:acoyfellow/my-ax"] }]), []);
  const ghPol = resolveSignetPolicyForChat(
    { sessionId: "s-spore-only", mode: "work", scope: ["spore:acoyfellow/my-ax"] },
    { GITHUB_ALLOWED_REPOS: "acoyfellow/my-ax" },
  );
  assert.deepEqual(ghPol.allowedRepos, []);

  // #6: Real openNewChatPolicy preserves provider scopes on new top-level & child chats and refuses disjoint chats
  const db = testDb() as unknown as D1Database;
  await writeChatPolicy(db, "jordan@example.com", "creator-spore", {
    mode: "work",
    scope: ["spore:acoyfellow/*"],
  });
  await writeChatPolicy(db, "jordan@example.com", "parent-spore-narrow", {
    mode: "work",
    scope: ["spore:acoyfellow/my-ax"],
  });
  await writeChatPolicy(db, "jordan@example.com", "parent-disjoint", {
    mode: "work",
    scope: ["acoyfellow/other-repo"],
  });

  // New top-level chat from a Spore-limited creator keeps spore:acoyfellow/*
  const top = await openNewChatPolicy(db, "jordan@example.com", {
    id: "child-top",
    creatorId: "creator-spore",
    parentId: null,
  });
  assert.equal(top.ok, true);
  if (top.ok) assert.deepEqual(top.policy?.scope, ["spore:acoyfellow/*"]);

  // Child under narrower Spore parent gets the intersection spore:acoyfellow/my-ax
  const nested = await openNewChatPolicy(db, "jordan@example.com", {
    id: "child-nested",
    creatorId: "creator-spore",
    parentId: "parent-spore-narrow",
  });
  assert.equal(nested.ok, true);
  if (nested.ok) assert.deepEqual(nested.policy?.scope, ["spore:acoyfellow/my-ax"]);

  // Disjoint creator (Spore) + parent (GitHub) -> refused!
  const disjoint = await openNewChatPolicy(db, "jordan@example.com", {
    id: "child-disjoint",
    creatorId: "creator-spore",
    parentId: "parent-disjoint",
  });
  assert.equal(disjoint.ok, false);
});

test("Override flow hardening: excludes repo deletion, binds bodySha256, requires verified owner decision record", async () => {
  const { privateKey, publicKeyJwk } = await generateSignetOverrideKeyPair();

  // Repo deletion is NOT eligible for one-tap override
  const delProp = await buildSignetOverrideProposal({
    sessionId: "ov-s1",
    method: "DELETE",
    path: "/repos/acoyfellow/my-ax",
    decision: { allow: false, status: 403, rule: "repo-delete-blocked", reason: "blocked", repo: "acoyfellow/my-ax" },
  });
  assert.equal(delProp.ok, false);

  // Proposal binds bodySha256 + shows preview
  const body = JSON.stringify({ description: "safe update" });
  const prop = await buildSignetOverrideProposal({
    sessionId: "ov-s1",
    method: "PATCH",
    path: "/repos/acoyfellow/my-ax",
    bodyBytes: body,
    decision: { allow: false, status: 403, rule: "repo-admin-blocked", reason: "blocked", repo: "acoyfellow/my-ax" },
  });
  assert.equal(prop.ok, true);
  if (!prop.ok) return;
  assert.equal(prop.bodySha256.length, 64);
  assert.equal(prop.prompt.question.includes("safe update"), true);

  // Unanswered or wrong-user decision record is rejected
  const unverified = await settleSignetOverrideDecision(
    privateKey,
    prop,
    { decisionId: "d1", ownerEmail: "jordan@example.com", status: "open", choice: "Approve once (5m)", answeredBy: null },
    "jordan@example.com",
  );
  assert.equal(unverified.approved, false);

  const wrongUser = await settleSignetOverrideDecision(
    privateKey,
    prop,
    { decisionId: "d1", ownerEmail: "jordan@example.com", status: "answered", choice: "Approve once (5m)", answeredBy: "someone-else@example.com" },
    "jordan@example.com",
  );
  assert.equal(wrongUser.approved, false);

  // Verified owner decision mints single-use token
  const approved = await settleSignetOverrideDecision(
    privateKey,
    prop,
    { decisionId: "d1", ownerEmail: "jordan@example.com", status: "answered", choice: "Approve once (5m)", answeredBy: "jordan@example.com" },
    "jordan@example.com",
  );
  assert.equal(approved.approved, true);
  if (!approved.approved) return;

  const policy: SignetPolicy = {
    allowedRepos: ["acoyfellow/my-ax"],
    mode: "work",
    sessionId: "ov-s1",
    overridePublicKeyJwk: publicKeyJwk,
  };
  const handler = createSignetHandler({
    fetcher: async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }),
  });

  const first = await handler(
    new Request("https://api.github.com/repos/acoyfellow/my-ax", {
      method: "PATCH",
      headers: { [SIGNET_OVERRIDE_HEADER]: approved.token },
      body,
    }),
    { GITHUB_TOKEN: "ghp_SYNTHETIC_OV_SECRET_123" },
    { containerId: "c-ov", params: policy },
  );
  assert.equal(first.status, 200);
});

test("Re-review #2, #3, #4, #5: override bodySha256 + durable nonce store, Spore 3-seg & streaming push, GitLab strict allowlist, CF D1/settings", async () => {
  const { verifyAndConsumeSignetOverride } = await import("./signet");

  // #2: Override bodySha256 mismatch is rejected by verifyAndConsumeSignetOverride + durable nonce store enforced
  const { privateKey, publicKeyJwk } = await generateSignetOverrideKeyPair();
  const bodyA = JSON.stringify({ description: "approved payload A" });
  const prop = await buildSignetOverrideProposal({
    sessionId: "ov-body-test",
    method: "PATCH",
    path: "/repos/acoyfellow/my-ax",
    bodyBytes: bodyA,
    decision: { allow: false, status: 403, rule: "repo-admin-blocked", reason: "blocked", repo: "acoyfellow/my-ax" },
  });
  assert.equal(prop.ok, true);
  if (!prop.ok) return;
  const settled = await settleSignetOverrideDecision(
    privateKey,
    prop,
    { decisionId: "d2", ownerEmail: "jordan@example.com", status: "answered", choice: "Approve once (5m)", answeredBy: "jordan@example.com" },
    "jordan@example.com",
  );
  assert.equal(settled.approved, true);
  if (!settled.approved) return;

  const durableStore = {
    seen: new Set<string>(),
    async has(n: string) { return this.seen.has(n); },
    async consume(n: string) { if (this.seen.has(n)) return false; this.seen.add(n); return true; },
  };

  // Passing NO bodySha256 or wrong bodySha256 MUST fail with override-body-mismatch
  const noHash = await verifyAndConsumeSignetOverride(
    publicKeyJwk,
    settled.token,
    { sessionId: "ov-body-test", repo: "acoyfellow/my-ax", method: "PATCH", path: "/repos/acoyfellow/my-ax", rule: "repo-admin-blocked" },
    durableStore,
  );
  assert.equal(noHash.ok, false);
  if (!noHash.ok) assert.equal(noHash.rule, "override-body-mismatch");

  // Exact bodySha256 passes once, then durableStore blocks replay
  const okOnce = await verifyAndConsumeSignetOverride(
    publicKeyJwk,
    settled.token,
    { sessionId: "ov-body-test", repo: "acoyfellow/my-ax", method: "PATCH", path: "/repos/acoyfellow/my-ax", rule: "repo-admin-blocked", bodySha256: prop.bodySha256 },
    durableStore,
  );
  assert.equal(okOnce.ok, true);
  const replay = await verifyAndConsumeSignetOverride(
    publicKeyJwk,
    settled.token,
    { sessionId: "ov-body-test", repo: "acoyfellow/my-ax", method: "PATCH", path: "/repos/acoyfellow/my-ax", rule: "repo-admin-blocked", bodySha256: prop.bodySha256 },
    durableStore,
  );
  assert.equal(replay.ok, false);
  if (!replay.ok) assert.equal(replay.rule, "override-replay-detected");

  // #3: Spore blocks 3-segment mutations & readonly git-receive-pack discovery, and streams pushes via readPushHead
  const sporeWork: SignetProviderPolicy = {
    provider: "spore",
    mode: "work",
    allowedHosts: ["spore.customer0.dev"],
    allowedScopes: ["acoyfellow/*"],
    envTokenKey: "SPORE_CREW_PASSPORT",
  };
  for (const [m, u] of [
    ["DELETE", "https://spore.customer0.dev/acoyfellow/x/settings"],
    ["POST", "https://spore.customer0.dev/acoyfellow/x/exec"],
    ["PUT", "https://spore.customer0.dev/acoyfellow/x/visibility"],
  ] as const) {
    assert.equal(evaluateProviderRequest({ method: m, url: u }, sporeWork).allow, false, `Spore work must block ${m} ${u}`);
  }
  assert.equal(
    evaluateProviderRequest(
      { method: "GET", url: "https://spore.customer0.dev/acoyfellow/x.git/info/refs?service=git-receive-pack" },
      { ...sporeWork, mode: "readonly" },
    ).allow,
    false,
  );

  // #4: GitLab blocks secrets, tokens, hooks, members, transfer, project PUT, direct commits, and branch deletes
  const glWork: SignetProviderPolicy = {
    provider: "gitlab",
    mode: "work",
    allowedHosts: ["gitlab.com"],
    allowedScopes: ["grp/repo"],
    envTokenKey: "GITLAB_TOKEN",
  };
  for (const [m, u] of [
    ["GET", "https://gitlab.com/api/v4/projects/grp%2Frepo/variables"],
    ["POST", "https://gitlab.com/api/v4/projects/grp%2Frepo/variables"],
    ["POST", "https://gitlab.com/api/v4/projects/grp%2Frepo/deploy_tokens"],
    ["POST", "https://gitlab.com/api/v4/projects/grp%2Frepo/hooks"],
    ["POST", "https://gitlab.com/api/v4/projects/grp%2Frepo/members"],
    ["POST", "https://gitlab.com/api/v4/projects/grp%2Frepo/transfer"],
    ["PUT", "https://gitlab.com/api/v4/projects/grp%2Frepo"],
    ["POST", "https://gitlab.com/api/v4/projects/grp%2Frepo/repository/commits"],
    ["DELETE", "https://gitlab.com/api/v4/projects/grp%2Frepo/repository/branches/main"],
  ] as const) {
    assert.equal(evaluateProviderRequest({ method: m, url: u }, glWork).allow, false, `GitLab work must block ${m} ${u}`);
  }
  // Safe GitLab MR creation still allowed in work mode
  assert.equal(
    evaluateProviderRequest({ method: "POST", url: "https://gitlab.com/api/v4/projects/grp%2Frepo/merge_requests" }, glWork).allow,
    true,
  );

  // #5: Cloudflare full mode blocks D1 /raw, /export, and workers/scripts/<name>/settings
  const cfFull: SignetProviderPolicy = {
    provider: "cloudflare",
    mode: "full",
    allowedHosts: ["api.cloudflare.com"],
    allowedScopes: ["account:acc1"],
    envTokenKey: "CLOUDFLARE_API_TOKEN",
  };
  for (const [m, u] of [
    ["POST", "https://api.cloudflare.com/client/v4/accounts/acc1/d1/database/db1/raw"],
    ["POST", "https://api.cloudflare.com/client/v4/accounts/acc1/d1/database/db1/export"],
    ["PUT", "https://api.cloudflare.com/client/v4/accounts/acc1/workers/scripts/my-ax/settings"],
  ] as const) {
    assert.equal(evaluateProviderRequest({ method: m, url: u }, cfFull).allow, false, `CF full must block ${m} ${u}`);
  }
});

test("Spore Signet wiring: resolveSporeSignetPolicyForChat (fail-closed) + WorkspaceObject registers signetSpore handler", async () => {
  const { resolveSporeSignetPolicyForChat } = await import("./signet-providers");

  // Explicit Spore scope -> honored with basic-git + IFC propagation
  const explicit = resolveSporeSignetPolicyForChat(
    { sessionId: "sp-1", mode: "work", scope: ["spore:acoyfellow/my-ax"] },
    { SPORE_ALLOWED_REPOS: "acoyfellow/*" },
    { ifcMask: SIGNET_IFC_LABELS.UNTRUSTED },
  );
  assert.equal(explicit.provider, "spore");
  assert.equal(explicit.authHeader, "basic-git");
  assert.deepEqual(explicit.allowedHosts, ["spore.customer0.dev"]);
  assert.deepEqual(explicit.allowedScopes, ["acoyfellow/my-ax"]);
  assert.equal(explicit.ifcTainted, true);

  // GitHub-only scoped chat -> Spore fails closed to [] (never falls back to SPORE_ALLOWED_REPOS)
  const ghOnly = resolveSporeSignetPolicyForChat(
    { sessionId: "sp-2", mode: "work", scope: ["acoyfellow/my-ax"] },
    { SPORE_ALLOWED_REPOS: "acoyfellow/*" },
  );
  assert.deepEqual(ghOnly.allowedScopes, []);

  // Malformed spore: prefix -> fails closed to []
  const malformed = resolveSporeSignetPolicyForChat(
    { sessionId: "sp-3", mode: "work", scope: ["spore:bad"] },
    { SPORE_ALLOWED_REPOS: "acoyfellow/*" },
  );
  assert.deepEqual(malformed.allowedScopes, []);

  // Unrestricted chat -> uses SPORE_ALLOWED_REPOS
  const fallback = resolveSporeSignetPolicyForChat(
    { sessionId: "sp-4", mode: "coordinate", scope: [] },
    { SPORE_ALLOWED_REPOS: "acoyfellow/my-ax, acoyfellow/spore" },
  );
  assert.equal(fallback.mode, "readonly");
  assert.deepEqual(fallback.allowedScopes, ["acoyfellow/my-ax", "acoyfellow/spore"]);

  // WorkspaceObject registers signetSpore in outboundHandlers
  const { WorkspaceObject } = await import("./workspace-object");
  const handlers = (WorkspaceObject as unknown as { outboundHandlers?: Record<string, unknown> }).outboundHandlers;
  assert.equal(typeof handlers?.signetSpore, "function");
});

test("Spore basic-git mode allows unauthenticated public GET/HEAD without injecting credentials, while still blocking non-GET non-git routes", async () => {
  const policy: SignetProviderPolicy = {
    provider: "spore",
    mode: "work",
    sessionId: "sess-public-get",
    allowedHosts: ["spore.customer0.dev"],
    allowedScopes: ["acoyfellow/*"],
    envTokenKey: "SPORE_CREW_PASSPORT",
    authHeader: "basic-git",
  };
  const dGet = evaluateProviderRequest(new Request("https://spore.customer0.dev/api/version", { method: "GET" }), policy);
  assert.equal(dGet.allow, true);
  if (dGet.allow) {
    assert.equal(dGet.action, "public.read");
    assert.equal(dGet.injectAuth, false);
  }
  const dHead = evaluateProviderRequest(new Request("https://spore.customer0.dev/acoyfellow/my-ax", { method: "HEAD" }), policy);
  assert.equal(dHead.allow, true);
  if (dHead.allow) assert.equal(dHead.injectAuth, false);

  const dPost = evaluateProviderRequest(new Request("https://spore.customer0.dev/acoyfellow/my-ax/exec", { method: "POST" }), policy);
  assert.equal(dPost.allow, false);
  if (!dPost.allow) assert.equal(dPost.rule, "spore-git-token-route-forbidden");

  const dDel = evaluateProviderRequest(new Request("https://spore.customer0.dev/acoyfellow/my-ax", { method: "DELETE" }), policy);
  assert.equal(dDel.allow, false);
  if (!dDel.allow) assert.equal(dDel.rule, "spore-git-token-route-forbidden");

  // Verify upstream fetch does NOT receive Authorization on public GET
  let seenAuth: string | null = "UNSET";
  const handler = createSignetProviderHandler({
    fetcher: async (req) => {
      seenAuth = req.headers.get("authorization");
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });
  const res = await handler(
    new Request("https://spore.customer0.dev/api/version", {
      method: "GET",
      headers: { authorization: "Bearer should-be-stripped" },
    }),
    { SPORE_CREW_PASSPORT: "spk_test_secret_never_leak" },
    { params: policy },
  );
  assert.equal(res.status, 200);
  assert.equal(seenAuth, null);
});
