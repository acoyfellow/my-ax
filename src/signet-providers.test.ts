import assert from "node:assert/strict";
import test from "node:test";
import {
  createSignetHandler,
  generateSignetOverrideKeyPair,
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
  type SignetProviderPolicy,
} from "./signet-providers";

test("Signet multi-provider: blocks path smuggling and uppercase bypasses across all providers", () => {
  assert.equal(hasSmuggledPathEncoding("/client/v4/accounts/acc1/%74okens"), true);
  assert.equal(hasSmuggledPathEncoding("/api/v4/projects/team%2Fapp/protected_branches"), true);
  assert.equal(hasSmuggledPathEncoding("/acoyfellow/my-ax/../other/secret"), true);
  assert.equal(hasSmuggledPathEncoding("/client/v4/accounts/acc1/workers/scripts"), false);

  const cfPolicy: SignetProviderPolicy = {
    provider: "cloudflare",
    mode: "work",
    allowedHosts: ["api.cloudflare.com"],
    allowedScopes: ["account:acc1"],
    envTokenKey: "CLOUDFLARE_API_TOKEN",
  };
  const smuggled = evaluateProviderRequest(
    { method: "POST", url: "https://api.cloudflare.com/client/v4/accounts/acc1/%74okens" },
    cfPolicy,
  );
  assert.equal(smuggled.allow, false);
  assert.equal(smuggled.rule, "path-smuggling");

  const upperAdmin = evaluateProviderRequest(
    { method: "POST", url: "https://api.cloudflare.com/client/v4/accounts/acc1/TOKENS" },
    cfPolicy,
  );
  assert.equal(upperAdmin.allow, false);
  assert.equal(upperAdmin.rule, "cf-account-admin-blocked");
});

test("Signet multi-provider: Cloudflare API enforces scope, work-mode deploy gate, IFC taint, and token scrubbing", async () => {
  const audits: SignetAuditEntry[] = [];
  const cfPolicy: SignetProviderPolicy = {
    provider: "cloudflare",
    mode: "work",
    sessionId: "cf-s1",
    allowedHosts: ["api.cloudflare.com"],
    allowedScopes: ["account:acc-good"],
    envTokenKey: "CLOUDFLARE_API_TOKEN",
  };
  let seenAuth = "";
  const handler = createSignetProviderHandler({
    onAudit: (e) => audits.push(e),
    fetcher: async (req) => {
      seenAuth = req.headers.get("authorization") ?? "";
      return new Response(JSON.stringify({ ok: true, echo: "cf_SYNTHETIC_SECRET_999" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });

  // Allowlisted read succeeds, stamps real token, and scrubs reflected token
  const okRead = await handler(
    new Request("https://api.cloudflare.com/client/v4/accounts/acc-good/workers/scripts", {
      method: "GET",
      headers: { authorization: "Bearer signet_cf_placeholder_not_a_real_token" },
    }),
    { CLOUDFLARE_API_TOKEN: "cf_SYNTHETIC_SECRET_999" },
    { containerId: "c1", params: cfPolicy },
  );
  assert.equal(okRead.status, 200);
  assert.equal(seenAuth, "Bearer cf_SYNTHETIC_SECRET_999");
  const bodyText = await okRead.text();
  assert.equal(bodyText.includes("cf_SYNTHETIC_SECRET_999"), false);
  assert.equal(bodyText.includes("[REDACTED_BY_SIGNET]"), true);

  // Off-scope account denied
  const badAcct = await handler(
    new Request("https://api.cloudflare.com/client/v4/accounts/acc-other/workers/scripts", { method: "GET" }),
    { CLOUDFLARE_API_TOKEN: "cf_SYNTHETIC_SECRET_999" },
    { containerId: "c1", params: cfPolicy },
  );
  assert.equal(badAcct.status, 403);
  assert.equal(badAcct.headers.get("x-signet-rule"), "scope-not-allowed");

  // Worker deploy blocked in work mode
  const workDeploy = await handler(
    new Request("https://api.cloudflare.com/client/v4/accounts/acc-good/workers/scripts/my-ax", { method: "PUT" }),
    { CLOUDFLARE_API_TOKEN: "cf_SYNTHETIC_SECRET_999" },
    { containerId: "c1", params: cfPolicy },
  );
  assert.equal(workDeploy.status, 403);
  assert.equal(workDeploy.headers.get("x-signet-rule"), "cf-prod-deploy-blocked");

  // IFC-tainted write blocked even in full mode
  const taintedFull = await handler(
    new Request("https://api.cloudflare.com/client/v4/accounts/acc-good/d1/database", { method: "POST" }),
    { CLOUDFLARE_API_TOKEN: "cf_SYNTHETIC_SECRET_999" },
    { containerId: "c1", params: { ...cfPolicy, mode: "full", ifcMask: SIGNET_IFC_LABELS.UNTRUSTED } },
  );
  assert.equal(taintedFull.status, 403);
  assert.equal(taintedFull.headers.get("x-signet-rule"), "ifc-taint-blocked");
  assert.equal(JSON.stringify(audits).includes("cf_SYNTHETIC_SECRET_999"), false);
});

test("Signet multi-provider: Spore basic-git confines token strictly to Git Smart HTTP routes", () => {
  const sporePolicy: SignetProviderPolicy = {
    provider: "spore",
    mode: "work",
    allowedHosts: ["spore.customer0.dev"],
    allowedScopes: ["acoyfellow/*"],
    envTokenKey: "SPORE_CREW_PASSPORT",
    authHeader: "basic-git",
  };

  const gitOk = evaluateProviderRequest(
    { method: "POST", url: "https://spore.customer0.dev/acoyfellow/my-ax.git/git-receive-pack" },
    sporePolicy,
  );
  assert.equal(gitOk.allow, true);

  const apiDenied = evaluateProviderRequest(
    { method: "GET", url: "https://spore.customer0.dev/api/hacktron/broker/audit" },
    sporePolicy,
  );
  assert.equal(apiDenied.allow, false);
  assert.equal(apiDenied.rule, "spore-git-token-route-forbidden");

  const offScopeDenied = evaluateProviderRequest(
    { method: "POST", url: "https://spore.customer0.dev/other/secret.git/git-receive-pack" },
    sporePolicy,
  );
  assert.equal(offScopeDenied.allow, false);
  assert.equal(offScopeDenied.rule, "scope-not-allowed");
});

test("Signet 1-tap Ed25519 override bridge: proposes, mints single-use sgo1 token, unlocks once, rejects replay & IFC taint", async () => {
  const { privateKey, publicKeyJwk } = await generateSignetOverrideKeyPair();

  // IFC-tainted context must NEVER be offered an override
  const taintedProp = buildSignetOverrideProposal({
    sessionId: "ov-s1",
    method: "PATCH",
    path: "/repos/acoyfellow/my-ax",
    decision: {
      allow: false,
      status: 403,
      rule: "repo-admin-blocked",
      reason: "blocked in work mode",
      repo: "acoyfellow/my-ax",
    },
    ifcTainted: true,
  });
  assert.equal(taintedProp.ok, false);

  // Clean context gets a 1-tap proposal
  const prop = buildSignetOverrideProposal({
    sessionId: "ov-s1",
    method: "PATCH",
    path: "/repos/acoyfellow/my-ax",
    decision: {
      allow: false,
      status: 403,
      rule: "repo-admin-blocked",
      reason: "blocked in work mode",
      repo: "acoyfellow/my-ax",
    },
  });
  assert.equal(prop.ok, true);
  if (!prop.ok) return;
  assert.deepEqual(prop.prompt.options, ["Approve once (5m)", "Deny"]);

  // Human denies -> no token minted
  const denied = await settleSignetOverrideDecision(privateKey, prop, "Deny");
  assert.equal(denied.approved, false);

  // Human approves once -> mints single-use sgo1.* token
  const approved = await settleSignetOverrideDecision(privateKey, prop, "Approve once (5m)");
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

  // First use with 1-tap override succeeds
  const first = await handler(
    new Request("https://api.github.com/repos/acoyfellow/my-ax", {
      method: "PATCH",
      headers: { [SIGNET_OVERRIDE_HEADER]: approved.token },
    }),
    { GITHUB_TOKEN: "ghp_SYNTHETIC_OV_SECRET_123" },
    { containerId: "c-ov", params: policy },
  );
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("x-signet-decision"), "ALLOW");

  // Replay of same 1-tap token is rejected
  const replay = await handler(
    new Request("https://api.github.com/repos/acoyfellow/my-ax", {
      method: "PATCH",
      headers: { [SIGNET_OVERRIDE_HEADER]: approved.token },
    }),
    { GITHUB_TOKEN: "ghp_SYNTHETIC_OV_SECRET_123" },
    { containerId: "c-ov", params: policy },
  );
  assert.equal(replay.status, 403);
  assert.equal(replay.headers.get("x-signet-rule"), "override-replay-detected");
});

test("Signet multi-provider: sharedProviderLimit enforces monotonic scope narrowing & disjoint refusal for CF, GitLab, Spore", async () => {
  const { sharedProviderLimit } = await import("./signet-providers");

  // Unscoped makers -> null (no restriction)
  assert.equal(sharedProviderLimit("cloudflare", [{ scope: ["notes"] }]), null);

  // One scoped maker + one unscoped maker -> keeps the scoped maker's limit (never widens!)
  assert.deepEqual(
    sharedProviderLimit("cloudflare", [{ scope: ["cf:account:acc-1", "cf:zone:z-1"] }, { scope: [] }]),
    ["account:acc-1", "zone:z-1"],
  );

  // Disjoint Cloudflare accounts -> [] (caller refuses creating child chat)
  assert.deepEqual(
    sharedProviderLimit("cloudflare", [{ scope: ["cf:account:acc-1"] }, { scope: ["cf:account:acc-2"] }]),
    [],
  );

  // Glob narrowing for GitLab & Spore
  assert.deepEqual(
    sharedProviderLimit("gitlab", [{ scope: ["gitlab:cf/*"] }, { scope: ["gitlab:cf/feedback-api"] }]),
    ["cf/feedback-api"],
  );
  assert.deepEqual(
    sharedProviderLimit("spore", [{ scope: ["spore:acoyfellow/*"] }, { scope: ["https://spore.customer0.dev/acoyfellow/my-ax"] }]),
    ["acoyfellow/my-ax"],
  );
  assert.deepEqual(
    sharedProviderLimit("spore", [{ scope: ["spore:acoyfellow/my-ax"] }, { scope: ["spore:other/repo"] }]),
    [],
  );
});
