import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { bloodtermScripts, ensureBloodterm, type BloodtermWorkspace } from "./bloodterm";

// The real scripts under real bash. Only `bun` is a stand-in, so no download is needed.
const linux = existsSync("/proc/self/cwd") && spawnSync("bash", ["-c", "command -v flock setsid curl"]).status === 0;
const FAKE_BUN = `#!/bin/bash
case "$1" in
  -e) shift; exec '${process.execPath}' -e "$@" ;;
  install) echo install >>"$HOME/installs"; [ -f broken ] && { echo 'registry down' >&2; exit 1; }
    mkdir -p node_modules/@context-dot-dev/blood-browser-linux-x64/bin && touch node_modules/@context-dot-dev/blood-browser-linux-x64/bin/blood-browser ;;
  *) echo start >>"$HOME/starts"; exec '${process.execPath}' "$@" ;;
esac
`;
const SERVER = `require("http").createServer((q, s) => s.end('{"ok":true,"browser":"fake 1"}')).listen(process.env.PORT);
require("fs").writeFileSync(process.env.HOME + "/env", Object.keys(process.env).sort().join());`;

/** An ended process that nobody has collected yet still has a number, but no working directory. */
const running = (pid: number) => spawnSync("readlink", [`/proc/${pid}/cwd`]).status === 0;

async function freePort(): Promise<number> {
  const server = createServer().listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function sandbox(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "bloodterm-"));
  const root = join(home, ".cache/my-ax/bloodterm");
  mkdirSync(join(home, "bin"));
  writeFileSync(join(home, "bin/bun"), FAKE_BUN);
  chmodSync(join(home, "bin/bun"), 0o755);
  const port = await freePort();
  const pid = () => Number(readFileSync(join(root, "pid"), "utf8"));
  t.after(() => { try { process.kill(-pid(), "SIGKILL"); } catch {} rmSync(home, { recursive: true, force: true }); });
  const workspace: BloodtermWorkspace = {
    shell: (command) => new Promise((resolve) => {
      const child = spawn("bash", ["-c", `${command}\necho "code $?"`], { cwd: "/", env: { PATH: `${home}/bin:${process.env.PATH}`, RELAY_TOKEN: "secret" } as unknown as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.on("close", () => resolve({ stdout, stderr, exitCode: Number(/code (\d+)\n$/.exec(stdout)?.[1] ?? -1) }));
    }),
    write: async (path, content) => { mkdirSync(root, { recursive: true }); writeFileSync(path, content); },
  };
  const count = (name: string) => existsSync(join(home, name)) ? readFileSync(join(home, name), "utf8").trim().split("\n").length : 0;
  const ensure = (id = "r1", files: Record<string, string> = {}) => {
    const release = { id, commit: "c", browser: "fake 1", files: { ...files } as Record<string, string> };
    // The fake server is CommonJS, so it is started through a .mjs that loads it.
    release.files["server.mjs"] = 'import "./server.cjs";';
    release.files["server.cjs"] = SERVER;
    return ensureBloodterm(workspace, release, bloodtermScripts(release, home, port));
  };
  return { home, root, port, pid, count, ensure };
}

test("installs once, starts once, and keeps the process between calls", { skip: !linux }, async (t) => {
  const box = await sandbox(t);
  await box.ensure("r1", { "public/index.html": "hi" });
  const first = box.pid();
  assert.equal(readFileSync(join(box.root, "r1/public/index.html"), "utf8"), "hi");
  await box.ensure();
  assert.equal(box.pid(), first);
  assert.deepEqual([box.count("installs"), box.count("starts")], [1, 1]);
  assert.deepEqual(readdirSync(box.root).filter((name) => /^(?:bundle|new)/.test(name)), []);
  const names = readFileSync(join(box.home, "env"), "utf8").split(",");
  assert.ok(names.includes("PORT") && !names.includes("RELAY_TOKEN"), "bloodterm gets none of the Sandbox's tokens");
});

test("requests that arrive together share one install and one process", { skip: !linux }, async (t) => {
  const box = await sandbox(t);
  await Promise.all([box.ensure(), box.ensure(), box.ensure(), box.ensure()]);
  assert.deepEqual([box.count("installs"), box.count("starts")], [1, 1]);
});

test("starts again after the process is gone, without installing again", { skip: !linux }, async (t) => {
  const box = await sandbox(t);
  await box.ensure();
  const first = box.pid();
  process.kill(first, "SIGKILL");
  await box.ensure();
  assert.notEqual(box.pid(), first);
  assert.deepEqual([box.count("installs"), box.count("starts")], [1, 2]);
});

test("a new release replaces the running one", { skip: !linux }, async (t) => {
  const box = await sandbox(t);
  await box.ensure("r1");
  const first = box.pid();
  await box.ensure("r2");
  assert.ok(!running(first));
  assert.notEqual(box.pid(), first);
  assert.deepEqual([box.count("installs"), box.count("starts")], [2, 2]);
});

test("a stale process number never gets another program killed", { skip: !linux }, async (t) => {
  const box = await sandbox(t);
  const other = spawn("sleep", ["30"], { cwd: "/" });
  t.after(() => other.kill());
  mkdirSync(box.root, { recursive: true });
  writeFileSync(join(box.root, "pid"), String(other.pid));
  await box.ensure();
  assert.equal(other.exitCode, null);
  assert.notEqual(box.pid(), other.pid);
});

test("reports a failed install and a taken port, and leaves no half install behind", { skip: !linux }, async (t) => {
  const box = await sandbox(t);
  await assert.rejects(box.ensure("r1", { broken: "" }), /registry down/);
  assert.equal(existsSync(join(box.root, "r1")), false);
  const blocker = createServer((_q, s) => s.end("something else")).listen(box.port);
  t.after(() => blocker.close());
  await assert.rejects(box.ensure("r1"), /bloodterm did not start[^]*EADDRINUSE/);
});
