import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

function argValue(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : "";
}

function resolveAccessToken(baseUrl) {
  const fromEnv = (process.env.MYAX_VERIFY_TOKEN || "").trim();
  if (fromEnv) return fromEnv;
  if (baseUrl.startsWith("http://127.0.0.1") || baseUrl.startsWith("http://localhost")) return "";
  try {
    return execFileSync("cloudflared", ["access", "token", `-app=${baseUrl}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

async function main() {
  const rawUrl = argValue("--url") || process.env.MYAX_VERIFY_URL || "";
  if (!rawUrl) {
    console.error("Usage: node scripts/verify-prod-chat-tree-policy.mjs --url http://127.0.0.1:8788");
    process.exit(2);
  }
  const baseUrl = rawUrl.replace(/\/+$/, "");
  const origin = new URL(baseUrl).origin;
  const token = resolveAccessToken(baseUrl);
  const devEmail = (process.env.MYAX_DEV_EMAIL || "dev@local.test").trim();
  const isLocal = baseUrl.startsWith("http://127.0.0.1") || baseUrl.startsWith("http://localhost");
  if (!isLocal && !token) {
    console.error(`FAIL [GP-11]: No Cloudflare Access token available for ${baseUrl}`);
    process.exit(1);
  }

  const probeTag = `gp11Policy_${Date.now()}`;
  const createdSessions = [];

  async function api(path, init = {}) {
    const headers = new Headers(init.headers || {});
    if (token && !headers.has("cf-access-token")) headers.set("cf-access-token", token);
    if (isLocal && !token && !headers.has("cf-access-authenticated-user-email")) {
      headers.set("cf-access-authenticated-user-email", devEmail);
    }
    if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
    if (init.method && init.method !== "GET" && init.method !== "HEAD" && !headers.has("origin")) {
      headers.set("origin", origin);
    }
    const res = await fetch(`${baseUrl}${path}`, { ...init, headers });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, text, json };
  }

  async function step(name, fn) {
    const start = Date.now();
    const detail = await fn();
    console.log(`PASS GP-11 ${name} (${Date.now() - start}ms) — ${detail}`);
  }

  try {
    let rootId = "";
    let branchId = "";
    let leafId = "";

    await step("Create root coordinate chat with childModel & titleLocked", async () => {
      const res = await api("/api/sessions", {
        method: "POST",
        body: JSON.stringify({
          name: `${probeTag}_root`,
          policy: {
            mode: "coordinate",
            childModel: "claude-haiku-5-5",
            childReasoning: "low",
            titleLocked: true,
            scope: ["src/chat-policy.ts"],
          },
        }),
      });
      assert.equal(res.status, 201, `expected 201, got ${res.status}: ${res.text.slice(0, 200)}`);
      rootId = res.json?.result?.sessionId;
      assert.ok(rootId, "missing rootId");
      createdSessions.push(rootId);
      assert.equal(res.json?.result?.policy?.mode, "coordinate");
      assert.equal(res.json?.result?.policy?.childModel, "claude-haiku-5-5");
      assert.equal(res.json?.result?.policy?.titleLocked, true);
      return `root=${rootId.slice(0, 8)} mode=coordinate childModel=claude-haiku-5-5`;
    });

    await step("Enforce locked title refusal (409 TitleLocked)", async () => {
      const denied = await api(`/api/sessions/${rootId}`, {
        method: "PATCH",
        body: JSON.stringify({ name: `${probeTag}_mutated` }),
      });
      assert.equal(denied.status, 409, `expected 409 on locked title, got ${denied.status}: ${denied.text.slice(0, 200)}`);
      assert.equal(denied.json?.error?.tag, "TitleLocked");
      return "PATCH rejected with 409 TitleLocked";
    });

    await step("Enforce coordinate tool guard (blocks edit/exec, allows read/spawn_child)", async () => {
      const blockedWrite = await api(`/api/sessions/${rootId}/policy/check-tool`, {
        method: "POST",
        body: JSON.stringify({ toolName: "write_file", args: { path: "foo.ts" } }),
      });
      assert.equal(blockedWrite.status, 200);
      assert.equal(blockedWrite.json?.result?.allowed, false);
      assert.equal(blockedWrite.json?.result?.rule, "coordinate_guard");

      const blockedExec = await api(`/api/sessions/${rootId}/policy/check-tool`, {
        method: "POST",
        body: JSON.stringify({ toolName: "exec", args: { command: "ls" } }),
      });
      assert.equal(blockedExec.json?.result?.allowed, false);

      const allowedSpawn = await api(`/api/sessions/${rootId}/policy/check-tool`, {
        method: "POST",
        body: JSON.stringify({ toolName: "spawn_child", args: { task: "run check" } }),
      });
      assert.equal(allowedSpawn.json?.result?.allowed, true);
      return "write_file=blocked exec=blocked spawn_child=allowed";
    });

    await step("Spawn branch -> leaf tree inheriting childModel, scope & work mode", async () => {
      const branch = await api("/api/sessions", {
        method: "POST",
        body: JSON.stringify({ name: `${probeTag}_branch`, parentId: rootId }),
      });
      assert.equal(branch.status, 201, `branch failed: ${branch.status} ${branch.text.slice(0, 200)}`);
      branchId = branch.json?.result?.sessionId;
      createdSessions.push(branchId);
      assert.equal(branch.json?.result?.policy?.mode, "work");
      assert.equal(branch.json?.result?.inheritedChildModel, "claude-haiku-5-5");

      const leaf = await api("/api/sessions", {
        method: "POST",
        body: JSON.stringify({ name: `${probeTag}_leaf`, parentId: branchId }),
      });
      assert.equal(leaf.status, 201, `leaf failed: ${leaf.status} ${leaf.text.slice(0, 200)}`);
      leafId = leaf.json?.result?.sessionId;
      createdSessions.push(leafId);
      assert.equal(leaf.json?.result?.policy?.mode, "work");
      assert.equal(leaf.json?.result?.inheritedChildModel, "claude-haiku-5-5");
      assert.deepEqual(leaf.json?.result?.policy?.scope, ["src/chat-policy.ts"]);
      assert.ok(leaf.json?.result?.policy?.openRequestId, "leaf should carry openRequestId");
      return `branch=${branchId.slice(0, 8)} leaf=${leafId.slice(0, 8)} inherited=claude-haiku-5-5`;
    });

    await step("Enforce work-mode git guard on leaf child", async () => {
      const blockedPush = await api(`/api/sessions/${leafId}/policy/check-tool`, {
        method: "POST",
        body: JSON.stringify({ toolName: "exec", args: { command: "git push origin main" } }),
      });
      assert.equal(blockedPush.json?.result?.allowed, false);
      assert.equal(blockedPush.json?.result?.rule, "work_git_guard");

      const blockedGh = await api(`/api/sessions/${leafId}/policy/check-tool`, {
        method: "POST",
        body: JSON.stringify({ toolName: "bash", args: { command: "gh pr merge 99" } }),
      });
      assert.equal(blockedGh.json?.result?.allowed, false);

      const allowedFf = await api(`/api/sessions/${leafId}/policy/check-tool`, {
        method: "POST",
        body: JSON.stringify({ toolName: "exec", args: { command: "git pull --ff-only origin main" } }),
      });
      assert.equal(allowedFf.json?.result?.allowed, true);
      return "git push main=blocked gh pr merge=blocked git pull --ff-only=allowed";
    });

    await step("Enforce 1-level Decision relay and resolution clear", async () => {
      const dec = await api("/api/decisions", {
        method: "POST",
        body: JSON.stringify({
          sessionId: leafId,
          question: `${probeTag}: Approve release?`,
          options: ["Approve", "Hold"],
        }),
      });
      assert.equal(dec.status, 201, `POST /api/decisions failed: ${dec.status} ${dec.text.slice(0, 200)}`);
      const decisionId = dec.json?.result?.id;
      assert.ok(decisionId, "missing decisionId");

      const branchPolicyOpen = await api(`/api/sessions/${branchId}/policy`);
      assert.equal(branchPolicyOpen.status, 200);
      const needsOpen = branchPolicyOpen.json?.result?.policy?.needs ?? [];
      assert.ok(needsOpen.some((n) => n.decisionId === decisionId), "branch policy.needs should contain relayed child decision");

      const blockedWake = await api(`/api/sessions/${branchId}/policy/wake-parent`, {
        method: "POST",
        body: JSON.stringify({ dryRun: true }),
      });
      assert.equal(blockedWake.json?.result?.woken, false);
      assert.equal(blockedWake.json?.result?.reason, "waiting_decision");

      const dismissed = await api(`/api/decisions/${decisionId}/dismiss`, { method: "POST" });
      assert.equal(dismissed.status, 200);

      const branchPolicyAfter = await api(`/api/sessions/${branchId}/policy`);
      const needsAfter = branchPolicyAfter.json?.result?.policy?.needs ?? [];
      assert.equal(needsAfter.some((n) => n.decisionId === decisionId), false, "relayed decision should clear after dismiss");
      return `decision=${decisionId.slice(0, 18)} relayed=ok blockedWake=waiting_decision cleared=ok`;
    });

    await step("Enforce at-most-once parent wake per request", async () => {
      const wake1 = await api(`/api/sessions/${branchId}/policy/wake-parent`, {
        method: "POST",
        body: JSON.stringify({ dryRun: true }),
      });
      assert.equal(wake1.status, 200);
      assert.equal(wake1.json?.result?.woken, true);
      assert.equal(wake1.json?.result?.parentId, rootId);

      const wake2 = await api(`/api/sessions/${branchId}/policy/wake-parent`, {
        method: "POST",
        body: JSON.stringify({ dryRun: true }),
      });
      assert.equal(wake2.status, 200);
      assert.equal(wake2.json?.result?.woken, false);
      assert.equal(wake2.json?.result?.reason, "already_noticed");
      return "wake1=woken wake2=already_noticed";
    });

    console.log(`[verify-prod-chat-tree-policy] PASS (7/7 checks passed against ${baseUrl})`);
  } finally {
    for (const sid of createdSessions.reverse()) {
      await api(`/api/sessions/${sid}`, { method: "DELETE" }).catch(() => undefined);
    }
  }
}

main().catch((err) => {
  console.error("FAIL [GP-11]:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
