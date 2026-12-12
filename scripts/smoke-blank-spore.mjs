import assert from "node:assert/strict";
import {
  enrichBlankToolArgs,
  extractWorkRefsFromToolResult,
  mergeWorkRefs,
} from "../src/pi-engine/run-refs.ts";
import { signSporeVerdictArgs } from "../src/pi-engine/crew-signer.ts";
import {
  validateBlankBoardPassport,
  validateSporeCrewPassport,
} from "../src/builder-loop.ts";

function requiredEnv(name) {
  const value = (process.env[name] ?? "").trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

async function mcpCall(url, bearerToken, extraHeaders, toolName, args) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${bearerToken}`,
      ...extraHeaders,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method: "tools/call",
      params: { name: toolName, arguments: args },
    }),
  });
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`MCP ${toolName} HTTP ${res.status}: ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  const dataLine = text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .pop();
  const payload = JSON.parse(dataLine ?? text);
  if (payload.error) {
    const err = new Error(`MCP ${toolName} error ${payload.error.code}: ${payload.error.message}`);
    err.rpcError = payload.error;
    throw err;
  }
  const contentText = (payload.result?.content ?? [])
    .map((part) => (typeof part?.text === "string" ? part.text : ""))
    .join("\n");
  if (payload.result?.isError) {
    const err = new Error(`MCP ${toolName} tool error: ${contentText.slice(0, 300)}`);
    err.isToolError = true;
    throw err;
  }
  return contentText;
}

async function main() {
  const blankPassport = validateBlankBoardPassport(
    { url: requiredEnv("BLANK_URL"), key: requiredEnv("BLANK_KEY") },
    { allowLocalhost: true },
  );
  const sporePassport = validateSporeCrewPassport(
    {
      url: requiredEnv("SPORE_URL"),
      token: requiredEnv("SPORE_CREW_TOKEN"),
      agentId: requiredEnv("SPORE_AGENT_ID"),
      box: requiredEnv("SPORE_BOX"),
      privateKeyJwk: JSON.parse(requiredEnv("SPORE_AGENT_ED25519_JWK")),
    },
    { allowLocalhost: true },
  );

  const agentLoopId = (process.env.AGENT_LOOP_ID ?? `myax-smoke-${Date.now()}`).trim();
  const repo = (process.env.SMOKE_REPO ?? sporePassport.box.split("--")[0] ?? "demo-repo").trim();
  const branch = (process.env.SMOKE_BRANCH ?? `feat/${sporePassport.box}`).trim();
  const testCommand = (process.env.SMOKE_TEST_CMD ?? "echo smoke-test-ok").trim();
  const blankAgentName = (process.env.BLANK_AGENT_NAME ?? "my-ax-builder").trim();
  const otherThreadId = (process.env.NEGATIVE_OTHER_THREAD_ID ?? "").trim();

  const snapshotRaw = await mcpCall(blankPassport.url, blankPassport.key, {}, "blank_snapshot", {});
  const snapshot = JSON.parse(snapshotRaw);
  const readyThread = (snapshot.threads ?? []).find((t) => t.state === "ready");
  assert.ok(readyThread?.id, "Expected at least one ready task on Blank board");

  const claimRaw = await mcpCall(blankPassport.url, blankPassport.key, {}, "blank_task_claim", {
    threadId: readyThread.id,
    actor: { name: "spoofed-other-agent", via: "blank-key", kind: "agent" },
  });
  const claim = JSON.parse(claimRaw);
  assert.notEqual(claim.assignee?.name ?? claim.assignee, "spoofed-other-agent", "Blank must bind actor to key identity, never spoofed name");

  const execRaw = await mcpCall(
    sporePassport.url,
    sporePassport.token,
    { "x-spore-box": sporePassport.box },
    "exec",
    { command: testCommand },
  );
  let refs = mergeWorkRefs(
    { repo, branch, sporeBox: sporePassport.box },
    extractWorkRefsFromToolResult("exec", { box: sporePassport.box }, execRaw),
  );
  assert.ok(refs.sporeReceiptId, "Expected Spore exec to emit a receipt hash/id");

  const sha = refs.sha ?? (process.env.SMOKE_FALLBACK_SHA ?? "").trim();
  if (sha) {
    const verdictArgs = await signSporeVerdictArgs({
      args: {
        box: sporePassport.box,
        full_sha: sha,
        decision: "AGREE",
        receipt_hash: refs.sporeReceiptId,
      },
      signingKey: sporePassport.signingKey,
      defaultBox: sporePassport.box,
    });
    const verdictRaw = await mcpCall(
      sporePassport.url,
      sporePassport.token,
      { "x-spore-box": sporePassport.box },
      "record_verdict",
      verdictArgs,
    );
    refs = mergeWorkRefs(refs, extractWorkRefsFromToolResult("record_verdict", verdictArgs, verdictRaw));
  }

  const completeArgs = enrichBlankToolArgs({
    toolName: "blank_task_complete",
    args: {
      threadId: readyThread.id,
      actor: { name: blankAgentName, via: "blank-key", kind: "agent" },
      receipt: {
        commit: refs.sha ?? "branch-work",
        command: testCommand,
        passed: true,
        summary: `Completed in Spore box ${sporePassport.box}`,
      },
    },
    capturedRefs: refs,
    agentLoopId,
    usage: { costUsd: 0, inputTokens: 0, outputTokens: 0 },
  });
  await mcpCall(blankPassport.url, blankPassport.key, {}, "blank_task_complete", completeArgs);

  const readBackRaw = await mcpCall(blankPassport.url, blankPassport.key, {}, "blank_read", {
    threadId: readyThread.id,
  });
  const readBack = JSON.parse(readBackRaw);
  assert.equal(readBack.thread?.state, "done");
  assert.equal(readBack.thread?.refs?.sporeBox, sporePassport.box);
  assert.equal(readBack.thread?.refs?.agentLoopId, agentLoopId);
  assert.ok(readBack.thread?.refs?.sporeReceiptId);

  let mainBlocked = false;
  try {
    await mcpCall(sporePassport.url, sporePassport.token, { "x-spore-box": "main" }, "exec", {
      command: "echo should-not-run-on-main",
    });
  } catch {
    mainBlocked = true;
  }
  assert.equal(mainBlocked, true, "Spore crew passport must be refused on main box");

  if (otherThreadId) {
    let hijackBlocked = false;
    try {
      await mcpCall(blankPassport.url, blankPassport.key, {}, "blank_task_complete", {
        threadId: otherThreadId,
        actor: { name: "other-agent", via: "blank-key", kind: "agent" },
        receipt: { commit: "bad", command: "true", passed: true, summary: "spoof" },
      });
    } catch {
      hijackBlocked = true;
    }
    assert.equal(hijackBlocked, true, "Blank worker key must not complete another agent's thread");
  }

  console.log(
    JSON.stringify({
      ok: true,
      board: blankPassport.board,
      threadId: readyThread.id,
      refs: readBack.thread?.refs,
      mainBlocked,
    }),
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
