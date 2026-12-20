import { buildWorkCodeProgram, buildPersonalAppProgram, runPreflight } from "../../src/tsrs-preflight";
import { createLoaderTsrsEngine } from "../../src/tsrs-loader-engine";
export default { async fetch(req: Request, env: any) {
  const engine = createLoaderTsrsEngine(env);
  const out: any = {};
  const t0 = Date.now();
  out.broken = await runPreflight(buildWorkCodeProgram(`async ({ workspace }) => { await workspace.exce({command:"ls"}); }`), { mode: "strict", engine, engineName: "worker-loader" });
  out.coldMs = Date.now() - t0;
  out.valid = await runPreflight(buildPersonalAppProgram({"worker.js": `import { json } from "myax:app"; export default { fetch() { return json({ok:true}); } };`}), { mode: "strict", engine, engineName: "worker-loader" });
  const times: number[] = [];
  for (let i = 0; i < 20; i++) { const r = await runPreflight(buildWorkCodeProgram(`async ({ workspace }) => workspace.read({ path: "a" })`), { mode: "strict", engine }); times.push(r.durationMs); if (r.status !== "passed") out.warmFail = r; }
  times.sort((a,b)=>a-b); out.warm = { p50: times[9], p95: times[18], max: times[19] };
  return Response.json(out);
} };
