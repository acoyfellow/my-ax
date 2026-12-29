import type { Sandbox } from "@cloudflare/sandbox";
import { sandboxStub } from "./workspace-object";
import type { AccessIdentity } from "./auth";
import { computerSandboxName, normalizeComputerId, shouldRestoreComputerSnapshot } from "./computer-id";
export { computerPreviewSrc } from "./computer-id";
import type { Env } from "./types";
import { WORKSPACE_HOME } from "./workspace-path";
import { verifyWorkspaceRestore } from "./workspace-snapshot";
import * as rpc from "./rpc/contract";
import { buildFirefoxWakeCommand, COMPUTER_SCREEN_PORT, VOXL_COMMAND } from "./computer-browser";
export { COMPUTER_SCREEN_PORT, VOXL_COMMAND };
import { deleteComputerRecord, saveComputerSnapshot } from "./computer-records";

export const NAMED_COMPUTER_OPEN_TIMEOUT_MS = 5 * 60_000;

const SNAPSHOT_TTL_SECONDS = 30 * 24 * 60 * 60;
const READY_MARKER = "/tmp/my-ax-computer-ready";

function namespace(env: Env): DurableObjectNamespace<Sandbox> {
  const binding = (env as unknown as { NAMED_COMPUTER?: DurableObjectNamespace<Sandbox> }).NAMED_COMPUTER;
  if (!binding) throw new Error("NAMED_COMPUTER binding is not configured");
  return binding;
}

function handle(env: Env, identity: AccessIdentity, computerId: string) {
  return sandboxStub(namespace(env), computerSandboxName(identity.email, computerId));
}

async function latestSnapshot(env: Env, identity: AccessIdentity, computerId: string) {
  const row = await env.DB.prepare(
    "SELECT backup_id, backup_dir FROM computer_snapshots WHERE owner_email = ? AND computer_id = ?",
  ).bind(identity.email.toLowerCase(), computerId).first<{ backup_id: string; backup_dir: string }>();
  return row ? { backupId: row.backup_id, backupDir: row.backup_dir } : null;
}

export function getNamedComputerStub(env: Env, identity: AccessIdentity, rawId: string) {
  const computerId = normalizeComputerId(rawId);
  return { sandbox: handle(env, identity, computerId), computerId };
}

export function getNamedComputer(env: Env, identity: AccessIdentity, rawId: string, options?: { restoreLatest?: boolean }) {
  return rpc.command("NamedComputer.open", () => openNamedComputer(env, identity, rawId, options), NAMED_COMPUTER_OPEN_TIMEOUT_MS);
}

async function openNamedComputer(env: Env, identity: AccessIdentity, rawId: string, options?: { restoreLatest?: boolean }) {
  const computerId = normalizeComputerId(rawId);
  const sandbox = handle(env, identity, computerId);
  const ready = await sandbox.exec(`test -f ${READY_MARKER}`, { cwd: "/", timeout: 10_000, origin: "internal" }).catch(() => null);
  const readyCode = ready?.exitCode ?? null;
  const snapshot = shouldRestoreComputerSnapshot(options?.restoreLatest, readyCode)
    ? await latestSnapshot(env, identity, computerId)
    : null;
  if (snapshot) {
    try {
      const receipt = verifyWorkspaceRestore(snapshot, await sandbox.restoreBackup({ id: snapshot.backupId, dir: snapshot.backupDir }));
      console.info("named_computer.restore_verified", { computerId, ...receipt });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/squashfs|fuse|bad mount point/i.test(message)) {
        console.warn("named_computer.restore_skipped", { computerId, error: message });
      } else {
        throw error;
      }
    }
  }
  const initialized = await sandbox.exec(`mkdir -p ${WORKSPACE_HOME} && touch ${READY_MARKER}`, { cwd: "/", timeout: 30_000, origin: "internal" });
  if (initialized.exitCode !== 0) throw new Error(initialized.stderr || "computer initialization failed");
  return { sandbox, home: WORKSPACE_HOME, computerId };
}

export function runningProcessCheck(processName: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(processName)) throw new Error(`unsafe process name: ${processName}`);
  return `cat /proc/[0-9]*/comm 2>/dev/null | grep -q '^${processName}'`;
}

async function processRunning(sandbox: Sandbox, needle: string) {
  const listed = await sandbox.listProcesses().catch(() => []);
  if (listed.some((proc) => (proc.status === "running" || proc.status === "starting") && (proc.command ?? "").includes(needle))) return true;
  const found = await sandbox.exec(runningProcessCheck(needle.trim()), { cwd: "/", timeout: 10_000, origin: "internal" }).catch(() => null);
  return found?.exitCode === 0;
}

const DISPLAY = ":1";
const XVFB_ARGS = `${DISPLAY} -screen 0 1280x800x24 -nolisten tcp`;
const XVFB_COMMANDS = [`Xvfb ${XVFB_ARGS} -shmem`, `Xvfb ${XVFB_ARGS}`];
const CLEAR_STALE_DISPLAY = "rm -f /tmp/.X1-lock /tmp/.X11-unix/X1";

async function processOutput(sandbox: Sandbox, id: string): Promise<string> {
  const logs = await sandbox.getProcessLogs(id).catch(() => null);
  return `${logs?.stderr ?? ""}${logs?.stdout ?? ""}`.trim().slice(-800);
}

async function startDisplayServer(sandbox: Sandbox) {
  const failures: string[] = [];
  for (const command of XVFB_COMMANDS) {
    await sandbox.exec(CLEAR_STALE_DISPLAY, { cwd: "/", timeout: 10_000, origin: "internal" });
    const xvfb = await sandbox.startProcess(command, { cwd: "/" });
    await sandbox.exec(`sh -c 'for i in $(seq 50); do [ -S /tmp/.X11-unix/X1 ] && exit 0; sleep 0.1; done; exit 1'`, { cwd: "/", timeout: 10_000, origin: "internal" });
    await sandbox.exec("sleep 0.5", { cwd: "/", timeout: 10_000, origin: "internal" });
    const status = await sandbox.getProcess(xvfb.id).then((proc) => proc?.status).catch(() => undefined);
    if (status === "running" || status === "starting") return;
    failures.push(`${command}: ${await processOutput(sandbox, xvfb.id) || status || "exited"}`);
  }
  throw new Error(`Xvfb did not stay up\n${failures.join("\n")}`);
}

async function isScreenPortListening(sandbox: Sandbox): Promise<boolean> {
  const check = await sandbox.exec(
    `python3 -c 'import socket; s=socket.create_connection(("127.0.0.1",${COMPUTER_SCREEN_PORT}),0.5); s.close()'`,
    { cwd: "/", timeout: 5_000, origin: "internal" },
  ).catch(() => null);
  return check?.exitCode === 0;
}

async function waitForScreenPort(sandbox: Sandbox, timeoutMs = 8_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isScreenPortListening(sandbox)) return true;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return isScreenPortListening(sandbox);
}

async function stopLegacyResizableVoxl(sandbox: Sandbox): Promise<void> {
  const legacy = await sandbox.exec(
    "pgrep -af 'voxl.*--enable-resize=true' >/dev/null 2>&1 && pkill -x voxl && sleep 0.4 || true",
    { cwd: "/", timeout: 8_000, origin: "internal" },
  ).catch(() => null);
  void legacy;
}

async function ensureVoxl(sandbox: Sandbox) {
  await stopLegacyResizableVoxl(sandbox);
  if (await isScreenPortListening(sandbox)) return;
  if (await processRunning(sandbox, "voxl")) {
    if (await waitForScreenPort(sandbox, 8_000)) return;
  }
  const voxl = await sandbox.startProcess(VOXL_COMMAND, { cwd: "/", env: { DISPLAY } });
  try {
    await voxl.waitForPort(COMPUTER_SCREEN_PORT, { mode: "tcp" });
  } catch (error) {
    if (await isScreenPortListening(sandbox)) return;
    const output = await processOutput(sandbox, voxl.id);
    if (output.includes("AddrInUse") && (await waitForScreenPort(sandbox, 3_000))) return;
    throw new Error(`${error instanceof Error ? error.message : String(error)}${output ? `\nvoxl: ${output}` : ""}`);
  }
}

export async function ensureComputerDisplay(sandbox: Sandbox) {
  if (!(await processRunning(sandbox, "Xvfb"))) await startDisplayServer(sandbox);
  if (!(await processRunning(sandbox, "xfce"))) {
    await sandbox.startProcess("startxfce4", { cwd: "/", env: { DISPLAY } });
  }
  await ensureVoxl(sandbox);
}

async function ensureFirefox(sandbox: Sandbox, initialUrl?: string): Promise<boolean> {
  const woken = await sandbox.exec(buildFirefoxWakeCommand(initialUrl), { cwd: "/", timeout: 15_000, origin: "internal" }).catch(() => null);
  const state = woken?.stdout.trim();
  if (state !== "running" && state !== "launched") {
    console.warn("named_computer.firefox_not_started", { state: state ?? "exec failed", error: woken?.stderr.slice(-400) });
  }
  return state === "launched";
}

/** True when this call started Firefox, which is then already on initialUrl. */
export async function ensureBrowserDisplay(sandbox: Sandbox, initialUrl?: string): Promise<boolean> {
  if (!(await processRunning(sandbox, "Xvfb"))) await startDisplayServer(sandbox);
  await sandbox.exec("pkill -f 'xfce4-panel|xfdesktop|xfce4-session|xfsettingsd' >/dev/null 2>&1 || true", { cwd: "/", timeout: 5_000, origin: "internal" }).catch(() => null);
  if (!(await processRunning(sandbox, "xfwm4"))) {
    await sandbox.startProcess("xfwm4", { cwd: "/", env: { DISPLAY } });
  }
  const launched = await ensureFirefox(sandbox, initialUrl);
  await ensureVoxl(sandbox);
  return launched;
}

export { getComputerRow, listNamedComputers, recordComputer, renameComputer, type ComputerRow } from "./computer-records";

export async function deleteComputer(env: Env, identity: AccessIdentity, rawId: string): Promise<boolean> {
  const computerId = normalizeComputerId(rawId);
  return deleteComputerRecord(env.DB, identity.email, computerId, () =>
    rpc.command("NamedComputer.destroy", () => handle(env, identity, computerId).destroy()),
  );
}

export function computerBackupOptions(computerId: string, name: string) {
  return {
    dir: WORKSPACE_HOME,
    name: `computer-${computerId}-${name}-${Date.now()}`,
    ttl: SNAPSHOT_TTL_SECONDS,
    gitignore: false,
    excludes: [".cache", "*.log"],
    compression: { format: "zstd" as const },
    multipart: true,
  };
}

export async function snapshotNamedComputer(env: Env, identity: AccessIdentity, rawId: string, name = "auto") {
  const { sandbox, computerId } = await getNamedComputer(env, identity, rawId, { restoreLatest: false });
  const backup = await sandbox.createBackup(computerBackupOptions(computerId, name));
  await saveComputerSnapshot(env.DB, identity.email, computerId, backup.id, backup.dir);
  return { computerId, backup };
}

export async function proveNamedComputerSleepWake(env: Env, identity: AccessIdentity, rawId: string, content: string) {
  const marker = `${WORKSPACE_HOME}/.my-ax-computer-proof`;
  const opened = await getNamedComputer(env, identity, rawId, { restoreLatest: false });
  await opened.sandbox.writeFile(marker, content);
  const snap = await snapshotNamedComputer(env, identity, opened.computerId, "proof");
  await opened.sandbox.exec(`rm -f ${READY_MARKER}`, { cwd: "/", timeout: 10_000, origin: "internal" });
  const restored = await getNamedComputer(env, identity, opened.computerId);
  const read = await restored.sandbox.readFile(marker);
  const restoredContent = (read as unknown as { content?: string }).content ?? "";
  if (restoredContent !== content) throw new Error("named computer restore did not match written file");
  return { computerId: opened.computerId, backupId: snap.backup.id, restoreMatches: true };
}
