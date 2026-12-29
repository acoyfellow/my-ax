// Runs bloodterm inside the owner's Sandbox. It has no login of its own, so the
// only way to it is the Access-checked route in routes/bloodterm.ts.

/** Not 8788, bloodterm's own default: `wrangler pages dev` uses that one. */
export const BLOODTERM_PORT = 18788;
const HOME = "/home/user";
const NEEDS_INSTALL = 3;

export type BloodtermRelease = { id: string; commit: string; browser: string; files: Record<string, string> };

export type BloodtermWorkspace = {
  shell(command: string, options: { cwd: string; timeout: number }): Promise<{ stdout: string; stderr: string; exitCode: number }>;
  write(path: string, content: string): Promise<void>;
};

export class BloodtermFailed extends Error {
  override readonly name = "BloodtermFailed";
}

export type BloodtermScripts = { start: string; install: (bundle: string) => string; bundlePath: (nonce: string) => string };

export function bloodtermScripts(release: Pick<BloodtermRelease, "id" | "browser">, home = HOME, port = BLOODTERM_PORT): BloodtermScripts {
  // .cache is left out of workspace backups. Everything here can be rebuilt.
  const root = `${home}/.cache/my-ax/bloodterm`;
  // In a subshell: Sandbox commands share one shell, so an exit or a trap must not reach it.
  const setup = `(
set -u
export HOME='${home}' PATH="$PATH:${home}/.local/bin:${home}/.bun/bin"
ROOT='${root}'; DIR="$ROOT/${release.id}"
mkdir -p "$ROOT"
exec 9>"$ROOT/lock"
flock -w 90 9 || { echo 'another start of bloodterm is still running' >&2; exit 75; }
installed() { compgen -G "$DIR/node_modules/@context-dot-dev/blood-browser-*/bin/blood-browser" >/dev/null; }
`;
  return {
    bundlePath: (nonce) => `${root}/bundle-${nonce}.json`,

    // Exit 0: this release is answering. Exit 3: it is not installed.
    start: `${setup}
healthy() { curl -fsS -m 3 http://127.0.0.1:${port}/healthz 2>/dev/null | grep -qF '"browser":"${release.browser}"'; }
pid="$(cat "$ROOT/pid" 2>/dev/null || true)"
# The working directory proves the process is ours, even when its number was used again.
where="$(readlink "/proc/\${pid:-none}/cwd" 2>/dev/null || true)"
[ "$where" = "$DIR" ] && healthy && exit 0
installed || exit ${NEEDS_INSTALL}
case "$where" in "$ROOT"/*)
  kill -TERM "$pid" 2>/dev/null
  for _ in $(seq 20); do readlink "/proc/$pid/cwd" >/dev/null || break; sleep 0.1; done
  kill -KILL -- "-$pid" 2>/dev/null
esac
cd "$DIR" || exit 1
# None of the Sandbox's tokens, only the certificates it needs to reach the web.
env -i PATH="$PATH" HOME="$HOME" PORT=${port} BLOODTERM_DATA_DIR="$HOME/.local/share/bloodterm" \${BLOODTERM_BLOCKLIST:+BLOODTERM_BLOCKLIST="$BLOODTERM_BLOCKLIST"} \${SSL_CERT_FILE:+SSL_CERT_FILE="$SSL_CERT_FILE"} \${NODE_EXTRA_CA_CERTS:+NODE_EXTRA_CA_CERTS="$NODE_EXTRA_CA_CERTS"} setsid bun server.mjs >"$ROOT/server.out" 2>&1 </dev/null 9>&- &
pid=$!
echo "$pid" >"$ROOT/pid"
for _ in $(seq 100); do
  kill -0 "$pid" 2>/dev/null || break
  healthy && exit 0
  sleep 0.2
done
echo 'bloodterm did not start' >&2
tail -n 12 "$ROOT/server.out" >&2
exit 1
)`,

    install: (bundle) => `${setup}
trap 'rm -rf "${bundle}" "$ROOT/new"' EXIT
installed && exit 0
command -v bun >/dev/null || { echo 'bun is not in this Sandbox' >&2; exit 1; }
rm -rf "$ROOT/new" && mkdir "$ROOT/new" && cd "$ROOT/new" || exit 1
bun -e 'const fs = require("fs"), path = require("path");
for (const [name, text] of Object.entries(JSON.parse(fs.readFileSync(process.env.BUNDLE, "utf8")))) {
  fs.mkdirSync(path.dirname(name), { recursive: true });
  fs.writeFileSync(name, text);
}' >&2 || exit 1
(bun install --frozen-lockfile --production || { rm -f bun.lock && bun install --production; }) >&2 || exit 1
rm -rf "$DIR" && mv "$ROOT/new" "$DIR"
installed || { echo 'the blood-browser binary for this Sandbox was not installed' >&2; exit 1; }
)`.replace("bun -e '", `BUNDLE='${bundle}' bun -e '`),
  };
}

/** Returns once this release of bloodterm is answering. Safe to call at the same time from several requests. */
export async function ensureBloodterm(workspace: BloodtermWorkspace, release: BloodtermRelease, scripts = bloodtermScripts(release)): Promise<void> {
  // shell() wakes the Sandbox and restores its disk first. Fetching a port on a sleeping one would skip the restore.
  const run = (script: string, timeout: number) => workspace.shell(script, { cwd: "/", timeout });
  let result = await run(scripts.start, 115_000);
  if (result.exitCode === NEEDS_INSTALL) {
    const bundle = scripts.bundlePath(crypto.randomUUID());
    await workspace.write(bundle, JSON.stringify(release.files));
    result = await run(scripts.install(bundle), 180_000);
    if (result.exitCode === 0) result = await run(scripts.start, 115_000);
  }
  if (result.exitCode !== 0) throw new BloodtermFailed(result.stderr.trim().slice(-1200) || `exit code ${result.exitCode}`);
}
