import type { ToolContext, ToolDef } from "../types";
import { addCanvasCard, defaultCanvasCardSize, parseCanvasBoard } from "../canvas-board";
import { readSessionCanvas, saveSessionCanvas } from "../canvas-tools";
import {
  appendSporeReceipt,
  createSporeCheckpoint,
  currentSporeIfcState,
  grepSporeFiles,
  listSporeCheckpoints,
  loadSporeFileMap,
  readSporeReceipts,
  rewindSporeCheckpoint,
} from "./cell";
import { vfsDelete, vfsList, vfsRead, vfsWrite } from "./vfs";
import { IFC_LABELS } from "./vendor/ifc-lattice.mjs";
import { detectPreviewEntrypoint, serveBoxLivePreview } from "./vendor/box-preview.mjs";
import { runCdpBrowserAction, validateBrowserAction } from "./vendor/browser-engine.mjs";

export const SPORE_TOOL: ToolDef = {
  name: "spore",
  description:
    "Zero-container per-conversation Spore cell (~5ms, no Linux container needed). Supports Plan 9 /mnt/* VFS (/mnt/workspace/*, /mnt/canvas/board.json, /mnt/scout/findings.json, /mnt/receipts/chain.json, /mnt/ifc/state.json, /mnt/checkpoints/list.json), atomic checkpoints & rewind, live full-stack Cloudflare Worker previews via env.LOADER (pinned straight to the right-hand canvas; zero-egress: globalOutbound is null, so no outbound fetch()), zero-container Chromium CDP via env.BROWSER (taint-tracked via IFC), and SHA-256 verifiable tool receipts. Actions: ls, read, write, delete, grep, checkpoint, checkpoints, rewind, preview, browser, receipts, ifc.",
  parameters: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: [
          "ls",
          "read",
          "write",
          "delete",
          "grep",
          "checkpoint",
          "checkpoints",
          "rewind",
          "preview",
          "browser",
          "receipts",
          "ifc",
        ],
      },
      path: { type: "string", description: "Workspace path (e.g. worker.js, index.html) or /mnt/* path" },
      content: { type: "string", description: "File content for write" },
      pattern: { type: "string", description: "Search string for grep" },
      label: { type: "string", description: "Checkpoint label or Live App card title" },
      checkpointId: { type: "string", description: "Checkpoint ID for rewind" },
      pinToCanvas: { type: "boolean", description: "When action=preview, also pin the Live App to the right-hand canvas (default true)" },
      browserAction: {
        type: "object",
        description: "Zero-container env.BROWSER CDP action: { action: goto|click|type|eval|screenshot|a11y|console, url?, selector?, text?, expression? }",
      },
    },
    required: ["action"],
  },
  async execute(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const action = String(args.action ?? "").trim();
    const { env, identity, sessionId } = ctx;

    if (action === "ls") {
      const res = await vfsList(env, identity, sessionId, typeof args.path === "string" ? args.path : "/");
      return JSON.stringify({ ok: true, ...res });
    }

    if (action === "read") {
      const path = String(args.path ?? "");
      const file = await vfsRead(env, identity, sessionId, path);
      if (!file) return JSON.stringify({ ok: false, error: `Not found: ${path}` });
      return JSON.stringify({ ok: true, ...file });
    }

    if (action === "write") {
      const path = String(args.path ?? "");
      const content = String(args.content ?? "");
      const written = await vfsWrite(env, identity, sessionId, path, content);
      return JSON.stringify({ ok: true, ...written });
    }

    if (action === "delete") {
      const path = String(args.path ?? "");
      const res = await vfsDelete(env, identity, sessionId, path);
      return JSON.stringify({ ok: true, ...res });
    }

    if (action === "grep") {
      const pattern = String(args.pattern ?? "");
      const hits = await grepSporeFiles(env.DB, identity.email, sessionId, pattern);
      return JSON.stringify({ ok: true, pattern, count: hits.length, hits });
    }

    if (action === "checkpoint") {
      const cp = await createSporeCheckpoint(env.DB, identity.email, sessionId, String(args.label ?? "checkpoint"));
      return JSON.stringify({ ok: true, checkpoint: cp });
    }

    if (action === "checkpoints") {
      const list = await listSporeCheckpoints(env.DB, identity.email, sessionId);
      return JSON.stringify({ ok: true, checkpoints: list });
    }

    if (action === "rewind") {
      const cpId = String(args.checkpointId ?? "").trim();
      if (!cpId) return JSON.stringify({ ok: false, error: "checkpointId is required" });
      const rewound = await rewindSporeCheckpoint(env.DB, identity.email, sessionId, cpId);
      if (!rewound) return JSON.stringify({ ok: false, error: `Checkpoint not found: ${cpId}` });
      if (rewound.canvasJson !== null) {
        const parsed = parseCanvasBoard(rewound.canvasJson);
        await saveSessionCanvas(env, identity, sessionId, parsed.cards);
      }
      return JSON.stringify({ ok: true, rewound });
    }

    if (action === "preview") {
      const fileMap = await loadSporeFileMap(env.DB, identity.email, sessionId);
      const detected = detectPreviewEntrypoint(fileMap);
      const liveUrl = `/api/sessions/${encodeURIComponent(sessionId)}/live/`;
      const rev = Date.now().toString(36);
      const pinnedUrl = `${liveUrl}?rev=${rev}`;
      const gitUrl = `/api/sessions/${encodeURIComponent(sessionId)}/git`;
      let smokeStatus: number | null = null;
      let smokeOk = true;
      let smokeContentType: string | null = null;
      let smokeError: string | null = null;
      if (detected.mode === "worker-js") {
        try {
          const smokeResp = await serveBoxLivePreview({
            env,
            boxName: sessionId,
            fileMap,
            request: new Request("https://preview.local/", { method: "GET" }),
            subpath: "/",
          });
          smokeStatus = smokeResp.status;
          smokeContentType = smokeResp.headers.get("content-type");
          smokeOk = smokeResp.ok;
          if (!smokeResp.ok) {
            const raw = (await smokeResp.text().catch(() => "")).slice(0, 800);
            try {
              const parsed = JSON.parse(raw) as { error?: unknown };
              smokeError = typeof parsed?.error === "string" ? parsed.error : raw || `HTTP ${smokeResp.status}`;
            } catch {
              smokeError = raw || `HTTP ${smokeResp.status}`;
            }
          }
        } catch (err) {
          smokeOk = false;
          smokeStatus = 502;
          smokeError = err instanceof Error ? err.message : String(err);
        }
      }
      const pin = smokeOk && args.pinToCanvas !== false;
      if (pin) {
        const current = await readSessionCanvas(env, identity, sessionId);
        const title = typeof args.label === "string" && args.label.trim() ? args.label.trim() : "Live App";
        const next = addCanvasCard(
          { cards: current?.cards ?? [] },
          {
            id: `app:${sessionId.slice(0, 8)}`,
            kind: "app",
            title,
            url: pinnedUrl,
            size: defaultCanvasCardSize("app"),
          },
        );
        await saveSessionCanvas(env, identity, sessionId, next.cards, { open: true });
      }
      await appendSporeReceipt(env.DB, identity.email, sessionId, {
        action: "spore.preview",
        target: liveUrl,
        outcome: smokeOk ? "ok" : "error",
        detail: `mode=${detected.mode} entry=${detected.entryPath ?? "directory"} status=${smokeStatus ?? "n/a"} pinned=${pin}${smokeError ? ` error=${smokeError.slice(0, 120)}` : ""}`,
      });
      return JSON.stringify({
        ok: smokeOk,
        mode: detected.mode,
        entryPath: detected.entryPath,
        liveUrl,
        pinnedUrl,
        rev,
        gitUrl,
        zeroContainers: true,
        globalOutbound: null,
        smokeStatus,
        smokeOk,
        smokeContentType,
        ...(smokeError ? { smokeError, error: smokeError } : {}),
        pinnedToCanvas: pin,
      });
    }

    if (action === "browser") {
      const raw = (args.browserAction && typeof args.browserAction === "object"
        ? args.browserAction
        : {}) as Record<string, unknown>;
      const browserBinding = (env as unknown as { BROWSER?: unknown }).BROWSER;
      if (!browserBinding) {
        return JSON.stringify({ ok: false, error: "env.BROWSER binding is not configured" });
      }
      const validated = validateBrowserAction(raw);
      if (!validated.ok) {
        return JSON.stringify({ ok: false, error: validated.error });
      }
      const result = await runCdpBrowserAction({
        env: { BROWSER: browserBinding },
        ...validated.value,
      });
      await appendSporeReceipt(env.DB, identity.email, sessionId, {
        action: `browser.${String(validated.value.action ?? "run")}`,
        target: String(validated.value.url ?? validated.value.selector ?? "page"),
        joinTaintBit: IFC_LABELS.UNTRUSTED_WEB,
        outcome: result.ok === false ? "error" : "ok",
        detail: `status=${String(result.status ?? "ok")} title=${String(result.title ?? "").slice(0, 80)}`,
      });
      return JSON.stringify({ ok: result.ok !== false, tainted: "UNTRUSTED_WEB", result });
    }

    if (action === "receipts") {
      const data = await readSporeReceipts(env.DB, identity.email, sessionId, 100);
      return JSON.stringify({ ok: true, ...data });
    }

    if (action === "ifc") {
      const state = await currentSporeIfcState(env.DB, identity.email, sessionId);
      return JSON.stringify({ ok: true, ...state });
    }

    return JSON.stringify({ ok: false, error: `Unknown spore action: ${action}` });
  },
};
