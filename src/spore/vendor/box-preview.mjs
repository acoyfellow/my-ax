export const PREVIEW_COMPATIBILITY_DATE = "2026-11-01";
export const CF_PREVIEW_CMD = "npx cf@1.0.0-beta.20 previews deploy";

const SLASH = String.fromCharCode(47);
const URL_SCHEME = "https:" + SLASH + SLASH;
const DEFAULT_ORIGIN = URL_SCHEME + "spore.customer0.dev";
const PREVIEW_HOST = "preview.spore.internal";
const PREVIEW_MAIN_MODULE = "main.js";
const PREVIEW_META_ROUTE = "/__spore/preview.json";
const MAX_EMBED_BYTES = 1_048_576;

const WORKER_ENTRY_CANDIDATES = ["worker.js", "src/worker.js", "src/index.js", "index.js"];
const STATIC_ENTRY_CANDIDATES = ["index.html", "public/index.html"];
const MODULE_EXTENSIONS = [".js", ".mjs", ".json"];

const CONTENT_TYPES = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  ico: "image/x-icon",
  wasm: "application/wasm",
  woff: "font/woff",
  woff2: "font/woff2",
  map: "application/json; charset=utf-8",
};

export function detectPreviewEntrypoint(fileMap) {
  const workspace = normalizeWorkspace(fileMap);
  for (const candidate of WORKER_ENTRY_CANDIDATES) {
    if (workspace.has(candidate)) {return { mode: "worker-js", entryPath: candidate };}
  }
  for (const candidate of STATIC_ENTRY_CANDIDATES) {
    if (workspace.has(candidate)) {return { mode: "static-html", entryPath: candidate };}
  }
  return { mode: "directory", entryPath: null };
}

export function buildPreviewCfConfig(boxName, entryPath) {
  const name = previewWorkerName(boxName);
  const cleanEntry = normalizePath(entryPath);
  const main = isModulePath(cleanEntry) ? cleanEntry : "worker.js";
  return [
    'import { defineConfig } from "cf/config";',
    `import * as entrypoint from ${JSON.stringify(`./${main}`)} with { type: "cf-worker" };`,
    "",
    "export default defineConfig({",
    "  worker: {",
    `    name: ${JSON.stringify(name)},`,
    "    entrypoint,",
    `    compatibilityDate: ${JSON.stringify(PREVIEW_COMPATIBILITY_DATE)},`,
    "    workersDev: true,",
    "    observability: { enabled: true },",
    "  },",
    "});",
    "",
  ].join("\n");
}

export function buildPreviewWorkerSource({ boxName, fileMap, mode, entryPath, origin = DEFAULT_ORIGIN }) {
  const workspace = normalizeWorkspace(fileMap);
  const detected = mode && entryPath ? { mode, entryPath } : detectPreviewEntrypoint(workspace);
  if (detected.mode === "worker-js") {return toText(workspace.get(detected.entryPath));}
  const routes = buildPreviewRoutes({
    workspace,
    mode: detected.mode,
    entryPath: detected.entryPath,
    boxName,
    origin,
  });
  return buildRouteWorkerSource(routes);
}

export function buildBoxPreviewManifest({ boxName, fileMap, origin = DEFAULT_ORIGIN }) {
  const workspace = normalizeWorkspace(fileMap);
  const { mode, entryPath } = detectPreviewEntrypoint(workspace);
  const box = String(boxName || "box");
  const base = trimOrigin(origin);
  return {
    ok: true,
    box,
    mode,
    entryPath,
    previewUrl: `${base}/preview/${box}/`,
    gitCloneUrl: `${base}/git/${box}.git`,
    cfConfigTs: buildPreviewCfConfig(box, entryPath),
    cfPreviewCmd: CF_PREVIEW_CMD,
    zeroContainers: true,
  };
}

export async function serveBoxLivePreview({ env, boxName, fileMap, request, subpath = "/", origin = DEFAULT_ORIGIN }) {
  const workspace = normalizeWorkspace(fileMap);
  const box = String(boxName || "box");
  const { mode, entryPath } = detectPreviewEntrypoint(workspace);
  const previewHeaders = {
    "X-Spore-Preview-Box": box,
    "X-Spore-Preview-Mode": mode,
    "X-Spore-Zero-Containers": "1",
  };
  const loader = env?.LOADER;
  const method = String(request?.method || "GET").toUpperCase();

  if (mode === "worker-js") {
    if (!loader || typeof loader.get !== "function") {
      return previewJson(previewHeaders, 503, {
        ok: false,
        box,
        mode,
        entryPath,
        error: "env.LOADER (worker_loaders) is not bound, so this worker-js preview cannot execute.",
        zeroContainers: true,
      });
    }
    return runWorkerPreviewInLoader({
      loader,
      box,
      workspace,
      entryPath,
      subpath,
      request,
      method,
      previewHeaders,
    });
  }

  const routes = buildPreviewRoutes({ workspace, mode, entryPath, boxName: box, origin });
  return serveRoute({ routes, subpath, method, previewHeaders, box, mode });
}

function buildPreviewRoutes({ workspace, mode, entryPath, boxName, origin }) {
  const routes = {};
  const files = [...workspace.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const ordered = [entryPath, ...files].filter((path, index, all) => {
    return Boolean(path) && workspace.has(path) && all.indexOf(path) === index;
  });
  const entryDir = entryPath && entryPath.endsWith("/index.html") ? entryPath.slice(0, -"/index.html".length) : "";

  routes[PREVIEW_META_ROUTE] = jsonRoute({
    ok: true,
    box: String(boxName || "box"),
    mode,
    entryPath,
    files,
    zeroContainers: true,
  });

  for (const path of ordered) {
    const bytes = workspace.get(path);
    if (bytes.length > MAX_EMBED_BYTES) {continue;}
    const relatives = [path];
    if (entryDir && path.startsWith(entryDir + "/")) {relatives.push(path.slice(entryDir.length + 1));}
    const route = assetRoute(path, bytes);
    for (const relative of relatives) {
      for (const alias of routeAliases(relative)) {
        if (!(alias in routes)) {routes[alias] = route;}
      }
    }
  }

  if (mode === "static-html" && workspace.has(entryPath)) {
    routes["/"] = assetRoute(entryPath, workspace.get(entryPath));
  }
  if (mode === "directory") {
    routes["/"] = htmlRoute(renderDirectoryPreviewHtml({ boxName, workspace, origin }));
  }
  return routes;
}

function serveRoute({ routes, subpath, method, previewHeaders, box, mode }) {
  const key = normalizeRoute(subpath);
  const route = routes[key];
  if (!route) {
    return previewJson(previewHeaders, 404, {
      ok: false,
      box,
      mode,
      error: "Not found in box preview.",
      path: key,
      zeroContainers: true,
    });
  }
  const bytes = fromBase64(route.b64);
  const headers = new Headers(route.headers);
  for (const [name, value] of Object.entries(previewHeaders)) {headers.set(name, value);}
  if (method === "HEAD") {
    headers.set("content-length", String(bytes.length));
    return new Response(null, { status: route.status, headers });
  }
  return new Response(bytes, { status: route.status, headers });
}

async function runWorkerPreviewInLoader({
  loader,
  box,
  workspace,
  entryPath,
  subpath,
  request,
  method,
  previewHeaders,
}) {
  const { mainModule, modules } = buildPreviewModules({ workspace, mode: "worker-js", entryPath });
  const isolateId = `spore-preview-${slugify(box, 24)}-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 6)}`;
  try {
    const worker = loader.get(isolateId, async () => ({
      compatibilityDate: PREVIEW_COMPATIBILITY_DATE,
      mainModule,
      modules,
      globalOutbound: null,
    }));
    const entrypoint = worker.getEntrypoint();
    const headers = new Headers();
    const inbound = request?.headers;
    if (inbound) {
      const source = inbound instanceof Headers ? inbound : new Headers(inbound);
      source.forEach((value, name) => {
        headers.set(name, value);
      });
    }
    for (const [name, value] of Object.entries(previewHeaders)) {headers.set(name, value);}

    let body;
    if (method !== "GET" && method !== "HEAD" && request && typeof request.arrayBuffer === "function") {
      body = await request.arrayBuffer();
    }

    const forwarded = new Request(URL_SCHEME + PREVIEW_HOST + normalizeRoute(subpath), {
      method,
      headers,
      body,
    });
    const response = await entrypoint.fetch(forwarded);
    return mergePreviewHeaders(response, previewHeaders);
  } catch (error) {
    return previewJson(previewHeaders, 502, {
      ok: false,
      box,
      mode: "worker-js",
      entryPath,
      isolateId,
      error: String(error?.message || error),
      zeroContainers: true,
    });
  }
}

function buildPreviewModules({ workspace, mode, entryPath }) {
  if (mode === "worker-js") {
    const modules = {};
    for (const [path, bytes] of workspace) {
      if (isModulePath(path)) {modules[path] = toText(bytes);}
    }
    modules[entryPath] = toText(workspace.get(entryPath));
    return { mainModule: entryPath, modules };
  }
  const routes = buildPreviewRoutes({ workspace, mode, entryPath, boxName: "box", origin: DEFAULT_ORIGIN });
  return { mainModule: PREVIEW_MAIN_MODULE, modules: { [PREVIEW_MAIN_MODULE]: buildRouteWorkerSource(routes) } };
}

function buildRouteWorkerSource(routes) {
  return [
    `const ROUTES = ${JSON.stringify(routes)};`,
    "",
    "function decodeBase64(value) {",
    "  const binary = atob(value);",
    "  const bytes = new Uint8Array(binary.length);",
    "  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);",
    "  return bytes;",
    "}",
    "",
    "function routeKey(pathname) {",
    '  const segments = String(pathname || "/").split("/").filter((part) => part.length > 0);',
    '  return "/" + segments.join("/");',
    "}",
    "",
    "export default {",
    "  async fetch(request) {",
    "    const url = new URL(request.url);",
    "    const key = routeKey(url.pathname);",
    "    const route = ROUTES[key];",
    "    if (!route) {",
    '      return new Response(JSON.stringify({ ok: false, error: "Not found in box preview.", path: key }), {',
    "        status: 404,",
    '        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },',
    "      });",
    "    }",
    "    const headers = new Headers(route.headers);",
    '    if (request.method === "HEAD") {',
    '      headers.set("content-length", String(atob(route.b64).length));',
    "      return new Response(null, { status: route.status, headers });",
    "    }",
    "    return new Response(decodeBase64(route.b64), { status: route.status, headers });",
    "  },",
    "};",
    "",
  ].join("\n");
}

function renderDirectoryPreviewHtml({ boxName, workspace, origin }) {
  const box = String(boxName || "box");
  const base = trimOrigin(origin);
  const cloneUrl = `${base}/git/${box}.git`;
  const previewUrl = `${base}/preview/${box}/`;
  const files = [...workspace.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const rows = files
    .map((path) => {
      const size = workspace.get(path).length;
      return `<tr><td><code>${escapeHtml(path)}</code></td><td class="n">${size} B</td><td class="n">${escapeHtml(
        contentTypeFor(path)
      )}</td></tr>`;
    })
    .join("");
  const body = files.length === 0 ? `<tr><td colspan="3" class="muted">This box workspace is empty.</td></tr>` : rows;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>spore preview · ${escapeHtml(box)}</title>
<style>
:root { color-scheme: dark; }
body { margin: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; background: #070b08; color: #ecfdf2; }
main { max-width: 840px; margin: 0 auto; padding: 40px 20px 64px; }
h1 { font-size: 20px; margin: 0 0 8px; }
p { color: #8aa391; font-size: 13px; line-height: 1.6; }
.badges { display: flex; gap: 8px; flex-wrap: wrap; margin: 16px 0 24px; }
.badge { border: 1px solid #1e3024; background: #0b120d; padding: 4px 8px; font-size: 11px; color: #84ff4e; }
table { width: 100%; border-collapse: collapse; font-size: 12px; }
th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid #16241b; }
th { color: #8aa391; font-weight: 500; }
td.n { text-align: right; color: #8aa391; white-space: nowrap; }
code { background: #122017; padding: 2px 5px; color: #d7ffe4; }
pre { background: #0b120d; border: 1px solid #1e3024; padding: 12px; overflow-x: auto; font-size: 12px; color: #d7ffe4; }
.muted { color: #8aa391; }
h2 { font-size: 12px; text-transform: uppercase; letter-spacing: .08em; color: #8aa391; margin: 28px 0 8px; }
</style>
</head>
<body>
<main>
<h1>spore box preview · ${escapeHtml(box)}</h1>
<p>This workspace has no <code>worker.js</code> and no <code>index.html</code>, so spore renders the box directory. Everything runs with zero Cloudflare Containers.</p>
<div class="badges">
<span class="badge">mode: directory</span>
<span class="badge">zero containers</span>
<span class="badge">${files.length} file${files.length === 1 ? "" : "s"}</span>
</div>
<table><thead><tr><th>path</th><th class="n">size</th><th class="n">type</th></tr></thead><tbody>${body}</tbody></table>
<h2>clone this box</h2>
<pre>git clone ${escapeHtml(cloneUrl)}</pre>
<h2>deploy this preview yourself</h2>
<pre>${escapeHtml(CF_PREVIEW_CMD)}</pre>
<p>spore emits a typed <code>cloudflare.config.ts</code> for this box, so the same preview ships to your own Cloudflare account.</p>
<h2>live preview url</h2>
<pre>${escapeHtml(previewUrl)}</pre>
</main>
</body>
</html>
`;
}

function assetRoute(path, bytes) {
  return {
    status: 200,
    headers: { "content-type": contentTypeFor(path), "cache-control": "no-store" },
    b64: toBase64(bytes),
  };
}

function htmlRoute(html) {
  return {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
    b64: toBase64(new TextEncoder().encode(html)),
  };
}

function jsonRoute(value) {
  return {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    b64: toBase64(new TextEncoder().encode(JSON.stringify(value))),
  };
}

function previewJson(previewHeaders, status, value) {
  const headers = new Headers({ "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  for (const [name, headerValue] of Object.entries(previewHeaders)) {headers.set(name, headerValue);}
  return new Response(JSON.stringify(value), { status, headers });
}

function mergePreviewHeaders(response, previewHeaders) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(previewHeaders)) {headers.set(name, value);}
  if (!headers.has("cache-control")) {headers.set("cache-control", "no-store");}
  const status = response.status;
  const hasBody = status !== 204 && status !== 304 && response.body !== null;
  return new Response(hasBody ? response.body : null, { status, statusText: response.statusText, headers });
}

function routeAliases(path) {
  const aliases = new Set(["/" + path]);
  if (path === "index.html" || path.endsWith("/index.html")) {
    const dir = path === "index.html" ? "" : path.slice(0, -"/index.html".length);
    aliases.add(dir ? "/" + dir : "/");
    aliases.add(dir ? "/" + dir + "/" : "/");
  }
  if (path.endsWith(".html")) {aliases.add("/" + path.slice(0, -".html".length));}
  return [...aliases];
}

function normalizeRoute(subpath) {
  const clean = normalizePath(subpath);
  return "/" + clean;
}

function normalizePath(path) {
  const segments = [];
  for (const raw of String(path === undefined || path === null ? "" : path).split("/")) {
    const segment = raw.trim();
    if (!segment || segment === "." || segment === "..") {continue;}
    segments.push(segment);
  }
  return segments.join("/");
}

function normalizeWorkspace(fileMap) {
  const workspace = new Map();
  if (fileMap instanceof Map) {
    for (const [path, content] of fileMap) {
      const key = normalizePath(path);
      if (key) {workspace.set(key, toBytes(content));}
    }
    return workspace;
  }
  if (fileMap && typeof fileMap === "object") {
    for (const path of Object.keys(fileMap)) {
      const key = normalizePath(path);
      if (key) {workspace.set(key, toBytes(fileMap[path]));}
    }
  }
  return workspace;
}

function toBytes(value) {
  if (value instanceof Uint8Array) {return value;}
  if (value instanceof ArrayBuffer) {return new Uint8Array(value);}
  if (ArrayBuffer.isView(value)) {return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);}
  if (typeof value === "string") {return new TextEncoder().encode(value);}
  if (value === undefined || value === null) {return new Uint8Array(0);}
  return new TextEncoder().encode(String(value));
}

function toText(bytes) {
  return new TextDecoder().decode(bytes || new Uint8Array(0));
}

function toBase64(bytes) {
  let binary = "";
  const chunk = 0x80_00;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

function fromBase64(value) {
  const binary = atob(String(value || ""));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) {bytes[index] = binary.charCodeAt(index);}
  return bytes;
}

function contentTypeFor(path) {
  const lower = String(path).toLowerCase();
  const dot = lower.lastIndexOf(".");
  const extension = dot >= 0 ? lower.slice(dot + 1) : "";
  return CONTENT_TYPES[extension] || "application/octet-stream";
}

function isModulePath(path) {
  const lower = String(path).toLowerCase();
  return MODULE_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

function trimOrigin(origin) {
  let value = String(origin === undefined || origin === null ? "" : origin).trim();
  while (value.endsWith(SLASH)) {value = value.slice(0, -1);}
  return value || DEFAULT_ORIGIN;
}

function previewWorkerName(boxName) {
  return `spore-preview-${slugify(boxName, 48)}`;
}

function slugify(value, max) {
  const out = [];
  let pendingDash = false;
  for (const character of String(value === undefined || value === null ? "" : value).toLowerCase()) {
    const isAlphaNumeric = (character >= "a" && character <= "z") || (character >= "0" && character <= "9");
    if (isAlphaNumeric) {
      out.push(character);
      pendingDash = false;
    } else if (!pendingDash && out.length > 0) {
      out.push("-");
      pendingDash = true;
    }
  }
  let slug = out.join("");
  while (slug.endsWith("-")) {slug = slug.slice(0, -1);}
  return slug.slice(0, max) || "box";
}

function escapeHtml(value) {
  return String(value === undefined || value === null ? "" : value)
    .split("&")
    .join("&amp;")
    .split("<")
    .join("&lt;")
    .split(">")
    .join("&gt;")
    .split('"')
    .join("&quot;")
    .split("'")
    .join("&#39;");
}
