// tsrs preflight: type-check agent-authored scripts BEFORE they execute.
//
// work_code scripts and personal_app worker modules are checked against
// ambient declarations of the APIs they actually receive
// (src/tsrs-preflight-decls.ts) with tsrs, the Rust port of the TypeScript 7
// checker compiled to Wasm (@tsrs/wasm, Apache-2.0).
//
// Gate (env.TSRS_PREFLIGHT):
//   "off"    (default) never loads the checker; zero cost, zero behavior change.
//   "warn"   checks, attaches diagnostics to the tool result, still executes.
//   "strict" checks and refuses to execute/save when there are type errors.
// The gate is always FAIL-OPEN on infrastructure problems: if the Wasm engine
// is unavailable, crashes, or exceeds the time budget, the preflight reports
// status "unavailable" and the script runs exactly as it does today.
//
// The engine is injected. The Worker uses createLoaderTsrsEngine
// (src/tsrs-loader-engine.ts): tsrs.wasm is served from static assets and
// instantiated inside a dedicated Worker Loader isolate, so the 3.0 MB-gzip
// Wasm never enters the main Worker bundle or its 128 MB isolate heap.
// Node tests inject an engine built on the @tsrs/wasm Node entry.

import { MYAX_APP_DTS, WORK_CODE_TOOLS_DTS } from "./tsrs-preflight-decls";

export const TSRS_VERSION = "7.1.0";

export type TsrsPreflightMode = "off" | "warn" | "strict";

export interface TsrsRawDiagnostic {
  fileName?: string;
  pos: number;
  end: number;
  startPosition?: { line: number; character: number };
  code: number;
  category: 0 | 1 | 2 | 3;
  text: string;
  messageChain?: TsrsRawDiagnostic[];
}

export interface TsrsEngineRequest {
  args: string[];
  cwd: string;
  files: Record<string, string>;
}

export interface TsrsEngineResult {
  exitCode: number;
  diagnostics: TsrsRawDiagnostic[];
  stderr?: string;
  memoryBytes?: number;
}

/** Runs one in-memory `tsc --noEmit` invocation with JSON diagnostics. */
export type TsrsEngine = (request: TsrsEngineRequest) => Promise<TsrsEngineResult>;

export interface PreflightDiagnostic {
  /** Path as the author knows it (e.g. "work_code" or "worker.js"). */
  file: string;
  /** 1-based line/column inside the author's own source. */
  line: number;
  column: number;
  code: number;
  category: "error" | "warning" | "suggestion" | "message";
  message: string;
}

export interface PreflightResult {
  status: "skipped" | "passed" | "failed" | "unavailable";
  mode: TsrsPreflightMode;
  /** True when the caller must NOT execute/save (strict mode + errors). */
  blocked: boolean;
  errorCount: number;
  diagnostics: PreflightDiagnostic[];
  durationMs: number;
  engine: string;
  reason?: string;
}

export const TSRS_PREFLIGHT_TIMEOUT_MS = 5_000;
const MAX_DIAGNOSTICS = 20;

export function resolveTsrsPreflightMode(env: unknown): TsrsPreflightMode {
  const raw = (env as { TSRS_PREFLIGHT?: unknown } | null | undefined)?.TSRS_PREFLIGHT;
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (value === "strict") return "strict";
  if (value === "warn" || value === "on" || value === "1" || value === "true") return "warn";
  return "off";
}

// Shared compiler options. JS files are checked with checkJs so TypeScript-only
// syntax (which the Workers runtime cannot execute) is reported as an error,
// while non-strict settings avoid implicit-any noise in untyped agent code.
const BASE_ARGS = [
  "--noEmit",
  "--pretty", "false",
  "--target", "es2022",
  "--module", "esnext",
  "--moduleResolution", "bundler",
  "--lib", "es2022,webworker",
  "--types", "",
  "--allowJs",
  "--checkJs",
  "--resolveJsonModule",
  "--skipLibCheck",
  "--strict", "false",
  "--noErrorTruncation",
];

const WORK_DIR = "/work";
const APP_DIR = "/app";

// The submitted function is placed on its own lines between a fixed header and
// footer, so author line numbers are (checker line - WORK_HEADER_LINES).
const WORK_HEADER = [
  `/// <reference path="./tools.d.ts" />`,
  `/** @type {MyAx.WorkCodeFunction} */`,
  `const __myax_work_code__ = (`,
];
const WORK_HEADER_LINES = WORK_HEADER.length;

export interface PreflightProgram {
  request: TsrsEngineRequest;
  /** Maps checker file names to author-facing file names and line offsets. */
  files: Record<string, { file: string; lineOffset: number }>;
}

export function buildWorkCodeProgram(code: string): PreflightProgram {
  const submitted = code.trim().replace(/;+$/, "");
  const main = [...WORK_HEADER, submitted, `);`, `export {};`, ``].join("\n");
  return {
    request: {
      cwd: WORK_DIR,
      args: [...BASE_ARGS, `${WORK_DIR}/main.js`],
      files: { [`${WORK_DIR}/tools.d.ts`]: WORK_CODE_TOOLS_DTS, [`${WORK_DIR}/main.js`]: main },
    },
    files: { [`${WORK_DIR}/main.js`]: { file: "work_code", lineOffset: WORK_HEADER_LINES } },
  };
}

const APP_CHECKED_EXTENSIONS = [".js", ".mjs", ".json"];
const APP_ENTRY_CANDIDATES = ["worker.js", "src/worker.js", "src/index.js", "index.js"];

export function detectPersonalAppEntry(files: Record<string, string>): string | null {
  return APP_ENTRY_CANDIDATES.find((candidate) => typeof files[candidate] === "string") ?? null;
}

/** Returns null when the app has no worker entry (static apps need no check). */
export function buildPersonalAppProgram(files: Record<string, string>): PreflightProgram | null {
  const entry = detectPersonalAppEntry(files);
  if (!entry) return null;
  const programFiles: Record<string, string> = { [`${APP_DIR}/myax-app.d.ts`]: MYAX_APP_DTS };
  const map: PreflightProgram["files"] = {};
  const roots: string[] = [];
  for (const [path, content] of Object.entries(files)) {
    if (!APP_CHECKED_EXTENSIONS.some((ext) => path.endsWith(ext))) continue;
    const abs = `${APP_DIR}/${path.replace(/^\/+/, "")}`;
    programFiles[abs] = content;
    map[abs] = { file: path, lineOffset: 0 };
    if (!path.endsWith(".json")) roots.push(abs);
  }
  // Mirrors the runtime wrapper: the default export must be a fetch handler
  // or an object with fetch(request, env).
  const entryCheck = `${APP_DIR}/__myax_entry_check__.js`;
  programFiles[entryCheck] = [
    `/// <reference path="./myax-app.d.ts" />`,
    `import userEntry from ${JSON.stringify(`./${entry}`)};`,
    `/** @type {import("myax:app").AppModule} */`,
    `export const __myax_entry__ = userEntry;`,
    ``,
  ].join("\n");
  map[entryCheck] = { file: `${entry} (default export)`, lineOffset: 0 };
  return {
    request: { cwd: APP_DIR, args: [...BASE_ARGS, `${APP_DIR}/myax-app.d.ts`, ...roots, entryCheck], files: programFiles },
    files: map,
  };
}

const CATEGORY = ["warning", "error", "suggestion", "message"] as const;

function flattenMessage(diagnostic: TsrsRawDiagnostic): string {
  const parts = [diagnostic.text];
  const walk = (chain: TsrsRawDiagnostic[] | undefined, depth: number) => {
    for (const next of chain ?? []) {
      parts.push(`${"  ".repeat(depth)}${next.text}`);
      walk(next.messageChain, depth + 1);
    }
  };
  walk(diagnostic.messageChain, 1);
  return parts.join("\n");
}

export function mapDiagnostics(program: PreflightProgram, raw: TsrsRawDiagnostic[]): PreflightDiagnostic[] {
  return raw.map((diagnostic) => {
    const mapped = diagnostic.fileName ? program.files[diagnostic.fileName] : undefined;
    const line0 = diagnostic.startPosition?.line ?? 0;
    const column0 = diagnostic.startPosition?.character ?? 0;
    return {
      file: mapped?.file ?? diagnostic.fileName ?? "<config>",
      line: Math.max(1, line0 - (mapped?.lineOffset ?? 0) + 1),
      column: column0 + 1,
      code: diagnostic.code,
      category: CATEGORY[diagnostic.category] ?? "error",
      message: flattenMessage(diagnostic),
    };
  });
}

export function formatPreflightDiagnostics(diagnostics: PreflightDiagnostic[]): string {
  return diagnostics.map((d) => `${d.file}:${d.line}:${d.column} - ${d.category} TS${d.code}: ${d.message}`).join("\n");
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`tsrs preflight exceeded ${ms}ms`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

export interface RunPreflightOptions {
  mode: TsrsPreflightMode;
  engine: TsrsEngine | null | undefined;
  engineName?: string;
  timeoutMs?: number;
}

export async function runPreflight(program: PreflightProgram | null, options: RunPreflightOptions): Promise<PreflightResult> {
  const engineName = options.engineName ?? (options.engine ? "tsrs-wasm" : "none");
  const base = { mode: options.mode, engine: engineName, blocked: false, errorCount: 0, diagnostics: [] as PreflightDiagnostic[] };
  if (options.mode === "off") return { ...base, status: "skipped", durationMs: 0, reason: "TSRS_PREFLIGHT is off" };
  if (!program) return { ...base, status: "skipped", durationMs: 0, reason: "nothing to check" };
  if (!options.engine) return { ...base, status: "unavailable", durationMs: 0, reason: "tsrs engine unavailable (fail-open)" };
  const started = Date.now();
  let result: TsrsEngineResult;
  try {
    result = await withTimeout(options.engine(program.request), options.timeoutMs ?? TSRS_PREFLIGHT_TIMEOUT_MS);
  } catch (error) {
    return { ...base, status: "unavailable", durationMs: Date.now() - started, reason: `tsrs engine failed (fail-open): ${error instanceof Error ? error.message : String(error)}` };
  }
  const durationMs = Date.now() - started;
  // Exit status 5 is a crash (panic, trap, OOM) in tsrs; never block on it.
  if (result.exitCode === 5 || !Array.isArray(result.diagnostics)) {
    return { ...base, status: "unavailable", durationMs, reason: `tsrs crashed (fail-open): ${(result.stderr ?? "").slice(0, 300)}` };
  }
  const all = mapDiagnostics(program, result.diagnostics);
  const errorCount = all.filter((d) => d.category === "error").length;
  return {
    ...base,
    status: errorCount ? "failed" : "passed",
    blocked: options.mode === "strict" && errorCount > 0,
    errorCount,
    diagnostics: all.slice(0, MAX_DIAGNOSTICS),
    durationMs,
  };
}

// ---- engine wiring --------------------------------------------------------

let engineOverride: { engine: TsrsEngine | null; name: string } | undefined;

/** Tests (and alternative hosts) inject an engine; pass undefined to reset. */
export function setTsrsEngine(engine: TsrsEngine | null | undefined, name = "injected"): void {
  engineOverride = engine === undefined ? undefined : { engine, name };
}

async function resolveEngine(env: unknown): Promise<{ engine: TsrsEngine | null; name: string }> {
  if (engineOverride) return engineOverride;
  try {
    // Lazy: only loaded when the gate is on, never on the "off" path.
    const { createLoaderTsrsEngine } = await import("./tsrs-loader-engine");
    return { engine: createLoaderTsrsEngine(env), name: "worker-loader" };
  } catch {
    return { engine: null, name: "none" };
  }
}

export async function preflightWorkCode(code: string, env: unknown): Promise<PreflightResult> {
  const mode = resolveTsrsPreflightMode(env);
  if (mode === "off") return runPreflight(null, { mode, engine: null });
  const { engine, name } = await resolveEngine(env);
  return runPreflight(buildWorkCodeProgram(code), { mode, engine, engineName: name });
}

export async function preflightPersonalApp(files: Record<string, string>, env: unknown): Promise<PreflightResult> {
  const mode = resolveTsrsPreflightMode(env);
  if (mode === "off") return runPreflight(null, { mode, engine: null });
  const { engine, name } = await resolveEngine(env);
  return runPreflight(buildPersonalAppProgram(files), { mode, engine, engineName: name });
}

/** Compact shape attached to tool results (omitted entirely when skipped). */
export function preflightSummary(result: PreflightResult) {
  if (result.status === "skipped") return undefined;
  return {
    status: result.status,
    mode: result.mode,
    errorCount: result.errorCount,
    durationMs: result.durationMs,
    engine: result.engine,
    ...(result.reason ? { reason: result.reason } : {}),
    ...(result.diagnostics.length ? { diagnostics: formatPreflightDiagnostics(result.diagnostics) } : {}),
  };
}
