import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "./app-env";
import { ConnectorAgent } from "./connector-agent";
import { resumeAmberProgram } from "./amber-hitl";
import { testDb } from "./domain/test-db";
import { registerMcpAppRoutes } from "./routes/mcp-apps";
import { registerMcpExploreRoutes } from "./routes/mcp-explore";
import type { Env } from "./types";

const OWNER = { email: "owner@example.com", sub: "owner" };
const TOOLS = [
  { serverId: "s-amber", name: "amber_answer" },
  { serverId: "s-amber", name: "amber_snapshot" },
  { serverId: "s-other", name: "amber_answer" },
  { serverId: "s-other", name: "answer" },
  { serverId: "s-other", name: "send" },
];

function setup() {
  const sent: Array<{ serverId: string; name: string; arguments: unknown }> = [];
  const kv = new Map<string, unknown>();
  const agent = Object.create(ConnectorAgent.prototype) as ConnectorAgent;
  Object.defineProperties(agent, {
    ctx: { value: { storage: { kv: {
      get: (key: string) => kv.get(key),
      put: (key: string, value: unknown) => kv.set(key, value),
      delete: (key: string) => kv.delete(key),
      list: ({ prefix }: { prefix: string }) => [...kv].filter(([key]) => key.startsWith(prefix)),
    } } } },
    activeCalls: { value: new Map() },
    ensureNativeMcp: { value: async () => {} },
    seedIdentity: { value: async () => {} },
    __unsafe_ensureInitialized: { value: async () => {} },
    getMcpServers: { value: () => ({ servers: { "s-amber": { name: "amber" }, "s-other": { name: "other" } } }) },
    mcp: { value: { listTools: () => TOOLS, callTool: async (call: (typeof sent)[number]) => { sent.push(call); return { content: [] }; } } },
  });
  const env = { DB: testDb(), CONNECTOR_AGENT: { idFromName: (name: string) => name, get: () => agent, getByName: () => agent } } as unknown as Env;
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => { c.set("identity", OWNER); await next(); });
  registerMcpAppRoutes(app);
  registerMcpExploreRoutes(app);
  const post = async (path: string, body: unknown) => {
    const response = await app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, env);
    return { status: response.status, body: await response.json() as { ok: boolean; result?: { approvalId?: string } } };
  };
  return { agent, env, sent, post };
}

test("no agent, app or explorer call answers Amber, and agents are not offered the tool", async () => {
  const { agent, sent, post } = setup();
  assert.deepEqual((await agent.connectorCatalog()).map((tool) => tool.name), ["amber__amber_snapshot", "other__answer", "other__send"]);
  await assert.rejects(agent.connectorCall("s-amber", "amber_answer", { id: "p", answer: "yes" }), /Only the owner/);
  await assert.rejects(agent.connectorCall("s-amber", "answer", {}), /Only the owner/);
  await assert.rejects(agent.connectorCall("s-other", "amber_answer", {}), /Only the owner/);
  await assert.rejects(agent.connectorCallByName("amber", "amber_answer", {}), /Only the owner/);
  assert.equal((await post("/api/mcps/amber/tools/amber_answer/call", { confirmed: true })).status, 502);
  const ask = { server: "amber", method: "tools/call", params: { name: "amber_answer", arguments: {} } };
  const { result } = (await post("/api/mcp-apps/call", ask)).body;
  assert.equal((await post("/api/mcp-apps/call", { ...ask, approvalId: result?.approvalId })).status, 502);
  assert.deepEqual(sent, []);
  await agent.connectorCall("s-other", "answer", {});
  await agent.connectorCall("s-amber", "amber_snapshot", {});
  assert.equal(sent.length, 2);
});

test("the owner's own answer still reaches Amber", async () => {
  const { env, sent } = setup();
  await resumeAmberProgram(env, OWNER, "deploy", "Ship now", "ask");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].serverId, "s-amber");
  assert.equal(sent[0].name, "amber_answer");
});

test("an MCP app call runs only with an id the server made for that exact call, once", async (t) => {
  const { sent, post } = setup();
  const call = (more: object = {}, args: object = { to: "a" }) => post("/api/mcp-apps/call", { server: "other", sessionId: "chat", method: "tools/call", params: { name: "send", arguments: args }, ...more });
  const newId = async () => (await call()).body.result?.approvalId ?? "";

  for (const more of [{}, { approved: true }, { approvalId: true }, { approvalId: crypto.randomUUID() }]) assert.equal((await call(more)).status, 409);
  const id = await newId();
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(sent, []);
  assert.equal((await call({ approvalId: id })).status, 200);
  assert.equal((await call({ approvalId: id })).status, 409, "used twice");
  assert.equal((await call({ approvalId: await newId() }, { to: "b" })).status, 409, "other arguments");
  assert.equal((await call({ approvalId: await newId(), sessionId: "other-chat" })).status, 409, "other chat");
  const late = await newId();
  t.mock.method(Date, "now", () => new Date().getTime() + 11 * 60_000);
  assert.equal((await call({ approvalId: late })).status, 409, "too late");
  assert.equal(sent.length, 1);
});

test("a My AX action asked for by an app needs the same id", async () => {
  const { post } = setup();
  const body = { server: "other", method: "tools/call", params: { name: "myax:cloudflare_alerts_investigate", arguments: {} } };
  const asked = await post("/api/mcp-apps/call", { ...body, approved: true });
  assert.equal(asked.status, 409);
  // No title, so the approved action itself stops before starting a chat.
  assert.equal((await post("/api/mcp-apps/call", { ...body, approvalId: asked.body.result?.approvalId })).status, 200);
});
