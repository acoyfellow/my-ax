import type { Context, Hono } from "hono";
import type { AppEnv } from "../app-env";
import { BLOODTERM_PORT, ensureBloodterm, type BloodtermRelease, type BloodtermWorkspace } from "../bloodterm";
import { BUILT_IN_BLOCKLIST, envBlocklist, MAX_BLOCKLIST_HOSTS, parseBlocklist, readOwnerBlocklist, refuseBlockedNavigation, writeOwnerBlocklist } from "../bloodterm-blocklist";
import { BLOODTERM_PATH } from "../bloodterm-card";
import { joinSockets } from "../bloodterm-socket";
import { containedHeaders, withoutLogin } from "../live-page";

export type BloodtermHost = BloodtermWorkspace & {
  containerFetch(request: Request, port: number): Promise<Response>;
  wsConnect(request: Request, port: number): Promise<Response>;
};

const PAGE_FILES: Record<string, { file: string; type: string }> = {
  "/": { file: "public/index.html", type: "text/html" },
  "/app.js": { file: "public/app.js", type: "text/javascript" },
  "/style.css": { file: "public/style.css", type: "text/css" },
  "/cosm2-parser.js": { file: "public/cosm2-parser.js", type: "text/javascript" },
};

const PAGE_HEADERS = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function pageHeaders(url: URL, type: string): Record<string, string> {
  const socket = `${url.protocol === "https:" ? "wss:" : "ws:"}//${url.host}`;
  return {
    ...PAGE_HEADERS,
    "Content-Type": `${type}; charset=utf-8`,
    "Content-Security-Policy": `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' ${socket} data:; frame-ancestors 'self'; img-src data:; base-uri 'none'; form-action 'none'`,
  };
}

function failurePage(message: string): Response {
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><title>Bloodterm</title><body style="font:14px/1.5 system-ui;margin:24px"><p>Bloodterm did not start in your Sandbox. <a href="">Try again</a></p><pre style="white-space:pre-wrap">${escapeHtml(message)}</pre></body></html>`,
    { status: 502, headers: { ...PAGE_HEADERS, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'" } },
  );
}

/**
 * The page runs on this origin, so its files come from the release in this
 * Worker. The Sandbox runs agent code: it only answers data calls and the
 * socket, never gets the owner's login, and nothing it answers can run here.
 */
export function registerBloodtermRoutes(app: Hono<AppEnv>, release: BloodtermRelease, open: (c: Context<AppEnv>) => Promise<BloodtermHost>) {
  const root = BLOODTERM_PATH.slice(0, -1);
  app.get(root, (c) => c.redirect(`${BLOODTERM_PATH}${new URL(c.req.url).search}`, 302));

  const ownerHosts = async (c: Context<AppEnv>) => (c.env?.DB ? readOwnerBlocklist(c.env.DB, c.get("identity").email) : []);
  const blockedHosts = async (c: Context<AppEnv>) => [...envBlocklist(c.env?.BLOODTERM_BLOCKLIST).hosts, ...(await ownerHosts(c))];

  app.on(["GET", "PUT"], `${root}/blocklist`, async (c) => {
    const fail = (status: 400 | 500 | 503, code: string, message: string) =>
      c.json({ ok: false, command: c.req.path, error: { code, message }, next_actions: [] }, status, PAGE_HEADERS);
    try {
      if (c.req.method === "PUT") {
        if (!c.env?.DB) return fail(503, "NO_DATABASE", "The blocklist cannot be saved here");
        const body = await c.req.json<{ hosts?: unknown } | null>().catch(() => null);
        const entries = body?.hosts;
        if (!Array.isArray(entries) || !entries.every((entry): entry is string => typeof entry === "string")) return fail(400, "INVALID_BLOCKLIST", 'Send {"hosts": ["evil.com", "*.ads.example"]}');
        const { hosts, invalid } = parseBlocklist(entries);
        if (invalid.length) return fail(400, "INVALID_BLOCKLIST", `Not a host: ${invalid.join(", ")}`);
        if (hosts.length > MAX_BLOCKLIST_HOSTS) return fail(400, "INVALID_BLOCKLIST", `At most ${MAX_BLOCKLIST_HOSTS} hosts fit`);
        await writeOwnerBlocklist(c.env.DB, c.get("identity").email, hosts);
      }
      const env = envBlocklist(c.env?.BLOODTERM_BLOCKLIST);
      return c.json({ ok: true, hosts: await ownerHosts(c), env: env.hosts, envIgnored: env.invalid, builtIn: BUILT_IN_BLOCKLIST }, 200, PAGE_HEADERS);
    } catch (error) {
      return fail(500, "BLOCKLIST_FAILED", error instanceof Error ? error.message : String(error));
    }
  });

  app.all(`${root}/*`, async (c) => {
    const url = new URL(c.req.url);
    const path = url.pathname.slice(root.length);
    const refuse = (status: 404 | 405 | 426 | 502, code: string, message: string) =>
      c.json({ ok: false, command: c.req.path, error: { code, message }, next_actions: [] }, status);
    const isSocket = c.req.header("Upgrade")?.toLowerCase() === "websocket";
    const reading = c.req.method === "GET" || c.req.method === "HEAD";

    const page = Object.hasOwn(PAGE_FILES, path) ? PAGE_FILES[path] : null;
    if (page) {
      if (!reading || isSocket) return refuse(405, "METHOD_NOT_ALLOWED", "This file can only be read");
      if (path === "/") {
        try {
          await ensureBloodterm(await open(c), release);
        } catch (error) {
          return failurePage(error instanceof Error ? error.message : String(error));
        }
      }
      return new Response(c.req.method === "HEAD" ? null : release.files[page.file], { headers: pageHeaders(url, page.type) });
    }

    if (path === "/ws") {
      if (!isSocket) return refuse(426, "UPGRADE_REQUIRED", "This address needs a WebSocket upgrade");
    } else if (path === "/healthz" ? !reading : path === "/api/op" ? c.req.method !== "POST" : true) {
      return path === "/healthz" || path === "/api/op" || path === "/blocklist"
        ? refuse(405, "METHOD_NOT_ALLOWED", `${c.req.method} does not work here`)
        : refuse(404, "NOT_FOUND", "Bloodterm has no such address");
    }

    try {
      const refuseNavigation = (message: string) => refuseBlockedNavigation(message, () => blockedHosts(c));
      const body = path === "/api/op" ? await c.req.arrayBuffer() : null;
      const refusal = body && (await refuseNavigation(new TextDecoder().decode(body)));
      if (refusal) return c.json({ ok: false, error: refusal.error }, 403, PAGE_HEADERS);

      const host = await open(c);
      await ensureBloodterm(host, release);
      const target = `http://localhost:${BLOODTERM_PORT}${path}${url.search}`;
      const request = body ? new Request(target, { method: "POST", headers: c.req.raw.headers, body }) : new Request(target, c.req.raw);
      const upstream = new Request(request, { headers: withoutLogin(request.headers) });
      if (path === "/ws") {
        const answer = await host.wsConnect(upstream, BLOODTERM_PORT);
        if (!answer.webSocket) return refuse(502, "BLOODTERM_FAILED", `Bloodterm refused the socket with ${answer.status}`);
        const { 0: client, 1: server } = new WebSocketPair();
        joinSockets(server, answer.webSocket, refuseNavigation);
        // Built fresh so the Sandbox cannot set cookies on the handshake.
        return new Response(null, { status: 101, webSocket: client });
      }
      const answer = await host.containerFetch(upstream, BLOODTERM_PORT);
      return new Response(answer.body, { status: answer.status, headers: containedHeaders(answer.headers, "sandbox") });
    } catch (error) {
      return refuse(502, "BLOODTERM_FAILED", error instanceof Error ? error.message : String(error));
    }
  });
}
