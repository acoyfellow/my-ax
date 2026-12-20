// Worker-side tsrs engine: runs @tsrs/wasm inside a dedicated Worker Loader
// isolate instead of the main Worker.
//
// Why not `import wasm from "@tsrs/wasm/tsrs.wasm"` in the main Worker?
//   * tsrs.wasm is 9.8 MB raw / 3.0 MB gzip. Bundling it (even behind a lazy
//     dynamic import, which still ships in the same upload) would take the main
//     Worker from ~6.3 MiB to ~9.2 MiB gzip, right under the 10 MiB limit.
//   * One tsrs run peaks at ~112 MiB of linear memory (80 MiB shadow stack
//     included), which cannot share the main isolate's 128 MB heap.
//   * Workers forbid WebAssembly.compile() of runtime bytes, but Worker Loader
//     accepts `{ wasm: ArrayBuffer }` modules and compiles them for the child.
//
// So: scripts/build-vendor.mjs copies tsrs.wasm + core.js into
// public/static/vendor/tsrs/ (gitignored, served via ASSETS), and this engine
// hands them to env.LOADER under a stable, version-pinned isolate id so warm
// isolates reuse the compiled module. The child has globalOutbound: null.

import type { TsrsEngine, TsrsEngineRequest, TsrsEngineResult } from "./tsrs-preflight";
import { TSRS_VERSION } from "./tsrs-preflight";

export const TSRS_ASSET_BASE = "https://assets.local/static/vendor/tsrs";
const COMPATIBILITY_DATE = "2026-04-21";

type AssetsBinding = { fetch(input: Request | string): Promise<Response> };
type LoaderBinding = {
  get(id: string, factory: () => Promise<{
    compatibilityDate: string;
    mainModule: string;
    modules: Record<string, string | { js?: string; wasm?: ArrayBuffer }>;
    globalOutbound: null;
  }>): { getEntrypoint(): { fetch(request: Request): Promise<Response> } };
};

// Child isolate entry. runTsc instantiates synchronously from the
// pre-compiled module the loader provides.
export const TSRS_CHILD_MAIN = `
import { makeRequest, memoryFileSystem, parseReply, runTsc } from "./core.js";
import tsrsModule from "./tsrs.wasm";
const decoder = new TextDecoder();
export default {
  async fetch(request) {
    const { args, cwd, files } = await request.json();
    const memory = memoryFileSystem(files);
    const err = [];
    const run = runTsc(tsrsModule, makeRequest(args, { cwd, json: true }), memory, { env: {}, stdout() {}, stderr: (c) => err.push(decoder.decode(c, { stream: true })) });
    return Response.json({ exitCode: run.exitCode, diagnostics: run.exitCode === 5 ? null : parseReply(run.reply), stderr: err.join(""), memoryBytes: run.memoryBytes });
  }
};
`;

let assetsPromise: Promise<{ core: string; wasm: ArrayBuffer }> | undefined;

function loadAssets(assets: AssetsBinding) {
  assetsPromise ??= (async () => {
    const [core, wasm] = await Promise.all([
      assets.fetch(`${TSRS_ASSET_BASE}/core.js`),
      assets.fetch(`${TSRS_ASSET_BASE}/tsrs.wasm`),
    ]);
    if (!core.ok || !wasm.ok) throw new Error(`tsrs assets missing (core ${core.status}, wasm ${wasm.status}); run npm run build:vendor`);
    return { core: await core.text(), wasm: await wasm.arrayBuffer() };
  })();
  assetsPromise.catch(() => { assetsPromise = undefined; });
  return assetsPromise;
}

export function createLoaderTsrsEngine(env: unknown): TsrsEngine | null {
  const bindings = env as { LOADER?: LoaderBinding; ASSETS?: AssetsBinding } | null | undefined;
  const loader = bindings?.LOADER;
  const assets = bindings?.ASSETS;
  if (!loader || typeof loader.get !== "function" || !assets || typeof assets.fetch !== "function") return null;
  return async (request: TsrsEngineRequest): Promise<TsrsEngineResult> => {
    const worker = loader.get(`tsrs-preflight-${TSRS_VERSION}`, async () => {
      const { core, wasm } = await loadAssets(assets);
      return {
        compatibilityDate: COMPATIBILITY_DATE,
        mainModule: "main.js",
        modules: { "main.js": { js: TSRS_CHILD_MAIN }, "core.js": { js: core }, "tsrs.wasm": { wasm } },
        globalOutbound: null,
      };
    });
    const response = await worker.getEntrypoint().fetch(new Request("https://tsrs.preflight/check", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    }));
    if (!response.ok) throw new Error(`tsrs isolate returned ${response.status}`);
    return await response.json() as TsrsEngineResult;
  };
}
