// GET /cosmic — my-ax · cosmic OS 0.1: an alternate, 100% Canvas2D spatial shell for my-ax
// (CHAT | FLEET | DESK | BOARD) laid out by cosmic's row()/col()/solveLayout(), with instant
// native DOM promotion for the composer. Owner-only: the route installs the SAME Cloudflare
// Access middleware as `/` before its handler, so it can never be reached without a verified
// identity. The page only talks to existing owner-scoped JSON APIs (listed in COSMIC_WIRED_APIS).
import type { Hono } from "hono";
import type { AppEnv } from "../app-env";
import { accessMiddleware } from "../auth";
import { COSMIC_LIB_SOURCE, COSMIC_LIB_VERSION } from "../cosmic/vendor";
import { COSMIC_APP_SOURCE } from "../cosmic/app";
import { readThemeCookie } from "./theme";

export const COSMIC_PATH = "/cosmic";
export const COSMIC_VERSION = "0.1";
export const COSMIC_TITLE = `my-ax · cosmic OS ${COSMIC_VERSION}`;

/** Existing my-ax endpoints the cosmic shell calls. Nothing new is exposed server-side. */
export const COSMIC_WIRED_APIS = [
  "GET /api/sessions?limit=60",
  "GET /api/sessions/:id/entries?order=desc&limit=80",
  "POST /api/sessions/:id/inject",
  "GET /api/jobs",
  "GET /api/desk",
  "GET /api/sessions/:id/engine",
  "GET /api/pi/chats/:id",
] as const;

/** The full inline client script: vendored cosmic primitives + the shell, in one strict IIFE. */
export function cosmicInlineScript(): string {
  return `(function(){'use strict';\n${COSMIC_LIB_SOURCE}\n${COSMIC_APP_SOURCE}\n})();`;
}

/** JSON safe to embed inside a <script> element (no `</script>`, no HTML comment openers, no U+2028/9). */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch);
}

export function cosmicCsp(nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    "style-src 'unsafe-inline'",
    "connect-src 'self'",
    "img-src 'self' data:",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
  ].join("; ");
}

export interface CosmicShellOptions {
  email: string;
  nonce: string;
  theme?: string | null; // myax-theme cookie: light | dark | system (system → dark)
  buildId?: string | null;
}

export function renderCosmicShell(opts: CosmicShellOptions): string {
  const theme = opts.theme === "light" ? "light" : "dark";
  const boot = jsonForScript({
    email: opts.email,
    theme,
    buildId: opts.buildId ?? null,
    lib: COSMIC_LIB_VERSION,
    apis: COSMIC_WIRED_APIS,
  });
  const nonce = escapeHtml(opts.nonce);
  return `<!doctype html>
<html lang="en" data-theme="${theme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
<meta name="color-scheme" content="dark light">
<meta name="robots" content="noindex">
<title>${escapeHtml(COSMIC_TITLE)}</title>
<link rel="icon" href="/favicon.ico">
<style>
[hidden]{display:none!important}
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;height:100%;overflow-x:clip;overscroll-behavior:none;-webkit-text-size-adjust:100%}
html[data-theme="dark"],html[data-theme="dark"] body{background:#141312;color:#faf9f7}
html[data-theme="light"],html[data-theme="light"] body{background:#faf9f7;color:#141312}
body{overflow:hidden;font:14px/1.4 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
#stage{position:fixed;inset:0;width:100vw;height:100vh;height:100dvh;display:block;touch-action:none;outline:none}
.promo{position:fixed;left:0;top:0;z-index:5;visibility:hidden;transform:translate3d(-9999px,0,0);margin:0;padding:15px 13px 0;border:1px solid #f38020;border-radius:10px;font:16px/1.35 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;resize:none;outline:none;overflow-y:auto;box-shadow:0 0 0 3px rgba(243,128,32,.18)}
html[data-theme="dark"] .promo{background:#1c1a18;color:#faf9f7;caret-color:#f38020}
html[data-theme="light"] .promo{background:#ffffff;color:#141312;caret-color:#f38020}
.sr-only{position:absolute!important;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
noscript{position:fixed;inset:0;display:grid;place-items:center;font-size:15px}
noscript a{color:#f38020}
</style>
</head>
<body>
<h1 class="sr-only">${escapeHtml(COSMIC_TITLE)}</h1>
<nav class="sr-only" aria-label="cosmic views">
<button type="button" data-cosmic-view="CHAT">Chat</button>
<button type="button" data-cosmic-view="FLEET">Fleet</button>
<button type="button" data-cosmic-view="DESK">Desk</button>
<button type="button" data-cosmic-view="BOARD">Board</button>
<a href="/">Back to the standard my-ax interface</a>
</nav>
<div id="cosmic-aria" class="sr-only" role="status" aria-live="polite"></div>
<canvas id="stage" tabindex="-1" aria-label="${escapeHtml(COSMIC_TITLE)} spatial canvas"></canvas>
<textarea id="composer" class="promo" rows="1" enterkeyhint="send" autocomplete="off" aria-label="Message the selected conversation"></textarea>
<noscript>cosmic needs JavaScript.&nbsp;<a href="/">Back to my-ax</a></noscript>
<script type="application/json" id="cosmic-boot">${boot}</script>
<script nonce="${nonce}">${cosmicInlineScript()}</script>
</body>
</html>`;
}

function makeNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replace(/[^A-Za-z0-9]/g, "");
}

/**
 * Registers GET /cosmic behind Cloudflare Access. The middleware is installed here (not only in
 * index.tsx) so any app that mounts the route — including tests — gets the identical owner gate.
 */
export function registerCosmicRoutes(app: Hono<AppEnv>) {
  app.use(COSMIC_PATH, accessMiddleware());
  app.get(COSMIC_PATH, (c) => {
    const identity = c.get("identity");
    if (!identity?.email) {
      return c.json({ ok: false, error: { tag: "NoIdentity", message: "owner identity required" } }, 401);
    }
    const nonce = makeNonce();
    const html = renderCosmicShell({
      email: identity.email,
      nonce,
      theme: readThemeCookie(c),
      buildId: c.env.CF_VERSION_METADATA?.id ?? null,
    });
    return c.html(html, 200, {
      "Content-Security-Policy": cosmicCsp(nonce),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
    });
  });
}
