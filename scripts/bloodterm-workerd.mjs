// Runs the real Bloodterm route in workerd against a real bloodterm on this
// machine, so bloodterm's own suites can be pointed at the address it has in My AX.
// Usage: node scripts/bloodterm-workerd.mjs [port]. Linux only; writes to /home/user/.cache/my-ax/bloodterm.
//
// What stands in for the Sandbox binding: commands go to a local bash, and
// containerFetch and wsConnect become plain fetches to the same port.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "esbuild";

const port = Number(process.argv[2] ?? 18900);
const helper = createServer((request, response) => {
  let body = "";
  request.on("data", (part) => (body += part)).on("end", () => {
    const { command, path, content } = JSON.parse(body);
    if (path) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
      return response.end("{}");
    }
    const child = spawn("bash", ["-c", command], { cwd: "/" });
    let stdout = "", stderr = "";
    child.stdout.on("data", (part) => (stdout += part));
    child.stderr.on("data", (part) => (stderr += part));
    child.on("close", (exitCode) => response.end(JSON.stringify({ stdout, stderr, exitCode })));
  });
}).listen(0, "127.0.0.1");
await new Promise((resolve) => helper.once("listening", resolve));

const { outputFiles } = await build({
  stdin: {
    resolveDir: new URL("../src", import.meta.url).pathname,
    loader: "ts",
    contents: `
      import { Hono } from "hono";
      import { cors } from "hono/cors";
      import { accessMiddleware } from "./auth";
      import { BLOODTERM_RELEASE } from "./bloodterm-release.generated";
      import { bridgeOrigins, requestOriginGuard } from "./request-origin-guard";
      import { registerBloodtermRoutes } from "./routes/bloodterm";
      const call = async (body) => (await fetch("http://127.0.0.1:${helper.address().port}", { method: "POST", body: JSON.stringify(body) })).json();
      const local = { shell: (command) => call({ command }), write: (path, content) => call({ path, content }), containerFetch: (request) => fetch(request), wsConnect: (request) => fetch(request) };
      // Same order as index.tsx.
      const app = new Hono();
      app.use("*", requestOriginGuard(bridgeOrigins));
      app.use("*", cors());
      app.use("/api/*", accessMiddleware());
      app.get("/frame", (c) => c.html('<!doctype html><body style="margin:0"><iframe src="/api/workspace/bloodterm/" style="border:0;width:100vw;height:100vh;display:block"></iframe>'));
      registerBloodtermRoutes(app, BLOODTERM_RELEASE, async () => local);
      export default app;`,
  },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], conditions: ["workerd", "worker", "browser"], external: ["node:*", "cloudflare:*"], write: false, logLevel: "error",
});
const folder = mkdtempSync(join(tmpdir(), "bloodterm-workerd-"));
writeFileSync(join(folder, "worker.js"), outputFiles[0].text);
const wrangler = new URL("../node_modules/.bin/wrangler", import.meta.url).pathname;
const serve = (name, at, vars) => {
  const config = join(folder, `${name}.json`);
  writeFileSync(config, JSON.stringify({ name, main: "worker.js", compatibility_date: "2026-04-21", compatibility_flags: ["nodejs_compat"], vars }));
  return spawn(wrangler, ["dev", "--config", config, "--ip", "127.0.0.1", "--port", String(at), "--inspector-port", "0", "--no-bundle"], { cwd: folder, stdio: ["ignore", "inherit", "inherit"] });
};
const children = [
  serve("signed-in", port, { ENVIRONMENT: "dev", CF_ACCESS_AUD: "", DEV_USER_EMAIL: "alice@example.com" }),
  serve("signed-out", port + 1, { ENVIRONMENT: "production", CF_ACCESS_AUD: "aud", CF_ACCESS_ISS: "https://team.example.com" }),
];
console.log(`signed in  http://localhost:${port}/api/workspace/bloodterm/\nsigned out http://localhost:${port + 1}/api/workspace/bloodterm/`);
process.on("SIGTERM", () => { for (const child of children) child.kill(); process.exit(); });
