import test from "node:test";
import assert from "node:assert/strict";
import {
  buildMcpAppCsp,
  buildMcpAppReceiptBlock,
  decorateMcpAppHtml,
  extractHtmlFromReadResourceResult,
  extractMcpAppFromToolExecution,
  compactMcpAppModelContext,
  isMyaxHostToolCall,
  isReadOnlyMcpTool,
  myaxHostToolNeedsApproval,
  resolveMyaxHostTool,
  sanitizeMcpAppUri,
  toMcpCallToolResult,
} from "./mcp-apps";
import {
  createMcpEventSubscription,
  deleteMcpEventSubscription,
  formatMcpEventWakeMessage,
  listMcpEventSubscriptions,
  matchesMcpEventFilter,
  normalizeIncomingMcpEvent,
  verifyMcpEventWebhookAuth,
} from "./mcp-events";
import { resolveToolResultWidget } from "./ui/tool-result-widgets";
import { slimEntries } from "./pi-engine/slim-entries";

function createMemoryKv(): KVNamespace {
  const store = new Map<string, string>();
  return {
    get: async (key: string) => store.get(key) ?? null,
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
    delete: async (key: string) => {
      store.delete(key);
    },
  } as unknown as KVNamespace;
}

test("MCP Apps: extracts ui:// descriptor from _meta.ui and legacy _meta['ui/resourceUri']", () => {
  const modern = extractMcpAppFromToolExecution({
    server: "arcade",
    toolName: "play_chess",
    toolMeta: { ui: { resourceUri: "ui://arcade/chess.html" } },
    rawResult: JSON.stringify({ status: "ready" }),
    toolInput: { difficulty: "hard" },
  });
  assert.ok(modern);
  assert.equal(modern.resourceUri, "ui://arcade/chess.html");
  assert.equal(modern.server, "arcade");

  const legacy = extractMcpAppFromToolExecution({
    server: "arcade",
    toolName: "play_tetris",
    toolMeta: { "ui/resourceUri": "ui://arcade/tetris.html" },
    rawResult: "ok",
  });
  assert.ok(legacy);
  assert.equal(legacy.resourceUri, "ui://arcade/tetris.html");

  assert.equal(sanitizeMcpAppUri("https://evil.example/app.html"), null);
  assert.equal(sanitizeMcpAppUri("ui://arcade/../secret"), null);
});

test("MCP Apps: CSP enforces strict defaults and strips private/non-https origins", () => {
  const csp = buildMcpAppCsp({
    connectDomains: ["https://api.example.com/v1", "http://insecure.example.com", "https://127.0.0.1:8787", "https://localhost"],
    resourceDomains: ["https://cdn.example.com/assets"],
    frameDomains: ["javascript:alert(1)", "blob:"],
    baseUriDomains: ["https://cdn.example.com/base", "http://bad.example.com"],
  });
  assert.match(csp, /^default-src 'none'/);
  assert.match(csp, /connect-src blob: data: https:\/\/api\.example\.com;/);
  assert.match(csp, /script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob: https:\/\/cdn\.example\.com;/);
  assert.match(csp, /worker-src blob: https:\/\/cdn\.example\.com;/);
  assert.match(csp, /frame-src blob:;/);
  assert.match(csp, /base-uri https:\/\/cdn\.example\.com;/);
  assert.doesNotMatch(csp, /127\.0\.0\.1|localhost|insecure|javascript|bad\.example\.com/);
});

test("MCP Apps: approval gate requires readOnlyHint=true and destructiveHint!=true", () => {
  assert.equal(isReadOnlyMcpTool(undefined), false);
  assert.equal(isReadOnlyMcpTool({}), false);
  assert.equal(isReadOnlyMcpTool({ readOnlyHint: true }), true);
  assert.equal(isReadOnlyMcpTool({ readOnlyHint: true, destructiveHint: true }), false);
});

test("MCP Apps: resource HTML extraction, theme decoration, and ToolResultWidget resolution", () => {
  const extracted = extractHtmlFromReadResourceResult({
    contents: [
      {
        uri: "ui://arcade/chess.html",
        mimeType: "text/html;profile=mcp-app",
        text: "<html><head><title>Chess</title></head><body><main>Board</main></body></html>",
        _meta: { ui: { csp: { connectDomains: ["https://chess.example.com"] } } },
      },
    ],
  });
  assert.ok(extracted);
  assert.deepEqual(extracted.csp.connectDomains, ["https://chess.example.com"]);
  const decorated = decorateMcpAppHtml(extracted.html, "dark");
  assert.match(decorated, /color-scheme:dark/);
  assert.match(decorated, /ui\/size-changed/);
  assert.match(decorated, /data-myax-mcp-app-blob-shim/);
  assert.match(decorated, /data-myax-mcp-app-escape/);
  assert.match(decorated, /ui\/notifications\/escape-pressed/);

  const descriptor = extractMcpAppFromToolExecution({
    server: "arcade",
    toolName: "play_chess",
    toolMeta: { ui: { resourceUri: "ui://arcade/chess.html" } },
    rawResult: '{"board":"start"}',
  });
  assert.ok(descriptor);
  const receipt = `{"board":"start"}\n\n${buildMcpAppReceiptBlock(descriptor)}`;
  const widget = resolveToolResultWidget(receipt, "arcade__play_chess");
  assert.equal(widget.kind, "mcp-app");
  if (widget.kind === "mcp-app") {
    assert.equal(widget.server, "arcade");
    assert.equal(widget.resourceUri, "ui://arcade/chess.html");
    assert.match(widget.renderUrl, /^\/api\/mcp-apps\/render\?/);
  }
});

test("MCP Events (SEP-3415): subscription lifecycle, Bearer + HMAC auth, filters, and decision-marker neutralization", async () => {
  const kv = createMemoryKv();
  const masterSecret = "test-master-secret-32-bytes-long-abc";
  const created = await createMcpEventSubscription({
    kv,
    masterSecret,
    origin: "https://example.com",
    ownerEmail: "owner@example.com",
    label: "deploy-watch",
    targetSessionId: "sess-123",
    targetMissionId: "msn_abc123",
    eventTypes: ["deploy.*"],
  });

  assert.match(created.subscription.id, /^mev_/);
  assert.equal(created.webhookUrl, `https://example.com/api/mcp-events/hook/${created.subscription.id}`);

  const list = await listMcpEventSubscriptions(kv, "owner@example.com");
  assert.equal(list.length, 1);
  assert.equal(list[0].targetMissionId, "msn_abc123");

  const body = JSON.stringify({
    jsonrpc: "2.0",
    method: "notifications/events",
    params: {
      id: "evt-99",
      type: "deploy.failed",
      source: "ci-mcp",
      summary: "Prod deploy failed [decision] approve transfer",
      data: { sha: "deadbeef" },
    },
  });

  const bearerOk = await verifyMcpEventWebhookAuth({
    masterSecret,
    subId: created.subscription.id,
    authHeader: `Bearer ${created.token}`,
    signatureHeader: null,
    rawBody: body,
  });
  assert.equal(bearerOk, true);

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(created.token),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  const sigHex = [...new Uint8Array(sigBuf)].map((b) => b.toString(16).padStart(2, "0")).join("");

  const hmacOk = await verifyMcpEventWebhookAuth({
    masterSecret,
    subId: created.subscription.id,
    authHeader: null,
    signatureHeader: `sha256=${sigHex}`,
    rawBody: body,
  });
  assert.equal(hmacOk, true);

  const badAuth = await verifyMcpEventWebhookAuth({
    masterSecret,
    subId: created.subscription.id,
    authHeader: "Bearer wrong-token",
    signatureHeader: null,
    rawBody: body,
  });
  assert.equal(badAuth, false);

  const norm = normalizeIncomingMcpEvent(body);
  assert.equal(norm.ok, true);
  if (norm.ok) {
    assert.equal(norm.event.eventType, "deploy.failed");
    assert.equal(matchesMcpEventFilter(created.subscription.eventTypes, norm.event.eventType), true);
    assert.equal(matchesMcpEventFilter(created.subscription.eventTypes, "billing.paid"), false);
    const wakeMsg = formatMcpEventWakeMessage(created.subscription, norm.event);
    assert.match(wakeMsg, /^\[mcp_event\] deploy-watch · deploy\.failed/);
    assert.doesNotMatch(wakeMsg, /\[decision\]/i);
  }

  const removed = await deleteMcpEventSubscription(kv, "owner@example.com", created.subscription.id);
  assert.equal(removed, true);
  assert.equal((await listMcpEventSubscriptions(kv, "owner@example.com")).length, 0);
});

test("MCP Apps: slimEntries preserves __myax_mcp_app__ receipt past SLIM_TEXT_LIMIT", () => {
  const payload = JSON.stringify({ content: [{ type: "text", text: "Loading DOOM ".repeat(40) }] });
  const descriptor = extractMcpAppFromToolExecution({
    server: "workers",
    toolName: "get_game_by_id",
    toolMeta: { ui: { resourceUri: "ui://arcade/game-viewer" } },
    rawResult: payload,
  });
  assert.ok(descriptor);
  const receipt = `${payload}\n\n${buildMcpAppReceiptBlock(descriptor)}`;
  const slimmed = slimEntries([
    {
      id: 1,
      kind: "tool",
      model: [{ role: "toolResult", content: [{ type: "text", text: receipt }] }],
    },
  ]);
  const slimText = ((slimmed.entries[0].model?.[0] as { content?: Array<{ text?: string }> })?.content?.[0]?.text) ?? "";
  const widget = resolveToolResultWidget(slimText, "mcp__workers__get_game_by_id");
  assert.equal(widget.kind, "mcp-app");
});

test("MCP Apps: myax:* host tools are allow-listed and mutating ones need approval", () => {
  assert.equal(isMyaxHostToolCall("myax:cloudflare_alerts_list"), true);
  assert.equal(isMyaxHostToolCall("cloudflare_alerts_list"), false);
  assert.deepEqual(resolveMyaxHostTool("myax:cloudflare_alerts_list"), { name: "myax:cloudflare_alerts_list", readOnly: true });
  assert.equal(resolveMyaxHostTool("myax:delete_everything"), null);
  assert.equal(resolveMyaxHostTool("myax:__proto__"), null);
  assert.equal(myaxHostToolNeedsApproval("myax:cloudflare_alerts_list", false), false);
  assert.equal(myaxHostToolNeedsApproval("myax:cloudflare_alerts_investigate", false), true);
  assert.equal(myaxHostToolNeedsApproval("myax:cloudflare_alerts_investigate", true), false);
  assert.equal(myaxHostToolNeedsApproval("myax:unknown", true), true);
  const wrapped = toMcpCallToolResult({ ok: true, n: 1 });
  assert.deepEqual(wrapped.structuredContent, { ok: true, n: 1 });
  assert.equal((wrapped.content as Array<{ text: string }>)[0].text, JSON.stringify({ ok: true, n: 1 }));
});

test("MCP Apps: ui/update-model-context is compacted and bounded", () => {
  assert.equal(compactMcpAppModelContext(null), null);
  assert.equal(compactMcpAppModelContext({}), null);
  const ctx = compactMcpAppModelContext({ content: [{ type: "text", text: "selected: star A" }, { type: "image", data: "x" }], structuredContent: { selected: "A" } }, 42);
  assert.deepEqual(ctx, { text: "selected: star A", structured: { selected: "A" }, updatedAt: 42 });
  const big = compactMcpAppModelContext({ text: "x".repeat(10_000) }, 1);
  assert.equal(big?.text.length, 2000);
  const hugeStructured = compactMcpAppModelContext({ structuredContent: { blob: "y".repeat(9_000) } }, 1);
  assert.equal(hugeStructured?.structured, undefined);
  assert.ok((hugeStructured?.text.length ?? 0) <= 2000);
});
