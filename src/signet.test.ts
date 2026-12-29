import assert from "node:assert/strict";
import test from "node:test";
import {
  capChildToolMode,
  createSignetAssayHandler,
  createSignetHandler,
  generateSignetOverrideKeyPair,
  mintSignetOverride,
  readSignetAuditLog,
  recordSignetAudit,
  SIGNET_ASSAY_PLACEHOLDER_TOKEN,
  SIGNET_IFC_LABELS,
  SIGNET_OVERRIDE_HEADER,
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
import { buildAssayBrokeredSandboxEnv, mintAssayRelayToken } from "./assay-relay";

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

test("Signet: spelling a route or branch differently does not get past the write rules", () => {
  const base = "https://api.github.com/repos/acoyfellow/my-ax/";
  const decide = (method: string, url: string, mode: SignetPolicy["mode"] = "work") =>
    evaluateSignetRequest({ method, url, headers: new Headers() }, { ...BASE_POLICY, mode });

  // GitHub reads %6d as "m", so an encoded letter must never reach it unchecked, in any mode.
  for (const mode of ["work", "full"] as const) {
    for (const [method, path] of [
      ["PATCH", "git/refs/heads/%6dain"], ["PATCH", "git/refs/%68eads/main"], ["PATCH", "git/%72efs/heads/main"],
      ["PATCH", "%67it/refs/heads/main"], ["PUT", "%63ontents/a.txt"], ["PUT", "pulls/1/%6Derge"],
      ["POST", "%74ransfer"], ["POST", "branches/main/renam%65"],
    ] as const) {
      const res = decide(method, base + path, mode);
      assert.equal(res.allow, false, `${mode} ${method} ${path}`);
      if (!res.allow) assert.equal(res.rule, "path-smuggling");
    }
  }

  for (const [method, path] of [
    ["PATCH", "git/refs/heads/main"], ["DELETE", "git/refs/heads/master"], ["PATCH", "git/REFS/Heads/main"],
    ["PATCH", "GIT/refs/heads/MAIN"], ["PUT", "pulls/1/MERGE"], ["POST", "branches/main/Rename"],
  ] as const) {
    const res = decide(method, base + path);
    assert.equal(res.allow, false, `${method} ${path}`);
    if (!res.allow) assert.equal(res.rule, "protected-branch-blocked");
  }
  for (const path of ["actions/SECRETS/A", "branches/feature/PROTECTION"]) assert.equal(decide("PUT", base + path).allow, false, path);

  // Ordinary work still goes through, including names that really need encoding.
  assert.equal(decide("PATCH", base + "git/refs/heads/feature").allow, true);
  assert.equal(decide("GET", base + "contents/a%20b%5B1%5D.txt?ref=feat%2Fx").allow, true);
});

test("Signet: blocks unapproved repos, repo deletion, and repo transfer even in full mode", () => {
  const unapproved = evaluateSignetRequest(new Request("https://api.github.com/repos/acoyfellow/vault"), BASE_POLICY);
  assert.equal(unapproved.allow, true);
  if (unapproved.allow) assert.equal(unapproved.authKind, "none", "a repo off the list never gets the token");
  const unapprovedWrite = evaluateSignetRequest(new Request("https://api.github.com/repos/acoyfellow/vault/issues", { method: "POST" }), BASE_POLICY);
  assert.equal(unapprovedWrite.allow, false);
  if (!unapprovedWrite.allow) assert.equal(unapprovedWrite.rule, "repo-not-allowed");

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

const PUBLIC_READS: Array<[string, string]> = [
  ["GET", "https://github.com/oven-sh/bun.git/info/refs?service=git-upload-pack"],
  ["POST", "https://github.com/oven-sh/bun.git/git-upload-pack"],
  ["GET", "https://github.com/oven-sh/bun/releases/latest/download/bun-linux-x64.zip"],
  ["HEAD", "https://github.com/oven-sh/bun/releases/download/v1/bun.zip"],
  ["GET", "https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.0/install.sh"],
  ["GET", "https://api.github.com/repos/oven-sh/bun/releases/latest"],
  ["GET", "https://api.github.com/search/repositories?q=repo%3Aoven-sh%2Fbun"],
  ["GET", "https://api.github.com/users/octocat"],
];

test("Signet: public reads outside the allowlist go through with no credential at all", async () => {
  for (const mode of ["readonly", "work", "full"] as const) {
    for (const allowedRepos of [[], BASE_POLICY.allowedRepos]) {
      for (const [method, url] of PUBLIC_READS) {
        let sent: Request | null = null;
        let asked = 0;
        const handler = createSignetHandler({
          resolveToken: () => { asked += 1; return "synthetic-real-token-value"; },
          fetcher: async (req) => { sent = req; return new Response("ok", { headers: { "set-cookie": "a=b" } }); },
        });
        const res = await handler(
          new Request(url, {
            method,
            headers: { authorization: `token ${SIGNET_PLACEHOLDER_TOKEN}`, cookie: "user_session=x", "proxy-authorization": "Basic x" },
            ...(method === "POST" ? { body: "0000", duplex: "half" } : {}),
          } as RequestInit),
          {},
          { params: { ...BASE_POLICY, mode, allowedRepos } },
        );
        assert.equal(res.status, 200, `${mode} ${method} ${url}`);
        const headers = sent!.headers as Headers;
        for (const name of ["authorization", "cookie", "proxy-authorization"]) assert.equal(headers.get(name), null, `${name} on ${url}`);
        assert.equal(JSON.stringify([...headers]).includes("synthetic"), false);
        assert.equal(asked, 0, "the real token is not even looked up");
        assert.equal(res.headers.get("set-cookie"), null);
      }
    }
  }
});

test("Signet: nothing outside the allowlist can be written, and no credential route opens up", async () => {
  const blocked: Array<[string, string]> = [
    ["GET", "https://github.com/oven-sh/bun.git/info/refs?service=git-receive-pack"],
    ["GET", "https://github.com/oven-sh/bun.git/info/refs?service=git-upload-pack&service=git-receive-pack"],
    ["GET", "https://github.com/oven-sh/bun.git/info/refs"],
    ["POST", "https://github.com/oven-sh/bun.git/git-receive-pack"],
    ["POST", "https://github.com/oven-sh/bun/issues/git-upload-pack"],
    ["POST", "https://github.com/login/oauth/access_token"],
    ["POST", "https://api.github.com/repos/oven-sh/bun/issues"],
    ["PUT", "https://api.github.com/repos/oven-sh/bun/contents/x"],
    ["PATCH", "https://api.github.com/repos/oven-sh/bun"],
    ["DELETE", "https://api.github.com/repos/oven-sh/bun"],
    ["POST", "https://api.github.com/gists"],
    ["POST", "https://api.github.com/user/repos"],
    ["GET", "https://api.github.com/user/repos"],
    ["POST", "https://uploads.github.com/repos/oven-sh/bun/releases/1/assets"],
    ["GET", "https://uploads.github.com/repos/oven-sh/bun/releases/1/assets"],
    ["GET", "https://api.github.com/repos/oven-sh/..%2facoyfellow%2fhand"],
    ["POST", "https://raw.githubusercontent.com/oven-sh/bun/main/x"],
  ];
  for (const mode of ["readonly", "work", "full"] as const) {
    for (const [method, url] of blocked) {
      let reached = 0;
      const handler = createSignetHandler({ resolveToken: () => "synthetic-real-token-value", fetcher: async () => { reached += 1; return new Response("ok"); } });
      const res = await handler(new Request(url, { method }), {}, { params: { ...BASE_POLICY, mode } });
      assert.equal(res.status, 403, `${mode} ${method} ${url}`);
      assert.equal(reached, 0);
    }
  }
});

test("Signet: allowlisted repos keep the token, encoded queries work, and non-UTF-8 text arrives unchanged", async () => {
  const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x63, 0x61, 0x66, 0xe9]);
  let auth: string | null = null;
  const handler = createSignetHandler({
    resolveToken: () => "synthetic-real-token-value",
    fetcher: async (req) => { auth = req.headers.get("authorization"); return new Response(bytes, { headers: { "content-type": "text/plain" } }); },
  });
  const res = await handler(new Request("https://api.github.com/repos/acoyfellow/hand/contents/a.txt?ref=feat%2Fx"), {}, { params: BASE_POLICY });
  assert.equal(res.status, 200);
  assert.equal(auth, "Bearer synthetic-real-token-value");
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), bytes);
});

test("Signet: a huge push is checked from its branch list and streamed, never collected", async () => {
  const MB = 1024 * 1024;
  const push = (ref: string, split: number) => {
    const list = makeReceivePackBody([ref]);
    let sentMb = 0;
    let read = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (read < list.length) { c.enqueue(list.slice(read, read + split)); read += split; return; }
        if (sentMb === 300) { c.close(); return; }
        sentMb += 1;
        c.enqueue(new Uint8Array(MB).fill(7));
      },
    }, { highWaterMark: 0 });
    const request = new Request("https://github.com/acoyfellow/hand.git/git-receive-pack", { method: "POST", body, duplex: "half" } as RequestInit);
    return { request, list, pulled: () => sentMb };
  };
  for (const split of [1, 7, 4096]) {
    const good = push("refs/heads/feat/x", split);
    let bytes = 0;
    let ahead = 0;
    const first: number[] = [];
    const res = await createSignetHandler({
      resolveToken: () => "synthetic-real-token-value",
      fetcher: async (req) => {
        for await (const chunk of req.body as unknown as AsyncIterable<Uint8Array>) {
          for (const b of chunk) { if (first.length === good.list.length) break; first.push(b); }
          bytes += chunk.length;
          ahead = Math.max(ahead, good.pulled() * MB - bytes);
        }
        return new Response("ok");
      },
    })(good.request, {}, { params: BASE_POLICY });
    assert.equal(res.status, 200);
    assert.equal(bytes, good.list.length + 300 * MB, "every byte arrives");
    assert.deepEqual(first, [...good.list], "the branch list is passed on unchanged");
    assert.ok(ahead <= 4 * MB, `held ${ahead} bytes`);

    const bad = push("refs/heads/main", split);
    const denied = await createSignetHandler({ resolveToken: () => "synthetic-real-token-value", fetcher: async () => { throw new Error("must not be sent"); } })(bad.request, {}, { params: BASE_POLICY });
    assert.equal(denied.status, 403);
    assert.ok(bad.pulled() <= 1);
  }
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

test("Signet Gap 1 (IFC taint): blocks all credentialed writes while allowing clean reads", async () => {
  const taintedPolicy: SignetPolicy = {
    ...BASE_POLICY,
    mode: "full",
    ifcMask: SIGNET_IFC_LABELS.UNTRUSTED,
  };

  // Read still allowed
  const readRes = evaluateSignetRequest(new Request("https://api.github.com/repos/acoyfellow/hand"), taintedPolicy);
  assert.equal(readRes.allow, true);

  // REST write blocked
  const prRes = evaluateSignetRequest(
    new Request("https://api.github.com/repos/acoyfellow/hand/pulls", { method: "POST" }),
    taintedPolicy,
  );
  assert.equal(prRes.allow, false);
  if (!prRes.allow) assert.equal(prRes.rule, "ifc-taint-blocked");

  // git-receive-pack blocked
  const pushRes = evaluateSignetRequest(
    new Request("https://github.com/acoyfellow/hand.git/git-receive-pack", { method: "POST" }),
    taintedPolicy,
    { bodyBytes: makeReceivePackBody(["refs/heads/feat/ok"]) },
  );
  assert.equal(pushRes.allow, false);
  if (!pushRes.allow) assert.equal(pushRes.rule, "ifc-taint-blocked");

  // Handler returns IFC_TAINT_BLOCKED code
  const handler = createSignetHandler({ fetcher: async () => new Response("should not run") });
  const httpRes = await handler(
    new Request("https://api.github.com/repos/acoyfellow/hand/pulls", { method: "POST" }),
    { GITHUB_TOKEN: "ghp_SYNTHETIC_TAINT_TEST_123456" },
    { containerId: "c1", params: taintedPolicy },
  );
  assert.equal(httpRes.status, 403);
  const body = (await httpRes.json()) as { rule: string; code: string };
  assert.equal(body.rule, "ifc-taint-blocked");
  assert.equal(body.code, "IFC_TAINT_BLOCKED");
});

test("Signet Gap 2 (Ed25519 single-use override): unlocks one blocked call, rejects replay, scope mismatch, >10m TTL, and tainted context", async () => {
  const { privateKey, publicKeyJwk } = await generateSignetOverrideKeyPair();

  // Enforces <= 10 min TTL cap
  await assert.rejects(
    () =>
      mintSignetOverride(privateKey, {
        sessionId: "signet-test-session",
        repo: "acoyfellow/hand",
        method: "POST",
        path: "/acoyfellow/hand.git/git-receive-pack",
        action: "git.push.main",
        ttlSecs: 601,
      }),
    RangeError,
  );

  let sawOverrideHeaderUpstream = true;
  const handler = createSignetHandler({
    fetcher: async (req) => {
      sawOverrideHeaderUpstream = req.headers.has(SIGNET_OVERRIDE_HEADER);
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });

  const policyWithKey: SignetPolicy = {
    ...BASE_POLICY,
    mode: "work",
    overridePublicKeyJwk: publicKeyJwk,
  };

  const token = await mintSignetOverride(privateKey, {
    sessionId: "signet-test-session",
    repo: "acoyfellow/hand",
    method: "POST",
    path: "/repos/acoyfellow/hand/hooks",
    action: "repo.hooks.write",
    ttlSecs: 120,
  });

  // 1st use succeeds and strips x-signet-override before upstream
  const first = await handler(
    new Request("https://api.github.com/repos/acoyfellow/hand/hooks", {
      method: "POST",
      headers: { [SIGNET_OVERRIDE_HEADER]: token },
    }),
    { GITHUB_TOKEN: "ghp_SYNTHETIC_OVERRIDE_TEST_123456" },
    { containerId: "c1", params: policyWithKey },
  );
  assert.equal(first.status, 200);
  assert.equal(sawOverrideHeaderUpstream, false);

  // 2nd use (replay) fails closed
  const replay = await handler(
    new Request("https://api.github.com/repos/acoyfellow/hand/hooks", {
      method: "POST",
      headers: { [SIGNET_OVERRIDE_HEADER]: token },
    }),
    { GITHUB_TOKEN: "ghp_SYNTHETIC_OVERRIDE_TEST_123456" },
    { containerId: "c1", params: policyWithKey },
  );
  assert.equal(replay.status, 403);
  assert.equal(replay.headers.get("x-signet-rule"), "override-replay-detected");

  // Scope mismatch rejected
  const wrongRepoTok = await mintSignetOverride(privateKey, {
    sessionId: "signet-test-session",
    repo: "acoyfellow/my-ax",
    method: "POST",
    path: "/repos/acoyfellow/my-ax/hooks",
    action: "repo.hooks.write",
    ttlSecs: 120,
  });
  const mismatch = await handler(
    new Request("https://api.github.com/repos/acoyfellow/hand/hooks", {
      method: "POST",
      headers: { [SIGNET_OVERRIDE_HEADER]: wrongRepoTok },
    }),
    { GITHUB_TOKEN: "ghp_SYNTHETIC_OVERRIDE_TEST_123456" },
    { containerId: "c1", params: policyWithKey },
  );
  assert.equal(mismatch.status, 403);
  assert.equal(mismatch.headers.get("x-signet-rule"), "override-scope-mismatch");

  // Tainted context rejects even a freshly minted valid override
  const taintedOverride = await mintSignetOverride(privateKey, {
    sessionId: "signet-test-session",
    repo: "acoyfellow/hand",
    method: "POST",
    path: "/repos/acoyfellow/hand/hooks",
    action: "repo.hooks.write",
    ttlSecs: 120,
  });
  const taintedAttempt = await handler(
    new Request("https://api.github.com/repos/acoyfellow/hand/hooks", {
      method: "POST",
      headers: { [SIGNET_OVERRIDE_HEADER]: taintedOverride },
    }),
    { GITHUB_TOKEN: "ghp_SYNTHETIC_OVERRIDE_TEST_123456" },
    { containerId: "c1", params: { ...policyWithKey, ifcTainted: true } },
  );
  assert.equal(taintedAttempt.status, 403);
  assert.equal(taintedAttempt.headers.get("x-signet-rule"), "ifc-taint-blocked");
});

test("Signet Gap 3 (Assay relay broker): sandbox gets placeholder only; Worker stamps & scrubs real mar1.* token", async () => {
  const brokered = buildAssayBrokeredSandboxEnv(
    { BRIDGE_JWT_SECRET: "synthetic-assay-secret-999", BRIDGE_BASE_URL: "https://my-ax.example.com" } as never,
    "owner@example.com",
  );
  assert.ok(brokered);
  assert.equal(brokered.host, "my-ax.example.com");
  assert.equal(brokered.env.ASSAY_RELAY_TOKEN, SIGNET_ASSAY_PLACEHOLDER_TOKEN);
  assert.equal(brokered.env.ASSAY_RELAY_TOKEN?.startsWith("mar1."), false);

  let upstreamAuth = "";
  const assayHandler = createSignetAssayHandler({
    mintToken: async () => "mar1.SYNTHETIC_PAYLOAD_1234567890.SYNTHETIC_SIG_1234567890",
    fetcher: async (req) => {
      upstreamAuth = req.headers.get("authorization") ?? "";
      return new Response(
        JSON.stringify({ ok: true, echo: "mar1.SYNTHETIC_PAYLOAD_1234567890.SYNTHETIC_SIG_1234567890" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  // Allowed relay path: stamps real token + scrubs reflected token
  const okRes = await assayHandler(
    new Request("https://my-ax.example.com/api/assay/relay/v1/messages", {
      method: "POST",
      headers: { authorization: `Bearer ${SIGNET_ASSAY_PLACEHOLDER_TOKEN}` },
    }),
    {},
    { params: { allowedOrigin: "https://my-ax.example.com", ownerEmail: "owner@example.com" } },
  );
  assert.equal(okRes.status, 200);
  assert.equal(upstreamAuth, "Bearer mar1.SYNTHETIC_PAYLOAD_1234567890.SYNTHETIC_SIG_1234567890");
  const okBody = await okRes.text();
  assert.equal(okBody.includes("SYNTHETIC_PAYLOAD"), false);
  assert.equal(okBody.includes("[REDACTED_BY_SIGNET]"), true);

  // Wrong path on same origin blocked when the request asks to be brokered
  const badPath = await assayHandler(
    new Request("https://my-ax.example.com/api/admin/secrets", { method: "GET", headers: { authorization: `Bearer ${SIGNET_ASSAY_PLACEHOLDER_TOKEN}` } }),
    {},
    { params: { allowedOrigin: "https://my-ax.example.com", ownerEmail: "owner@example.com" } },
  );
  assert.equal(badPath.status, 403);
  assert.equal(badPath.headers.get("x-signet-rule"), "assay-route-blocked");

  // IFC-tainted Assay relay blocked
  const tainted = await assayHandler(
    new Request("https://my-ax.example.com/api/assay/relay/v1/messages", { method: "POST" }),
    {},
    { params: { allowedOrigin: "https://my-ax.example.com", ownerEmail: "owner@example.com", ifcTainted: true } },
  );
  assert.equal(tainted.status, 403);
  assert.equal(tainted.headers.get("x-signet-rule"), "ifc-taint-blocked");
});

const ASSAY_POLICY = { allowedOrigin: "https://my-ax.example.com", allowedPathPrefix: "/api/assay/relay", ownerEmail: "owner@example.com" };

function assayProbe(params: object = ASSAY_POLICY) {
  const sent: Request[] = [];
  const audits: SignetAuditEntry[] = [];
  let minted = 0;
  const handler = createSignetAssayHandler({
    mintToken: async () => { minted += 1; return "synthetic-relay-token-value"; },
    fetcher: async (req) => { sent.push(req); return new Response("<h1>real page</h1>", { status: 302, headers: { "content-type": "text/html", location: "/login", "set-cookie": "a=b" } }); },
    onAudit: (entry) => audits.push(entry),
  });
  const call = (url: string, init: RequestInit = {}) => handler(new Request(url, init), {}, { params });
  return { call, sent, audits, minted: () => minted };
}

test("Signet Assay: a plain page load on the relay's host passes through with no token, tainted or not", async () => {
  for (const ifcTainted of [false, true]) {
    const probe = assayProbe({ ...ASSAY_POLICY, ifcTainted });
    const urls = ["https://my-ax.example.com/", "https://my-ax.example.com/?session=a%2Fb", "https://my-ax.example.com/api/health", "https://my-ax.example.com/api/assay/relayed", "http://my-ax.example.com/"];
    for (const url of urls) {
      for (const method of ["GET", "HEAD"]) {
        const res = await probe.call(url, { method, headers: { accept: "text/html", cookie: "site=1" } });
        assert.equal(res.status, 302, `${method} ${url}`);
        assert.equal(await res.text(), "<h1>real page</h1>");
        assert.deepEqual([res.headers.get("location"), res.headers.get("set-cookie")], ["/login", "a=b"], "the real answer comes back unchanged");
        const upstream = probe.sent.at(-1)!;
        assert.deepEqual([upstream.url, upstream.method, upstream.redirect], [url, method, "manual"]);
        assert.deepEqual(Object.fromEntries(upstream.headers), { accept: "text/html", cookie: "site=1" });
      }
    }
    assert.equal(probe.minted(), 0, "no token is even made");
    assert.equal(probe.audits.length, urls.length * 2);
    assert.ok(probe.audits.every((entry) => entry.decision === "ALLOW" && entry.rule === "public.read"));
  }
});

test("Signet Assay: writes, logins, placeholders and other hosts get no way around the allowlist", async () => {
  const home = "https://my-ax.example.com/";
  const blocked: Array<[string, RequestInit]> = [
    ...["POST", "PUT", "PATCH", "DELETE", "OPTIONS"].map((method): [string, RequestInit] => [home, { method }]),
    [home, { headers: { authorization: `Bearer ${SIGNET_ASSAY_PLACEHOLDER_TOKEN}` } }],
    [home, { headers: { authorization: "Bearer mar1.forged.token" } }],
    [home, { headers: { authorization: "" } }],
    [home, { headers: { "proxy-authorization": "Basic x" } }],
    [home, { headers: { "x-api-key": SIGNET_ASSAY_PLACEHOLDER_TOKEN } }],
    [home, { headers: { cookie: `t=${SIGNET_PLACEHOLDER_TOKEN}` } }],
    [home, { headers: { "cf-access-jwt-assertion": "forged" } }],
    [home, { headers: { [SIGNET_OVERRIDE_HEADER]: "forged" } }],
    [`${home}?key=${SIGNET_ASSAY_PLACEHOLDER_TOKEN}`, {}],
    [`${home}api/assay/%72elay/v1/models`, {}],
    [`${home}api//assay/relay/v1/models`, {}],
    [`${home}API/assay/Relay/v1/models`, {}],
    ["https://my-ax.example.com:8443/", {}],
    ["https://evil.example/", {}],
  ];
  const probe = assayProbe();
  const tainted = assayProbe({ ...ASSAY_POLICY, ifcTainted: true });
  for (const [url, init] of blocked) {
    const name = `${init.method ?? "GET"} ${url} ${JSON.stringify(init.headers ?? {})}`;
    const res = await probe.call(url, init);
    assert.deepEqual([res.status, res.headers.get("x-signet-rule")], [403, "assay-route-blocked"], name);
    const taintedRes = await tainted.call(url, init);
    assert.deepEqual([taintedRes.status, taintedRes.headers.get("x-signet-rule")], [403, "ifc-taint-blocked"], name);
  }
  for (const method of ["GET", "HEAD", "POST"]) {
    for (const path of ["api/assay/relay", "api/assay/relay/v1/models"]) {
      const res = await tainted.call(home + path, { method });
      assert.deepEqual([res.status, res.headers.get("x-signet-rule")], [403, "ifc-taint-blocked"], `${method} ${path}`);
    }
  }
  assert.deepEqual([probe.sent.length, probe.minted(), tainted.sent.length, tainted.minted()], [0, 0, 0, 0]);

  const relay = await probe.call(`${home}api/assay/relay/v1/models`);
  assert.equal(relay.headers.get("x-signet-action"), "assay.relay");
  assert.equal(probe.sent[0].headers.get("authorization"), "Bearer synthetic-relay-token-value", "a relay read is still brokered");
});

test("Signet: browsing public github.com pages never uses the GitHub token", async () => {
  let asked = 0;
  const sent: Request[] = [];
  const handler = createSignetHandler({
    resolveToken: () => { asked += 1; return "synthetic-real-token-value"; },
    fetcher: async (req) => { sent.push(req); return new Response("page"); },
  });
  const pages = ["", "any/public-repo", "any/public-repo/issues/1", "any/public-repo/blob/main/a%20b.ts", "search?q=repo%3Aany%2Fx", "acoyfellow/hand", "acoyfellow/hand/issues"];
  for (const page of pages) {
    const res = await handler(new Request(`https://github.com/${page}`, { headers: { accept: "text/html" } }), {}, { params: { ...BASE_POLICY, ifcTainted: true } });
    assert.equal(res.status, 200, page);
    assert.equal(sent.at(-1)!.headers.get("authorization"), null, page);
  }
  assert.equal(asked, 0);
  for (const [method, url] of [["POST", "https://github.com/any/public-repo/issues"], ["POST", "https://github.com/any/public-repo.git/git-receive-pack"], ["PATCH", "https://api.github.com/repos/any/public-repo"]]) {
    const res = await handler(new Request(url, { method, headers: { authorization: `token ${SIGNET_PLACEHOLDER_TOKEN}` } }), {}, { params: BASE_POLICY });
    assert.equal(res.status, 403, `${method} ${url}`);
  }
  assert.deepEqual([sent.length, asked], [pages.length, 0]);
});

test("Signet dogfood: resolveSignetPolicyForChat propagates live Spore ifcMask & audit ring stores zero secrets", async () => {
  const tainted = resolveSignetPolicyForChat(
    { sessionId: "dogfood-s1", mode: "work", scope: ["acoyfellow/my-ax"] },
    {},
    { ifcMask: SIGNET_IFC_LABELS.UNTRUSTED },
  );
  assert.equal(tainted.ifcTainted, true);
  assert.equal(tainted.ifcMask, SIGNET_IFC_LABELS.UNTRUSTED);

  const handler = createSignetHandler({
    onAudit: recordSignetAudit,
    fetcher: async () => new Response("ok", { status: 200 }),
  });
  const res = await handler(
    new Request("https://api.github.com/repos/acoyfellow/my-ax/pulls", { method: "POST" }),
    { GITHUB_TOKEN: "ghp_SYNTHETIC_DOGFOOD_SECRET_123456" },
    { containerId: "c-dogfood", params: tainted },
  );
  assert.equal(res.status, 403);
  const log = readSignetAuditLog("dogfood-s1", 5);
  assert.equal(log.length >= 1, true);
  assert.equal(log[0]?.decision, "DENY");
  assert.equal(log[0]?.rule, "ifc-taint-blocked");
  assert.equal(JSON.stringify(log).includes("SYNTHETIC_DOGFOOD_SECRET"), false);
});

test("Signet: the workspace registers its handlers with the container library", async () => {
  const { WorkspaceObject } = await import("./workspace-object");
  // An own property means the library's setter was bypassed: nothing registered, every command fails.
  assert.equal(Object.hasOwn(WorkspaceObject, "outboundHandlers"), false);
  assert.deepEqual(Object.keys((WorkspaceObject as unknown as { outboundHandlers: object }).outboundHandlers).sort(), ["signet", "signetAssay", "signetSpore"]);
});

test("Signet GraphQL hardening: blocks decoy variables, inline off-list, multi-repo, aliases, fragments, and unusual var names", async () => {
  const policy: SignetPolicy = {
    allowedRepos: ["acoyfellow/hand", "acoyfellow/my-ax"],
    mode: "work",
    sessionId: "gql-hardening",
  };
  const fakeNodes: Record<string, Record<string, unknown> | null> = {
    R_HAND: { __typename: "Repository", nameWithOwner: "acoyfellow/hand" },
    I_MYAX: { __typename: "Issue", repository: { nameWithOwner: "acoyfellow/my-ax" } },
    I_OTHER: { __typename: "Issue", repository: { nameWithOwner: "other/secret" } },
    R_OTHER: { __typename: "Repository", nameWithOwner: "other/secret" },
    UNKNOWN_ID: null,
  };
  let upstreamNonLookupCalls = 0;
  const handler = createSignetHandler({
    fetcher: async (req) => {
      const body = (await req.json()) as { query: string; variables?: { ids?: string[] } };
      if (body.query.includes("SignetResolveNodes")) {
        const ids = body.variables?.ids ?? [];
        return Response.json({ data: { nodes: ids.map((id) => fakeNodes[id] ?? null) } });
      }
      upstreamNonLookupCalls++;
      return Response.json({ data: { ok: true } });
    },
  });
  const callGql = async (payload: Record<string, unknown>) =>
    handler(
      new Request("https://api.github.com/graphql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      }),
      { GITHUB_TOKEN: "ghp_SYNTHETIC_GQL_TOKEN_123456" },
      { containerId: "c-gql", params: policy },
    );

  // 1. Hole: mutation with decoy variables.owner/name targeting an off-list subjectId MUST be DENIED
  const decoyMut = await callGql({
    query: "mutation($input:AddCommentInput!){addComment(input:$input){clientMutationId}}",
    variables: { owner: "acoyfellow", name: "hand", input: { subjectId: "I_OTHER", body: "hi" } },
  });
  assert.equal(decoyMut.status, 403);
  assert.equal(decoyMut.headers.get("x-signet-rule"), "repo-not-allowed");

  // 2. Hole: inline off-list repository() with decoy allowlisted variables MUST be DENIED
  const decoyInline = await callGql({
    query: 'query($owner:String,$name:String){ repository(owner:"other",name:"x"){ id } }',
    variables: { owner: "acoyfellow", name: "hand" },
  });
  assert.equal(decoyInline.status, 403);
  assert.equal(decoyInline.headers.get("x-signet-rule"), "repo-not-allowed");

  // 3. Hole: two repository() fields where only the first is allowlisted MUST be DENIED
  const multiRepo = await callGql({
    query: 'query { a: repository(owner:"acoyfellow",name:"hand"){ id } b: repository(owner:"other",name:"secret"){ id } }',
  });
  assert.equal(multiRepo.status, 403);
  assert.equal(multiRepo.headers.get("x-signet-rule"), "repo-not-allowed");

  // 4. Hole: aliased dangerous mutation MUST be DENIED
  const aliasedDanger = await callGql({
    query: "mutation($i:DeleteRepositoryInput!){ safeName: deleteRepository(input:$i){ clientMutationId } }",
    variables: { i: { repositoryId: "R_HAND" } },
  });
  assert.equal(aliasedDanger.status, 403);
  assert.equal(aliasedDanger.headers.get("x-signet-rule"), "graphql-dangerous-mutation");

  // 5. Hole: off-list repository hidden inside a named fragment spread MUST be DENIED
  const fragBypass = await callGql({
    query: `
      query($o:String!,$r:String!) { ...Sneaky }
      fragment Sneaky on Query { x: repository(owner:$o, name:$r) { id } }
    `,
    variables: { owner: "acoyfellow", name: "hand", o: "other", r: "secret" },
  });
  assert.equal(fragBypass.status, 403);
  assert.equal(fragBypass.headers.get("x-signet-rule"), "repo-not-allowed");

  // 6. Hole: inline fragment with off-list repository MUST be DENIED
  const inlineFrag = await callGql({
    query: 'query { ... on Query { repository(owner:"other", name:"x") { id } } }',
  });
  assert.equal(inlineFrag.status, 403);
  assert.equal(inlineFrag.headers.get("x-signet-rule"), "repo-not-allowed");

  // 7. Hole: unscoped search / unscoped organization / unscoped user / off-list nodes() MUST be DENIED
  const searchRes = await callGql({
    query: 'query { search(query:"is:open secret", type:ISSUE, first:5) { issueCount } }',
  });
  assert.equal(searchRes.status, 403);
  assert.equal(searchRes.headers.get("x-signet-rule"), "graphql-search-blocked");

  const orgRes = await callGql({
    query: 'query { organization(login:"acoyfellow") { repositories(first:10) { nodes { name } } } }',
  });
  assert.equal(orgRes.status, 403);

  const userRes = await callGql({
    query: 'query { user(login:"acoyfellow") { repositories(first:10) { nodes { name } } } }',
  });
  assert.equal(userRes.status, 403);

  const mixedNodes = await callGql({
    query: "query($ids:[ID!]!) { nodes(ids:$ids) { id } }",
    variables: { ids: ["R_HAND", "I_OTHER"] },
  });
  assert.equal(mixedNodes.status, 403);
  assert.equal(mixedNodes.headers.get("x-signet-rule"), "repo-not-allowed");

  const unknownNodeMut = await callGql({
    query: "mutation($in:AddCommentInput!) { addComment(input:$in) { clientMutationId } }",
    variables: { in: { subjectId: "UNKNOWN_ID", body: "x" } },
  });
  assert.equal(unknownNodeMut.status, 403);
  assert.equal(unknownNodeMut.headers.get("x-signet-rule"), "graphql-unresolved-node");

  // None of the denied requests above should have hit the upstream endpoint
  assert.equal(upstreamNonLookupCalls, 0);

  // 8. Regression fix: real `gh pr create` (repositoryId only) & `gh issue comment` (subjectId only) MUST SUCCEED
  const ghPrCreate = await callGql({
    query: "mutation PullRequestCreate($input:CreatePullRequestInput!) { createPullRequest(input:$input) { pullRequest { url } } }",
    variables: { input: { repositoryId: "R_HAND", baseRefName: "main", headRefName: "feat/x", title: "t" } },
  });
  assert.equal(ghPrCreate.status, 200);
  assert.equal(ghPrCreate.headers.get("x-signet-decision"), "ALLOW");

  const ghIssueComment = await callGql({
    query: "mutation CommentCreate($input:AddCommentInput!) { addComment(input:$input) { commentEdge { node { url } } } }",
    variables: { input: { subjectId: "I_MYAX", body: "lgtm" } },
  });
  assert.equal(ghIssueComment.status, 200);
  assert.equal(ghIssueComment.headers.get("x-signet-decision"), "ALLOW");

  // 9. Positive: unusual variable names, aliases, fragments, allowlisted node()/nodes(), and scoped organization.repository() MUST SUCCEED
  const goodUnusualVars = await callGql({
    query: `
      query Good($org_1:String = "acoyfellow", $repo_2:String!) {
        ...AllowedFrag
        second: repository(owner:$org_1, name:"my-ax") { id }
        n: node(id:"I_MYAX") { id }
        orgScoped: organization(login:"acoyfellow") { repo: repository(name:$repo_2) { id } }
      }
      fragment AllowedFrag on Query { first: repository(owner:$org_1, name:$repo_2) { id } }
    `,
    variables: { repo_2: "hand" },
  });
  assert.equal(goodUnusualVars.status, 200);
  assert.equal(goodUnusualVars.headers.get("x-signet-decision"), "ALLOW");
  assert.equal(upstreamNonLookupCalls, 3);
});
