import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

function argValue(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : "";
}

function resolveAccessToken(baseUrl) {
  const fromEnv = (process.env.MYAX_VERIFY_TOKEN || "").trim();
  if (fromEnv) return fromEnv;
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
    console.error("Usage: node scripts/verify-prod-golden-paths.mjs --url https://your-host");
    process.exit(2);
  }
  const baseUrl = rawUrl.replace(/\/+$/, "");
  const origin = new URL(baseUrl).origin;
  const token = resolveAccessToken(baseUrl);
  if (!token) {
    console.error(`FAIL [GP-1]: No Cloudflare Access token available for ${baseUrl}. Run \`cloudflared access login ${baseUrl}\` or set MYAX_VERIFY_TOKEN.`);
    process.exit(1);
  }

  const probeTag = `gpProbe_${Date.now()}`;
  const createdSessionIds = [];
  const createdJobIds = [];
  const createdRecipeIds = [];
  const results = [];

  async function api(path, init = {}) {
    const headers = new Headers(init.headers || {});
    if (!headers.has("cf-access-token")) headers.set("cf-access-token", token);
    if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
    if (init.method && init.method !== "GET" && init.method !== "HEAD" && !headers.has("origin")) {
      headers.set("origin", origin);
    }
    const res = await fetch(`${baseUrl}${path}`, { ...init, headers, redirect: init.redirect ?? "follow" });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, headers: res.headers, text, json };
  }

  async function step(id, name, fn) {
    const start = Date.now();
    try {
      const detail = await fn();
      const ms = Date.now() - start;
      results.push({ id, name, ok: true, ms, detail });
      console.log(`PASS ${id} ${name} (${ms}ms)${detail ? ` — ${detail}` : ""}`);
    } catch (err) {
      const ms = Date.now() - start;
      const msg = err instanceof Error ? err.message : String(err);
      results.push({ id, name, ok: false, ms, error: msg });
      console.error(`FAIL ${id} ${name} (${ms}ms) — ${msg}`);
      throw err;
    }
  }

  let primarySessionId = null;

  try {
    await step("GP-1", "Auth, Access & Origin Guard", async () => {
      const authed = await api("/api");
      assert.equal(authed.status, 200, `GET /api expected 200, got ${authed.status}`);
      assert.equal(authed.json?.ok, true, `GET /api expected ok:true, got ${authed.text.slice(0, 160)}`);

      const unauthed = await fetch(`${baseUrl}/api/sessions`, { redirect: "manual" });
      assert.notEqual(unauthed.status, 200, "Unauthenticated /api/sessions must not return 200");

      const spoofed = await api("/api/sessions", {
        method: "POST",
        headers: { origin: "https://attacker.example.net" },
        body: JSON.stringify({ name: `${probeTag}_csrf` }),
      });
      assert.equal(spoofed.status, 403, `Spoofed cross-site origin expected 403, got ${spoofed.status}`);
      return `authed=200 unauthed=${unauthed.status} csrf=403`;
    });

    await step("GP-2", "Session Lifecycle & Onboarding", async () => {
      const created = await api("/api/sessions", {
        method: "POST",
        body: JSON.stringify({ name: `${probeTag}_s1` }),
      });
      assert.ok(created.status === 200 || created.status === 201, `POST /api/sessions failed: ${created.status} ${created.text.slice(0, 200)}`);
      const sid = created.json?.result?.sessionId || created.json?.result?.id || created.json?.id || created.json?.session?.id;
      assert.ok(typeof sid === "string" && sid.length > 0, `Missing session id in ${created.text.slice(0, 200)}`);
      primarySessionId = sid;
      createdSessionIds.push(sid);

      const renamed = await api(`/api/sessions/${sid}`, {
        method: "PATCH",
        body: JSON.stringify({ name: `${probeTag}_s1_renamed` }),
      });
      assert.equal(renamed.status, 200, `PATCH /api/sessions/:id failed: ${renamed.status}`);

      const pinned = await api(`/api/sessions/${sid}/pin`, { method: "POST", body: JSON.stringify({ pinned: true }) });
      assert.equal(pinned.status, 200, `POST /pin failed: ${pinned.status}`);
      const unpinned = await api(`/api/sessions/${sid}/pin`, { method: "POST", body: JSON.stringify({ pinned: false }) });
      assert.equal(unpinned.status, 200, `POST /pin(false) failed: ${unpinned.status}`);

      const archived = await api(`/api/sessions/${sid}/archive`, { method: "POST", body: JSON.stringify({ archived: true }) });
      assert.equal(archived.status, 200, `POST /archive(true) failed: ${archived.status}`);
      const unarchived = await api(`/api/sessions/${sid}/archive`, { method: "POST", body: JSON.stringify({ archived: false }) });
      assert.equal(unarchived.status, 200, `POST /archive(false) failed: ${unarchived.status}`);

      return `session=${sid.slice(0, 8)} pin+archive roundtrip ok`;
    });

    await step("GP-3", "Core Chat & Streaming Turn Loop", async () => {
      const models = await api("/api/pi/models");
      assert.equal(models.status, 200, `GET /api/pi/models failed: ${models.status}`);
      assert.ok(Array.isArray(models.json?.result?.models) && models.json.result.models.length > 0, "Empty /api/pi/models");

      const piChat = await api("/api/pi/chats", {
        method: "POST",
        body: JSON.stringify({ name: `${probeTag}_pi` }),
      });
      assert.equal(piChat.status, 200, `POST /api/pi/chats failed: ${piChat.status} ${piChat.text.slice(0, 160)}`);
      const chatId = piChat.json?.result?.chatId;
      assert.ok(typeof chatId === "string" && chatId.length > 0, "Missing chatId from /api/pi/chats");
      createdSessionIds.push(chatId);

      const engine = await api(`/api/sessions/${chatId}/engine`);
      assert.equal(engine.status, 200, `GET /engine failed: ${engine.status}`);
      assert.equal(engine.json?.result?.engine, "pi");

      const live = await api(`/api/pi/chats/${chatId}/live`);
      assert.equal(live.status, 200, `GET /api/pi/chats/:id/live failed: ${live.status}`);

      const cost = await api("/api/cost-summary");
      assert.equal(cost.status, 200, `GET /api/cost-summary failed: ${cost.status}`);
      assert.equal(typeof cost.json?.result?.weekTokens, "number", "Missing weekTokens in /api/cost-summary");

      const shell = await api("/");
      assert.equal(shell.status, 200, `GET / failed: ${shell.status}`);
      assert.match(shell.text, /<html\b[^>]*>[\s\S]*<title>My Agent Experience<\/title>/i);
      return `models=${models.json.result.models.length} pi_live=200 week_tokens=${cost.json.result.weekTokens} shell=200`;
    });

    await step("GP-4", "Decisions & Attention Inbox", async () => {
      const att = await api("/api/attention");
      assert.equal(att.status, 200, `GET /api/attention failed: ${att.status}`);
      const pending = await api(`/api/decisions/pending?sessionId=${encodeURIComponent(primarySessionId)}`);
      assert.equal(pending.status, 200, `GET /api/decisions/pending failed: ${pending.status}`);
      const badId = await api("/api/decisions/..bad../state");
      assert.equal(badId.status, 400, `Bad decision id expected 400, got ${badId.status}`);
      const missing = await api("/api/decisions/run-decision-00000000-0000-0000-0000-000000000000/state");
      assert.equal(missing.status, 404, `Missing decision expected 404, got ${missing.status}`);
      return `attention=200 pending=200 bad_id=400 missing=404`;
    });

    await step("GP-5", "Scheduled Jobs & Background Runs", async () => {
      const created = await api("/api/jobs", {
        method: "POST",
        body: JSON.stringify({
          sessionId: primarySessionId,
          threadMode: "same_session",
          name: `${probeTag}_job`,
          prompt: "noop probe",
          cadenceSecs: 86400,
          maxRuns: 1,
        }),
      });
      assert.equal(created.status, 201, `POST /api/jobs failed: ${created.status} ${created.text.slice(0, 200)}`);
      const jobId = created.json?.result?.job?.id || created.json?.result?.id;
      assert.ok(typeof jobId === "string" && jobId.length > 0, `Missing job id in ${created.text.slice(0, 200)}`);
      createdJobIds.push(jobId);

      const paused = await api(`/api/jobs/${jobId}/pause`, { method: "POST", body: JSON.stringify({ paused: true }) });
      assert.equal(paused.status, 200, `POST /pause failed: ${paused.status}`);
      const resumed = await api(`/api/jobs/${jobId}/resume`, { method: "POST", body: JSON.stringify({}) });
      assert.equal(resumed.status, 200, `POST /resume failed: ${resumed.status}`);
      const runs = await api("/api/runs");
      assert.equal(runs.status, 200, `GET /api/runs failed: ${runs.status}`);
      return `job=${jobId.slice(0, 8)} pause+resume=200 runs=200`;
    });

    await step("GP-6", "Canvas Board & Interactive Widgets", async () => {
      const cards = [
        { id: "widget:probe", kind: "widget", title: "Probe Chart", artifactId: "probe-w1", size: "1x2" },
        { id: "app:probe", kind: "app", title: "Probe Live App", url: `/api/sessions/${primarySessionId}/live/`, size: "2x4", heightPx: 920 },
      ];
      const saved = await api(`/api/sessions/${primarySessionId}/canvas`, {
        method: "PUT",
        body: JSON.stringify({ cards }),
      });
      assert.equal(saved.status, 200, `PUT /canvas failed: ${saved.status} ${saved.text.slice(0, 160)}`);

      const loaded = await api(`/api/sessions/${primarySessionId}/canvas`);
      assert.equal(loaded.status, 200, `GET /canvas failed: ${loaded.status}`);
      const storedCards = loaded.json?.result?.board?.cards || loaded.json?.result?.cards || loaded.json?.cards || [];
      assert.equal(storedCards.length, 2, `Expected 2 canvas cards, got ${JSON.stringify(storedCards)}`);
      assert.equal(storedCards.find((c) => c.id === "app:probe")?.heightPx, 920);
      return `cards=2 heightPx=920 persisted`;
    });

    await step("GP-7", "Spore Runtime (env.LOADER, VFS, Git, IFC, Checkpoints, Receipts, SSRF/Traversal)", async () => {
      const gate = await api("/api/rail/gate");
      assert.equal(gate.status, 200, `GET /api/rail/gate failed: ${gate.status}`);

      const workerV1 = `export default { fetch() { return Response.json({ ok: true, rev: "v1" }); } };\n`;
      const putV1 = await api(`/api/sessions/${primarySessionId}/spore/files/worker.js`, {
        method: "PUT",
        body: JSON.stringify({ content: workerV1 }),
      });
      assert.equal(putV1.status, 200, `PUT worker.js v1 failed: ${putV1.status}`);

      const cp = await api(`/api/sessions/${primarySessionId}/spore/checkpoints`, {
        method: "POST",
        body: JSON.stringify({ label: "v1-probe" }),
      });
      assert.ok(cp.status === 200 || cp.status === 201, `POST checkpoint failed: ${cp.status}`);
      const cpId = cp.json?.result?.checkpoint?.id || cp.json?.result?.id || cp.json?.id;
      assert.ok(typeof cpId === "string" && cpId.length > 0, `Missing checkpoint id in ${cp.text.slice(0, 200)}`);

      const putBad = await api(`/api/sessions/${primarySessionId}/spore/files/worker.js`, {
        method: "PUT",
        body: JSON.stringify({ content: `export default { fetch() { return Response.json({ ok: false, rev: "broken" }); } };\n` }),
      });
      assert.equal(putBad.status, 200);

      const rewound = await api(`/api/sessions/${primarySessionId}/spore/checkpoints/${cpId}/rewind`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      assert.equal(rewound.status, 200, `POST rewind failed: ${rewound.status}`);

      const liveRes = await api(`/api/sessions/${primarySessionId}/live/`);
      assert.equal(liveRes.status, 200, `GET /live/ failed: ${liveRes.status} ${liveRes.text.slice(0, 200)}`);
      assert.equal(liveRes.json?.rev, "v1", `Expected rewound worker rev=v1, got ${liveRes.text.slice(0, 160)}`);

      const gitRefs = await api(`/api/sessions/${primarySessionId}/git/info/refs?service=git-upload-pack`);
      assert.equal(gitRefs.status, 200, `Git info/refs failed: ${gitRefs.status}`);

      const ifc = await api(`/api/sessions/${primarySessionId}/spore/vfs?path=/mnt/ifc/state.json`);
      assert.equal(ifc.status, 200, `Plan 9 VFS /mnt/ifc/state.json failed: ${ifc.status}`);

      const receipts = await api(`/api/sessions/${primarySessionId}/spore/receipts`);
      assert.equal(receipts.status, 200, `GET /spore/receipts failed: ${receipts.status}`);
      const valid = receipts.json?.result?.verification?.valid ?? receipts.json?.verification?.valid;
      assert.equal(valid, true, `Spore receipt chain invalid: ${receipts.text.slice(0, 200)}`);

      const traversal = await api(`/api/sessions/${primarySessionId}/spore/files/..%2Fetc%2Fpasswd`, {
        method: "PUT",
        body: JSON.stringify({ content: "nope" }),
      });
      assert.ok(traversal.status === 400 || traversal.status === 404, `Traversal should be rejected, got ${traversal.status}`);

      const ssrf = await api(`/api/sessions/${primarySessionId}/spore/browser`, {
        method: "POST",
        body: JSON.stringify({ action: "goto", url: "http://127.0.0.1:8787/" }),
      });
      assert.equal(ssrf.status, 400, `SSRF to 127.0.0.1 should be 400, got ${ssrf.status}`);

      return `loader=v1 git=200 vfs=200 chain=valid traversal=${traversal.status} ssrf=400`;
    });

    await step("GP-8", "Live Computers, Browser & Machine Pairing", async () => {
      const computers = await api("/api/computers");
      assert.equal(computers.status, 200, `GET /api/computers failed: ${computers.status}`);
      const machines = await api("/api/machines");
      assert.equal(machines.status, 200, `GET /api/machines failed: ${machines.status}`);
      const badReplay = await api("/browser/replay/..evil<script>");
      assert.ok(badReplay.status === 400 || badReplay.status === 404, `Bad replay id expected 400/404, got ${badReplay.status}`);
      assert.equal(badReplay.text.includes("<script>"), false, "Bad replay id reflected raw <script>");
      return `computers=200 machines=200 replay_guard=${badReplay.status}`;
    });

    await step("GP-9", "Saved Recipes & Capability / MCP Gating", async () => {
      const badCap = await api("/api/recipes", {
        method: "POST",
        body: JSON.stringify({
          name: `${probeTag}_badcap`,
          description: "invalid capability probe",
          code: "export default () => ({ ok: true });",
          capabilities: ["bogus_cap"],
          status: "pending",
        }),
      });
      assert.equal(badCap.status, 400, `Invalid capability should return 400, got ${badCap.status}`);

      const created = await api("/api/recipes", {
        method: "POST",
        body: JSON.stringify({
          name: `${probeTag}_recipe`,
          description: "temporary prod verification probe",
          code: "export default () => ({ ok: true });",
          capabilities: ["workspace.read"],
          status: "pending",
        }),
      });
      assert.equal(created.status, 201, `POST /api/recipes failed: ${created.status} ${created.text.slice(0, 200)}`);
      const recipeId = created.json?.result?.recipe?.id;
      assert.ok(typeof recipeId === "string" && recipeId.length > 0, `Missing recipe id in ${created.text.slice(0, 200)}`);
      createdRecipeIds.push(recipeId);

      const bypassEnable = await api(`/api/recipes/${recipeId}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "enabled" }),
      });
      assert.ok(bypassEnable.status >= 400 && bypassEnable.status < 500, `Direct enable of pending recipe must fail 4xx, got ${bypassEnable.status}`);

      const mcps = await api("/api/mcps");
      assert.equal(mcps.status, 200, `GET /api/mcps failed: ${mcps.status}`);
      return `bad_cap=400 pending_guard=${bypassEnable.status} mcps=200`;
    });
  } finally {
    for (const id of createdRecipeIds) {
      await api(`/api/recipes/${id}`, { method: "DELETE" }).catch(() => {});
    }
    for (const id of createdJobIds) {
      await api(`/api/jobs/${id}`, { method: "DELETE" }).catch(() => {});
    }
    for (const id of createdSessionIds) {
      await api(`/api/sessions/${id}`, { method: "DELETE" }).catch(() => {});
    }
  }

  await step("CLEANUP", "Zero leftover probe rows in prod D1", async () => {
    const [sessions, jobs, recipes] = await Promise.all([api("/api/sessions"), api("/api/jobs"), api("/api/recipes")]);
    assert.equal(sessions.text.includes(probeTag), false, "Leftover probe session found in /api/sessions");
    assert.equal(jobs.text.includes(probeTag), false, "Leftover probe job found in /api/jobs");
    assert.equal(recipes.text.includes(probeTag), false, "Leftover probe recipe found in /api/recipes");
    return `0 leftover rows for ${probeTag}`;
  });

  console.log(`[verify-prod-golden-paths] PASS (${results.length}/${results.length} checks passed against ${baseUrl})`);
}

main().catch((err) => {
  console.error(`[verify-prod-golden-paths] FAILED: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
