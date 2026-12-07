import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const BASE = (process.env.MYAX_BASE_URL || process.argv[2] || "http://localhost:8787").replace(/\/+$/, "");
const jwt = execFileSync("cloudflared", ["access", "token", `-app=${BASE}`], { encoding: "utf8" }).trim();

const ASSAY_EXPECTED_TOOLS = [
  "assay_start",
  "assay_status",
  "assay_warden_check",
  "assay_lessons_match",
  "assay_dispatch_spore",
];
const ASSAY_RETIRED_TOOLS = [
  "terraloop_arm",
  "terraloop_lock",
  "terraloop_gate",
  "terraloop_status",
  "terraloop_override",
  "accrete_run",
];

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

console.log("=== 1. LIVE MY-AX /api/mcps/explore (EXACT 5-TOOL ASSAY SURFACE) ===");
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

const assayTools = (toolsByServer.assay || []).map((t) => t.name);
const missingAssay = ASSAY_EXPECTED_TOOLS.filter((name) => !assayTools.includes(name));
const extraAssay = assayTools.filter((name) => !ASSAY_EXPECTED_TOOLS.includes(name));
const leakedRetired = assayTools.filter((name) => ASSAY_RETIRED_TOOLS.includes(name) || name.startsWith("terraloop_"));
if (missingAssay.length > 0 || extraAssay.length > 0 || leakedRetired.length > 0) {
  throw new Error(
    `Assay tool surface mismatch: missing=${JSON.stringify(missingAssay)} extra=${JSON.stringify(extraAssay)} retired=${JSON.stringify(leakedRetired)}`,
  );
}
console.log("  assay exact 5-tool surface verified (0 retired tools)");

console.log("\n=== 2. LIVE MODE A MISSION + 2 ISOLATED SPORES + ASSAY GRADING E2E ===");
const created = await api("/api/missions", {
  method: "POST",
  body: {
    title: "Prod Mode A Mission + Assay Spore Grading",
    goal: "Fan out 2 candidate Spores, grade via assay_dispatch_spore, and verify with assay receipt",
    gate: "Assay grades 2 candidates and mission completes with verifier=assay receipt",
    proof: "assay_dispatch_spore + assay_status",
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
if (board.status !== 200 || !board.text.includes("Prod Mode A Mission + Assay Spore Grading")) {
  throw new Error(`Board failed: HTTP ${board.status}`);
}
console.log("  board: HTTP 200", board.text.length, "bytes");

const lessonsCall = await api("/api/mcps/assay/tools/assay_lessons_match/call", {
  method: "POST",
  body: { confirmed: true, arguments: { context: "durable object alarm" } },
});
if (!lessonsCall.json?.ok || lessonsCall.json.result?.output?.isError) {
  throw new Error(`assay_lessons_match failed: ${lessonsCall.text}`);
}
console.log("  assay.assay_lessons_match -> OK", lessonsCall.json.result.ms, "ms");

const candACode = "export function add(a, b) { return a - b; }\n";
const candBCode = "export function add(a, b) { return a + b; }\n";
const candidateSessions = [];
for (const [idx, label] of ["spore-a", "spore-b"].entries()) {
  const sessRes = await api("/api/sessions", { method: "POST", body: { title: `Mode A candidate ${label}` } });
  if (!sessRes.json?.ok) throw new Error(`Candidate session create failed (${label}): ${sessRes.text}`);
  const csid = sessRes.json.result.sessionId || sessRes.json.result.id || sessRes.json.result.session?.id;
  if (!csid) throw new Error(`Missing candidate session id: ${sessRes.text}`);
  candidateSessions.push(csid);
  const putRes = await api(`/api/sessions/${encodeURIComponent(csid)}/spore/files/math.js`, {
    method: "PUT",
    body: { content: idx === 0 ? candACode : candBCode },
  });
  if (!putRes.json?.ok) throw new Error(`Spore candidate write failed (${csid}): ${putRes.text}`);
}
console.log("  2 isolated Spore cells seeded:", candidateSessions.join(", "));

const assayId = `myax-e2e-${Date.now()}`;
const dispatchCall = await api("/api/mcps/assay/tools/assay_dispatch_spore/call", {
  method: "POST",
  body: {
    confirmed: true,
    arguments: {
      assayId,
      baseFiles: { "test.mjs": "import { add } from './math.js'; if (add(2, 3) !== 5) process.exit(1); console.log('PASS');" },
      gradeCmd: "node test.mjs",
      candidates: [
        { seat: "spore-a", task: "Implement add(a, b) returning a + b", files: { "math.js": candACode } },
        { seat: "spore-b", task: "Implement add(a, b) returning a + b", files: { "math.js": candBCode } },
      ],
    },
  },
});
if (!dispatchCall.json?.ok || dispatchCall.json.result?.output?.isError) {
  throw new Error(`assay_dispatch_spore failed: ${dispatchCall.text}`);
}
const dispatchText = dispatchCall.json.result?.output?.content?.[0]?.text || JSON.stringify(dispatchCall.json.result);
console.log("  assay.assay_dispatch_spore -> OK", dispatchCall.json.result.ms, "ms", dispatchText.slice(0, 140));

let chainDigest;
try {
  const parsed = JSON.parse(dispatchText);
  if (typeof parsed.chainDigest === "string" && /^[0-9a-f]{16,128}$/i.test(parsed.chainDigest)) {
    chainDigest = parsed.chainDigest;
  }
} catch {}

const proofOutput = `assay_dispatch_spore (${assayId}): ${dispatchText.slice(0, 800)}`;
const evidenceSha256 = createHash("sha256").update(proofOutput).digest("hex");
const verified = await api(`/api/missions/${mid}/verify`, {
  method: "POST",
  body: {
    passed: true,
    summary: "Mode A 2-Spore fan-out graded via assay_dispatch_spore",
    proofOutput,
    receipt: {
      verifier: "assay",
      exitCode: 0,
      evidenceSha256,
      ...(chainDigest ? { chainDigest } : {}),
      checks: [
        { name: "assay_lessons_match", passed: true },
        { name: "assay_dispatch_spore", passed: true },
      ],
    },
  },
});
if (!verified.json?.ok || verified.json.result.mission.status !== "done") {
  throw new Error(`Verify failed: ${verified.text}`);
}
console.log(
  "  verify(verifier=assay): status=",
  verified.json.result.mission.status,
  "completedAt=",
  verified.json.result.mission.completedAt,
  "scheduleId=",
  verified.json.result.mission.scheduleId,
);

const delMission = await api(`/api/missions/${mid}`, { method: "DELETE" });
const delSession = sid ? await api(`/api/sessions/${sid}`, { method: "DELETE" }) : { json: { ok: true } };
for (const csid of candidateSessions) {
  await api(`/api/sessions/${encodeURIComponent(csid)}`, { method: "DELETE" });
}
console.log("  cleanup: mission=", delMission.json?.ok, "session=", delSession.json?.ok, "candidates=", candidateSessions.length);

console.log("\n=== 3. LIVE ACCRETE & AMBER CONNECTOR SMOKE ===");
const accreteCall = await api("/api/mcps/accrete/tools/accrete_list_tools/call", {
  method: "POST",
  body: { confirmed: true, arguments: {} },
});
if (!accreteCall.json?.ok || accreteCall.json.result?.output?.isError) {
  throw new Error(`accrete call failed: ${accreteCall.text}`);
}
console.log("  accrete.accrete_list_tools -> OK", accreteCall.json.result.ms, "ms");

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
console.log("\nALL PROD MISSION + SPORE + ASSAY + MCP CONNECTOR CHECKS PASSED");
