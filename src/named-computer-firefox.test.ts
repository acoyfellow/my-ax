import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ensureBrowserDisplay } from "./named-computer";

/** Runs the Firefox script in a real shell, where ps lists a file and firefox adds itself to it. */
async function computer(processes = "") {
  const dir = await mkdtemp(join(tmpdir(), "firefox-wake-"));
  const stub = async (name: string, body: string) => {
    await writeFile(join(dir, name), `#!/bin/sh\n${body}\n`);
    await chmod(join(dir, name), 0o755);
  };
  await writeFile(join(dir, "processes"), processes);
  await writeFile(join(dir, "opened"), "");
  await stub("ps", `cat "${dir}/processes"`);
  await stub("flock", "exit 0");
  await stub("setsid", 'exec "$@"');
  await stub("firefox", `echo "$DISPLAY $*" >> "${dir}/opened"; echo "Sl firefox" >> "${dir}/processes"`);
  const sandbox = {
    startProcess: async () => ({ id: "p", waitForPort: async () => {} }),
    listProcesses: async () => [],
    exec: async (command: string) => {
      // Only the Firefox script runs for real: this machine's own processes must not be touched.
      if (!command.includes("setsid firefox")) return { stdout: "1", stderr: "", exitCode: 0, success: true };
      return new Promise((resolve) => {
        execFile("bash", ["-c", command], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } }, (error, stdout, stderr) => {
          resolve({ stdout, stderr, exitCode: error ? 1 : 0, success: !error });
        });
      });
    },
  };
  return {
    wake: (url?: string) => ensureBrowserDisplay(sandbox as never, url),
    opened: async () => (await readFile(join(dir, "opened"), "utf8")).trim().split("\n").filter(Boolean),
    close: () => rm(dir, { recursive: true, force: true }),
  };
}

test("waking a browser computer starts Firefox on the page, and only once", async () => {
  const box = await computer();
  try {
    assert.equal(await box.wake("https://a.dev/it's"), true);
    assert.equal(await box.wake("https://b.dev/"), false);
    assert.deepEqual(await box.opened(), [":1 --kiosk --width 1280 --height 800 https://a.dev/it's"]);
  } finally { await box.close(); }
});

test("without an address Firefox starts on a blank page", async () => {
  const box = await computer();
  try {
    await box.wake();
    assert.deepEqual(await box.opened(), [":1 --kiosk --width 1280 --height 800 about:blank"]);
  } finally { await box.close(); }
});

test("a Firefox that is already there is left alone, but a dead one is replaced", async () => {
  for (const [processes, starts] of [["Sl firefox\n", 0], ["S firefox-bin\n", 0], ["Z firefox\n", 1]] as const) {
    const box = await computer(processes);
    try {
      assert.equal(await box.wake("https://a.dev/"), starts === 1, processes);
      assert.equal((await box.opened()).length, starts, processes);
    } finally { await box.close(); }
  }
});
