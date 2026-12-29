export const COMPUTER_SCREEN_PORT = 6080;
export const VOXL_COMMAND = `voxl --addr=0.0.0.0 --port=${COMPUTER_SCREEN_PORT} --enable-basic-auth=false --allowed-hosts=* --allowed-origins=* --enable-resize=false --audio-enabled=false --files-root=/home/user --title=my-ax-computer`;

export function isBrowserOnlyComputer(computerId: string, searchParams?: URLSearchParams): boolean {
  const id = computerId.trim().toLowerCase();
  if (id === "browser" || id.startsWith("browser-")) return true;
  return searchParams?.get("mode") === "browser";
}

export type ComputerBrowserAction =
  | { readonly action: "open"; readonly url: string }
  | { readonly action: "new_tab"; readonly url?: string }
  | { readonly action: "back" }
  | { readonly action: "forward" }
  | { readonly action: "reload" };

const LOCAL_HOST_RE = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(\/.*)?$/i;
const FORBIDDEN_SCHEME_RE = /^(javascript|data|file|vbscript|blob):/i;

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function normalizeBrowserUrl(raw: unknown): string {
  if (typeof raw !== "string") throw new Error("url must be a string");
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) throw new Error("url must be 1 to 2048 characters");
  if (/[\r\n\0]/.test(trimmed)) throw new Error("url contains invalid control characters");
  if (FORBIDDEN_SCHEME_RE.test(trimmed)) throw new Error("unsupported url scheme");

  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : LOCAL_HOST_RE.test(trimmed)
      ? `http://${trimmed}`
      : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error("invalid url");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("only http and https urls are allowed");
  }
  return parsed.toString();
}

/** Undefined instead of an error, for addresses that are only a hint. */
export function optionalBrowserUrl(raw: unknown): string | undefined {
  try {
    return typeof raw === "string" && !raw.trim().startsWith("/") ? normalizeBrowserUrl(raw) : undefined;
  } catch {
    return undefined;
  }
}

export function parseComputerBrowserAction(raw: Record<string, unknown>): ComputerBrowserAction {
  switch (raw.action) {
    case "open":
      return { action: "open", url: normalizeBrowserUrl(raw.url) };
    case "new_tab":
      return raw.url != null && String(raw.url).trim() !== ""
        ? { action: "new_tab", url: normalizeBrowserUrl(raw.url) }
        : { action: "new_tab" };
    case "back":
      return { action: "back" };
    case "forward":
      return { action: "forward" };
    case "reload":
      return { action: "reload" };
    default:
      throw new Error("action must be open, new_tab, back, forward, or reload");
  }
}

const FOCUS_FIREFOX = "win=$(DISPLAY=:1 xdotool search --onlyvisible --class firefox 2>/dev/null | tail -n 1); if [ -n \"$win\" ]; then DISPLAY=:1 xdotool windowactivate --sync \"$win\"; fi";

/**
 * Starts Firefox unless it is already there, and prints running, launched or missing.
 * Firefox is found by process name: pgrep -f would also find the shell running this script. Zombies do not count.
 * The lock keeps two requests that wake the computer together from starting two; Firefox itself must not inherit it.
 */
export function buildFirefoxWakeCommand(url?: string): string {
  return [
    "(",
    "  flock -w 5 9 || true",
    "  running() { ps -eo stat=,comm= | awk '$1 !~ /^Z/ && $2 ~ /^firefox(-bin)?$/ { found = 1 } END { exit !found }'; }",
    "  if running; then echo running; exit 0; fi",
    `  DISPLAY=:1 setsid firefox --kiosk --width 1280 --height 800 ${url ? shellQuote(url) : "about:blank"} </dev/null >/dev/null 2>&1 9>&- &`,
    "  for _ in $(seq 20); do sleep 0.1; if running; then echo launched; exit 0; fi; done",
    "  echo missing",
    ") 9>/tmp/my-ax-firefox.lock",
  ].join("\n");
}

export function buildComputerBrowserCommand(action: ComputerBrowserAction): string {
  switch (action.action) {
    case "open": {
      const q = shellQuote(action.url);
      return [
        "if pgrep -x firefox >/dev/null 2>&1 || pgrep -f 'firefox-bin' >/dev/null 2>&1; then",
        `  DISPLAY=:1 setsid firefox --new-tab ${q} </dev/null >/dev/null 2>&1 &`,
        `  sleep 0.25; ${FOCUS_FIREFOX}`,
        "else",
        `  DISPLAY=:1 setsid firefox --kiosk --width 1280 --height 800 ${q} </dev/null >/dev/null 2>&1 &`,
        "  sleep 1.2",
        "fi",
      ].join("\n");
    }
    case "new_tab": {
      if (action.url) {
        const q = shellQuote(action.url);
        return [
          "if pgrep -x firefox >/dev/null 2>&1 || pgrep -f 'firefox-bin' >/dev/null 2>&1; then",
          `  DISPLAY=:1 setsid firefox --new-tab ${q} </dev/null >/dev/null 2>&1 &`,
          `  sleep 0.25; ${FOCUS_FIREFOX}`,
          "else",
          `  DISPLAY=:1 setsid firefox --kiosk --width 1280 --height 800 ${q} </dev/null >/dev/null 2>&1 &`,
          "  sleep 1.2",
          "fi",
        ].join("\n");
      }
      return [
        "if pgrep -x firefox >/dev/null 2>&1 || pgrep -f 'firefox-bin' >/dev/null 2>&1; then",
        `  ${FOCUS_FIREFOX}; DISPLAY=:1 xdotool key ctrl+t`,
        "else",
        "  DISPLAY=:1 setsid firefox --kiosk --width 1280 --height 800 about:blank </dev/null >/dev/null 2>&1 &",
        "  sleep 1.2",
        "fi",
      ].join("\n");
    }
    case "back":
      return `${FOCUS_FIREFOX}; DISPLAY=:1 xdotool key alt+Left`;
    case "forward":
      return `${FOCUS_FIREFOX}; DISPLAY=:1 xdotool key alt+Right`;
    case "reload":
      return `${FOCUS_FIREFOX}; DISPLAY=:1 xdotool key ctrl+r`;
  }
}
