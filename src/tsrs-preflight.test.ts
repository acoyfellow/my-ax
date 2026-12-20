import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { createInProcessTsrsEngine, createNodeTsrsEngine } from "./tsrs-node-engine";
import { MYAX_APP_DTS, WORK_CODE_TOOLS_DTS } from "./tsrs-preflight-decls";
import {
  buildPersonalAppProgram,
  buildWorkCodeProgram,
  preflightPersonalApp,
  preflightWorkCode,
  resolveTsrsPreflightMode,
  runPreflight,
  setTsrsEngine,
  type TsrsEngine,
} from "./tsrs-preflight";
import { PAGE_WORK_METHODS, WORKSPACE_METHODS } from "./work-tools-catalog";

const VALID_WORK_CODE = `async ({ workspace, machine, page, codemode }) => {
  const file = await workspace.read({ path: "notes.txt" });
  await workspace.write({ path: "copy.txt", content: file.content.toUpperCase() });
  const listing = await workspace.exec("ls -la");
  const proc = await workspace.process_start({ command: "sleep 1", cwd: "/home/user" });
  await workspace.process_status({ processId: String(proc.processId) });
  const tools = await codemode.search("workspace");
  await codemode.run("workspace.list", { path: "." });
  if (machine) await machine.shell({ command: "uname -a" });
  if (page) await page.notify({ text: "done" });
  return { listing, tools, length: file.content.length };
}`;

// Three real mistakes an agent makes: typo'd method and wrong primitive types.
const BROKEN_WORK_CODE = `async ({ workspace }) => {
  const out = await workspace.exce({ command: "ls" });
  await workspace.preview_open({ port: "8080" });
  await workspace.read({ path: 42 });
  return out;
}`;

// TypeScript-only syntax the JS executor cannot run. Like tsc, syntactic
// diagnostics short-circuit the semantic pass, so this is checked separately.
const TS_SYNTAX_WORK_CODE = `async ({ workspace }) => {
  const n: number = 1;
  return n;
}`;

const VALID_APP = {
  "worker.js": `import { kv, db, html, json, meta } from "myax:app";
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const todos = db.collection("todos");
    if (url.pathname === "/api/todos" && request.method === "POST") {
      const body = await request.json();
      const todo = await todos.insert({ title: String(body.title ?? ""), done: false });
      await kv.put("last", todo.id);
      return json(todo, { status: 201 });
    }
    if (url.pathname === "/api/todos") return json(await todos.list());
    const count = (await kv.list("col:")).length;
    return html("<!doctype html><h1>" + meta.title + " (" + count + ")</h1>");
  }
};
`,
  "index.html": "<!doctype html><p>static</p>",
  "config.json": `{"theme":"dark"}`,
};

const BROKEN_APP = {
  "worker.js": `import { kv, db, json, meta } from "myax:app";
export default {
  async fetch(request) {
    const todos = db.collection("todos");
    await todos.insrt({ title: "x" });
    const last = await kv.gett("last");
    meta.slug = "renamed";
    return json();
  }
};
`,
};

const MISSING_FETCH_APP = {
  "worker.js": `export default { async handle(request) { return new Response("hi"); } };\n`,
};

let engine: TsrsEngine;

before(async () => {
  engine = await createNodeTsrsEngine();
  setTsrsEngine(engine, "node-test");
});
after(() => setTsrsEngine(undefined));

const STRICT = { TSRS_PREFLIGHT: "strict" };
const WARN = { TSRS_PREFLIGHT: "warn" };

describe("tsrs preflight gate", () => {
  it("defaults to off and never touches the engine", async () => {
    assert.equal(resolveTsrsPreflightMode({}), "off");
    assert.equal(resolveTsrsPreflightMode(undefined), "off");
    assert.equal(resolveTsrsPreflightMode({ TSRS_PREFLIGHT: "warn" }), "warn");
    assert.equal(resolveTsrsPreflightMode({ TSRS_PREFLIGHT: " STRICT " }), "strict");
    let called = 0;
    setTsrsEngine(async () => { called++; throw new Error("must not run"); }, "spy");
    try {
      const result = await preflightWorkCode(BROKEN_WORK_CODE, {});
      assert.equal(result.status, "skipped");
      assert.equal(result.blocked, false);
      assert.equal(called, 0);
    } finally {
      setTsrsEngine(engine, "node-test");
    }
  });

  it("fails open when the engine is unavailable, throws, times out, or crashes", async () => {
    const program = buildWorkCodeProgram(BROKEN_WORK_CODE);
    const unavailable = await runPreflight(program, { mode: "strict", engine: null });
    assert.equal(unavailable.status, "unavailable");
    assert.equal(unavailable.blocked, false);
    const throws = await runPreflight(program, { mode: "strict", engine: async () => { throw new Error("wasm load failed"); } });
    assert.equal(throws.status, "unavailable");
    assert.equal(throws.blocked, false);
    assert.match(throws.reason ?? "", /wasm load failed/);
    const slow = await runPreflight(program, { mode: "strict", timeoutMs: 20, engine: () => new Promise(() => {}) });
    assert.equal(slow.status, "unavailable");
    assert.equal(slow.blocked, false);
    const crashed = await runPreflight(program, { mode: "strict", engine: async () => ({ exitCode: 5, diagnostics: [], stderr: "RuntimeError: unreachable" }) });
    assert.equal(crashed.status, "unavailable");
    assert.equal(crashed.blocked, false);
  });
});

describe("tsrs preflight: work_code", () => {
  it("valid work_code passes with 0 errors", async () => {
    const result = await preflightWorkCode(VALID_WORK_CODE, STRICT);
    assert.deepEqual(result.diagnostics, [], JSON.stringify(result.diagnostics, null, 2));
    assert.equal(result.status, "passed");
    assert.equal(result.errorCount, 0);
    assert.equal(result.blocked, false);
  });

  it("broken work_code reports exact TypeScript diagnostics at author positions before execution", async () => {
    const result = await preflightWorkCode(BROKEN_WORK_CODE, STRICT);
    assert.equal(result.status, "failed");
    assert.equal(result.blocked, true);
    assert.equal(result.errorCount, 3);
    assert.deepEqual(
      result.diagnostics.map((d) => `${d.file}:${d.line}:${d.column} TS${d.code} ${d.message}`),
      [
        "work_code:2:31 TS2339 Property 'exce' does not exist on type 'Workspace'.",
        "work_code:3:34 TS2322 Type 'string' is not assignable to type 'number'.",
        "work_code:4:26 TS2322 Type 'number' is not assignable to type 'string'.",
      ],
    );
  });

  it("TypeScript-only syntax in a JS work_code script is caught", async () => {
    const result = await preflightWorkCode(TS_SYNTAX_WORK_CODE, STRICT);
    assert.equal(result.blocked, true);
    assert.deepEqual(
      result.diagnostics.map((d) => `${d.file}:${d.line}:${d.column} TS${d.code} ${d.message}`),
      ["work_code:2:12 TS8010 Type annotations can only be used in TypeScript files."],
    );
  });

  it("warn mode reports but does not block", async () => {
    const result = await preflightWorkCode(BROKEN_WORK_CODE, WARN);
    assert.equal(result.status, "failed");
    assert.equal(result.errorCount, 3);
    assert.equal(result.blocked, false);
  });

  it("syntax errors are caught", async () => {
    const result = await preflightWorkCode(`async ({ workspace }) => { await workspace.read({ path: "a" } }`, STRICT);
    assert.equal(result.status, "failed");
    assert.ok(result.diagnostics.some((d) => d.code === 1005), JSON.stringify(result.diagnostics));
  });
});

describe("tsrs preflight: personal_app", () => {
  it("valid personal_app passes with 0 errors", async () => {
    const result = await preflightPersonalApp(VALID_APP, STRICT);
    assert.deepEqual(result.diagnostics, [], JSON.stringify(result.diagnostics, null, 2));
    assert.equal(result.status, "passed");
    assert.equal(result.errorCount, 0);
  });

  it("broken personal_app reports exact TypeScript diagnostics before load", async () => {
    const result = await preflightPersonalApp(BROKEN_APP, STRICT);
    assert.equal(result.status, "failed");
    assert.equal(result.blocked, true);
    assert.deepEqual(
      result.diagnostics.map((d) => `${d.file}:${d.line}:${d.column} TS${d.code} ${d.message}`),
      [
        "worker.js:5:17 TS2551 Property 'insrt' does not exist on type 'Collection'. Did you mean 'insert'?",
        "worker.js:6:27 TS2551 Property 'gett' does not exist on type 'Kv'. Did you mean 'get'?",
        "worker.js:7:10 TS2540 Cannot assign to 'slug' because it is a read-only property.",
        "worker.js:8:12 TS2554 Expected 1-2 arguments, but got 0.",
      ],
    );
  });

  it("missing fetch handler on the default export is caught", async () => {
    const result = await preflightPersonalApp(MISSING_FETCH_APP, STRICT);
    assert.equal(result.status, "failed");
    assert.equal(result.diagnostics[0]?.file, "worker.js (default export)");
    assert.equal(result.diagnostics[0]?.code, 2322);
  });

  it("static apps without a worker entry are skipped", async () => {
    assert.equal(buildPersonalAppProgram({ "index.html": "<p>hi</p>" }), null);
    const result = await preflightPersonalApp({ "index.html": "<p>hi</p>" }, STRICT);
    assert.equal(result.status, "skipped");
  });
});

describe("tsrs preflight: declarations", () => {
  it("checked-in .d.ts files mirror the runtime declarations byte-for-byte", () => {
    assert.equal(readFileSync(new URL("../types/tsrs-preflight/tools.d.ts", import.meta.url), "utf8"), WORK_CODE_TOOLS_DTS);
    assert.equal(readFileSync(new URL("../types/tsrs-preflight/myax-app.d.ts", import.meta.url), "utf8"), MYAX_APP_DTS);
  });

  it("tools.d.ts declares every workspace and page method the dispatcher exposes", () => {
    for (const method of WORKSPACE_METHODS) assert.match(WORK_CODE_TOOLS_DTS, new RegExp(`\\n    ${method.name}\\(`), `workspace.${method.name}`);
    for (const method of PAGE_WORK_METHODS) assert.match(WORK_CODE_TOOLS_DTS, new RegExp(`\\n    ${method.name}\\(`), `page.${method.name}`);
  });
});

describe("tsrs preflight: latency", () => {
  it("measures p50/p95 type-check latency across 20 runs", async () => {
    const percentile = (values: number[], p: number) => {
      const sorted = [...values].sort((a, b) => a - b);
      return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
    };
    const sample = async (label: string, run: () => Promise<unknown>) => {
      await run(); // warm: compiles the Wasm module once per process
      const times: number[] = [];
      for (let i = 0; i < 20; i++) {
        const t = performance.now();
        await run();
        times.push(performance.now() - t);
      }
      const p50 = percentile(times, 50);
      const p95 = percentile(times, 95);
      console.log(`[tsrs-latency] ${label}: n=20 p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms min=${Math.min(...times).toFixed(1)}ms max=${Math.max(...times).toFixed(1)}ms`);
      return { p50, p95 };
    };
    // Node public API: fresh worker_thread (256 MB stack) per call.
    const work = await sample("work_code (node tsc, worker_thread per call)", () => runPreflight(buildWorkCodeProgram(VALID_WORK_CODE), { mode: "strict", engine }));
    const app = await sample("personal_app (node tsc, worker_thread per call)", () => runPreflight(buildPersonalAppProgram(VALID_APP), { mode: "strict", engine }));
    // Same-thread core.runTsc: what the Worker Loader child isolate executes.
    const inProcess = await createInProcessTsrsEngine();
    const workIn = await sample("work_code (in-process core.runTsc)", () => runPreflight(buildWorkCodeProgram(VALID_WORK_CODE), { mode: "strict", engine: inProcess }));
    const appIn = await sample("personal_app (in-process core.runTsc)", () => runPreflight(buildPersonalAppProgram(VALID_APP), { mode: "strict", engine: inProcess }));
    const parity = await runPreflight(buildWorkCodeProgram(BROKEN_WORK_CODE), { mode: "strict", engine: inProcess });
    assert.equal(parity.errorCount, 3, "in-process engine reports the same diagnostics");
    // Generous ceiling well under the 5s fail-open budget; real numbers are logged above.
    for (const r of [work, app, workIn, appIn]) assert.ok(r.p95 < 2_000);
  });
});

describe("tsrs preflight: tool wiring", () => {
  it("work_code strict mode refuses to execute a mistyped script (never reaches the executor)", async () => {
    const { executeWorkCode } = await import("./work-tools");
    // No LOADER/DB bindings: reaching execution would throw, so a clean
    // structured refusal proves the preflight ran first.
    const result = await executeWorkCode(BROKEN_WORK_CODE, { env: STRICT } as never) as { ok: boolean; error?: string; preflight?: { status: string; errorCount: number; diagnostics?: string } };
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /not executed: tsrs preflight found 3 TypeScript error/);
    assert.equal(result.preflight?.status, "failed");
    assert.match(result.preflight?.diagnostics ?? "", /work_code:2:31 - error TS2339: Property 'exce' does not exist on type 'Workspace'/);
  });

  it("personal_app strict mode refuses to save a mistyped worker (never touches D1)", async () => {
    const { PERSONAL_APP_TOOL } = await import("./personal-apps-tool");
    const raw = await PERSONAL_APP_TOOL.execute(
      { action: "create", slug: "broken-app", files: BROKEN_APP },
      { env: STRICT, identity: { email: "owner@example.com" }, sessionId: "s1" } as never,
    );
    const result = JSON.parse(raw) as { ok: boolean; error?: string; preflight?: { errorCount: number; diagnostics?: string } };
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /not saved: tsrs preflight found 4 TypeScript error/);
    assert.match(result.preflight?.diagnostics ?? "", /worker\.js:6:27 - error TS2551: Property 'gett' does not exist on type 'Kv'/);
  });
});
