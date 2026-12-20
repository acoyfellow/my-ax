// Node-only tsrs engine for tests and local tooling. Never imported by Worker
// code (the Worker uses src/tsrs-loader-engine.ts), so @tsrs/wasm's Node entry
// (worker_threads + fs) cannot leak into the Worker bundle.
import type { TsrsEngine } from "./tsrs-preflight";

export async function createNodeTsrsEngine(): Promise<TsrsEngine> {
  const { tsc } = await import("@tsrs/wasm");
  return async (request) => {
    const result = await tsc(request.args, { cwd: request.cwd, files: request.files, diagnostics: "json" });
    return {
      exitCode: result.exitCode,
      diagnostics: (result.diagnostics ?? []) as never,
      stderr: result.stderr,
      memoryBytes: result.memoryBytes,
    };
  };
}

/**
 * Same-thread engine over @tsrs/wasm/core, mirroring exactly what the Worker
 * Loader child isolate runs (TSRS_CHILD_MAIN). No per-call worker_thread spawn,
 * so it measures the checker cost the Worker path pays.
 */
export async function createInProcessTsrsEngine(): Promise<TsrsEngine> {
  const [{ readFile }, core] = await Promise.all([import("node:fs/promises"), import("@tsrs/wasm/core")]);
  const bytes = await readFile(new URL(import.meta.resolve("@tsrs/wasm/tsrs.wasm")));
  const module = new WebAssembly.Module(bytes);
  return async (request) => {
    const err: string[] = [];
    const decoder = new TextDecoder();
    const run = core.runTsc(module, core.makeRequest(request.args, { cwd: request.cwd, json: true }), core.memoryFileSystem(request.files), {
      env: {},
      stdout() {},
      stderr: (chunk) => { err.push(decoder.decode(chunk, { stream: true })); },
    });
    return {
      exitCode: run.exitCode,
      diagnostics: (run.exitCode === 5 ? [] : core.parseReply(run.reply)) as never,
      stderr: err.join(""),
      memoryBytes: run.memoryBytes,
    };
  };
}
