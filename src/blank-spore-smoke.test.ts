import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search";
import { Hono } from "hono";
import type { AppEnv } from "./app-env";
import { parseSpawnArgs } from "./agent-tree";
import { SPAWN_CHILD_TOOL } from "./agent-tree-tools";
import {
  buildBuilderWorkerLoopPrompt,
  validateBlankBoardPassport,
  validateSporeCrewPassport,
} from "./builder-loop";
import type { Connector } from "./connectors";
import { sqliteD1 } from "./fsm/sqlite-d1";
import {
  buildVerdictSigningPayload,
  generateAgentEd25519KeyPair,
  signSporeVerdictArgs,
  verifyAgentEd25519Signature,
  type AgentSigningKeyRecord,
} from "./pi-engine/crew-signer";
import { mcpToolsExtension, type CatalogTool } from "./pi-engine/mcp-tools";
import {
  enrichBlankToolArgs,
  extractWorkRefsFromToolResult,
  isBlankRefTargetTool,
  mergeWorkRefs,
  querySessionUsageForRefs,
  type WorkRefs,
} from "./pi-engine/run-refs";
import { registerMcpsCrudRoutes } from "./routes/mcps";
import type { Env, ToolContext } from "./types";

const MIGRATION_SESSIONS = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
const MIGRATION_PARENT = readFileSync(new URL("../migrations/0039_sessions_parent.sql", import.meta.url), "utf8");
const MIGRATION_SPANS = readFileSync(new URL("../migrations/0049_pi_spans.sql", import.meta.url), "utf8");

function makeBlankKey(board: string, keyId: string, secretChar: string): string {
  return `blk.${board}.${keyId}.${secretChar.repeat(48)}`;
}

function makeFakeOAuthNamespace() {
  const mcps = new Map<string, Connector>();
  const tokens = new Map<string, { accessToken: string; expiresIn: number }>();
  const signingKeys = new Map<string, AgentSigningKeyRecord>();
  return {
    mcps,
    tokens,
    signingKeys,
    namespace: {
      idFromName: (name: string) => name as unknown as DurableObjectId,
      get: () => ({
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          const path = new URL(String(input)).pathname;
          const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
          if (path === "/mcps/add") {
            const connector = body.connector as Connector;
            const persisted: Connector = { ...connector, userAdded: true, addedAt: "2026-12-12T00:00:00.000Z" };
            mcps.set(persisted.id, persisted);
            return Response.json({ ok: true, connector: persisted });
          }
          if (path === "/mcps/list") {
            return Response.json({ mcps: [...mcps.values()] });
          }
          if (path === "/import") {
            tokens.set(String(body.connectorId), {
              accessToken: String(body.accessToken),
              expiresIn: Number(body.expiresIn),
            });
            return Response.json({ ok: true });
          }
          if (path === "/token") {
            const entry = tokens.get(String(body.connectorId));
            return Response.json({ token: entry?.accessToken ?? null });
          }
          if (path === "/signing-key/set") {
            signingKeys.set(String(body.connectorId), body.record as AgentSigningKeyRecord);
            return Response.json({ ok: true });
          }
          if (path === "/signing-key/get") {
            return Response.json({ record: signingKeys.get(String(body.connectorId)) ?? null });
          }
          if (path === "/signing-key/delete") {
            signingKeys.delete(String(body.connectorId));
            return Response.json({ ok: true });
          }
          return new Response("not found", { status: 404 });
        },
      }),
    } as unknown as DurableObjectNamespace,
  };
}

test("scoped Blank and Spore passports reject cookies, main box writes, and invalid keys, and register via /api/mcps without echoing secrets", async () => {
  const { publicKeyJwk, privateKeyJwk } = await generateAgentEd25519KeyPair();
  const blankKey = makeBlankKey("rig-exp", "a1b2c3d4e5f6", "9");
  const sporeToken = "spk_myax_worker_passport_0123456789abcdef";

  assert.equal(validateBlankBoardPassport({ url: "https://blank.customer0.dev/mcp", key: blankKey }).board, "rig-exp");
  assert.throws(() => validateBlankBoardPassport({ url: "https://blank.customer0.dev/mcp", key: "CF_Authorization=owner-cookie" }), /blk\./);
  assert.throws(() => validateBlankBoardPassport({ url: "http://blank.customer0.dev/mcp", key: blankKey }), /https/);

  const spore = validateSporeCrewPassport({
    url: "https://spore.customer0.dev/mcp",
    token: sporeToken,
    agentId: "agt_myax_builder",
    box: "demo-repo--task-42",
    privateKeyJwk,
    publicKeyJwk,
  });
  assert.equal(spore.box, "demo-repo--task-42");
  assert.throws(
    () =>
      validateSporeCrewPassport({
        url: "https://spore.customer0.dev/mcp",
        token: sporeToken,
        agentId: "agt_myax_builder",
        box: "main",
        privateKeyJwk,
      }),
    /never main/,
  );
  assert.throws(
    () =>
      validateSporeCrewPassport({
        url: "https://spore.customer0.dev/mcp",
        token: "CF_Authorization=owner-cookie",
        agentId: "agt_myax_builder",
        box: "demo-repo--task-42",
        privateKeyJwk,
      }),
    /spk_/,
  );

  const oauth = makeFakeOAuthNamespace();
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("identity", { email: "builder@example.com", sub: "builder" });
    await next();
  });
  registerMcpsCrudRoutes(app);
  const env = { OAUTH_CLIENT: oauth.namespace } as unknown as Env;

  const blankRes = await app.request(
    "https://my.example.com/api/mcps",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: "https://blank.customer0.dev/mcp?board=rig-exp",
        id: "blank-rig",
        displayName: "Blank Rig Board",
        bearerToken: blankKey,
      }),
    },
    env,
  );
  assert.equal(blankRes.status, 200);
  const blankText = await blankRes.text();
  assert.doesNotMatch(blankText, new RegExp(blankKey.replace(/\./g, "\\.")));
  assert.equal(oauth.tokens.get("blank-rig")?.accessToken, blankKey);
  assert.equal(oauth.tokens.get("blank-rig")?.expiresIn, 0);

  const sporeRes = await app.request(
    "https://my.example.com/api/mcps",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: "https://spore.customer0.dev/mcp",
        id: "spore-rig",
        displayName: "Spore Rig Box",
        bearerToken: sporeToken,
        box: "demo-repo--task-42",
        agentId: "agt_myax_builder",
        signingKeyJwk: privateKeyJwk,
      }),
    },
    env,
  );
  assert.equal(sporeRes.status, 200);
  const sporeText = await sporeRes.text();
  assert.doesNotMatch(sporeText, new RegExp(sporeToken));
  assert.doesNotMatch(sporeText, new RegExp(String(privateKeyJwk.d)));
  assert.equal(oauth.tokens.get("spore-rig")?.accessToken, sporeToken);
  assert.equal(oauth.signingKeys.get("spore-rig")?.agentId, "agt_myax_builder");
  assert.equal(oauth.mcps.get("spore-rig")?.auth.kind, "bearer");
});

test("end-to-end Blank claim -> Spore branch work & Ed25519 verdict -> Blank complete with full WorkRefs, plus negative main and spoofing guards", async () => {
  const { publicKeyJwk, privateKeyJwk } = await generateAgentEd25519KeyPair();
  const agentId = "agt_myax_builder";
  const blankAgentName = "my-ax-builder";
  const scopedBox = "demo-repo--task-42";
  const mainSha = "1111111111111111111111111111111111111111";
  const branchSha = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const receiptHash = "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
  const loopSessionId = "sess-loop-42";
  const ownerEmail = "builder@example.com";

  const db = sqliteD1(`${MIGRATION_SESSIONS}\n${MIGRATION_PARENT}\n${MIGRATION_SPANS}`);
  await db
    .prepare("INSERT INTO sessions(id, name, owner_email) VALUES (?, ?, ?)")
    .bind(loopSessionId, "Builder loop", ownerEmail)
    .run();
  await db
    .prepare(
      `INSERT INTO pi_spans(span_id, trace_id, owner_email, chat_id, source, name, status, started_ms, dur_ms, input_tokens, output_tokens, cost_usd)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind("sp-1", "tr-1", ownerEmail, loopSessionId, "my-ax", "pi.llm.call", "ok", 1000, 250, 1400, 350, 0.0042)
    .run();
  await db
    .prepare(
      `INSERT INTO pi_spans(span_id, trace_id, owner_email, chat_id, source, name, status, started_ms, dur_ms, input_tokens, output_tokens, cost_usd)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind("sp-2", "tr-1", ownerEmail, loopSessionId, "my-ax", "pi.llm.call", "ok", 1300, 200, 600, 150, 0.0018)
    .run();

  const signingKey: AgentSigningKeyRecord = {
    agentId,
    privateKeyJwk,
    publicKeyJwk,
    box: scopedBox,
    createdAt: Date.now(),
  };

  type BlankThread = {
    id: string;
    title: string;
    state: string;
    assignee: string | null;
    refs: WorkRefs | null;
    receipt: Record<string, unknown> | null;
    messages: Array<{ kind: string; author: string; body: string; refs?: WorkRefs }>;
  };

  const blankThreads = new Map<string, BlankThread>([
    [
      "thr_ready_1",
      {
        id: "thr_ready_1",
        title: "Add health endpoint on feature branch",
        state: "ready",
        assignee: null,
        refs: null,
        receipt: null,
        messages: [],
      },
    ],
    [
      "thr_other_2",
      {
        id: "thr_other_2",
        title: "Owned by another worker",
        state: "claimed",
        assignee: "other-agent",
        refs: null,
        receipt: null,
        messages: [],
      },
    ],
  ]);

  let currentMainSha = mainSha;
  const recordedVerdicts: Array<Record<string, unknown>> = [];
  const sporeFiles = new Map<string, string>();

  const callBlankServer = async (toolName: string, args: Record<string, unknown>): Promise<string> => {
    const requestedActor = (args.actor as { name?: string } | undefined)?.name;
    const boundActor = blankAgentName;
    if (toolName === "blank_snapshot") {
      return JSON.stringify({
        board: "rig-exp",
        threads: [...blankThreads.values()].map((t) => ({ id: t.id, title: t.title, state: t.state, assignee: t.assignee })),
      });
    }
    if (toolName === "blank_task_claim") {
      const thread = blankThreads.get(String(args.threadId));
      if (!thread) throw new Error("404 thread not found");
      if (thread.state !== "ready") throw new Error("409 thread is not ready");
      thread.state = "claimed";
      thread.assignee = boundActor;
      return JSON.stringify({ ok: true, threadId: thread.id, assignee: boundActor, ignoredRequestedActor: requestedActor ?? null });
    }
    if (toolName === "blank_reply") {
      const thread = blankThreads.get(String(args.threadId));
      if (!thread) throw new Error("404 thread not found");
      if (thread.assignee && thread.assignee !== boundActor) {
        throw new Error(`403 actor "${boundActor}" cannot reply to thread owned by "${thread.assignee}"`);
      }
      const refs = args.refs as WorkRefs | undefined;
      thread.messages.push({ kind: "reply", author: boundActor, body: String(args.body ?? ""), refs });
      return JSON.stringify({ ok: true, threadId: thread.id, author: boundActor, refs });
    }
    if (toolName === "blank_task_complete") {
      const thread = blankThreads.get(String(args.threadId));
      if (!thread) throw new Error("404 thread not found");
      if (thread.assignee !== boundActor) {
        throw new Error(`403 actor "${boundActor}" cannot complete thread claimed by "${thread.assignee ?? "nobody"}"`);
      }
      thread.state = "done";
      thread.refs = (args.refs as WorkRefs | undefined) ?? null;
      thread.receipt = (args.receipt as Record<string, unknown> | undefined) ?? null;
      thread.messages.push({
        kind: "receipt",
        author: boundActor,
        body: String((thread.receipt?.summary as string | undefined) ?? "completed"),
        refs: thread.refs ?? undefined,
      });
      return JSON.stringify({ ok: true, threadId: thread.id, state: thread.state, refs: thread.refs });
    }
    throw new Error(`unknown blank tool ${toolName}`);
  };

  const callSporeServer = async (toolName: string, args: Record<string, unknown>): Promise<string> => {
    const targetBox = String(args.box ?? scopedBox).trim().toLowerCase();
    const targetBranch = String(args.branch ?? "feat/task-42").trim().toLowerCase();
    if (targetBox !== String(scopedBox) || targetBox === "main" || targetBranch === "main") {
      throw new Error(`403 Spore crew passport cannot access "${targetBox}" / branch "${targetBranch}" (scoped strictly to "${scopedBox}")`);
    }
    if (toolName === "write_file") {
      sporeFiles.set(String(args.path), String(args.content ?? ""));
      return JSON.stringify({
        ok: true,
        repo: "acoyfellow/demo-repo",
        branch: "feat/task-42",
        box: scopedBox,
        path: args.path,
      });
    }
    if (toolName === "run_tests") {
      return JSON.stringify({
        ok: true,
        passed: true,
        repo: "acoyfellow/demo-repo",
        branch: "feat/task-42",
        sha: branchSha,
        box: scopedBox,
        receiptId: receiptHash,
        command: "npm test",
      });
    }
    if (toolName === "record_verdict") {
      const payload = buildVerdictSigningPayload({
        agentId,
        box: String(args.box ?? ""),
        fullSha: String(args.full_sha ?? ""),
        decision: String(args.decision ?? ""),
        receiptHash: String(args.receipt_hash ?? ""),
        nonce: String(args.nonce ?? ""),
      });
      const verified = await verifyAgentEd25519Signature(publicKeyJwk, payload, String(args.signature ?? ""));
      if (!verified) {
        throw new Error("403 invalid Ed25519 verdict signature");
      }
      recordedVerdicts.push({ ...args, verified: true });
      return JSON.stringify({
        ok: true,
        verified: true,
        box: args.box,
        fullSha: args.full_sha,
        serverReceiptHash: receiptHash,
      });
    }
    throw new Error(`unknown spore tool ${toolName}`);
  };

  const catalog: CatalogTool[] = [
    { name: "blank__blank_snapshot", serverId: "blank", toolName: "blank_snapshot", description: "Snapshot Blank board", inputSchema: { type: "object", properties: {} } },
    { name: "blank__blank_task_claim", serverId: "blank", toolName: "blank_task_claim", description: "Claim Blank task", inputSchema: { type: "object", properties: { threadId: { type: "string" } }, required: ["threadId"] } },
    { name: "blank__blank_reply", serverId: "blank", toolName: "blank_reply", description: "Reply on Blank task", inputSchema: { type: "object", properties: { threadId: { type: "string" }, body: { type: "string" } }, required: ["threadId", "body"] } },
    { name: "blank__blank_task_complete", serverId: "blank", toolName: "blank_task_complete", description: "Complete Blank task", inputSchema: { type: "object", properties: { threadId: { type: "string" }, receipt: { type: "object" } }, required: ["threadId", "receipt"] } },
    { name: "spore__write_file", serverId: "spore", toolName: "write_file", description: "Write file in Spore box", inputSchema: { type: "object", properties: { box: { type: "string" }, path: { type: "string" }, content: { type: "string" } } } },
    { name: "spore__run_tests", serverId: "spore", toolName: "run_tests", description: "Run tests in Spore box", inputSchema: { type: "object", properties: { box: { type: "string" } } } },
    { name: "spore__record_verdict", serverId: "spore", toolName: "record_verdict", description: "Record signed verdict in Spore", inputSchema: { type: "object", properties: { box: { type: "string" }, full_sha: { type: "string" }, decision: { type: "string" }, receipt_hash: { type: "string" } } } },
  ];

  let capturedRefs: WorkRefs = {};
  const runner = {
    list: async () => catalog,
    call: async (serverId: string, toolName: string, args: Record<string, unknown>) =>
      serverId === "blank" ? callBlankServer(toolName, args) : callSporeServer(toolName, args),
  };

  const extension = mcpToolsExtension(catalog, () => runner, {
    onBeforeToolCall: async (event) => {
      if (event.toolName === "record_verdict") {
        return signSporeVerdictArgs({ args: event.args, signingKey, defaultBox: capturedRefs.sporeBox });
      }
      if (isBlankRefTargetTool(event.toolName)) {
        const usage = await querySessionUsageForRefs(db as unknown as D1Database, ownerEmail, loopSessionId);
        return enrichBlankToolArgs({
          toolName: event.toolName,
          args: event.args,
          capturedRefs,
          agentLoopId: loopSessionId,
          usage,
        });
      }
      return event.args;
    },
    onToolResult: async (event) => {
      const extracted = extractWorkRefsFromToolResult(event.toolName, event.args, event.rawResult);
      if (Object.keys(extracted).length > 0) {
        capturedRefs = mergeWorkRefs(capturedRefs, extracted);
      }
      return null;
    },
  });

  const faux = fauxProvider();
  faux.setResponses([
    () => fauxAssistantMessage(fauxToolCall("tool_search", { query: "blank spore" }), { stopReason: "toolUse" }),
    () => fauxAssistantMessage(fauxToolCall("mcp__blank__blank_snapshot", {}), { stopReason: "toolUse" }),
    () => fauxAssistantMessage(fauxToolCall("mcp__blank__blank_task_claim", { threadId: "thr_ready_1" }), { stopReason: "toolUse" }),
    () =>
      fauxAssistantMessage(
        fauxToolCall("mcp__spore__write_file", { box: scopedBox, path: "src/health.ts", content: "export const ok = true;\n" }),
        { stopReason: "toolUse" },
      ),
    () => fauxAssistantMessage(fauxToolCall("mcp__spore__run_tests", { box: scopedBox }), { stopReason: "toolUse" }),
    () =>
      fauxAssistantMessage(
        fauxToolCall("mcp__spore__record_verdict", {
          box: scopedBox,
          full_sha: branchSha,
          decision: "AGREE",
          receipt_hash: receiptHash,
        }),
        { stopReason: "toolUse" },
      ),
    () =>
      fauxAssistantMessage(
        fauxToolCall("mcp__blank__blank_reply", { threadId: "thr_ready_1", body: "Tests passed on branch feat/task-42." }),
        { stopReason: "toolUse" },
      ),
    () =>
      fauxAssistantMessage(
        fauxToolCall("mcp__blank__blank_task_complete", {
          threadId: "thr_ready_1",
          receipt: { commit: branchSha, command: "npm test", passed: true, summary: "Added health endpoint and verified tests." },
        }),
        { stopReason: "toolUse" },
      ),
    () => fauxAssistantMessage("Completed thr_ready_1 with verified Spore receipt and full refs."),
  ]);

  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  registry.install(extension);
  registry.install(createToolSearchExtension());

  const harness = await Harness.open(new MemoryStorage(), { models, registry }, BACKGROUND_CONTEXT);
  const model = faux.getModel();
  const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: model.provider, modelId: model.id } } });
  const prompt = buildBuilderWorkerLoopPrompt({
    blankServer: "blank",
    sporeServer: "spore",
    repo: "acoyfellow/demo-repo",
    branchBox: scopedBox,
    agentHandle: blankAgentName,
  });
  const settled = await (await root.submit({ type: "input", content: prompt }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);
  await harness.close(BACKGROUND_CONTEXT);

  assert.equal(settled.status, "done");
  assert.equal(sporeFiles.get("src/health.ts"), "export const ok = true;\n");
  assert.equal(recordedVerdicts.length, 1);
  assert.equal(recordedVerdicts[0]?.verified, true);

  const completed = blankThreads.get("thr_ready_1");
  assert.equal(completed?.state, "done");
  assert.equal(completed?.assignee, blankAgentName);
  assert.deepEqual(completed?.refs, {
    repo: "acoyfellow/demo-repo",
    branch: "feat/task-42",
    sha: branchSha,
    sporeBox: scopedBox,
    sporeReceiptId: receiptHash,
    agentLoopId: loopSessionId,
    costUsd: 0.006,
    inputTokens: 2000,
    outputTokens: 500,
  });
  assert.equal(completed?.messages.length, 2);
  assert.deepEqual(completed?.messages[0]?.refs, completed?.refs);
  assert.deepEqual(completed?.messages[1]?.refs, completed?.refs);

  await assert.rejects(
    () => callSporeServer("write_file", { box: "main", branch: "main", path: "README.md", content: "hack" }),
    /403/,
  );
  assert.equal(currentMainSha, mainSha);

  await assert.rejects(
    () =>
      callBlankServer("blank_task_complete", {
        threadId: "thr_other_2",
        actor: { name: "other-agent", via: "blank-key", kind: "agent" },
        receipt: { commit: branchSha, command: "npm test", passed: true, summary: "spoof" },
      }),
    /403/,
  );
  assert.equal(blankThreads.get("thr_other_2")?.state, "claimed");

  await assert.rejects(
    () =>
      signSporeVerdictArgs({
        args: {
          agent_id: "agt_someone_else",
          box: scopedBox,
          full_sha: branchSha,
          decision: "AGREE",
          receipt_hash: receiptHash,
        },
        signingKey,
      }),
    /spoofed agentId/,
  );

  await assert.rejects(
    () =>
      callSporeServer("record_verdict", {
        box: scopedBox,
        full_sha: branchSha,
        decision: "AGREE",
        receipt_hash: receiptHash,
        nonce: "tampered-nonce",
        signature: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      }),
    /403/,
  );
});

test("spawn_child parses optional model and reasoning and fails closed on unknown models before creating a child session", async () => {
  const parsed = parseSpawnArgs({
    task: "Run tests on feature branch",
    name: "Branch test runner",
    model: "claude-haiku-5-5",
    reasoning: "low",
  });
  assert.deepEqual(parsed, {
    task: "Run tests on feature branch",
    name: "Branch test runner",
    model: "claude-haiku-5-5",
    reasoning: "low",
  });

  const db = sqliteD1(`${MIGRATION_SESSIONS}\n${MIGRATION_PARENT}`);
  await db.prepare("INSERT INTO sessions(id, name, owner_email) VALUES (?, ?, ?)").bind("parent-1", "Parent", "alice@example.com").run();

  const ctx = {
    env: { DB: db } as unknown as Env,
    identity: { email: "alice@example.com", sub: "alice" },
    sessionId: "parent-1",
  } as unknown as ToolContext;

  const badModel = JSON.parse(
    await SPAWN_CHILD_TOOL.execute({ task: "do work", model: "not-a-real-model-999" }, ctx),
  ) as { ok: boolean; error?: string };
  assert.equal(badModel.ok, false);
  assert.match(badModel.error ?? "", /unknown model/);

  const badReasoning = JSON.parse(
    await SPAWN_CHILD_TOOL.execute({ task: "do work", model: "claude-haiku-5-5", reasoning: "turbo" }, ctx),
  ) as { ok: boolean; error?: string };
  assert.equal(badReasoning.ok, false);
  assert.match(badReasoning.error ?? "", /invalid reasoning/);

  const childCount = await db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE parent_id = ?").bind("parent-1").first<{ n: number }>();
  assert.equal(childCount?.n, 0);
});
