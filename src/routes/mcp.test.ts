import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { AppEnv } from "../app-env";

test("the retired voice endpoint behaves like any unknown API path", async () => {
  // Exercise the real Worker router without requiring a frontend build.
  const assets = new Map([
    ["bundles.generated", "export const bundles = {}"],
    ["docs-content.generated", "export const DOC_PAGES = [], DOC_PAGE_BY_SLUG = new Map()"],
    ["artifact-svelte-runtime.generated", "export const ARTIFACT_SVELTE_IMPORT_MAP = {}, ARTIFACT_SVELTE_VERSION = ''"],
    ["BetaApp.ssr.mjs", "export default {}"],
  ]);
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const stub = assets.get(specifier.slice(specifier.lastIndexOf("/") + 1));
      return stub ? { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(stub)}` } : next(specifier, context);
    },
  });
  const { default: worker } = await import("../index").finally(() => hooks.deregister());
  const env = {
    ENVIRONMENT: "dev", DEV_USER_EMAIL: "local@example.test", CF_ACCESS_AUD: "", CF_ACCESS_ISS: "",
    BRIDGE_JWT_SECRET: "fixture", MASTER_KEY: "fixture",
  } as unknown as AppEnv["Bindings"];
  const request = (path: string, method: string) => worker.fetch(new Request(`http://localhost${path}`, {
    method, body: method === "POST" ? JSON.stringify({ id: 1, method: "ping" }) : undefined,
  }), env);
  assert.equal((await request("/api/mcp", "POST")).status, 200);
  for (const method of ["POST", "GET", "DELETE", "OPTIONS"]) {
    const missing = await request("/api/unknown-endpoint", method);
    const retired = await request("/api/mcp/voice", method);
    // OPTIONS is handled globally by CORS before routing.
    assert.equal(missing.status, method === "OPTIONS" ? 204 : 404);
    assert.equal(retired.status, missing.status, method);
    assert.deepEqual([...retired.headers], [...missing.headers], method);
    assert.equal(await retired.text(), (await missing.text()).replace("/api/unknown-endpoint", "/api/mcp/voice"), method);
  }
});
