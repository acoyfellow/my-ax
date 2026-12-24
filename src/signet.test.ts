import assert from "node:assert/strict";
import test from "node:test";
import {
  capChildToolMode,
  createSignetHandler,
  resolveSignetPolicyForChat,
  evaluateSignetRequest,
  extractAllowedReposFromScope,
  intersectAllowedRepos,
  parseGitReceivePackRefs,
  scrubTokenReflection,
  SIGNET_PLACEHOLDER_TOKEN,
  type SignetAuditEntry,
  type SignetPolicy,
} from "./signet";

import { scrubSecrets } from "./secret-scrubber";
import { mintAssayRelayToken } from "./assay-relay";

function pktLine(payload: string): Uint8Array {
  const bytes = new TextEncoder().encode(payload);
  const len = (bytes.length + 4).toString(16).padStart(4, "0");
  const out = new Uint8Array(bytes.length + 4);
  out.set(new TextEncoder().encode(len), 0);
  out.set(bytes, 4);
  return out;
}

function makeReceivePackBody(refs: string[]): Uint8Array {
  const zero = "0".repeat(40);
  const one = "1".repeat(40);
  const chunks = refs.map((ref, i) =>
    pktLine(`${zero} ${one} ${ref}${i === 0 ? "\0report-status side-band-64k" : ""}\n`),
  );
  chunks.push(new TextEncoder().encode("0000PACK"));
  const total = chunks.reduce((a, c) => a + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

const BASE_POLICY: SignetPolicy = {
  allowedRepos: ["acoyfellow/hand", "acoyfellow/my-ax"],
  mode: "work",
  sessionId: "signet-test-session",
};

test("Signet: blocks non-GitHub hosts, non-HTTPS, userinfo, and path smuggling", () => {
  const cases = [
    ["https://evil.example/repos/acoyfellow/hand", "host-blocked"],
    ["http://api.github.com/repos/acoyfellow/hand", "scheme-blocked"],
    ["https://user:pass@api.github.com/repos/acoyfellow/hand", "userinfo-blocked"],
    ["https://api.github.com/repos/acoyfellow/hand/../secret", "path-smuggling"],
    ["https://api.github.com/repos/acoyfellow/hand%2f..%2fsecret", "path-smuggling"],
    ["https://api.github.com/repos/acoyfellow//hand", "path-smuggling"],
  ] as const;

  for (const [url, expectedRule] of cases) {
    const res = evaluateSignetRequest({ method: "GET", url, headers: new Headers() }, BASE_POLICY);
    assert.equal(res.allow, false);
    if (!res.allow) assert.equal(res.rule, expectedRule);
  }
});

test("Signet: blocks unapproved repos, repo deletion, and repo transfer even in full mode", () => {
  const unapproved = evaluateSignetRequest(new Request("https://api.github.com/repos/acoyfellow/vault"), BASE_POLICY);
  assert.equal(unapproved.allow, false);
  if (!unapproved.allow) assert.equal(unapproved.rule, "repo-not-allowed");

  const fullPolicy: SignetPolicy = { ...BASE_POLICY, mode: "full" };
  const del = evaluateSignetRequest(
    new Request("https://api.github.com/repos/acoyfellow/hand", { method: "DELETE" }),
    fullPolicy,
  );
  assert.equal(del.allow, false);
  if (!del.allow) assert.equal(del.rule, "repo-delete-blocked");

  const transfer = evaluateSignetRequest(
    new Request("https://api.github.com/repos/acoyfellow/hand/transfer", { method: "POST" }),
    fullPolicy,
  );
  assert.equal(transfer.allow, false);
  if (!transfer.allow) assert.equal(transfer.rule, "repo-transfer-blocked");
});

test("Signet: git-receive-pack pkt-line blocks push to main in work mode, allows feature branch", () => {
  const resMain = evaluateSignetRequest(
    new Request("https://github.com/acoyfellow/hand.git/git-receive-pack", { method: "POST" }),
    BASE_POLICY,
    { bodyBytes: makeReceivePackBody(["refs/heads/main"]) },
  );
  assert.equal(resMain.allow, false);
  if (!resMain.allow) assert.equal(resMain.rule, "protected-branch-blocked");

  const resFeat = evaluateSignetRequest(
    new Request("https://github.com/acoyfellow/hand.git/git-receive-pack", { method: "POST" }),
    BASE_POLICY,
    { bodyBytes: makeReceivePackBody(["refs/heads/feat/signet"]) },
  );
  assert.equal(resFeat.allow, true);
  if (resFeat.allow) {
    assert.equal(resFeat.authKind, "basic-git");
    assert.deepEqual(resFeat.refs, ["refs/heads/feat/signet"]);
  }

  assert.equal(parseGitReceivePackRefs(new Uint8Array()).ok, false);
});

test("Signet: handler strips placeholder auth, stamps real token, and scrubs reflected token", async () => {
  const SYNTHETIC_REAL_TOKEN = "ghp_SYNTHETIC_SIGNET_TEST_9876543210abcdef";
  let upstreamAuth = "";
  const audits: SignetAuditEntry[] = [];

  const handler = createSignetHandler({
    onAudit: (e) => audits.push(e),
    fetcher: async (req) => {
      upstreamAuth = req.headers.get("authorization") ?? "";
      return new Response(JSON.stringify({ ok: true, echo: SYNTHETIC_REAL_TOKEN }), {
        status: 200,
        headers: { "content-type": "application/json", "x-echo": SYNTHETIC_REAL_TOKEN },
      });
    },
  });

  const res = await handler(
    new Request("https://api.github.com/repos/acoyfellow/hand", {
      headers: { authorization: `token ${SIGNET_PLACEHOLDER_TOKEN}` },
    }),
    { GITHUB_TOKEN: SYNTHETIC_REAL_TOKEN },
    { containerId: "c1", params: BASE_POLICY },
  );
  assert.equal(res.status, 200);
  assert.equal(upstreamAuth, `Bearer ${SYNTHETIC_REAL_TOKEN}`);
  assert.equal(res.headers.get("x-signet-decision"), "ALLOW");
  assert.equal(res.headers.get("x-echo"), "[REDACTED_BY_SIGNET]");
  const body = await res.text();
  assert.equal(body.includes(SYNTHETIC_REAL_TOKEN), false);
  assert.equal(body.includes("[REDACTED_BY_SIGNET]"), true);
  assert.equal(audits[0]?.decision, "ALLOW");

  const scrub = scrubTokenReflection(SYNTHETIC_REAL_TOKEN, SYNTHETIC_REAL_TOKEN);
  assert.equal(scrub.redactedCount, 1);
});

test("Signet: extractAllowedReposFromScope & intersectAllowedRepos enforce monotonic narrowing", () => {
  const repos = extractAllowedReposFromScope([
    "https://github.com/acoyfellow/hand.git",
    "github.com/acoyfellow/my-ax",
    "repo:acoyfellow/spore",
    "not-a-repo",
    "acoyfellow/*",
  ]);
  assert.deepEqual(repos, ["acoyfellow/hand", "acoyfellow/my-ax", "acoyfellow/spore", "acoyfellow/*"]);

  assert.deepEqual(intersectAllowedRepos(["acoyfellow/hand"], ["acoyfellow/hand", "acoyfellow/my-ax"]), ["acoyfellow/hand"]);
  assert.deepEqual(intersectAllowedRepos(["acoyfellow/*"], ["acoyfellow/hand", "other/repo"]), ["acoyfellow/hand"]);
  assert.deepEqual(intersectAllowedRepos(["acoyfellow/hand"], ["acoyfellow/*"]), []);
});

test("ChatPolicy: capChildToolMode blocks privilege escalation from work/coordinate to full", () => {
  assert.deepEqual(capChildToolMode("work", "full"), {
    ok: false,
    maxAllowedMode: "work",
    error: 'Cannot spawn child with mode="full" from a mode="work" parent (max allowed: "work").',
  });
  assert.deepEqual(capChildToolMode("coordinate", "full"), {
    ok: false,
    maxAllowedMode: "work",
    error: 'Cannot spawn child with mode="full" from a mode="coordinate" parent (max allowed: "work").',
  });
  assert.deepEqual(capChildToolMode("coordinate"), { ok: true, mode: "work" });
  assert.deepEqual(capChildToolMode("work", "coordinate"), { ok: true, mode: "coordinate" });
  assert.deepEqual(capChildToolMode("full", "full"), { ok: true, mode: "full" });
});

test("ChatPolicy: resolveSignetPolicyForChat maps mode and scope with fail-closed fallback", () => {
  const fromScope = resolveSignetPolicyForChat(
    { sessionId: "s1", mode: "coordinate", scope: ["https://github.com/acoyfellow/hand"] },
    { GITHUB_ALLOWED_REPOS: "acoyfellow/*" },
  );
  assert.deepEqual(fromScope, {
    allowedRepos: ["acoyfellow/hand"],
    mode: "readonly",
    allowRepoDeletion: false,
    sessionId: "s1",
  });

  const fromEnv = resolveSignetPolicyForChat(
    { sessionId: "s2", mode: "work", scope: [] },
    { GITHUB_ALLOWED_REPOS: "acoyfellow/my-ax, acoyfellow/hand" },
  );
  assert.deepEqual(fromEnv.allowedRepos, ["acoyfellow/my-ax", "acoyfellow/hand"]);
  assert.equal(fromEnv.mode, "work");
  assert.equal(fromEnv.allowRepoDeletion, false);

  const failClosed = resolveSignetPolicyForChat({ sessionId: "s3", mode: "full", scope: [] }, {});
  assert.deepEqual(failClosed.allowedRepos, []);
});

test("SecretScrubber: pattern rules scrub synthetic mar1.* Assay relay tokens", async () => {
  const tok = await mintAssayRelayToken("synthetic-relay-secret-value-1234", "owner@example.com");
  const res = scrubSecrets(`leak=${tok}`);
  assert.equal(res.text, "leak=[REDACTED:ASSAY_RELAY_TOKEN]");
  assert.ok(res.tags.includes("assay-relay-token"));
});
