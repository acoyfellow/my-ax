import type { Context, Hono } from "hono";
import type { AppEnv } from "../app-env";
import type { ApiResponse } from "../types";
import { parseCanvasBoard } from "../canvas-board";
import { saveSessionCanvas } from "../canvas-tools";
import { containLivePage, liveTabShell, withoutLogin } from "../live-page";
import {
  appendSporeReceipt,
  createSporeCheckpoint,
  currentSporeIfcState,
  deleteSporeFile,
  listSporeCheckpoints,
  listSporeFiles,
  loadSporeFileMap,
  readSporeFile,
  readSporeReceipts,
  replaceSporeFileMap,
  rewindSporeCheckpoint,
  writeSporeFile,
} from "../spore/cell";
import { setSporeTriage } from "../domain/Session/SporeTriage.store";
import { vfsList, vfsRead, vfsWrite } from "../spore/vfs";
import { IFC_LABELS } from "../spore/vendor/ifc-lattice.mjs";
import { buildBoxPreviewManifest, serveBoxLivePreview } from "../spore/vendor/box-preview.mjs";
import { handleGitInfoRefs, handleGitReceivePack, handleGitUploadPack } from "../spore/vendor/git-smart-http.mjs";
import { runCdpBrowserAction, validateBrowserAction } from "../spore/vendor/browser-engine.mjs";
import { createRailEventStream, resolveDeployVersion, stampVersionHeader } from "../spore/vendor/hot-reload.mjs";

async function assertOwnedSession(c: Context<AppEnv>, sessionId: string): Promise<boolean> {
  const email = c.get("identity").email.toLowerCase();
  const row = await c.env.DB.prepare("SELECT id FROM sessions WHERE id = ? AND owner_email = ?")
    .bind(sessionId, email)
    .first<{ id: string }>();
  return Boolean(row);
}

function notFound(c: Context<AppEnv>) {
  return c.json<ApiResponse>({
    ok: false,
    command: c.req.path,
    error: { code: "SESSION_NOT_FOUND", message: "Session not found" },
    next_actions: [],
  }, 404);
}

export function registerSporeRoutes(app: Hono<AppEnv>) {
  app.put("/api/spores/:id", async (c) => {
    const id = c.req.param("id");
    const owner = c.get("identity").email.toLowerCase();
    const body = await c.req.json<{state?: unknown}>().catch(() => null);
    const state = body?.state;
    if (state !== "saved" && state !== "dismissed" && state !== "inbox") return c.json({ok:false},400);
    if (!(await assertOwnedSession(c,id))) return notFound(c);
    await setSporeTriage(c.env.DB, owner, id, state);
    return c.json({ok:true,result:{state}});
  });

  app.get("/api/spores", async (c) => {
    const owner = c.get("identity").email.toLowerCase();
    const rows = await c.env.DB.prepare(`SELECT s.id, s.name, s.status, COALESCE(t.state,'inbox') AS triage,
      (SELECT count(*) FROM session_spore_files f WHERE f.owner_email=s.owner_email AND f.session_id=s.id) AS files,
      (SELECT count(*) FROM session_spore_checkpoints p WHERE p.owner_email=s.owner_email AND p.session_id=s.id) AS checkpoints,
      (SELECT count(*) FROM session_spore_receipts r WHERE r.owner_email=s.owner_email AND r.session_id=s.id) AS receipts,
      (SELECT outcome FROM session_spore_receipts r WHERE r.owner_email=s.owner_email AND r.session_id=s.id ORDER BY seq DESC LIMIT 1) AS outcome
      FROM sessions s LEFT JOIN spore_triage t ON t.session_id=s.id AND t.owner_email=s.owner_email WHERE s.owner_email=? AND s.id IN (
        SELECT session_id FROM session_spore_files WHERE owner_email=? UNION
        SELECT session_id FROM session_spore_checkpoints WHERE owner_email=? UNION
        SELECT session_id FROM session_spore_receipts WHERE owner_email=?
      ) ORDER BY s.updated_at DESC LIMIT 100`).bind(owner,owner,owner,owner).all();
    c.header("Cache-Control", "private, no-store");
    return c.json({ok:true, result:rows.results});
  });
  app.get("/api/sessions/:id/spore/files", async (c) => {
    const sessionId = c.req.param("id");
    if (!(await assertOwnedSession(c, sessionId))) return notFound(c);
    const files = await listSporeFiles(c.env.DB, c.get("identity").email, sessionId);
    const fileMap = await loadSporeFileMap(c.env.DB, c.get("identity").email, sessionId);
    const manifest = buildBoxPreviewManifest({
      boxName: sessionId.slice(0, 12),
      fileMap,
      origin: new URL(c.req.url).origin,
    });
    return c.json<ApiResponse>({
      ok: true,
      command: c.req.path,
      result: {
        sessionId,
        files,
        liveUrl: `/api/sessions/${encodeURIComponent(sessionId)}/live/`,
        gitUrl: `${new URL(c.req.url).origin}/api/sessions/${encodeURIComponent(sessionId)}/git`,
        mode: manifest.mode,
        entryPath: manifest.entryPath,
        zeroContainers: true,
      },
      next_actions: [],
    });
  });

  app.get("/api/sessions/:id/spore/files/*", async (c) => {
    const sessionId = c.req.param("id");
    if (!(await assertOwnedSession(c, sessionId))) return notFound(c);
    const prefix = `/api/sessions/${encodeURIComponent(sessionId)}/spore/files/`;
    const rawPrefix = `/api/sessions/${sessionId}/spore/files/`;
    const pathname = new URL(c.req.url).pathname;
    const rel = pathname.startsWith(prefix)
      ? decodeURIComponent(pathname.slice(prefix.length))
      : pathname.startsWith(rawPrefix)
        ? decodeURIComponent(pathname.slice(rawPrefix.length))
        : "";
    try {
      const file = await readSporeFile(c.env.DB, c.get("identity").email, sessionId, rel);
      if (!file) {
        return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: `File not found: ${rel}` }, next_actions: [] }, 404);
      }
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { file }, next_actions: [] });
    } catch (error) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_PATH", message: error instanceof Error ? error.message : String(error) }, next_actions: [] }, 400);
    }
  });

  app.put("/api/sessions/:id/spore/files/*", async (c) => {
    const sessionId = c.req.param("id");
    if (!(await assertOwnedSession(c, sessionId))) return notFound(c);
    const rawPrefix = `/api/sessions/${sessionId}/spore/files/`;
    const pathname = new URL(c.req.url).pathname;
    const rel = decodeURIComponent(pathname.slice(pathname.indexOf("/spore/files/") + "/spore/files/".length));
    const contentType = c.req.header("content-type") ?? "";
    let content = "";
    if (contentType.includes("application/json")) {
      const body = (await c.req.json().catch(() => null)) as { content?: unknown } | null;
      content = typeof body?.content === "string" ? body.content : "";
    } else {
      content = await c.req.text();
    }
    try {
      const written = await writeSporeFile(c.env.DB, c.get("identity").email, sessionId, rel || rawPrefix, content);
      await appendSporeReceipt(c.env.DB, c.get("identity").email, sessionId, {
        action: "http.file.write",
        target: written.path,
        outcome: "ok",
        detail: `wrote ${written.bytes} bytes`,
      });
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: written, next_actions: [] });
    } catch (error) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "WRITE_FAILED", message: error instanceof Error ? error.message : String(error) }, next_actions: [] }, 400);
    }
  });

  app.delete("/api/sessions/:id/spore/files/*", async (c) => {
    const sessionId = c.req.param("id");
    if (!(await assertOwnedSession(c, sessionId))) return notFound(c);
    const pathname = new URL(c.req.url).pathname;
    const rel = decodeURIComponent(pathname.slice(pathname.indexOf("/spore/files/") + "/spore/files/".length));
    try {
      const res = await deleteSporeFile(c.env.DB, c.get("identity").email, sessionId, rel);
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: res, next_actions: [] });
    } catch (error) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "DELETE_FAILED", message: error instanceof Error ? error.message : String(error) }, next_actions: [] }, 400);
    }
  });

  app.get("/api/sessions/:id/spore/vfs", async (c) => {
    const sessionId = c.req.param("id");
    if (!(await assertOwnedSession(c, sessionId))) return notFound(c);
    const targetPath = c.req.query("path") || "/";
    const mode = c.req.query("op") || "ls";
    try {
      if (mode === "read") {
        const res = await vfsRead(c.env, c.get("identity"), sessionId, targetPath);
        if (!res) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: `Not found: ${targetPath}` }, next_actions: [] }, 404);
        return c.json<ApiResponse>({ ok: true, command: c.req.path, result: res, next_actions: [] });
      }
      const res = await vfsList(c.env, c.get("identity"), sessionId, targetPath);
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: res, next_actions: [] });
    } catch (error) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "VFS_ERROR", message: error instanceof Error ? error.message : String(error) }, next_actions: [] }, 400);
    }
  });

  app.put("/api/sessions/:id/spore/vfs", async (c) => {
    const sessionId = c.req.param("id");
    if (!(await assertOwnedSession(c, sessionId))) return notFound(c);
    const body = (await c.req.json().catch(() => null)) as { path?: unknown; content?: unknown } | null;
    try {
      const written = await vfsWrite(c.env, c.get("identity"), sessionId, String(body?.path ?? ""), String(body?.content ?? ""));
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: written, next_actions: [] });
    } catch (error) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "VFS_WRITE_ERROR", message: error instanceof Error ? error.message : String(error) }, next_actions: [] }, 400);
    }
  });

  app.get("/api/sessions/:id/spore/checkpoints", async (c) => {
    const sessionId = c.req.param("id");
    if (!(await assertOwnedSession(c, sessionId))) return notFound(c);
    const checkpoints = await listSporeCheckpoints(c.env.DB, c.get("identity").email, sessionId);
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { checkpoints }, next_actions: [] });
  });

  app.post("/api/sessions/:id/spore/checkpoints", async (c) => {
    const sessionId = c.req.param("id");
    if (!(await assertOwnedSession(c, sessionId))) return notFound(c);
    const body = (await c.req.json().catch(() => ({}))) as { label?: unknown };
    const cp = await createSporeCheckpoint(c.env.DB, c.get("identity").email, sessionId, String(body?.label ?? "checkpoint"));
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { checkpoint: cp }, next_actions: [] }, 201);
  });

  app.post("/api/sessions/:id/spore/checkpoints/:cpId/rewind", async (c) => {
    const sessionId = c.req.param("id");
    const cpId = c.req.param("cpId");
    if (!(await assertOwnedSession(c, sessionId))) return notFound(c);
    const rewound = await rewindSporeCheckpoint(c.env.DB, c.get("identity").email, sessionId, cpId);
    if (!rewound) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "CHECKPOINT_NOT_FOUND", message: `Checkpoint not found: ${cpId}` }, next_actions: [] }, 404);
    }
    if (rewound.canvasJson !== null) {
      await saveSessionCanvas(c.env, c.get("identity"), sessionId, parseCanvasBoard(rewound.canvasJson).cards);
    }
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { rewound }, next_actions: [] });
  });

  app.post("/api/sessions/:id/spore/fork", async (c) => {
    const sourceSessionId = c.req.param("id");
    if (!(await assertOwnedSession(c, sourceSessionId))) return notFound(c);
    const body = (await c.req.json().catch(() => ({}))) as { targetSessionId?: unknown };
    const targetSessionId = typeof body?.targetSessionId === "string" ? body.targetSessionId.trim() : "";
    if (!targetSessionId || !(await assertOwnedSession(c, targetSessionId))) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "TARGET_SESSION_REQUIRED", message: "Owned targetSessionId is required" }, next_actions: [] }, 400);
    }
    const email = c.get("identity").email.toLowerCase();
    const sourceFiles = await loadSporeFileMap(c.env.DB, email, sourceSessionId);
    const copied = await replaceSporeFileMap(c.env.DB, email, targetSessionId, sourceFiles);
    const srcCanvas = await c.env.DB.prepare("SELECT canvas_json FROM sessions WHERE id = ? AND owner_email = ?")
      .bind(sourceSessionId, email)
      .first<{ canvas_json: string | null }>();
    if (srcCanvas?.canvas_json) {
      await saveSessionCanvas(c.env, c.get("identity"), targetSessionId, parseCanvasBoard(srcCanvas.canvas_json).cards);
    }
    await appendSporeReceipt(c.env.DB, email, targetSessionId, {
      action: "spore.fork",
      target: sourceSessionId,
      outcome: "ok",
      detail: `forked ${copied} files from ${sourceSessionId}`,
    });
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { sourceSessionId, targetSessionId, copiedFiles: copied }, next_actions: [] });
  });

  app.get("/api/sessions/:id/spore/receipts", async (c) => {
    const sessionId = c.req.param("id");
    if (!(await assertOwnedSession(c, sessionId))) return notFound(c);
    const data = await readSporeReceipts(c.env.DB, c.get("identity").email, sessionId, 200);
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: data, next_actions: [] });
  });

  app.post("/api/sessions/:id/spore/browser", async (c) => {
    const sessionId = c.req.param("id");
    if (!(await assertOwnedSession(c, sessionId))) return notFound(c);
    const browserBinding = (c.env as unknown as { BROWSER?: unknown }).BROWSER;
    if (!browserBinding) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BROWSER_UNAVAILABLE", message: "env.BROWSER binding is not configured" }, next_actions: [] }, 503);
    }
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      const validated = validateBrowserAction(body);
      if (!validated.ok) {
        return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BROWSER_ACTION_INVALID", message: validated.error }, next_actions: [] }, 400);
      }
      const result = await runCdpBrowserAction({ env: { BROWSER: browserBinding }, ...validated.value });
      await appendSporeReceipt(c.env.DB, c.get("identity").email, sessionId, {
        action: `browser.${String(validated.value.action ?? "run")}`,
        target: String(validated.value.url ?? validated.value.selector ?? "page"),
        joinTaintBit: IFC_LABELS.UNTRUSTED_WEB,
        outcome: result.ok === false ? "error" : "ok",
        detail: `title=${String(result.title ?? "").slice(0, 80)}`,
      });
      const ifc = await currentSporeIfcState(c.env.DB, c.get("identity").email, sessionId);
      return c.json<ApiResponse>({ ok: result.ok !== false, command: c.req.path, result: { ...result, ifc }, next_actions: [] });
    } catch (error) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BROWSER_ACTION_FAILED", message: error instanceof Error ? error.message : String(error) }, next_actions: [] }, 400);
    }
  });

  const serveLive = async (c: Context<AppEnv>) => {
    const sessionId = c.req.param("id") ?? "";
    if (!sessionId || !(await assertOwnedSession(c, sessionId))) return notFound(c);
    const shell = liveTabShell(c.req.raw);
    if (shell) return shell;
    const reqUrl = new URL(c.req.url);
    const marker = "/live";
    const idx = reqUrl.pathname.indexOf(marker);
    const subpath = idx >= 0 ? reqUrl.pathname.slice(idx + marker.length) || "/" : "/";
    const fileMap = await loadSporeFileMap(c.env.DB, c.get("identity").email, sessionId);
    const res = await serveBoxLivePreview({
      env: c.env,
      boxName: sessionId.slice(0, 12),
      fileMap,
      request: new Request(c.req.raw, { headers: withoutLogin(c.req.raw.headers) }),
      subpath,
      origin: reqUrl.origin,
    });
    return stampVersionHeader(await containLivePage(c.req.raw, res), resolveDeployVersion(c.env));
  };

  app.all("/api/sessions/:id/live", (c) => c.redirect(`${c.req.path}/`, 301));
  app.all("/api/sessions/:id/live/*", serveLive);

  app.get("/api/sessions/:id/git/info/refs", async (c) => {
    const sessionId = c.req.param("id");
    if (!(await assertOwnedSession(c, sessionId))) return notFound(c);
    const service = c.req.query("service") || "git-upload-pack";
    const fileMap = await loadSporeFileMap(c.env.DB, c.get("identity").email, sessionId);
    return handleGitInfoRefs({ service, fileMap, boxName: sessionId.slice(0, 12) });
  });

  app.post("/api/sessions/:id/git/git-upload-pack", async (c) => {
    const sessionId = c.req.param("id");
    if (!(await assertOwnedSession(c, sessionId))) return notFound(c);
    const fileMap = await loadSporeFileMap(c.env.DB, c.get("identity").email, sessionId);
    return handleGitUploadPack({
      fileMap,
      boxName: sessionId.slice(0, 12),
      requestBody: await c.req.arrayBuffer(),
    });
  });

  app.post("/api/sessions/:id/git/git-receive-pack", async (c) => {
    const sessionId = c.req.param("id");
    if (!(await assertOwnedSession(c, sessionId))) return notFound(c);
    const email = c.get("identity").email.toLowerCase();
    const fileMap = await loadSporeFileMap(c.env.DB, email, sessionId);
    const result = await handleGitReceivePack({
      fileMap,
      boxName: sessionId.slice(0, 12),
      requestBody: await c.req.arrayBuffer(),
      onApplyFiles: async (nextFiles) => {
        const count = await replaceSporeFileMap(c.env.DB, email, sessionId, nextFiles);
        await appendSporeReceipt(c.env.DB, email, sessionId, {
          action: "git.receive_pack",
          target: sessionId,
          outcome: "ok",
          detail: `pushed ${count} workspace files`,
        });
      },
    });
    return result.response;
  });

  app.get("/api/rail/gate", async (c) => {
    const started = Date.now();
    const version = resolveDeployVersion(c.env);
    const email = c.get("identity").email.toLowerCase();
    const dbProbe = await c.env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>().catch(() => null);
    const recentFindings = await c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM attention_items
       WHERE owner_email = ? AND dedupe_key LIKE 'scout:%' AND seen_at IS NULL`,
    )
      .bind(email)
      .first<{ cnt: number }>()
      .catch(() => ({ cnt: 0 }));
    const latencyMs = Date.now() - started;
    const checks = [
      { id: "db_read", ok: dbProbe?.ok === 1, detail: dbProbe?.ok === 1 ? "D1 reachable" : "D1 failed" },
      { id: "loader_bound", ok: Boolean((c.env as unknown as { LOADER?: unknown }).LOADER), detail: "env.LOADER bound" },
      { id: "browser_bound", ok: Boolean((c.env as unknown as { BROWSER?: unknown }).BROWSER), detail: "env.BROWSER bound" },
      { id: "latency", ok: latencyMs < 2500, detail: `${latencyMs}ms` },
    ];
    const ok = checks.every((ch) => ch.ok);
    const res = c.json<ApiResponse>({
      ok,
      command: c.req.path,
      result: {
        version,
        latencyMs,
        unseenScoutFindings: Number(recentFindings?.cnt ?? 0),
        checks,
      },
      next_actions: [],
    }, ok ? 200 : 503);
    return stampVersionHeader(res, version);
  });

  app.get("/api/version/stream", (c) => {
    const version = resolveDeployVersion(c.env);
    return createRailEventStream({
      boxName: "my-ax",
      releaseId: version,
      version,
      signal: c.req.raw.signal,
    });
  });
}
