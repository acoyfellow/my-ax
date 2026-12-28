import { artifactMonogram, artifactPwaIconSvg, artifactShortName } from "./artifact-pwa";
import { isTransientD1Error, readD1 } from "./d1-read";
import { LIVE_PAGE_HOST_JS, LIVE_PAGE_SANDBOX } from "./live-page";
import { detectPreviewEntrypoint, PREVIEW_COMPATIBILITY_DATE, serveBoxLivePreview } from "./spore/vendor/box-preview.mjs";
import type { Env } from "./types";

export const PERSONAL_APP_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const STATE_OPS_HEADER = "x-myax-app-state-ops";
const MAX_APP_FILES = 40;
const MAX_APP_TOTAL_BYTES = 1_500_000;
const MAX_KV_KEYS = 500;
const MAX_KV_VALUE_BYTES = 262_144;
// All saved state reaches the app as one env string, and the runtime refuses to start
// an app whose env is over 1,048,576 bytes. The rest is room for the app's own details.
const MAX_APP_STATE_BYTES = 1_000_000;
const ENV_TOO_LARGE_RE = /env size .* exceeds the maximum/i;
const MAX_WRITE_ATTEMPTS = 5;
const WORKER_ENTRY_CANDIDATES = ["worker.js", "src/worker.js", "src/index.js", "index.js"];
const MODULE_EXTENSIONS = [".js", ".mjs", ".json"];

export class PersonalAppError extends Error {
  constructor(readonly status: 400 | 413, message: string) {
    super(message);
    this.name = "PersonalAppError";
  }
}

class StateChangedError extends Error {}

export function personalAppErrorStatus(error: unknown): 400 | 413 | 500 | 503 {
  if (error instanceof PersonalAppError) return error.status;
  return error instanceof StateChangedError || isTransientD1Error(error) ? 503 : 500;
}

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
    throw new PersonalAppError(400, "App slug must be 1-63 lowercase letters, digits, or hyphens (starting with a letter or digit).");
  }
  return slug;
}

export function normalizeAppFilePath(raw: string): string {
  const cleaned = raw.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "").trim();
  if (!cleaned || cleaned.includes("\0") || cleaned.length > 240) {
    throw new PersonalAppError(400, `Invalid app file path: "${raw}"`);
  }
  const parts = cleaned.split("/");
  if (parts.some((seg) => !seg || seg === "." || seg === "..")) {
    throw new PersonalAppError(400, `Unsafe app file path: "${raw}"`);
  }
  return parts.join("/");
}

export function sanitizeAppFiles(input: Record<string, string>): Record<string, string> {
  const entries = Object.entries(input);
  if (entries.length === 0) throw new PersonalAppError(400, "At least one file (e.g. worker.js or index.html) is required.");
  if (entries.length > MAX_APP_FILES) throw new PersonalAppError(400, `Personal app supports at most ${MAX_APP_FILES} files.`);
  const out: Record<string, string> = {};
  let totalBytes = 0;
  for (const [rawPath, content] of entries) {
    const cleanPath = normalizeAppFilePath(rawPath);
    if (typeof content !== "string") throw new PersonalAppError(400, `File "${cleanPath}" content must be a string.`);
    totalBytes += new TextEncoder().encode(content).byteLength;
    if (totalBytes > MAX_APP_TOTAL_BYTES) {
      throw new PersonalAppError(400, `Personal app total size exceeds ${Math.round(MAX_APP_TOTAL_BYTES / 1024)} KB limit.`);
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
  const row = await readD1("personal_app", () => db
    .prepare("SELECT * FROM personal_apps WHERE owner_email = ? AND slug = ?")
    .bind(owner, slug)
    .first<PersonalAppRow>());
  if (!row) return null;
  const kvCountRow = await readD1("personal_app_kv_count", () => db
    .prepare("SELECT COUNT(*) AS cnt FROM personal_app_kv WHERE owner_email = ? AND app_slug = ?")
    .bind(owner, slug)
    .first<{ cnt: number }>());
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

  const saveApp = db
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
    .bind(owner, slug, title, description, input.sourceSessionId ?? null, filesJson, detected.mode, now, now);

  const seedOps: PersonalAppStateOp[] = input.seedData && typeof input.seedData === "object"
    ? Object.entries(input.seedData).map(([key, value]) => ({ op: "put", key, value }))
    : [];
  if (seedOps.length > 0) await applyPersonalAppStateOps(db, owner, slug, seedOps, [saveApp]);
  else await saveApp.run();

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
  const rows = await readD1("personal_app_state", () => db
    .prepare("SELECT key, value_json FROM personal_app_kv WHERE owner_email = ? AND app_slug = ? ORDER BY key ASC LIMIT ?")
    .bind(owner, slug, MAX_KV_KEYS)
    .all<{ key: string; value_json: string }>());
  const state: Record<string, unknown> = {};
  for (const row of rows.results ?? []) state[row.key] = parseStoredValue(row.value_json);
  return state;
}

function parseStoredValue(valueJson: string): unknown {
  try {
    return JSON.parse(valueJson);
  } catch {
    return valueJson;
  }
}

// Text cut from a wide string stays 2 bytes per character inside V8 even when nothing
// wide is left in it. Decoding it afresh gives the 1-byte form that the env limit counts.
function compactString(text: string): string {
  return new TextDecoder().decode(new TextEncoder().encode(text));
}

// The runtime stores a string at 1 byte per character, or 2 for the whole string once
// it holds any character above U+00FF. Escaping those characters stops one emoji from
// doubling the size of everything else; text that is mostly wide is cheaper left as is.
export function encodePersonalAppState(state: Record<string, unknown>): { text: string; bytes: number } {
  const raw = JSON.stringify(state);
  const escaped = raw.replace(/[^\u0000-\u00ff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return escaped === raw || escaped.length <= raw.length * 2
    ? { text: compactString(escaped), bytes: escaped.length }
    : { text: raw, bytes: raw.length * 2 };
}

const STATE_VERSION_SQL = "SELECT COUNT(*) || '|' || COALESCE(SUM(LENGTH(key) + LENGTH(value_json)), 0) || '|' || COALESCE(MAX(updated_at), '') AS version FROM personal_app_kv WHERE owner_email = ? AND app_slug = ?";
// Fails, and so rolls back the whole batch, when another write got in after the size check.
const UNCHANGED_SQL = `SELECT json(CASE WHEN (${STATE_VERSION_SQL}) = ? THEN '1' ELSE 'changed' END)`;

type StateWrite = { key: string; valueJson: string | null };

function toStateWrites(ops: readonly PersonalAppStateOp[]): StateWrite[] {
  const writes: StateWrite[] = [];
  for (const op of ops.slice(0, 200)) {
    const key = typeof op.key === "string" ? op.key.trim().slice(0, 200) : "";
    if (!key) continue;
    if (op.op === "del") {
      writes.push({ key, valueJson: null });
      continue;
    }
    const valueJson = JSON.stringify(op.value === undefined ? null : op.value);
    if (new TextEncoder().encode(valueJson).byteLength > MAX_KV_VALUE_BYTES) {
      throw new PersonalAppError(413, `App KV value for "${key}" exceeds ${Math.round(MAX_KV_VALUE_BYTES / 1024)} KB limit.`);
    }
    writes.push({ key, valueJson });
  }
  return writes;
}

/** Applies every op, or none. `alongside` statements commit in the same transaction. */
export async function applyPersonalAppStateOps(
  db: D1Database,
  ownerEmail: string,
  rawSlug: string,
  ops: readonly PersonalAppStateOp[],
  alongside: readonly D1PreparedStatement[] = [],
): Promise<number> {
  const slug = normalizePersonalAppSlug(rawSlug);
  const owner = ownerEmail.toLowerCase();
  const writes = toStateWrites(ops);
  if (writes.length === 0 && alongside.length === 0) return 0;
  const now = new Date().toISOString();
  const statements = [
    ...alongside,
    ...writes.map((write) => write.valueJson === null
      ? db.prepare("DELETE FROM personal_app_kv WHERE owner_email = ? AND app_slug = ? AND key = ?").bind(owner, slug, write.key)
      : db.prepare(
        `INSERT INTO personal_app_kv (owner_email, app_slug, key, value_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (owner_email, app_slug, key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at`,
      ).bind(owner, slug, write.key, write.valueJson, now)),
  ];
  if (writes.every((write) => write.valueJson === null)) {
    await db.batch(statements);
    return writes.length;
  }

  for (let attempt = 1; ; attempt += 1) {
    const version = await assertStateFits(db, owner, slug, writes);
    try {
      await db.batch([db.prepare(UNCHANGED_SQL).bind(owner, slug, version), ...statements]);
      return writes.length;
    } catch (error) {
      if (!/malformed JSON/i.test(error instanceof Error ? error.message : String(error))) throw error;
      if (attempt >= MAX_WRITE_ATTEMPTS) throw new StateChangedError("This app is saving from several places at once. Nothing was saved. Try again.");
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 50 * attempt));
    }
  }
}

async function assertStateFits(db: D1Database, owner: string, slug: string, writes: readonly StateWrite[]): Promise<string> {
  // Version first: a write landing between these reads then fails the batch, never slips by.
  const version = await readD1("personal_app_state_version", () => db.prepare(STATE_VERSION_SQL).bind(owner, slug).first<{ version: string }>());
  const state = await readPersonalAppKv(db, owner, slug);
  const before = encodePersonalAppState(state).bytes;
  for (const write of writes) {
    if (write.valueJson === null) delete state[write.key];
    else state[write.key] = JSON.parse(write.valueJson);
  }
  const after = encodePersonalAppState(state).bytes;
  if (after > MAX_APP_STATE_BYTES && after >= before) {
    throw new PersonalAppError(
      413,
      `This app's saved data is full: this change would bring it to ${Math.ceil(after / 1000).toLocaleString("en-US")} KB and the limit is ${(MAX_APP_STATE_BYTES / 1000).toLocaleString("en-US")} KB. Nothing was saved. Delete some data and try again.`,
    );
  }
  return version?.version ?? "";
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
      __MYAX_APP_STATE__: encodePersonalAppState(currentKv).text,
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
    const message = error instanceof Error ? error.message : String(error);
    if (ENV_TOO_LARGE_RE.test(message)) {
      return Response.json(
        { ok: false, slug: app.slug, error: "This app has too much saved data to start. Ask My AX to delete some of its saved data, then reload." },
        { status: 507 },
      );
    }
    return Response.json({ ok: false, slug: app.slug, error: message }, { status: 502 });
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
      const status = personalAppErrorStatus(error);
      const message = error instanceof Error ? error.message : String(error);
      return Response.json(
        { ok: false, slug: app.slug, error: status === 413 ? message : `Failed to persist app state: ${message}` },
        { status, headers: status === 503 ? { "retry-after": "5" } : {} },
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
  <iframe class="pwa-frame" src="${liveUrl}" title="${title}" sandbox="${LIVE_PAGE_SANDBOX}" allowfullscreen referrerpolicy="no-referrer"></iframe>
  <script>${boot}</script>
</body>
</html>`;
}
