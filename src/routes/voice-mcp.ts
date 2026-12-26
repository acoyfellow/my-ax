import type { Hono } from "hono";
import type { AppEnv } from "../app-env";
import { openPiChat } from "../pi-engine/routes";
import { callVoiceTool, VOICE_TOOLS, type VoiceDeps } from "../voice-tools";

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const INSTRUCTIONS = "My AX is the owner's own agent. These tools return short text meant to be read aloud, so say it as it is. Questions My AX is waiting on can only be answered in My AX.";

async function askChat(env: AppEnv["Bindings"], owner: string, chatId: string, text: string, waitMs: number): ReturnType<VoiceDeps["ask"]> {
  const stub = await openPiChat(env, owner, chatId);
  const receipt = await stub.submit(text, `voice:${crypto.randomUUID()}`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), waitMs); });
  return Promise.race([stub.wait(receipt.operationId), late]).finally(() => clearTimeout(timer));
}

/** A small MCP for assistants people talk to. It sits behind the same Cloudflare Access check as the rest of /api. */
export function registerVoiceMcpRoutes(app: Hono<AppEnv>, ask: typeof askChat = askChat) {
  app.post("/api/mcp/voice", async (c) => {
    const req = await c.req.json<{ id?: unknown; method?: unknown; params?: { protocolVersion?: unknown; name?: unknown; arguments?: Record<string, unknown> } }>().catch(() => null);
    const id = req?.id ?? null;
    const reply = (result: unknown) => c.json({ jsonrpc: "2.0", id, result });
    const refuse = (code: number, message: string, status: 200 | 400 = 200) => c.json({ jsonrpc: "2.0", id, error: { code, message } }, status);
    if (typeof req?.method !== "string") return refuse(-32600, "Invalid request", 400);
    if (req.id === undefined) return c.body(null, 202);
    if (req.method === "initialize") {
      const asked = req.params?.protocolVersion;
      return reply({
        protocolVersion: typeof asked === "string" && VERSIONS.includes(asked) ? asked : VERSIONS[1],
        capabilities: { tools: {} },
        serverInfo: { name: "my-ax-voice", title: "My AX", version: "1.0.0" },
        instructions: INSTRUCTIONS,
      });
    }
    if (req.method === "ping") return reply({});
    if (req.method === "tools/list") return reply({ tools: VOICE_TOOLS });
    if (req.method !== "tools/call") return refuse(-32601, "Method not found");
    const owner = c.get("identity").email.toLowerCase();
    const deps: VoiceDeps = { db: c.env.DB as unknown as VoiceDeps["db"], owner, ask: (chatId, text, waitMs) => ask(c.env, owner, chatId, text, waitMs) };
    try {
      return reply({ content: [{ type: "text", text: await callVoiceTool(deps, req.params?.name, req.params?.arguments ?? {}) }] });
    } catch (error) {
      return reply({ content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true });
    }
  });
  // No event stream here. MCP clients expect a 405 to tell them so.
  app.on(["GET", "DELETE"], "/api/mcp/voice", (c) => c.body(null, 405, { Allow: "POST" }));
}
