<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { readTabSession } from "@my-ax/store";

  let {
    server,
    toolName,
    resourceUri,
    title,
    renderUrl,
    toolInput,
    toolResultText,
  }: {
    server: string;
    toolName: string;
    resourceUri: string;
    title: string;
    renderUrl: string;
    toolInput?: Record<string, unknown>;
    toolResultText?: string;
  } = $props();

  type PendingApproval =
    | {
        kind: "tools/call";
        rpcId: string | number | null;
        tool: string;
        arguments: Record<string, unknown>;
      }
    | {
        kind: "ui/message";
        rpcId: string | number | null;
        text: string;
      }
    | {
        kind: "ui/open-link";
        rpcId: string | number | null;
        url: string;
      };

  let iframeEl = $state<HTMLIFrameElement | null>(null);
  let frameHeight = $state(360);
  let fullscreen = $state(false);
  let pinning = $state(false);
  let pinned = $state(false);
  let statusNote = $state<string | null>(null);
  let pendingApproval = $state<PendingApproval | null>(null);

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
    approved: boolean,
  ) {
    try {
      const res = await fetch("/api/mcp-apps/call", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ server, method, params, approved }),
      });
      const body = await res.json().catch(() => null);
      if (res.status === 409 && body?.result?.requiresApproval && method === "tools/call") {
        pendingApproval = {
          kind: "tools/call",
          rpcId,
          tool: String(params.name ?? "tool"),
          arguments:
            params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
              ? (params.arguments as Record<string, unknown>)
              : {},
        };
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
      await proxyMcpCall(req.rpcId, "tools/call", { name: req.tool, arguments: req.arguments }, true);
      return;
    }
    if (req.kind === "ui/message") {
      const sid = readTabSession();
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

  function deliverInitialToolPayload() {
    if (deliveredInitPayload) return;
    deliveredInitPayload = true;
    if (toolInput) {
      postToApp({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: toolInput } });
    }
    if (toolResultText) {
      let parsed: unknown = { content: [{ type: "text", text: toolResultText }] };
      try {
        parsed = JSON.parse(toolResultText);
      } catch {}
      postToApp({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: parsed as Record<string, unknown> });
    }
  }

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

    if (method === "ui/size-changed" || method === "ui/notifications/size-changed") {
      const h = Number(params.height);
      if (Number.isFinite(h) && h > 0) {
        frameHeight = Math.max(160, Math.min(900, Math.round(h)));
      }
      return;
    }

    if (method === "tools/call") {
      void proxyMcpCall(rpcId, "tools/call", params, false);
      return;
    }

    if (method === "resources/read") {
      void proxyMcpCall(rpcId, "resources/read", params, false);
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
      pendingApproval = { kind: "ui/message", rpcId, text: text.trim().slice(0, 4000) };
      return;
    }

    if (method === "ui/open-link") {
      const rawUrl = typeof params.url === "string" ? params.url.trim() : "";
      if (!/^https:\/\//i.test(rawUrl)) {
        sendRpcError(rpcId, -32602, "Only https:// links are allowed.");
        return;
      }
      pendingApproval = { kind: "ui/open-link", rpcId, url: rawUrl };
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
        kind: "widget",
        title,
        src: themedRenderUrl,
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
    if (event.key === "Escape" && fullscreen) fullscreen = false;
  }

  onMount(() => {
    window.addEventListener("message", onMessage);
    window.addEventListener("keydown", onKeydown);
  });

  onDestroy(() => {
    if (typeof window !== "undefined") {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("keydown", onKeydown);
    }
  });
</script>

<section
  class="mcp-app"
  data-tool-widget="mcp-app"
  data-mcp-server={server}
  data-mcp-uri={resourceUri}
  data-fullscreen={fullscreen ? "1" : "0"}
>
  <header class="mcp-app__head">
    <div class="mcp-app__title-wrap">
      <strong class="mcp-app__title">{title}</strong>
      <span class="mcp-app__meta">MCP App · {server}</span>
    </div>
    <div class="mcp-app__actions">
      <button type="button" class="mcp-app__btn" disabled={pinning} onclick={pinToCanvas}>
        {pinned ? "Pinned" : pinning ? "Pinning…" : "Pin to Canvas"}
      </button>
      <button type="button" class="mcp-app__btn" onclick={() => { fullscreen = !fullscreen; }}>
        {fullscreen ? "Exit" : "Fullscreen"}
      </button>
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
    style={`height:${fullscreen ? "calc(100dvh - 88px)" : `${frameHeight}px`}`}
  ></iframe>

  {#if pendingApproval}
    <div class="mcp-app__gate" data-mcp-app-approval="1" role="alert">
      <div class="mcp-app__gate-text">
        {#if pendingApproval.kind === "tools/call"}
          <strong>Allow tool call?</strong>
          <span>{server} · <code>{pendingApproval.tool}</code></span>
        {:else if pendingApproval.kind === "ui/message"}
          <strong>Allow app to post into chat?</strong>
          <span>{pendingApproval.text.slice(0, 140)}</span>
        {:else}
          <strong>Open external link?</strong>
          <span>{pendingApproval.url}</span>
        {/if}
      </div>
      <div class="mcp-app__gate-actions">
        <button type="button" class="mcp-app__btn mcp-app__btn--primary" onclick={approvePending}>Allow once</button>
        <button type="button" class="mcp-app__btn" onclick={denyPending}>Deny</button>
      </div>
    </div>
  {/if}

  {#if statusNote}
    <p class="mcp-app__note">{statusNote}</p>
  {/if}
</section>

<style>
  .mcp-app { border: 1px solid var(--line); border-radius: 12px; background: var(--bg); overflow: hidden; margin: 6px 0; }
  .mcp-app[data-fullscreen="1"] { position: fixed; inset: 12px; z-index: 80; margin: 0; display: flex; flex-direction: column; box-shadow: 0 24px 64px rgba(0, 0, 0, 0.45); }
  .mcp-app__head { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 12px; border-bottom: 1px solid var(--line); background: var(--bg-alt); }
  .mcp-app__title-wrap { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
  .mcp-app__title { font-size: 13px; color: var(--fg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mcp-app__meta { font-size: 11px; color: var(--fg-mut); white-space: nowrap; }
  .mcp-app__actions { display: flex; gap: 6px; flex: none; }
  .mcp-app__btn { height: 26px; padding: 0 9px; border: 1px solid var(--line); border-radius: 7px; background: var(--bg); color: var(--fg); font-size: 11.5px; font-weight: 600; cursor: pointer; }
  .mcp-app__btn:hover:not(:disabled) { border-color: var(--brand); }
  .mcp-app__btn--primary { border-color: var(--brand); background: var(--brand); color: #1b0900; }
  .mcp-app__frame { display: block; width: 100%; border: 0; background: var(--bg); }
  .mcp-app__gate { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 12px; border-top: 1px solid color-mix(in srgb, var(--brand) 45%, var(--line)); background: color-mix(in srgb, var(--brand) 8%, var(--bg-alt)); }
  .mcp-app__gate-text { display: flex; flex-direction: column; gap: 2px; font-size: 12px; color: var(--fg); min-width: 0; }
  .mcp-app__gate-text span { color: var(--fg-mut); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mcp-app__gate-actions { display: flex; gap: 6px; flex: none; }
  .mcp-app__note { margin: 0; padding: 6px 12px; font-size: 11.5px; color: var(--fg-mut); border-top: 1px solid var(--line); }
</style>
