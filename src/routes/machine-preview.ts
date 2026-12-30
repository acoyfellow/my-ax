import type { Hono } from "hono";
import type { AppEnv } from "../app-env";
import { containPreview, PREVIEW_BODY_BYTES, PREVIEW_ERROR_HEADER, PREVIEW_MAX_PORT, PREVIEW_MIN_PORT, previewPort, previewRequestHeaders } from "../machine-preview";
import { resolveMachine } from "../machine-target";
import { machineHostStub } from "../rpc/machine-host-client";
import { isWebSocketUpgrade } from "../terminal-protocol";

const PREVIEW_PATH = /^\/api\/machinectl\/preview\/[^/]+\/[^/]+(\/.*)?$/;
const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

export function registerMachinePreviewRoutes(app: Hono<AppEnv>) {
  app.all("/api/machinectl/preview/:machine/:port", (c) => {
    const url = new URL(c.req.url);
    return c.redirect(`${url.pathname}/${url.search}`, 302);
  });

  app.all("/api/machinectl/preview/:machine/:port/*", async (c) => {
    const refuse = (status: number, code: string, message: string) => Response.json({ ok: false, command: c.req.path, error: { code, message }, next_actions: [] }, { status });
    const url = new URL(c.req.url);
    const machine = c.req.param("machine");
    const port = previewPort(c.req.param("port"));
    if (!port) return refuse(400, "BAD_PORT", `The port must be a whole number from ${PREVIEW_MIN_PORT} to ${PREVIEW_MAX_PORT}.`);
    if (isWebSocketUpgrade(c.req.header("Upgrade"))) return refuse(501, "WEBSOCKET_NOT_SUPPORTED", "Previews do not carry WebSockets yet, so live reload does not work.");
    if (!METHODS.has(c.req.method)) return refuse(405, "BAD_METHOD", "That HTTP method is not supported in a preview.");
    if (Number(c.req.header("Content-Length") ?? 0) > PREVIEW_BODY_BYTES) return refuse(413, "BODY_TOO_LARGE", "The request is larger than the 10 MB preview limit.");
    const email = c.get("identity").email.toLowerCase();
    const path = `${PREVIEW_PATH.exec(url.pathname)?.[1] ?? "/"}${url.search}`;
    try {
      const target = await resolveMachine(c.env.DB, c.env.MACHINE_HOST, email, machine);
      if (!target.ok) return refuse(409, "MACHINE_NOT_AVAILABLE", target.message);
      const headers = new Headers(previewRequestHeaders(c.req.raw.headers));
      const page = ["document", "iframe"].includes(c.req.header("Sec-Fetch-Dest") ?? "");
      headers.set("X-Machinectl-User", email);
      headers.set("X-Machinectl-Preview-Port", String(port));
      headers.set("X-Machinectl-Preview-Path", path);
      if (page) headers.set("X-Machinectl-Preview-Page", "1");
      const answer = await machineHostStub(c.env.MACHINE_HOST, email, target.machine.slot).fetch(new Request(new Request("http://internal/preview", c.req.raw), { headers, redirect: "manual" }));
      if (answer.headers.has(PREVIEW_ERROR_HEADER)) return refuse(answer.status, "PREVIEW_FAILED", await answer.text() || "The preview failed.");
      const contained = containPreview(answer, machine, port, path);
      if (contained) return contained;
      await answer.body?.cancel();
      return refuse(502, "REDIRECT_REFUSED", "The dev server redirected outside localhost. Previews do not follow that.");
    } catch (error) {
      return refuse(502, "PREVIEW_FAILED", error instanceof Error ? error.message : String(error));
    }
  });

  const BLOODTERM_NATIVE_PORT = 7890;
  const BLOODTERM_MACHINE_PATH = /^\/api\/machinectl\/bloodterm\/[^/]+(\/.*)?$/;

  app.all("/api/machinectl/bloodterm/:machine", (c) => {
    const url = new URL(c.req.url);
    return c.redirect(`${url.pathname}/${url.search}`, 302);
  });

  app.all("/api/machinectl/bloodterm/:machine/*", async (c) => {
    const refuse = (status: number, code: string, message: string) => Response.json({ ok: false, command: c.req.path, error: { code, message }, next_actions: [] }, { status });
    const url = new URL(c.req.url);
    const machine = c.req.param("machine");
    const email = c.get("identity").email.toLowerCase();
    const path = `${BLOODTERM_MACHINE_PATH.exec(url.pathname)?.[1] ?? "/"}${url.search}`;
    try {
      const target = await resolveMachine(c.env.DB, c.env.MACHINE_HOST, email, machine);
      if (!target.ok) return refuse(409, "MACHINE_NOT_AVAILABLE", target.message);
      const stub = machineHostStub(c.env.MACHINE_HOST, email, target.machine.slot);
      if (isWebSocketUpgrade(c.req.header("Upgrade"))) {
        return stub.fetch(new Request(`http://internal/preview-ws?port=${BLOODTERM_NATIVE_PORT}&path=${encodeURIComponent(path)}`, {
          headers: { Upgrade: "websocket" },
        }));
      }
      if (!METHODS.has(c.req.method)) return refuse(405, "BAD_METHOD", "That HTTP method is not supported.");
      if (Number(c.req.header("Content-Length") ?? 0) > PREVIEW_BODY_BYTES) return refuse(413, "BODY_TOO_LARGE", "The request is larger than the 10 MB limit.");
      const headers = new Headers(previewRequestHeaders(c.req.raw.headers));
      const page = ["document", "iframe"].includes(c.req.header("Sec-Fetch-Dest") ?? "");
      headers.set("X-Machinectl-User", email);
      headers.set("X-Machinectl-Preview-Port", String(BLOODTERM_NATIVE_PORT));
      headers.set("X-Machinectl-Preview-Path", path);
      if (page) headers.set("X-Machinectl-Preview-Page", "1");
      const answer = await stub.fetch(new Request(new Request("http://internal/preview", c.req.raw), { headers, redirect: "manual" }));
      if (answer.headers.has(PREVIEW_ERROR_HEADER)) return refuse(answer.status, "BLOODTERM_FAILED", await answer.text() || "Bloodterm on machine failed.");
      const outHeaders = new Headers(answer.headers);
      for (const drop of ["set-cookie", "set-cookie2", "x-frame-options", "clear-site-data", "content-security-policy", "content-security-policy-report-only"]) outHeaders.delete(drop);
      const socketOrigin = `${url.protocol === "https:" ? "wss:" : "ws:"}//${url.host}`;
      outHeaders.set("Cache-Control", "private, no-store");
      outHeaders.set("Referrer-Policy", "no-referrer");
      outHeaders.set("X-Content-Type-Options", "nosniff");
      const ct = outHeaders.get("content-type") || "";
      if (ct.includes("text/html") || ct.includes("javascript")) {
        outHeaders.set(
          "Content-Security-Policy",
          `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ${socketOrigin} data:; frame-ancestors 'self'; img-src data:; base-uri 'none'; form-action 'none'`,
        );
      }
      return new Response(answer.body, { status: answer.status, headers: outHeaders });
    } catch (error) {
      return refuse(502, "BLOODTERM_FAILED", error instanceof Error ? error.message : String(error));
    }
  });
}
