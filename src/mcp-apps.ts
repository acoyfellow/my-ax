export interface McpAppCspConfig {
  connectDomains?: string[];
  resourceDomains?: string[];
  frameDomains?: string[];
  baseUriDomains?: string[];
}

export interface McpAppDescriptor {
  server: string;
  toolName: string;
  resourceUri: string;
  title: string;
  csp?: McpAppCspConfig;
  toolInput?: Record<string, unknown>;
  toolResultText?: string;
}

export interface McpToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

const MAX_URI_LEN = 512;
const SAFE_SERVER_RE = /^[a-zA-Z0-9._-]{1,80}$/;
const SAFE_UI_URI_RE = /^ui:\/\/[a-zA-Z0-9._~:/?#[\]@!$&'()*+,;=%-]{1,500}$/;
const PRIVATE_HOST_RE = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[0-1])\.|0\.0\.0\.0|\[::1\]|.*\.local$|.*\.internal$)/i;

export function sanitizeMcpServerName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || !SAFE_SERVER_RE.test(trimmed)) return null;
  return trimmed;
}

export function sanitizeMcpAppUri(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_URI_LEN) return null;
  if (!SAFE_UI_URI_RE.test(trimmed)) return null;
  if (trimmed.includes("..") || /[\r\n\0]/.test(trimmed)) return null;
  return trimmed;
}

function sanitizeHttpsOrigin(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^https:\/\//i.test(trimmed)) return null;
  const withScheme = trimmed.includes("://") ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== "https:") return null;
    if (!parsed.hostname.includes(".")) return null;
    if (PRIVATE_HOST_RE.test(parsed.hostname)) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function uniqueSafeOrigins(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out = new Set<string>();
  for (const item of list.slice(0, 20)) {
    const origin = sanitizeHttpsOrigin(item);
    if (origin) out.add(origin);
  }
  return [...out];
}

function sanitizeFrameSource(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === "blob:") return "blob:";
  return sanitizeHttpsOrigin(raw);
}

function uniqueSafeFrameSources(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out = new Set<string>();
  for (const item of list.slice(0, 20)) {
    const src = sanitizeFrameSource(item);
    if (src) out.add(src);
  }
  return [...out];
}

export function extractMcpAppCsp(meta: unknown): McpAppCspConfig {
  if (!meta || typeof meta !== "object") return {};
  const rec = meta as Record<string, unknown>;
  const ui = (rec.ui && typeof rec.ui === "object" ? rec.ui : rec) as Record<string, unknown>;
  const csp = (ui.csp && typeof ui.csp === "object" ? ui.csp : {}) as Record<string, unknown>;
  return {
    connectDomains: uniqueSafeOrigins(csp.connectDomains),
    resourceDomains: uniqueSafeOrigins(csp.resourceDomains),
    frameDomains: uniqueSafeFrameSources(csp.frameDomains),
    baseUriDomains: uniqueSafeOrigins(csp.baseUriDomains),
  };
}

export function buildMcpAppCsp(csp?: McpAppCspConfig): string {
  const resource = uniqueSafeOrigins(csp?.resourceDomains);
  const connect = uniqueSafeOrigins(csp?.connectDomains);
  const frame = uniqueSafeFrameSources(csp?.frameDomains);
  const baseUri = uniqueSafeOrigins(csp?.baseUriDomains);
  const resourceTail = resource.length ? ` ${resource.join(" ")}` : "";
  const connectVal = connect.length ? `blob: data: ${connect.join(" ")}` : "'none'";
  const frameVal = frame.length ? frame.join(" ") : "'none'";
  const baseUriVal = baseUri.length ? baseUri.join(" ") : "'none'";
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:${resourceTail}`,
    `worker-src blob:${resourceTail}`,
    `style-src 'unsafe-inline'${resourceTail}`,
    `img-src data: blob:${resourceTail}`,
    `media-src data: blob:${resourceTail}`,
    `font-src data:${resourceTail}`,
    `connect-src ${connectVal}`,
    `frame-src ${frameVal}`,
    `base-uri ${baseUriVal}`,
    "form-action 'none'",
    "frame-ancestors 'self'",
    "sandbox allow-scripts allow-forms allow-pointer-lock",
  ].join("; ");
}

export function isReadOnlyMcpTool(annotations: unknown): boolean {
  if (!annotations || typeof annotations !== "object") return false;
  const rec = annotations as McpToolAnnotations;
  return rec.readOnlyHint === true && rec.destructiveHint !== true;
}

export function extractUiResourceUriFromMeta(meta: unknown): string | null {
  if (!meta || typeof meta !== "object") return null;
  const rec = meta as Record<string, unknown>;
  const ui = rec.ui;
  if (ui && typeof ui === "object") {
    const uri = sanitizeMcpAppUri((ui as Record<string, unknown>).resourceUri);
    if (uri) return uri;
  }
  return sanitizeMcpAppUri(rec["ui/resourceUri"]);
}

export function extractMcpAppFromToolExecution(params: {
  server: string;
  toolName: string;
  toolMeta?: unknown;
  rawResult: string;
  toolInput?: Record<string, unknown>;
}): McpAppDescriptor | null {
  const server = sanitizeMcpServerName(params.server);
  if (!server) return null;

  let resourceUri = extractUiResourceUriFromMeta(params.toolMeta);
  let title = `${server} · ${params.toolName}`;
  let csp: McpAppCspConfig | undefined;

  let parsedResult: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(params.rawResult);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      parsedResult = parsed as Record<string, unknown>;
    }
  } catch {
    parsedResult = null;
  }

  if (parsedResult) {
    const fromResultMeta = extractUiResourceUriFromMeta(parsedResult._meta);
    if (fromResultMeta) resourceUri = fromResultMeta;
    const fromContent = Array.isArray(parsedResult.content) ? parsedResult.content : [];
    for (const item of fromContent) {
      if (!item || typeof item !== "object") continue;
      const entry = item as Record<string, unknown>;
      if (entry.type === "resource" && entry.resource && typeof entry.resource === "object") {
        const uri = sanitizeMcpAppUri((entry.resource as Record<string, unknown>).uri);
        if (uri) {
          resourceUri = uri;
          break;
        }
      }
    }
    const metaUi = (parsedResult._meta as Record<string, unknown> | undefined)?.ui as Record<string, unknown> | undefined;
    if (metaUi && typeof metaUi.title === "string" && metaUi.title.trim()) {
      title = metaUi.title.trim().slice(0, 120);
    }
    if (parsedResult._meta) {
      csp = extractMcpAppCsp(parsedResult._meta);
    }
  }

  if (!resourceUri) return null;
  return {
    server,
    toolName: params.toolName,
    resourceUri,
    title,
    ...(csp ? { csp } : {}),
    ...(params.toolInput ? { toolInput: params.toolInput } : {}),
    toolResultText: params.rawResult.slice(0, 32_000),
  };
}

export function buildMcpAppRenderUrl(server: string, uri: string, theme: "light" | "dark" = "dark"): string {
  const qs = new URLSearchParams({ server, uri, theme });
  return `/api/mcp-apps/render?${qs.toString()}`;
}

export function buildMcpAppReceiptBlock(descriptor: McpAppDescriptor): string {
  const payload = {
    __myax_mcp_app__: true,
    server: descriptor.server,
    toolName: descriptor.toolName,
    resourceUri: descriptor.resourceUri,
    title: descriptor.title,
    renderUrl: buildMcpAppRenderUrl(descriptor.server, descriptor.resourceUri),
    ...(descriptor.toolInput ? { toolInput: descriptor.toolInput } : {}),
  };
  return JSON.stringify(payload);
}

export function extractHtmlFromReadResourceResult(result: unknown): { html: string; csp: McpAppCspConfig; mimeType: string } | null {
  if (!result || typeof result !== "object") return null;
  const rec = result as Record<string, unknown>;
  const contents = Array.isArray(rec.contents) ? rec.contents : [];
  for (const item of contents) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const mimeType = typeof entry.mimeType === "string" ? entry.mimeType : "text/html";
    let html = "";
    if (typeof entry.text === "string" && entry.text.trim()) {
      html = entry.text;
    } else if (typeof entry.blob === "string" && entry.blob.trim()) {
      try {
        html = atob(entry.blob);
      } catch {
        html = "";
      }
    }
    if (!html) continue;
    const csp = extractMcpAppCsp(entry._meta ?? rec._meta);
    return { html, csp, mimeType };
  }
  return null;
}

export function decorateMcpAppHtml(rawHtml: string, theme: "light" | "dark"): string {
  const themeStyle = `<style data-myax-mcp-app-theme>html{color-scheme:${theme};}</style>`;
  const blobShimScript = `<script data-myax-mcp-app-blob-shim>(function(){try{if(typeof HTMLIFrameElement==="undefined")return;var m=new Map();var oc=URL.createObjectURL.bind(URL);var or=URL.revokeObjectURL.bind(URL);URL.createObjectURL=function(o){var u=oc(o);if(u.indexOf("blob:null/")===0&&o&&typeof o.text==="function"&&typeof o.type==="string"&&o.type.toLowerCase().indexOf("html")>=0){m.set(u,o.text());}return u;};URL.revokeObjectURL=function(u){m.delete(u);return or(u);};var d=Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype,"src");if(d&&d.set){Object.defineProperty(HTMLIFrameElement.prototype,"src",{configurable:true,enumerable:d.enumerable,get:function(){return d.get?d.get.call(this):this.getAttribute("src")||"";},set:function(v){var s=String(v||"");var p=m.get(s);if(p){var el=this;p.then(function(h){el.srcdoc=h;});return;}d.set.call(this,v);}});}var sa=HTMLIFrameElement.prototype.setAttribute;HTMLIFrameElement.prototype.setAttribute=function(k,v){if(String(k).toLowerCase()==="src"){var p=m.get(String(v||""));if(p){var el=this;p.then(function(h){el.srcdoc=h;});return;}}return sa.call(this,k,v);};}catch(_){}})();</script>`;
  const autoResizeScript = `<script data-myax-mcp-app-resize>(function(){try{var last=0;var send=function(){var h=Math.max(document.documentElement?document.documentElement.scrollHeight:0,document.body?document.body.scrollHeight:0);if(h>0&&Math.abs(h-last)>=4){last=h;window.parent.postMessage({jsonrpc:"2.0",method:"ui/size-changed",params:{height:h}},"*");}};if(typeof ResizeObserver!=="undefined"){var ro=new ResizeObserver(send);if(document.documentElement)ro.observe(document.documentElement);window.addEventListener("DOMContentLoaded",function(){if(document.body)ro.observe(document.body);send();});}window.addEventListener("load",send);}catch(_){}})();</script>`;
  const escapeShimScript = `<script data-myax-mcp-app-escape>(function(){try{window.addEventListener("keydown",function(e){if(!e||e.key!=="Escape"||e.defaultPrevented||e.metaKey||e.ctrlKey||e.altKey)return;var t=document.activeElement;if(t){var tag=String(t.tagName||"").toUpperCase();if(tag==="INPUT"||tag==="TEXTAREA"||tag==="SELECT"||t.isContentEditable)return;}window.parent.postMessage({jsonrpc:"2.0",method:"ui/notifications/escape-pressed"},"*");});}catch(_){}})();</script>`;
  const injection = `${themeStyle}${blobShimScript}${autoResizeScript}${escapeShimScript}`;
  if (/<head[\s>]/i.test(rawHtml)) {
    return rawHtml.replace(/<head([^>]*)>/i, `<head$1>${injection}`);
  }
  if (/<html[\s>]/i.test(rawHtml)) {
    return rawHtml.replace(/<html([^>]*)>/i, `<html$1><head>${injection}</head>`);
  }
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${injection}</head><body>${rawHtml}</body></html>`;
}

// ── Host-routed tools (myax:*) ─────────────────────────────────────────────
// MCP App iframes may call a small, explicit allow-list of native my-ax host
// actions through /api/mcp-apps/call by using a tool name prefixed "myax:".
// These never reach the third-party MCP server and always run as the
// authenticated owner. Mutating actions keep the same 409 approval gate as
// non-read-only connector tools.
export const MYAX_HOST_TOOL_PREFIX = "myax:";

export const MYAX_HOST_TOOLS = {
  "myax:cloudflare_alerts_list": {
    readOnly: true,
    description: "List Cloudflare Alerts & Issues for the owner (read-only).",
  },
  "myax:cloudflare_alerts_investigate": {
    readOnly: false,
    description: "Open a read-only triage chat for one Cloudflare alert (requires owner approval).",
  },
} as const satisfies Record<string, { readOnly: boolean; description: string }>;

export type MyaxHostToolName = keyof typeof MYAX_HOST_TOOLS;

export function isMyaxHostToolCall(name: unknown): boolean {
  return typeof name === "string" && name.trim().startsWith(MYAX_HOST_TOOL_PREFIX);
}

export function resolveMyaxHostTool(name: unknown): { name: MyaxHostToolName; readOnly: boolean } | null {
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  if (!Object.prototype.hasOwnProperty.call(MYAX_HOST_TOOLS, trimmed)) return null;
  const key = trimmed as MyaxHostToolName;
  return { name: key, readOnly: MYAX_HOST_TOOLS[key].readOnly };
}

export function myaxHostToolNeedsApproval(name: unknown, approved: boolean): boolean {
  const tool = resolveMyaxHostTool(name);
  if (!tool) return true;
  return !tool.readOnly && !approved;
}

/** Wrap a host result as an MCP CallToolResult so MCP Apps can consume it uniformly. */
export function toMcpCallToolResult(structured: Record<string, unknown>, isError = false): Record<string, unknown> {
  return {
    content: [{ type: "text", text: JSON.stringify(structured).slice(0, 32_000) }],
    structuredContent: structured,
    ...(isError ? { isError: true } : {}),
  };
}

// ── ui/update-model-context ────────────────────────────────────────────────
export interface McpAppModelContext {
  text: string;
  structured?: Record<string, unknown>;
  updatedAt: number;
}

const MODEL_CONTEXT_TEXT_MAX = 2_000;
const MODEL_CONTEXT_STRUCTURED_MAX = 4_000;

/**
 * Compact the params of a "ui/update-model-context" request into a bounded
 * summary. Returns null when the app sent nothing usable (which clears context).
 */
export function compactMcpAppModelContext(params: unknown, now = Date.now()): McpAppModelContext | null {
  if (!params || typeof params !== "object" || Array.isArray(params)) return null;
  const rec = params as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof rec.text === "string") parts.push(rec.text);
  if (Array.isArray(rec.content)) {
    for (const item of rec.content.slice(0, 20)) {
      if (item && typeof item === "object" && (item as { type?: unknown }).type === "text") {
        const t = (item as { text?: unknown }).text;
        if (typeof t === "string") parts.push(t);
      }
    }
  }
  let structured: Record<string, unknown> | undefined;
  const sc = rec.structuredContent;
  if (sc && typeof sc === "object" && !Array.isArray(sc)) {
    try {
      const json = JSON.stringify(sc);
      if (json.length <= MODEL_CONTEXT_STRUCTURED_MAX) structured = sc as Record<string, unknown>;
      else parts.push(json.slice(0, MODEL_CONTEXT_STRUCTURED_MAX));
    } catch {}
  }
  const text = parts.join("\n").replace(/\s+\n/g, "\n").trim().slice(0, MODEL_CONTEXT_TEXT_MAX);
  if (!text && !structured) return null;
  return { text, ...(structured ? { structured } : {}), updatedAt: now };
}
