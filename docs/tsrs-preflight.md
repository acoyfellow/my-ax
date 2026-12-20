# tsrs preflight for work_code and personal_app

`@tsrs/wasm@7.1.0` (Apache-2.0) is tsrs, a Rust port of the TypeScript 7.1.2
checker compiled to Wasm. My AX can use it to type-check agent-written scripts
**before** they run:

- `work_code`: the async arrow function is checked against
  `types/tsrs-preflight/tools.d.ts` (`{ workspace, machine, page, codemode }`).
- `personal_app` create/update: `worker.js` and its sibling modules are checked
  against `types/tsrs-preflight/myax-app.d.ts`
  (`import { kv, db, html, json, meta } from "myax:app"`), and the default export
  must be a fetch handler.

Scripts are checked as JavaScript with `checkJs` (non-strict), so mistyped
methods, wrong argument types, read-only writes, wrong arity, syntax errors and
TypeScript-only syntax (which the JS executor can't run) are reported with
author-relative `file:line:column`. Return values stay `Promise<any>`, so valid
scripts don't hit false positives.

## Gate

`TSRS_PREFLIGHT` (Worker var):

| value | behavior |
| --- | --- |
| unset / `off` (default) | checker is never loaded; no behavior change |
| `warn` | diagnostics are attached as `preflight` on the tool result; the script still runs or is saved |
| `strict` | type errors stop execution (work_code) or saving (personal_app) |

The gate **always fails open**. If the engine is missing, throws, crashes
(tsrs exit 5) or takes longer than 5 s, the result is `status: "unavailable"`
and the tool behaves exactly as it does today.

## Runtime shape

`tsrs.wasm` is 9.8 MB raw and 3.0 MB gzip. One run peaks at about 112–116 MiB of
linear memory, and 80 MiB of that is shadow stack. For those reasons it is
**not** bundled into the main Worker:

- `scripts/build-vendor.mjs` copies `tsrs.wasm` and `core.js` into
  `public/static/vendor/tsrs/`. That folder is gitignored and served through
  `ASSETS`.
- `src/tsrs-loader-engine.ts` passes both files to `env.LOADER` as
  `{ wasm: ArrayBuffer }` and `{ js }` modules, under the stable isolate id
  `tsrs-preflight-7.1.0`, with `globalOutbound: null`. Workers can't call
  `WebAssembly.compile()` on runtime bytes, but Worker Loader compiles wasm
  modules for the child. The checker therefore gets its own isolate and memory
  budget.
- Node tests use `src/tsrs-node-engine.ts`. Worker code never imports it.

## Measurements (sandbox, Node 22.23, wrangler 4.174)

Bundle size, measured with `wrangler deploy --dry-run` on `dist/my_ax` with containers stripped:

| build | Total Upload | gzip |
| --- | --- | --- |
| before | 31076.77 KiB | 6479.17 KiB |
| after (this design) | 31093.71 KiB | 6484.68 KiB (**+5.51 KiB**) |
| counterfactual: `import "@tsrs/wasm/tsrs.wasm"` in the Worker | 41056.24 KiB | 9437.42 KiB (+2958 KiB, 92% of the 10 MiB paid limit) |

Type-check latency over 20 warm runs:

| engine | work_code p50 / p95 | personal_app p50 / p95 |
| --- | --- | --- |
| in-process `core.runTsc` (what the loader child runs) | ~26 / ~30 ms | ~27 / ~31 ms |
| Node `tsc()` (fresh worker_thread per call) | ~111–165 / ~116–171 ms | ~111–166 / ~119–174 ms |
| local workerd + Worker Loader (`npm run smoke:tsrs-workerd`) | 22–23 / 25–26 ms | — |

## Verify

```sh
npm run test:tsrs-preflight        # unit tests, diagnostics, wiring, p50/p95
npm run build:vendor && npm run smoke:tsrs-workerd   # local workerd, Worker Loader engine
```

## Open risks before enabling in production

- Production memory: about 116 MiB of linear memory in the child isolate is
  close to the 128 MB isolate limit. Local workerd doesn't enforce that limit,
  so a preview deploy has to confirm it, ideally in `warn` mode first.
- Worker Loader isolate reuse and cold start in production are unmeasured.
  Locally, the first request including the cold load took about 0.5–0.7 s.
