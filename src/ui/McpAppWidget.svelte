<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { readTabSession } from "@my-ax/store";
  import { compactMcpAppModelContext, type McpAppModelContext } from "../mcp-apps";
  import { observeHostContext, readHostContext, sendHostContextChanged } from "./host-context";

  let {
    server,
    toolName,
    resourceUri,
    title,
    renderUrl,
    toolInput,
    toolResultText,
    toolResult,
  }: {
    server: string;
    toolName: string;
    resourceUri: string;
    title: string;
    renderUrl: string;
    toolInput?: Record<string, unknown>;
    toolResultText?: string;
    /** Optional structured CallToolResult; pushed live into the mounted app when it changes. */
    toolResult?: Record<string, unknown>;
  } = $props();

  type PendingApproval =
    | {
        kind: "tools/call";
        rpcId: string | number | null;
        server: string;
        sessionId: string | null;
        tool: string;
        arguments: Record<string, unknown>;
        approvalId: string;
        host?: boolean;
      }
    | {
        kind: "ui/message";
        rpcId: string | number | null;
        sessionId: string | null;
        text: string;
      }
    | {
        kind: "ui/open-link";
        rpcId: string | number | null;
        url: string;
      };

  let iframeEl = $state<HTMLIFrameElement | null>(null);
  let exitBtnEl = $state<HTMLButtonElement | null>(null);
  let frameHeight = $state(360);
  let fullscreen = $state(false);
  let savedBodyOverflow: string | null = null;
  let hostCtxObserver: { push: (force?: boolean) => void; destroy: () => void } | null = null;

  function setFullscreen(next: boolean) {
    if (fullscreen === next) return;
    fullscreen = next;
    if (typeof document !== "undefined") {
      if (next) {
        savedBodyOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
      } else if (savedBodyOverflow !== null) {
        document.body.style.overflow = savedBodyOverflow;
        savedBodyOverflow = null;
      }
    }
    sendHostContextChanged(iframeEl?.contentWindow, readHostContext(iframeEl, { displayMode: next ? "fullscreen" : "inline" }));
    hostCtxObserver?.push(true);
    if (next && typeof requestAnimationFrame === "function") requestAnimationFrame(() => exitBtnEl?.focus());
  }
  let pinning = $state(false);
  let pinned = $state(false);
  let statusNote = $state<string | null>(null);
  let pendingApproval = $state<PendingApproval | null>(null);

  /** What the owner is reading stays on the card until they answer it; a second request is refused. */
  function askOwner(request: PendingApproval) {
    if (pendingApproval) {
      sendRpcError(request.rpcId, -32002, "Another request is waiting for the owner.");
      return;
    }
    pendingApproval = request;
  }
  // Latest compact model context pushed by the app via ui/update-model-context.
  // Stored (not posted to chat) so the next chat turn / host can read it on demand.
  let modelContext = $state<McpAppModelContext | null>(null);
  let contextFlash = $state(false);
  let contextFlashTimer: ReturnType<typeof setTimeout> | null = null;

  const contextKey = $derived(`${server}:${toolName}`);

  type McpAppContextRegistry = Record<string, McpAppModelContext & { server: string; toolName: string; title: string }>;

  function contextRegistry(): McpAppContextRegistry | null {
    if (typeof window === "undefined") return null;
    const w = window as unknown as { __myaxMcpAppContext?: McpAppContextRegistry };
    w.__myaxMcpAppContext ??= {};
    return w.__myaxMcpAppContext;
  }

  function publishModelContext(next: McpAppModelContext | null) {
    modelContext = next;
    const reg = contextRegistry();
    if (reg) {
      if (next) reg[contextKey] = { ...next, server, toolName, title };
      else delete reg[contextKey];
    }
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("my-ax:mcp-app-context", { detail: { key: contextKey, server, toolName, title, context: next } }),
      );
    }
    if (next) {
      contextFlash = true;
      if (contextFlashTimer) clearTimeout(contextFlashTimer);
      contextFlashTimer = setTimeout(() => { contextFlash = false; }, 900);
    }
  }

  function contextAge(ts: number): string {
    const d = new Date(ts);
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }

  let contextTooltip = $derived(
    modelContext
      ? `Context synced ${contextAge(modelContext.updatedAt)} \u2014 available to the next chat turn\n\n${modelContext.text || JSON.stringify(modelContext.structured ?? {})}`.slice(0, 1200)
      : "",
  );

  function currentTheme(): "light" | "dark" {
    if (typeof document === "undefined") return "dark";
    const explicit = document.documentElement.getAttribute("data-theme");
    if (explicit === "light") return "light";
    if (explicit === "dark") return "dark";
    return typeof matchMedia !== "undefined" && matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }

  let themedRenderUrl = $derived.by(() => {
    const theme = currentTheme();
    const sep = renderUrl.includes("?") ? "&" : "?";
    return renderUrl.includes("theme=") ? renderUrl.replace(/theme=(light|dark)/, `theme=${theme}`) : `${renderUrl}${sep}theme=${theme}`;
  });

  function postToApp(msg: Record<string, unknown>) {
    iframeEl?.contentWindow?.postMessage(msg, "*");
  }

  function sendRpcResult(id: string | number | null, result: unknown) {
    if (id === null || id === undefined) return;
    postToApp({ jsonrpc: "2.0", id, result });
  }

  function sendRpcError(id: string | number | null, code: number, message: string) {
    if (id === null || id === undefined) return;
    postToApp({ jsonrpc: "2.0", id, error: { code, message } });
  }

  async function proxyMcpCall(
    rpcId: string | number | null,
    method: "tools/call" | "resources/read",
    params: Record<string, unknown>,
    approved?: { server: string; sessionId: string | null; approvalId: string },
  ) {
    const target = approved ?? { server, sessionId: readTabSession() };
    try {
      const res = await fetch("/api/mcp-apps/call", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ server: target.server, method, params, approvalId: approved?.approvalId, sessionId: target.sessionId || undefined }),
      });
      const body = await res.json().catch(() => null);
      if (res.status === 409 && body?.result?.requiresApproval && method === "tools/call") {
        askOwner({
          kind: "tools/call",
          approvalId: String(body.result.approvalId ?? ""),
          rpcId,
          server: target.server,
          sessionId: target.sessionId,
          tool: String(params.name ?? "tool"),
          host: body.result.host === true,
          arguments:
            params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
              ? (params.arguments as Record<string, unknown>)
              : {},
        });
        return;
      }
      if (!res.ok || !body?.ok) {
        sendRpcError(rpcId, -32000, body?.error?.message || `MCP App call failed (${res.status})`);
        return;
      }
      sendRpcResult(rpcId, body.result);
    } catch (err) {
      sendRpcError(rpcId, -32000, err instanceof Error ? err.message : "Network error");
    }
  }

  async function approvePending() {
    const req = pendingApproval;
    if (!req) return;
    pendingApproval = null;
    if (req.kind === "tools/call") {
      await proxyMcpCall(req.rpcId, "tools/call", { name: req.tool, arguments: req.arguments }, req);
      return;
    }
    if (req.kind === "ui/message") {
      const sid = req.sessionId;
      if (!sid) {
        sendRpcError(req.rpcId, -32000, "No active session.");
        return;
      }
      const res = await fetch(`/api/sessions/${encodeURIComponent(sid)}/inject`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: req.text }),
      }).catch(() => null);
      if (res?.ok) {
        sendRpcResult(req.rpcId, { delivered: true });
        statusNote = "Sent message to thread.";
      } else {
        sendRpcError(req.rpcId, -32000, "Failed to send message.");
      }
      return;
    }
    if (req.kind === "ui/open-link") {
      window.open(req.url, "_blank", "noopener,noreferrer");
      sendRpcResult(req.rpcId, { opened: true });
    }
  }

  function denyPending() {
    const req = pendingApproval;
    if (!req) return;
    pendingApproval = null;
    sendRpcError(req.rpcId, -32001, "Owner declined request.");
  }

  let deliveredInitPayload = false;
  let lastPushedInput = "";
  let lastPushedResult = "";

  function toolResultParams(text: string | undefined, structured: Record<string, unknown> | undefined): Record<string, unknown> | null {
    if (structured && typeof structured === "object") {
      return {
        ...(text && !("content" in structured) ? { content: [{ type: "text", text }] } : {}),
        ...("content" in structured || "structuredContent" in structured ? structured : { structuredContent: structured }),
      };
    }
    if (!text) return null;
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {}
    return { content: [{ type: "text", text }] };
  }

  function pushToolInput(input: Record<string, unknown> | undefined) {
    if (!input) return;
    const key = JSON.stringify(input);
    if (key === lastPushedInput) return;
    lastPushedInput = key;
    postToApp({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: input } });
  }

  function pushToolResult(text: string | undefined, structured: Record<string, unknown> | undefined) {
    const params = toolResultParams(text, structured);
    if (!params) return;
    let key = "";
    try { key = JSON.stringify(params); } catch { key = String(Date.now()); }
    if (key === lastPushedResult) return;
    lastPushedResult = key;
    postToApp({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params });
  }

  function deliverInitialToolPayload() {
    if (deliveredInitPayload) return;
    deliveredInitPayload = true;
    lastPushedInput = "";
    lastPushedResult = "";
    pushToolInput(toolInput);
    pushToolResult(toolResultText, toolResult);
  }

  // Live host-to-app push: when toolInput / toolResultText / toolResult change after the
  // app has initialized, notify the already-mounted iframe instead of reloading it.
  $effect(() => {
    const input = toolInput;
    const text = toolResultText;
    const structured = toolResult;
    if (!deliveredInitPayload) return;
    pushToolInput(input);
    pushToolResult(text, structured);
  });

  function onMessage(event: MessageEvent) {
    if (!iframeEl || event.source !== iframeEl.contentWindow) return;
    const data = event.data;
    if (!data || typeof data !== "object") return;
    const msg = data as { jsonrpc?: string; id?: string | number; method?: string; params?: Record<string, unknown> };
    const rpcId = msg.id ?? null;
    const method = msg.method;
    const params = msg.params && typeof msg.params === "object" ? msg.params : {};

    if (method === "ui/initialize") {
      deliveredInitPayload = false;
      sendRpcResult(rpcId, {
        protocolVersion: "2026-01-26",
        hostInfo: { name: "my-ax", version: "1.0.0" },
        hostCapabilities: {
          serverTools: {},
          serverResources: {},
          openLinks: {},
          message: {},
          updateModelContext: { text: {}, structuredContent: {} },
        },
        hostContext: {
          theme: currentTheme(),
          displayMode: fullscreen ? "fullscreen" : "inline",
          containerDimensions: { maxHeight: 900 },
        },
      });
      setTimeout(deliverInitialToolPayload, 40);
      return;
    }

    if (method === "ui/notifications/initialized") {
      deliverInitialToolPayload();
      return;
    }

    if (method === "ui/notifications/escape-pressed") {
      if (fullscreen) setFullscreen(false);
      return;
    }

    if (method === "ui/size-changed" || method === "ui/notifications/size-changed") {
      const h = Number(params.height);
      if (Number.isFinite(h) && h > 0) {
        frameHeight = Math.max(160, Math.min(900, Math.round(h)));
      }
      return;
    }

    if (method === "ui/update-model-context") {
      // Store only the latest compact summary; never post a chat message per update.
      publishModelContext(compactMcpAppModelContext(params));
      sendRpcResult(rpcId, {});
      return;
    }

    if (method === "tools/call") {
      void proxyMcpCall(rpcId, "tools/call", params);
      return;
    }

    if (method === "resources/read") {
      void proxyMcpCall(rpcId, "resources/read", params);
      return;
    }

    if (method === "ui/message") {
      const content = params.content;
      const text =
        typeof params.text === "string"
          ? params.text
          : Array.isArray(content)
            ? content
                .filter((item): item is { type: string; text: string } => Boolean(item && typeof item === "object" && (item as { type?: string }).type === "text"))
                .map((item) => item.text)
                .join("\n")
            : "";
      if (!text.trim()) {
        sendRpcError(rpcId, -32602, "Message text is required.");
        return;
      }
      askOwner({ kind: "ui/message", rpcId, sessionId: readTabSession(), text: text.trim().slice(0, 4000) });
      return;
    }

    if (method === "ui/open-link") {
      const rawUrl = typeof params.url === "string" ? params.url.trim() : "";
      if (!/^https:\/\//i.test(rawUrl)) {
        sendRpcError(rpcId, -32602, "Only https:// links are allowed.");
        return;
      }
      askOwner({ kind: "ui/open-link", rpcId, url: rawUrl });
    }
  }

  async function pinToCanvas() {
    const sid = readTabSession();
    if (!sid || pinning) return;
    pinning = true;
    statusNote = null;
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(sid)}/canvas`, { credentials: "include" });
      const body = await res.json().catch(() => null);
      const existing = Array.isArray(body?.result?.cards) ? body.result.cards : [];
      const cardId = `mcp-app-${server}-${toolName}`.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 60);
      const nextCard = {
        id: cardId,
        kind: "mcp_app",
        title,
        url: themedRenderUrl,
        heightPx: Math.max(240, Math.min(720, frameHeight)),
        collapsed: false,
      };
      const filtered = existing.filter((c: { id?: string }) => c?.id !== cardId);
      const saveRes = await fetch(`/api/sessions/${encodeURIComponent(sid)}/canvas`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cards: [...filtered, nextCard] }),
      });
      if (saveRes.ok) {
        pinned = true;
        statusNote = "Pinned to Canvas.";
        window.dispatchEvent(new Event("my-ax:canvas-open"));
      } else {
        statusNote = "Could not pin to Canvas.";
      }
    } catch {
      statusNote = "Could not pin to Canvas.";
    } finally {
      pinning = false;
    }
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key === "Escape" && fullscreen) {
      event.preventDefault();
      setFullscreen(false);
    }
  }

  onMount(() => {
    window.addEventListener("message", onMessage);
    window.addEventListener("keydown", onKeydown, true);
    if (iframeEl) {
      hostCtxObserver = observeHostContext(iframeEl, {
        getExtra: () => ({ displayMode: fullscreen ? "fullscreen" : "inline" }),
      });
      hostCtxObserver.push(true);
    }
  });

  onDestroy(() => {
    hostCtxObserver?.destroy();
    hostCtxObserver = null;
    if (contextFlashTimer) clearTimeout(contextFlashTimer);
    const reg = contextRegistry();
    if (reg) delete reg[contextKey];
    if (typeof document !== "undefined" && savedBodyOverflow !== null) {
      document.body.style.overflow = savedBodyOverflow;
      savedBodyOverflow = null;
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("keydown", onKeydown, true);
    }
  });
</script>

<section
  class="mcp-app"
  data-tool-widget="mcp-app"
  data-mcp-server={server}
  data-mcp-uri={resourceUri}
  data-fullscreen={fullscreen ? "1" : "0"}
  data-mcp-model-context={modelContext ? (modelContext.text || JSON.stringify(modelContext.structured ?? {})).slice(0, 2000) : undefined}
  data-mcp-model-context-at={modelContext ? String(modelContext.updatedAt) : undefined}
>
  <header class="mcp-app__head">
    <div class="mcp-app__title-wrap">
      <strong class="mcp-app__title">{title}</strong>
      <span class="mcp-app__meta">MCP App · {server}</span>
      {#if modelContext}
        <span
          class="mcp-app__ctx"
          data-mcp-app-context-pill="1"
          data-flash={contextFlash ? "1" : "0"}
          title={contextTooltip}
          aria-label="App context synced for the next chat turn"
        ><span class="mcp-app__ctx-dot" aria-hidden="true"></span>context synced</span>
      {/if}
    </div>
    <div class="mcp-app__actions">
      <button type="button" class="mcp-app__btn" disabled={pinning} onclick={pinToCanvas}>
        {pinned ? "Pinned" : pinning ? "Pinning…" : "Pin to Canvas"}
      </button>
      {#if fullscreen}
        <button
          bind:this={exitBtnEl}
          type="button"
          class="mcp-app__btn mcp-app__exit"
          data-mcp-app-exit="1"
          aria-label="Exit fullscreen MCP app"
          title="Exit fullscreen (Esc)"
          onclick={() => setFullscreen(false)}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          <span>Exit</span>
        </button>
      {:else}
        <button
          type="button"
          class="mcp-app__btn"
          data-mcp-app-fullscreen-btn="1"
          aria-label="Open MCP app fullscreen"
          title="Fullscreen"
          onclick={() => setFullscreen(true)}
        >
          Fullscreen
        </button>
      {/if}
    </div>
  </header>

  <iframe
    bind:this={iframeEl}
    class="mcp-app__frame"
    data-tool-widget-frame="mcp-app"
    src={themedRenderUrl}
    title={title}
    sandbox="allow-scripts allow-forms allow-pointer-lock"
    referrerpolicy="no-referrer"
    style={fullscreen ? undefined : `height:${frameHeight}px`}
  ></iframe>

  {#if pendingApproval}
    <div class="mcp-app__gate" data-mcp-app-approval="1" role="alert">
      <div class="mcp-app__gate-text">
        {#if pendingApproval.kind === "tools/call"}
          <strong>Allow tool call?</strong>
          <span>{pendingApproval.host ? `my-ax host action (from ${pendingApproval.server})` : pendingApproval.server} · <code>{pendingApproval.tool}</code></span>
          <pre>{JSON.stringify(pendingApproval.arguments, null, 2)}</pre>
        {:else if pendingApproval.kind === "ui/message"}
          <strong>Allow app to post into chat?</strong>
          <pre>{pendingApproval.text}</pre>
        {:else}
          <strong>Open external link?</strong>
          <pre>{pendingApproval.url}</pre>
        {/if}
      </div>
      <div class="mcp-app__gate-actions">
        <button type="button" class="mcp-app__btn mcp-app__btn--yes" onclick={approvePending}>Allow once</button>
        <button type="button" class="mcp-app__btn mcp-app__btn--no" onclick={denyPending}>Deny</button>
      </div>
    </div>
  {/if}

  {#if statusNote}
    <p class="mcp-app__note">{statusNote}</p>
  {/if}
</section>

<style>
  .mcp-app { border: 1px solid var(--line); border-radius: 12px; background: var(--bg); overflow: hidden; margin: 6px 0; }
  .mcp-app[data-fullscreen="1"] { position: fixed; inset: 0; z-index: 2147483647; margin: 0; border: 0; border-radius: 0; display: flex; flex-direction: column; background: var(--bg); overscroll-behavior: contain; padding-bottom: env(safe-area-inset-bottom); }
  .mcp-app__head { position: relative; z-index: 2; flex: none; display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 12px; border-bottom: 1px solid var(--line); background: var(--bg-alt); }
  .mcp-app[data-fullscreen="1"] .mcp-app__head { padding-top: max(10px, env(safe-area-inset-top)); padding-left: max(12px, env(safe-area-inset-left)); padding-right: max(12px, env(safe-area-inset-right)); padding-bottom: 10px; }
  .mcp-app__title-wrap { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
  .mcp-app__title { font-size: 13px; color: var(--fg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mcp-app__meta { font-size: 11px; color: var(--fg-mut); white-space: nowrap; }
  .mcp-app__ctx { display: inline-flex; align-items: center; gap: 4px; height: 18px; padding: 0 7px; border: 1px solid var(--line); border-radius: 999px; font-size: 10.5px; color: var(--fg-mut); white-space: nowrap; cursor: default; transition: border-color 0.3s ease, color 0.3s ease; }
  .mcp-app__ctx[data-flash="1"] { border-color: var(--good, #3fb950); color: var(--fg); }
  .mcp-app__ctx-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--good, #3fb950); }
  .mcp-app__actions { display: flex; gap: 6px; flex: none; }
  .mcp-app__btn { height: 26px; padding: 0 9px; border: 1px solid var(--line); border-radius: 7px; background: var(--bg); color: var(--fg); font-size: 11.5px; font-weight: 600; cursor: pointer; }
  .mcp-app__btn:hover:not(:disabled) { border-color: var(--brand); }
  .mcp-app__btn--yes, .mcp-app__btn--yes:hover:not(:disabled) { border-color: var(--good); background: var(--good); color: var(--bg); }
  .mcp-app__btn--no, .mcp-app__btn--no:hover:not(:disabled) { border-color: color-mix(in srgb, var(--bad) 45%, transparent); color: var(--bad); }
  .mcp-app__frame { display: block; width: 100%; border: 0; background: var(--bg); }
  .mcp-app[data-fullscreen="1"] .mcp-app__frame { flex: 1 1 0; min-height: 0; height: auto; }
  .mcp-app__exit { display: inline-flex; align-items: center; gap: 6px; min-height: 36px; padding: 0 14px 0 10px; border-radius: 999px; border-color: var(--fg); background: var(--fg); color: var(--bg); font-size: 13px; touch-action: manipulation; -webkit-tap-highlight-color: transparent; }
  .mcp-app__exit:hover:not(:disabled) { border-color: var(--brand); background: var(--brand); color: var(--on-brand, #fff); }
  @media (pointer: coarse), (max-width: 640px) {
    .mcp-app[data-fullscreen="1"] .mcp-app__meta { display: none; }
    .mcp-app__exit { min-height: 44px; padding: 0 16px 0 12px; }
  }
  .mcp-app__gate { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 12px; border-top: 1px solid color-mix(in srgb, var(--brand) 45%, var(--line)); background: color-mix(in srgb, var(--brand) 8%, var(--bg-alt)); }
  .mcp-app__gate-text { display: flex; flex-direction: column; gap: 2px; font-size: 12px; color: var(--fg); min-width: 0; }
  .mcp-app__gate-text span { color: var(--fg-mut); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mcp-app__gate-text pre { margin: 0; max-height: 160px; overflow: auto; font-size: 11.5px; color: var(--fg-mut); white-space: pre-wrap; overflow-wrap: anywhere; }
  .mcp-app__gate-actions { display: flex; gap: 6px; flex: none; }
  .mcp-app__note { margin: 0; padding: 6px 12px; font-size: 11.5px; color: var(--fg-mut); border-top: 1px solid var(--line); }
</style>
