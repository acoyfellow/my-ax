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
}
