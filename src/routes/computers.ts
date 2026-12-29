import type { Context } from "hono";
import type { Hono } from "hono";
import type { AppEnv } from "../app-env";
import type { ApiResponse } from "../types";
import { containScreen } from "../computer-screen-page";
import { withoutLogin } from "../live-page";
import { normalizeComputerId, screenContainerPath } from "../computer-id";
import { buildComputerBrowserCommand, isBrowserOnlyComputer, optionalBrowserUrl, parseComputerBrowserAction } from "../computer-browser";
import { COMPUTER_SCREEN_PORT, deleteComputer, ensureBrowserDisplay, ensureComputerDisplay, getComputerRow, getNamedComputer, getNamedComputerStub, listNamedComputers, recordComputer, renameComputer, snapshotNamedComputer } from "../named-computer";

export function screenUpstreamUrl(requestUrl: string, containerPath: string): string {
  return `http://localhost:${COMPUTER_SCREEN_PORT}${containerPath}${new URL(requestUrl).search}`;
}

async function proxyScreen(c: Context<AppEnv>) {
  let computerId: string;
  let rest: string;
  try {
    computerId = normalizeComputerId(String(c.req.param("id") ?? ""));
    rest = screenContainerPath(new URL(c.req.url).pathname, computerId);
  } catch (error) {
    return c.json<ApiResponse>({
      ok: false,
      command: c.req.path,
      error: { code: "BAD_REQUEST", message: error instanceof Error ? error.message : String(error) },
      next_actions: [],
    }, 400);
  }
  try {
    const reqUrl = new URL(c.req.url);
    const browserMode = isBrowserOnlyComputer(computerId, reqUrl.searchParams);
    const isWs = (c.req.header("Upgrade") ?? "").toLowerCase() === "websocket";
    const isSubresource = rest !== "/" || isWs;

    const ensureReady = async () => {
      const { sandbox } = await getNamedComputer(c.env, c.get("identity"), computerId, { restoreLatest: !browserMode });
      if (browserMode) {
        await ensureBrowserDisplay(sandbox, optionalBrowserUrl(reqUrl.searchParams.get("url")));
      } else {
        await ensureComputerDisplay(sandbox);
      }
      return sandbox;
    };

    // The computer runs agent code, so it never gets the owner's login.
    const screenRequest = () => {
      const request = new Request(screenUpstreamUrl(c.req.url, rest), c.req.raw);
      return new Request(request, { headers: withoutLogin(request.headers) });
    };
    const upstream = screenRequest();
    if (isSubresource) {
      const { sandbox } = getNamedComputerStub(c.env, c.get("identity"), computerId);
      try {
        if (isWs) return await containScreen(rest, await sandbox.wsConnect(upstream, COMPUTER_SCREEN_PORT));
        return await containScreen(rest, await sandbox.containerFetch(upstream, COMPUTER_SCREEN_PORT));
      } catch {
        const booted = await ensureReady();
        if (isWs) return await containScreen(rest, await booted.wsConnect(screenRequest(), COMPUTER_SCREEN_PORT));
        return await containScreen(rest, await booted.containerFetch(screenRequest(), COMPUTER_SCREEN_PORT));
      }
    }

    const sandbox = await ensureReady();
    return await containScreen(rest, await sandbox.containerFetch(upstream, COMPUTER_SCREEN_PORT));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return c.json<ApiResponse>({
      ok: false,
      command: c.req.path,
      error: { code: "COMPUTER_DISPLAY_FAILED", message },
      next_actions: [],
    }, 502);
  }
}

class ComputerNotFound extends Error {
  constructor() {
    super("Computer not found.");
  }
}

async function computerResult(c: Context<AppEnv>, work: () => Promise<unknown>, okStatus: 200 | 201 = 200) {
  try {
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: await work(), next_actions: [] }, okStatus);
  } catch (error) {
    const notFound = error instanceof ComputerNotFound;
    return c.json<ApiResponse>({
      ok: false,
      command: c.req.path,
      error: { code: notFound ? "NOT_FOUND" : "BAD_REQUEST", message: error instanceof Error ? error.message : String(error) },
      next_actions: [],
    }, notFound ? 404 : 400);
  }
}

export function registerComputerRoutes(app: Hono<AppEnv>) {
  app.get("/api/computers", async (c) => {
    const computers = await listNamedComputers(c.env, c.get("identity"));
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { computers }, next_actions: [] });
  });

  app.post("/api/computers", async (c) => {
    const body = await c.req.json<{ id?: string; title?: string }>().catch(() => ({}) as { id?: string; title?: string });
    return computerResult(c, async () => {
      const row = await recordComputer(c.env, c.get("identity"), String(body.id ?? ""), body.title);
      return { computer: row };
    }, 201);
  });

  app.get("/api/computers/:id", async (c) => computerResult(c, async () => {
    const row = await getComputerRow(c.env, c.get("identity"), c.req.param("id"));
    if (!row) throw new ComputerNotFound();
    return { computer: row };
  }));

  app.patch("/api/computers/:id", async (c) => {
    const body = await c.req.json<{ title?: string }>().catch(() => ({}) as { title?: string });
    return computerResult(c, async () => {
      if (!(await renameComputer(c.env, c.get("identity"), c.req.param("id"), String(body.title ?? "")))) throw new ComputerNotFound();
      return { computer: await getComputerRow(c.env, c.get("identity"), c.req.param("id")) };
    });
  });

  app.delete("/api/computers/:id", async (c) => computerResult(c, async () => {
    if (!(await deleteComputer(c.env, c.get("identity"), c.req.param("id")))) throw new ComputerNotFound();
    return { deleted: c.req.param("id") };
  }));

  app.post("/api/computers/:id/snapshot", async (c) => computerResult(c, async () => {
    const snap = await snapshotNamedComputer(c.env, c.get("identity"), c.req.param("id"));
    return { computerId: snap.computerId, backupId: snap.backup.id };
  }));

  app.post("/api/computers/:id/browser", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    return computerResult(c, async () => {
      const action = parseComputerBrowserAction(body);
      const computerId = normalizeComputerId(c.req.param("id"));
      await recordComputer(c.env, c.get("identity"), computerId, computerId);
      const { sandbox } = await getNamedComputer(c.env, c.get("identity"), computerId, { restoreLatest: false });
      const launched = await ensureBrowserDisplay(sandbox, "url" in action ? action.url : undefined);
      if (!launched) {
        const cmd = buildComputerBrowserCommand(action);
        const out = await sandbox.exec(cmd, { cwd: "/", timeout: 20_000, env: { DISPLAY: ":1" } });
        if (out.exitCode !== 0) {
          throw new Error(out.stderr || out.stdout || `browser ${action.action} failed`);
        }
      }
      return {
        computerId,
        action: action.action,
        ...("url" in action && action.url ? { url: action.url } : {}),
      };
    });
  });

  app.all("/api/computers/:id/screen", (c) => c.redirect(`${c.req.path}/`, 301));
  app.all("/api/computers/:id/screen/*", proxyScreen);
}
