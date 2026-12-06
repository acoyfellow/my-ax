import { execFileSync } from "node:child_process";

const BASE = (process.env.MYAX_BASE_URL || process.argv[2] || "http://localhost:8787").replace(/\/+$/, "");
const jwt = execFileSync("cloudflared", ["access", "token", `-app=${BASE}`], { encoding: "utf8" }).trim();

async function api(path, opts = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method: opts.method || "GET",
    headers: {
      "Cf-Access-Jwt-Assertion": jwt,
      Origin: BASE,
      ...(opts.body ? { "Content-Type": "application/json" } : {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, text, json };
}

console.log("=== 1. LIVE CLOUD MISSION FULL E2E ===");
const created = await api("/api/missions", {
  method: "POST",
  body: {
    title: "Prod Mission Verification",
    goal: "Verify full cloud mission lifecycle",
    gate: "Verification receipt recorded and alarm canceled",
    proof: "verify-missions-and-mcps-prod.mjs",
    cadenceSecs: 300,
    maxTicks: 4,
  },
});
if (!created.json?.ok) throw new Error(`Create failed: ${created.text}`);
const mid = created.json.result.mission.id;
console.log("  create:", mid, "status=", created.json.result.mission.status);

const started = await api(`/api/missions/${mid}/start`, { method: "POST", body: {} });
if (!started.json?.ok) throw new Error(`Start failed: ${started.text}`);
const sid = started.json.result.mission.sessionId;
const sch = started.json.result.mission.scheduleId;
console.log("  start: status=", started.json.result.mission.status, "sessionId=", sid, "scheduleId=", sch);

const board = await api(`/missions/${mid}/board`);
if (board.status !== 200 || !board.text.includes("Prod Mission Verification")) {
  throw new Error(`Board failed: HTTP ${board.status}`);
}
console.log("  board: HTTP 200", board.text.length, "bytes");

const verified = await api(`/api/missions/${mid}/verify`, {
  method: "POST",
  body: { passed: true, proofOutput: "10/10 golden paths + 3 live MCPs verified" },
});
if (!verified.json?.ok || verified.json.result.mission.status !== "done") {
  throw new Error(`Verify failed: ${verified.text}`);
}
console.log(
  "  verify: status=",
  verified.json.result.mission.status,
  "completedAt=",
  verified.json.result.mission.completedAt,
  "scheduleId=",
  verified.json.result.mission.scheduleId,
);

const delMission = await api(`/api/missions/${mid}`, { method: "DELETE" });
const delSession = sid ? await api(`/api/sessions/${sid}`, { method: "DELETE" }) : { json: { ok: true } };
console.log("  cleanup: mission=", delMission.json?.ok, "session=", delSession.json?.ok);

console.log("\n=== 2. LIVE MY-AX /api/mcps/explore ===");
const explore = await api("/api/mcps/explore");
if (!explore.json?.ok) throw new Error(`Explore failed: ${explore.text}`);
const servers = explore.json.result.servers || [];
const toolsByServer = explore.json.result.tools || {};
for (const id of ["amber", "assay", "accrete"]) {
  const s = servers.find((item) => item.id === id);
  const tools = (toolsByServer[id] || []).map((t) => t.name);
  if (!s || s.state !== "ready" || tools.length === 0) {
    throw new Error(`Connector ${id} not ready: ${JSON.stringify({ s, tools })}`);
  }
  console.log(`  [${id}] state=${s.state} tools(${tools.length}): ${tools.join(", ")}`);
}

console.log("\n=== 3. LIVE TOOL CALLS THROUGH MY-AX CONNECTOR AGENT ===");
const accreteCall = await api("/api/mcps/accrete/tools/accrete_list_tools/call", {
  method: "POST",
  body: { confirmed: true, arguments: {} },
});
if (!accreteCall.json?.ok || accreteCall.json.result?.output?.isError) {
  throw new Error(`accrete call failed: ${accreteCall.text}`);
}
console.log("  accrete.accrete_list_tools -> OK", accreteCall.json.result.ms, "ms");

const assayCall = await api("/api/mcps/assay/tools/assay_lessons_match/call", {
  method: "POST",
  body: { confirmed: true, arguments: { context: "durable object alarm" } },
});
if (!assayCall.json?.ok || assayCall.json.result?.output?.isError) {
  throw new Error(`assay call failed: ${assayCall.text}`);
}
console.log("  assay.assay_lessons_match -> OK", assayCall.json.result.ms, "ms");

const amberCall = await api("/api/mcps/amber/tools/amber_start/call", {
  method: "POST",
  body: {
    confirmed: true,
    arguments: {
      id: "myax-live-smoke",
      source: "return { ok: true, from: 'my-ax-live-connector' };",
    },
  },
});
if (!amberCall.json?.ok || amberCall.json.result?.output?.isError) {
  throw new Error(`amber call failed: ${amberCall.text}`);
}
console.log("  amber.amber_start -> OK", amberCall.json.result.ms, "ms", amberCall.json.result.output.content?.[0]?.text?.slice(0, 140));
console.log("\nALL PROD MISSION + MCP CONNECTOR CHECKS PASSED");
