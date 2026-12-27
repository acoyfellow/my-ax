import { artifactMonogram, artifactPwaIconSvg, artifactShortName } from "./artifact-pwa";
import { LIVE_PAGE_HOST_JS, LIVE_PAGE_SANDBOX } from "./live-page";
import { detectPreviewEntrypoint, PREVIEW_COMPATIBILITY_DATE, serveBoxLivePreview } from "./spore/vendor/box-preview.mjs";
import type { Env } from "./types";

export const PERSONAL_APP_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const STATE_OPS_HEADER = "x-myax-app-state-ops";
const MAX_APP_FILES = 40;
const MAX_APP_TOTAL_BYTES = 1_500_000;
const MAX_KV_KEYS = 500;
const MAX_KV_VALUE_BYTES = 262_144;
const WORKER_ENTRY_CANDIDATES = ["worker.js", "src/worker.js", "src/index.js", "index.js"];
const MODULE_EXTENSIONS = [".js", ".mjs", ".json"];

export type PersonalAppRow = {
  owner_email: string;
  slug: string;
  title: string;
  description: string;
  source_session_id: string | null;
  files_json: string;
  entry_mode: string;
  created_at: string;
  updated_at: string;
};

export type PersonalAppSummary = {
  slug: string;
  title: string;
  description: string;
  entryMode: string;
  liveUrl: string;
  pwaUrl: string;
  fileCount: number;
  kvKeyCount: number;
  sourceSessionId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PersonalAppRecord = PersonalAppSummary & {
  files: Record<string, string>;
};

export type PersonalAppStateOp =
  | { op: "put"; key: string; value: unknown }
  | { op: "del"; key: string };

export function normalizePersonalAppSlug(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);
  if (!PERSONAL_APP_SLUG_RE.test(slug)) {
    throw new Error("App slug must be 1-63 lowercase letters, digits, or hyphens (starting with a letter or digit).");
  }
  return slug;
}

export function normalizeAppFilePath(raw: string): string {
  const cleaned = raw.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "").trim();
  if (!cleaned || cleaned.includes("\0") || cleaned.length > 240) {
    throw new Error(`Invalid app file path: "${raw}"`);
  }
  const parts = cleaned.split("/");
  if (parts.some((seg) => !seg || seg === "." || seg === "..")) {
    throw new Error(`Unsafe app file path: "${raw}"`);
  }
  return parts.join("/");
}

export function sanitizeAppFiles(input: Record<string, string>): Record<string, string> {
  const entries = Object.entries(input);
  if (entries.length === 0) throw new Error("At least one file (e.g. worker.js or index.html) is required.");
  if (entries.length > MAX_APP_FILES) throw new Error(`Personal app supports at most ${MAX_APP_FILES} files.`);
  const out: Record<string, string> = {};
  let totalBytes = 0;
  for (const [rawPath, content] of entries) {
    const cleanPath = normalizeAppFilePath(rawPath);
    if (typeof content !== "string") throw new Error(`File "${cleanPath}" content must be a string.`);
    totalBytes += new TextEncoder().encode(content).byteLength;
    if (totalBytes > MAX_APP_TOTAL_BYTES) {
      throw new Error(`Personal app total size exceeds ${Math.round(MAX_APP_TOTAL_BYTES / 1024)} KB limit.`);
    }
    out[cleanPath] = content;
  }
  return out;
}

function parseFilesJson(raw: string): Record<string, string> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function personalAppLiveUrl(slug: string): string {
  return `/p/${encodeURIComponent(slug)}/live/`;
}

export function personalAppPwaUrl(slug: string): string {
  return `/p/${encodeURIComponent(slug)}`;
}

export function filesToByteMap(files: Record<string, string>): Map<string, Uint8Array> {
  const encoder = new TextEncoder();
  const map = new Map<string, Uint8Array>();
  for (const [path, text] of Object.entries(files)) {
    map.set(path, encoder.encode(text));
  }
  return map;
}

export async function listPersonalApps(db: D1Database, ownerEmail: string): Promise<PersonalAppSummary[]> {
  const owner = ownerEmail.toLowerCase();
  const rows = await db
    .prepare(
      `SELECT a.*, COALESCE(k.cnt, 0) AS kv_count
       FROM personal_apps a
       LEFT JOIN (
         SELECT app_slug, COUNT(*) AS cnt FROM personal_app_kv WHERE owner_email = ? GROUP BY app_slug
       ) k ON k.app_slug = a.slug
       WHERE a.owner_email = ?
       ORDER BY a.updated_at DESC`,
    )
    .bind(owner, owner)
    .all<PersonalAppRow & { kv_count: number }>();

  return (rows.results ?? []).map((row) => {
    const files = parseFilesJson(row.files_json);
    return {
      slug: row.slug,
      title: row.title,
      description: row.description,
      entryMode: row.entry_mode,
      liveUrl: personalAppLiveUrl(row.slug),
      pwaUrl: personalAppPwaUrl(row.slug),
      fileCount: Object.keys(files).length,
      kvKeyCount: Number(row.kv_count ?? 0),
      sourceSessionId: row.source_session_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  });
}

export async function getPersonalApp(db: D1Database, ownerEmail: string, rawSlug: string): Promise<PersonalAppRecord | null> {
  const slug = normalizePersonalAppSlug(rawSlug);
  const owner = ownerEmail.toLowerCase();
  const row = await db
    .prepare("SELECT * FROM personal_apps WHERE owner_email = ? AND slug = ?")
    .bind(owner, slug)
    .first<PersonalAppRow>();
  if (!row) return null;
  const kvCountRow = await db
    .prepare("SELECT COUNT(*) AS cnt FROM personal_app_kv WHERE owner_email = ? AND app_slug = ?")
    .bind(owner, slug)
    .first<{ cnt: number }>();
  const files = parseFilesJson(row.files_json);
  return {
    slug: row.slug,
    title: row.title,
    description: row.description,
    entryMode: row.entry_mode,
    liveUrl: personalAppLiveUrl(row.slug),
    pwaUrl: personalAppPwaUrl(row.slug),
    fileCount: Object.keys(files).length,
    kvKeyCount: Number(kvCountRow?.cnt ?? 0),
    sourceSessionId: row.source_session_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    files,
  };
}

export async function upsertPersonalApp(
  db: D1Database,
  ownerEmail: string,
  input: {
    slug: string;
    title: string;
    description?: string;
    files: Record<string, string>;
    sourceSessionId?: string | null;
    seedData?: Record<string, unknown>;
  },
): Promise<PersonalAppRecord> {
  const owner = ownerEmail.toLowerCase();
  const slug = normalizePersonalAppSlug(input.slug);
  const title = input.title.trim().slice(0, 120) || slug;
  const description = (input.description ?? "").trim().slice(0, 500);
  const cleanFiles = sanitizeAppFiles(input.files);
  const detected = detectPreviewEntrypoint(filesToByteMap(cleanFiles));
  const now = new Date().toISOString();
  const filesJson = JSON.stringify(cleanFiles);

  await db
    .prepare(
      `INSERT INTO personal_apps (owner_email, slug, title, description, source_session_id, files_json, entry_mode, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (owner_email, slug) DO UPDATE SET
         title = excluded.title,
         description = excluded.description,
         source_session_id = COALESCE(excluded.source_session_id, personal_apps.source_session_id),
         files_json = excluded.files_json,
         entry_mode = excluded.entry_mode,
         updated_at = excluded.updated_at`,
    )
    .bind(owner, slug, title, description, input.sourceSessionId ?? null, filesJson, detected.mode, now, now)
    .run();

  if (input.seedData && typeof input.seedData === "object") {
    const ops: PersonalAppStateOp[] = Object.entries(input.seedData).map(([key, value]) => ({
      op: "put",
      key,
      value,
    }));
    await applyPersonalAppStateOps(db, owner, slug, ops);
  }

  const saved = await getPersonalApp(db, owner, slug);
  if (!saved) throw new Error("Failed to read back saved personal app");
  return saved;
}

export async function deletePersonalApp(db: D1Database, ownerEmail: string, rawSlug: string): Promise<boolean> {
  const slug = normalizePersonalAppSlug(rawSlug);
  const owner = ownerEmail.toLowerCase();
  const existing = await db
    .prepare("SELECT slug FROM personal_apps WHERE owner_email = ? AND slug = ?")
    .bind(owner, slug)
    .first<{ slug: string }>();
  if (!existing) return false;
  await db.prepare("DELETE FROM personal_app_kv WHERE owner_email = ? AND app_slug = ?").bind(owner, slug).run();
  await db.prepare("DELETE FROM personal_apps WHERE owner_email = ? AND slug = ?").bind(owner, slug).run();
  return true;
}

export async function readPersonalAppKv(db: D1Database, ownerEmail: string, rawSlug: string): Promise<Record<string, unknown>> {
  const slug = normalizePersonalAppSlug(rawSlug);
  const owner = ownerEmail.toLowerCase();
  const rows = await db
    .prepare("SELECT key, value_json FROM personal_app_kv WHERE owner_email = ? AND app_slug = ? ORDER BY key ASC LIMIT ?")
    .bind(owner, slug, MAX_KV_KEYS)
    .all<{ key: string; value_json: string }>();
  const state: Record<string, unknown> = {};
  for (const row of rows.results ?? []) {
    try {
      state[row.key] = JSON.parse(row.value_json);
    } catch {
      state[row.key] = row.value_json;
    }
  }
  return state;
}

export async function applyPersonalAppStateOps(
  db: D1Database,
  ownerEmail: string,
  rawSlug: string,
  ops: readonly PersonalAppStateOp[],
): Promise<number> {
  if (ops.length === 0) return 0;
  const slug = normalizePersonalAppSlug(rawSlug);
  const owner = ownerEmail.toLowerCase();
  const now = new Date().toISOString();
  let applied = 0;

  for (const op of ops.slice(0, 200)) {
    const key = typeof op.key === "string" ? op.key.trim().slice(0, 200) : "";
    if (!key) continue;
    if (op.op === "del") {
      await db
        .prepare("DELETE FROM personal_app_kv WHERE owner_email = ? AND app_slug = ? AND key = ?")
        .bind(owner, slug, key)
        .run();
      applied++;
      continue;
    }
    const serialized = JSON.stringify(op.value === undefined ? null : op.value);
    if (new TextEncoder().encode(serialized).byteLength > MAX_KV_VALUE_BYTES) {
      throw new Error(`App KV value for "${key}" exceeds ${Math.round(MAX_KV_VALUE_BYTES / 1024)} KB limit.`);
    }
    await db
      .prepare(
        `INSERT INTO personal_app_kv (owner_email, app_slug, key, value_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (owner_email, app_slug, key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at`,
      )
      .bind(owner, slug, key, serialized, now)
      .run();
    applied++;
  }
  return applied;
}

function buildMyAxAppSdkModule(): string {
  return `
let __state = {};
let __meta = { slug: "", title: "", basePath: "/", appPath: "/" };
let __ops = [];

export function __initMyAxApp(env) {
  __ops = [];
  try {
    __state = env && typeof env.__MYAX_APP_STATE__ === "string" ? JSON.parse(env.__MYAX_APP_STATE__) : {};
  } catch {
    __state = {};
  }
  try {
    __meta = env && typeof env.__MYAX_APP_META__ === "string" ? JSON.parse(env.__MYAX_APP_META__) : __meta;
  } catch {}
}

export function __drainMyAxStateOps() {
  const drained = __ops;
  __ops = [];
  return drained;
}

export const meta = new Proxy({}, {
  get(_, prop) { return __meta[prop]; }
});

export const kv = {
  async get(key) {
    const k = String(key ?? "");
    return Object.prototype.hasOwnProperty.call(__state, k) ? structuredClone(__state[k]) : null;
  },
  async put(key, value) {
    const k = String(key ?? "").trim();
    if (!k) throw new Error("kv.put requires a non-empty key");
    __state[k] = structuredClone(value);
    __ops.push({ op: "put", key: k, value: __state[k] });
  },
  async delete(key) {
    const k = String(key ?? "").trim();
    if (!k) return;
    delete __state[k];
    __ops.push({ op: "del", key: k });
  },
  async list(prefix = "") {
    const p = String(prefix ?? "");
    return Object.keys(__state).filter((k) => k.startsWith(p)).sort();
  },
  async all() {
    return structuredClone(__state);
  }
};

export function collection(name) {
  const key = "col:" + String(name ?? "items").trim();
  const readAll = async () => {
    const raw = await kv.get(key);
    return Array.isArray(raw) ? raw : [];
  };
  return {
    async list() {
      return readAll();
    },
    async get(id) {
      const items = await readAll();
      return items.find((item) => item && item.id === id) ?? null;
    },
    async insert(doc) {
      const items = await readAll();
      const now = new Date().toISOString();
      const record = {
        ...(doc && typeof doc === "object" ? doc : {}),
        id: doc && typeof doc.id === "string" && doc.id ? doc.id : crypto.randomUUID(),
        createdAt: now,
        updatedAt: now
      };
      items.push(record);
      await kv.put(key, items);
      return record;
    },
    async update(id, patch) {
      const items = await readAll();
      const idx = items.findIndex((item) => item && item.id === id);
      if (idx < 0) return null;
      const updated = {
        ...items[idx],
        ...(patch && typeof patch === "object" ? patch : {}),
        id,
        updatedAt: new Date().toISOString()
      };
      items[idx] = updated;
      await kv.put(key, items);
      return updated;
    },
    async remove(id) {
      const items = await readAll();
      const next = items.filter((item) => !item || item.id !== id);
      if (next.length === items.length) return false;
      await kv.put(key, next);
      return true;
    }
  };
}

export const db = { collection };

function injectBaseHref(markup, basePath) {
  if (!basePath || /<base\\b/i.test(markup)) return markup;
  const tag = '<base href="' + basePath.replace(/"/g, "&quot;") + '">';
  if (/<head\\b[^>]*>/i.test(markup)) {
    return markup.replace(/<head\\b[^>]*>/i, (m) => m + tag);
  }
  return tag + markup;
}

export function html(markup, init = {}) {
  const headers = new Headers(init.headers || {});
  if (!headers.has("content-type")) headers.set("content-type", "text/html; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new Response(injectBaseHref(String(markup ?? ""), __meta.basePath || "/"), { ...init, headers });
}

export function json(data, init = {}) {
  const headers = new Headers(init.headers || {});
  if (!headers.has("content-type")) headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new Response(JSON.stringify(data), { ...init, headers });
}
`;
}

function buildWrapperMainModule(entryPath: string): string {
  const importPath = entryPath.startsWith("./") ? entryPath : `./${entryPath}`;
  return `
import userEntry from ${JSON.stringify(importPath)};
import { __initMyAxApp, __drainMyAxStateOps, kv, db, html, json, meta } from "myax:app";

export default {
  async fetch(request, env, ctx) {
    __initMyAxApp(env);
    const appEnv = { kv, db, html, json, meta };
    const handler = typeof userEntry === "function" ? userEntry : userEntry && typeof userEntry.fetch === "function" ? userEntry.fetch.bind(userEntry) : null;
    if (!handler) {
      return new Response(JSON.stringify({ ok: false, error: "Personal app worker must export default { async fetch(request, env) }" }), {
        status: 500,
        headers: { "content-type": "application/json; charset=utf-8" }
      });
    }
    const response = await handler(request, appEnv, ctx);
    const ops = __drainMyAxStateOps();
    if (ops.length === 0) return response;
    const headers = new Headers(response.headers);
    headers.set(${JSON.stringify(STATE_OPS_HEADER)}, JSON.stringify(ops));
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
};
`;
}

function detectWorkerEntry(files: Record<string, string>): string | null {
  for (const candidate of WORKER_ENTRY_CANDIDATES) {
    if (typeof files[candidate] === "string") return candidate;
  }
  return null;
}

function injectStaticBaseHref(markup: string, basePath: string): string {
  if (/<base\b/i.test(markup)) return markup;
  const tag = `<base href="${basePath.replace(/"/g, "&quot;")}">`;
  if (/<head\b[^>]*>/i.test(markup)) {
    return markup.replace(/<head\b[^>]*>/i, (m) => m + tag);
  }
  return tag + markup;
}

type LoaderBinding = {
  get: (
    id: string,
    factory: () => Promise<{
      compatibilityDate: string;
      mainModule: string;
      modules: Record<string, string | { js?: string; text?: string; json?: unknown }>;
      env?: Record<string, unknown>;
      globalOutbound: null;
    }>,
  ) => {
    getEntrypoint: () => {
      fetch: (request: Request) => Promise<Response>;
    };
  };
};

export async function servePersonalAppLive(params: {
  env: Env;
  ownerEmail: string;
  app: PersonalAppRecord;
  request: Request;
  subpath: string;
  origin: string;
}): Promise<Response> {
  const { env, ownerEmail, app, request, subpath, origin } = params;
  const basePath = personalAppLiveUrl(app.slug);
  const appPath = personalAppPwaUrl(app.slug);
  const workerEntry = detectWorkerEntry(app.files);

  if (!workerEntry) {
    const res = await serveBoxLivePreview({
      env,
      boxName: app.slug,
      fileMap: filesToByteMap(app.files),
      request,
      subpath,
      origin,
    });
    const contentType = res.headers.get("content-type") ?? "";
    const headers = new Headers(res.headers);
    headers.set("X-Personal-App-Slug", app.slug);
    headers.set("Referrer-Policy", "no-referrer");
    if (contentType.includes("text/html")) {
      const body = injectStaticBaseHref(await res.text(), basePath);
      headers.delete("content-length");
      return new Response(body, { status: res.status, headers });
    }
    return new Response(res.body, { status: res.status, headers });
  }

  const loader = (env as unknown as { LOADER?: LoaderBinding }).LOADER;
  if (!loader || typeof loader.get !== "function") {
    return Response.json(
      { ok: false, error: "env.LOADER (worker_loaders) is not bound, so full-stack personal apps cannot execute." },
      { status: 503 },
    );
  }

  const currentKv = await readPersonalAppKv(env.DB, ownerEmail, app.slug);
  const modules: Record<string, string | { js?: string; text?: string; json?: unknown }> = {
    "__myax_entry__.js": buildWrapperMainModule(workerEntry),
    "myax:app": { js: buildMyAxAppSdkModule() },
  };

  for (const [path, content] of Object.entries(app.files)) {
    if (path.endsWith(".json")) {
      try {
        modules[path] = { json: JSON.parse(content) };
      } catch {
        modules[path] = { text: content };
      }
    } else if (MODULE_EXTENSIONS.some((ext) => path.endsWith(ext))) {
      modules[path] = content;
    } else {
      modules[path] = { text: content };
    }
  }

  const isolateId = `personal-app-${app.slug}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const worker = loader.get(isolateId, async () => ({
    compatibilityDate: PREVIEW_COMPATIBILITY_DATE,
    mainModule: "__myax_entry__.js",
    modules,
    env: {
      __MYAX_APP_STATE__: JSON.stringify(currentKv),
      __MYAX_APP_META__: JSON.stringify({
        slug: app.slug,
        title: app.title,
        basePath,
        appPath,
        origin,
      }),
    },
    globalOutbound: null,
  }));

  const entrypoint = worker.getEntrypoint();
  const reqUrl = new URL(request.url);
  const normalizedSubpath = subpath.startsWith("/") ? subpath : `/${subpath}`;
  const forwardedUrl = `https://app.myax.internal${normalizedSubpath}${reqUrl.search}`;
  const method = request.method.toUpperCase();
  const body = method !== "GET" && method !== "HEAD" ? await request.arrayBuffer() : undefined;
  const forwardHeaders = new Headers();
  const contentType = request.headers.get("content-type");
  const accept = request.headers.get("accept");
  if (contentType) forwardHeaders.set("content-type", contentType);
  if (accept) forwardHeaders.set("accept", accept);
  forwardHeaders.set("x-personal-app-slug", app.slug);

  let rawResponse: Response;
  try {
    rawResponse = await entrypoint.fetch(new Request(forwardedUrl, { method, headers: forwardHeaders, body }));
  } catch (error) {
    return Response.json(
      { ok: false, slug: app.slug, error: error instanceof Error ? error.message : String(error) },
      { status: 502 },
    );
  }

  const headers = new Headers(rawResponse.headers);
  const rawOps = headers.get(STATE_OPS_HEADER);
  headers.delete(STATE_OPS_HEADER);
  headers.set("X-Personal-App-Slug", app.slug);
  headers.set("X-Spore-Zero-Containers", "1");
  headers.set("Referrer-Policy", "no-referrer");

  if (rawOps) {
    try {
      const ops = JSON.parse(rawOps) as PersonalAppStateOp[];
      if (Array.isArray(ops) && ops.length > 0) {
        await applyPersonalAppStateOps(env.DB, ownerEmail, app.slug, ops);
      }
    } catch (error) {
      return Response.json(
        { ok: false, slug: app.slug, error: `Failed to persist app state: ${error instanceof Error ? error.message : String(error)}` },
        { status: 500 },
      );
    }
  }

  return new Response(rawResponse.body, {
    status: rawResponse.status,
    statusText: rawResponse.statusText,
    headers,
  });
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch);
}

export function personalAppWebManifest(input: { slug: string; title: string; description?: string; origin: string }) {
  const origin = input.origin.replace(/\/+$/, "");
  const appPath = personalAppPwaUrl(input.slug);
  const title = input.title.trim() || input.slug;
  return {
    id: appPath,
    name: title,
    short_name: artifactShortName(title),
    description: input.description?.trim() || `${title} — Personal App on My AX`,
    start_url: `${origin}${appPath}`,
    scope: `${origin}${appPath}`,
    display: "standalone",
    display_override: ["window-controls-overlay", "standalone", "minimal-ui"],
    orientation: "any",
    background_color: "#0b1118",
    theme_color: "#0b1118",
    launch_handler: { client_mode: "focus-existing" },
    icons: [
      { src: `${origin}${appPath}/icon.svg`, sizes: "any", type: "image/svg+xml", purpose: "any" },
      { src: `${origin}/static/brand/icon-192.png`, sizes: "192x192", type: "image/png", purpose: "any" },
      { src: `${origin}/static/brand/icon-512.png`, sizes: "512x512", type: "image/png", purpose: "any" },
      { src: `${origin}/static/brand/icon-maskable-192.png`, sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: `${origin}/static/brand/icon-maskable-512.png`, sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}

export function personalAppIconSvg(slug: string, title: string): string {
  return artifactPwaIconSvg(`personal-app:${slug}`, title || slug);
}

export function personalAppPwaHtml(input: { slug: string; title: string }): string {
  const appPath = personalAppPwaUrl(input.slug);
  const liveUrl = personalAppLiveUrl(input.slug);
  const title = escapeHtml(input.title.trim() || input.slug);
  const shortTitle = escapeHtml(artifactShortName(input.title.trim() || input.slug));
  const monogram = escapeHtml(artifactMonogram(input.title.trim() || input.slug));
  const boot = `(function(){
  var bar=document.getElementById('pwa-bar');
  var installBtn=document.getElementById('pwa-install');
  var dismissBtn=document.getElementById('pwa-dismiss');
  var help=document.getElementById('pwa-help');
  var helpText=document.getElementById('pwa-help-text');
  var copyBtn=document.getElementById('pwa-copy');
  var deferred=null;
  var standalone=(window.matchMedia&&window.matchMedia('(display-mode: standalone)').matches)||window.navigator.standalone===true;
  if(standalone&&bar){bar.hidden=true;}
  if('serviceWorker' in navigator){navigator.serviceWorker.register('/sw.js',{scope:'/',updateViaCache:'none'}).catch(function(){});}
  window.addEventListener('beforeinstallprompt',function(e){e.preventDefault();deferred=e;if(installBtn)installBtn.textContent='Install app';});
  window.addEventListener('appinstalled',function(){deferred=null;if(bar)bar.hidden=true;if(help)help.hidden=true;});
  if(installBtn){installBtn.addEventListener('click',function(){
    if(deferred){deferred.prompt();deferred.userChoice.finally(function(){deferred=null;});return;}
    if(!help||!helpText)return;
    var ua=navigator.userAgent||'';
    var ios=/iPad|iPhone|iPod/.test(ua)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
    helpText.textContent=ios?'In Safari: tap Share, then "Add to Home Screen".':'In Safari on Mac: File -> Add to Dock. In Chrome/Edge: open the menu and pick "Install page as app".';
    help.hidden=!help.hidden;
  });}
  if(dismissBtn&&bar){dismissBtn.addEventListener('click',function(){bar.hidden=true;if(help)help.hidden=true;});}
  if(copyBtn){copyBtn.addEventListener('click',function(){if(navigator.clipboard){navigator.clipboard.writeText(location.href).then(function(){copyBtn.textContent='Copied';setTimeout(function(){copyBtn.textContent='Copy link';},1500);}).catch(function(){});}});}
})();`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${title}</title>
<meta name="application-name" content="${shortTitle}">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="${shortTitle}">
<meta name="theme-color" content="#0b1118">
<link rel="manifest" href="${appPath}/manifest.webmanifest">
<link rel="icon" type="image/svg+xml" href="${appPath}/icon.svg">
<link rel="apple-touch-icon" href="/static/brand/apple-touch-icon.png">
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #0b1118; color: #f1f5f9; font-family: system-ui, -apple-system, sans-serif; }
  body { display: flex; flex-direction: column; overflow: hidden; }
  .pwa-bar { display: flex; align-items: center; gap: 0.5rem; padding: 0.5rem 0.75rem; background: #111827; border-bottom: 1px solid rgba(255,255,255,0.08); font-size: 0.8125rem; }
  .pwa-bar[hidden], .pwa-help[hidden] { display: none; }
  .pwa-badge { display: inline-grid; place-items: center; width: 1.5rem; height: 1.5rem; border-radius: 0.375rem; background: #1f2937; font-size: 0.6875rem; font-weight: 700; color: #f8fafc; }
  .pwa-title { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-right: auto; }
  .pwa-btn { appearance: none; border: 1px solid rgba(255,255,255,0.14); background: rgba(255,255,255,0.06); color: #f8fafc; border-radius: 0.4rem; padding: 0.3rem 0.6rem; font-size: 0.75rem; font-weight: 500; cursor: pointer; text-decoration: none; }
  .pwa-btn:hover { background: rgba(255,255,255,0.12); }
  .pwa-btn--primary { background: #f6821f; border-color: #f6821f; color: #fff; }
  .pwa-help { padding: 0.5rem 0.75rem; background: #172033; border-bottom: 1px solid rgba(255,255,255,0.08); font-size: 0.75rem; color: #cbd5e1; }
  .pwa-frame { flex: 1 1 auto; width: 100%; height: 100%; border: 0; background: #0b1118; }
</style>
<script>${LIVE_PAGE_HOST_JS}</script>
</head>
<body>
  <header id="pwa-bar" class="pwa-bar">
    <span class="pwa-badge">${monogram}</span>
    <span class="pwa-title">${title}</span>
    <button id="pwa-install" class="pwa-btn pwa-btn--primary" type="button">Add to Home Screen</button>
    <button id="pwa-copy" class="pwa-btn" type="button">Copy link</button>
    <a class="pwa-btn" href="/">My AX</a>
    <button id="pwa-dismiss" class="pwa-btn" type="button" aria-label="Hide install bar">&times;</button>
  </header>
  <div id="pwa-help" class="pwa-help" hidden><span id="pwa-help-text"></span></div>
  <iframe class="pwa-frame" src="${liveUrl}" title="${title}" sandbox="${LIVE_PAGE_SANDBOX}" referrerpolicy="no-referrer"></iframe>
  <script>${boot}</script>
</body>
</html>`;
}
