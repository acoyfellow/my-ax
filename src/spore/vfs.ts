import type { AccessIdentity } from "../auth";
import type { Env } from "../types";
import { parseCanvasBoard } from "../canvas-board";
import { readSessionCanvas, saveSessionCanvas } from "../canvas-tools";
import {
  appendSporeReceipt,
  currentSporeIfcState,
  deleteSporeFile,
  listSporeCheckpoints,
  listSporeFiles,
  readSporeFile,
  readSporeReceipts,
  writeSporeFile,
} from "./cell";

export const PLAN9_MOUNTS = [
  "/mnt/workspace",
  "/mnt/canvas/board.json",
  "/mnt/scout/findings.json",
  "/mnt/receipts/chain.json",
  "/mnt/ifc/state.json",
  "/mnt/checkpoints/list.json",
] as const;

export function classifyVfsPath(rawPath: string):
  | { mount: "root" }
  | { mount: "workspace"; relPath: string }
  | { mount: "canvas" }
  | { mount: "scout" }
  | { mount: "receipts" }
  | { mount: "ifc" }
  | { mount: "checkpoints" } {
  const norm = String(rawPath ?? "").trim().replace(/\\/g, "/").replace(/\/+/g, "/");
  if (!norm || norm === "/" || norm === "/mnt" || norm === "/mnt/") return { mount: "root" };
  if (norm === "/mnt/canvas/board.json" || norm === "/mnt/canvas") return { mount: "canvas" };
  if (norm === "/mnt/scout/findings.json" || norm === "/mnt/scout") return { mount: "scout" };
  if (norm === "/mnt/receipts/chain.json" || norm === "/mnt/receipts") return { mount: "receipts" };
  if (norm === "/mnt/ifc/state.json" || norm === "/mnt/ifc") return { mount: "ifc" };
  if (norm === "/mnt/checkpoints/list.json" || norm === "/mnt/checkpoints") return { mount: "checkpoints" };
  if (norm === "/mnt/workspace" || norm === "/mnt/workspace/") return { mount: "workspace", relPath: "" };
  if (norm.startsWith("/mnt/workspace/")) return { mount: "workspace", relPath: norm.slice("/mnt/workspace/".length) };
  return { mount: "workspace", relPath: norm.replace(/^\/+/, "") };
}

export async function vfsList(
  env: Env,
  identity: AccessIdentity,
  sessionId: string,
  rawPath = "/",
): Promise<{ path: string; entries: Array<{ path: string; kind: "file" | "mount"; bytes?: number }> }> {
  const target = classifyVfsPath(rawPath);
  if (target.mount === "root") {
    const files = await listSporeFiles(env.DB, identity.email, sessionId);
    return {
      path: "/",
      entries: [
        ...PLAN9_MOUNTS.map((p) => ({ path: p, kind: "mount" as const })),
        ...files.map((f) => ({ path: `/mnt/workspace/${f.path}`, kind: "file" as const, bytes: f.bytes })),
      ],
    };
  }
  if (target.mount === "workspace") {
    const files = await listSporeFiles(env.DB, identity.email, sessionId);
    const prefix = target.relPath ? `${target.relPath.replace(/\/+$/, "")}/` : "";
    const matching = prefix ? files.filter((f) => f.path.startsWith(prefix) || f.path === target.relPath) : files;
    return {
      path: target.relPath ? `/mnt/workspace/${target.relPath}` : "/mnt/workspace",
      entries: matching.map((f) => ({ path: f.path, kind: "file" as const, bytes: f.bytes })),
    };
  }
  return {
    path: rawPath,
    entries: [{ path: rawPath, kind: "file" }],
  };
}

export async function vfsRead(
  env: Env,
  identity: AccessIdentity,
  sessionId: string,
  rawPath: string,
): Promise<{ path: string; content: string } | null> {
  const target = classifyVfsPath(rawPath);
  if (target.mount === "root") {
    return { path: "/", content: JSON.stringify({ mounts: PLAN9_MOUNTS }, null, 2) };
  }
  if (target.mount === "canvas") {
    const board = await readSessionCanvas(env, identity, sessionId);
    return { path: "/mnt/canvas/board.json", content: JSON.stringify(board ?? { sessionId, cards: [] }, null, 2) };
  }
  if (target.mount === "scout") {
    const rows = await env.DB.prepare(
      `SELECT id, session_id, title, body, href, created_at, seen_at
       FROM attention_items
       WHERE owner_email = ? AND dedupe_key LIKE 'scout:%'
       ORDER BY created_at DESC
       LIMIT 25`,
    )
      .bind(identity.email.toLowerCase())
      .all();
    return { path: "/mnt/scout/findings.json", content: JSON.stringify({ findings: rows.results ?? [] }, null, 2) };
  }
  if (target.mount === "receipts") {
    const data = await readSporeReceipts(env.DB, identity.email, sessionId, 100);
    return { path: "/mnt/receipts/chain.json", content: JSON.stringify(data, null, 2) };
  }
  if (target.mount === "ifc") {
    const state = await currentSporeIfcState(env.DB, identity.email, sessionId);
    return { path: "/mnt/ifc/state.json", content: JSON.stringify(state, null, 2) };
  }
  if (target.mount === "checkpoints") {
    const list = await listSporeCheckpoints(env.DB, identity.email, sessionId, 25);
    return { path: "/mnt/checkpoints/list.json", content: JSON.stringify({ checkpoints: list }, null, 2) };
  }
  if (!target.relPath) {
    const files = await listSporeFiles(env.DB, identity.email, sessionId);
    return { path: "/mnt/workspace", content: JSON.stringify({ files }, null, 2) };
  }
  const file = await readSporeFile(env.DB, identity.email, sessionId, target.relPath);
  return file ? { path: file.path, content: file.content } : null;
}

export async function vfsWrite(
  env: Env,
  identity: AccessIdentity,
  sessionId: string,
  rawPath: string,
  content: string,
): Promise<{ path: string; bytes: number }> {
  const target = classifyVfsPath(rawPath);
  if (target.mount === "canvas") {
    const parsed = parseCanvasBoard(content);
    await saveSessionCanvas(env, identity, sessionId, parsed.cards, { open: parsed.cards.length > 0 });
    await appendSporeReceipt(env.DB, identity.email, sessionId, {
      action: "vfs.write",
      target: "/mnt/canvas/board.json",
      outcome: "ok",
      detail: `updated canvas (${parsed.cards.length} cards)`,
    });
    return { path: "/mnt/canvas/board.json", bytes: content.length };
  }
  if (target.mount !== "workspace" || !target.relPath) {
    throw new Error(`read-only or invalid mount path: ${rawPath}`);
  }
  const written = await writeSporeFile(env.DB, identity.email, sessionId, target.relPath, content);
  await appendSporeReceipt(env.DB, identity.email, sessionId, {
    action: "vfs.write",
    target: written.path,
    outcome: "ok",
    detail: `wrote ${written.bytes} bytes`,
  });
  return written;
}

export async function vfsDelete(
  env: Env,
  identity: AccessIdentity,
  sessionId: string,
  rawPath: string,
): Promise<{ path: string; deleted: boolean }> {
  const target = classifyVfsPath(rawPath);
  if (target.mount !== "workspace" || !target.relPath) {
    throw new Error(`cannot delete mount path: ${rawPath}`);
  }
  const res = await deleteSporeFile(env.DB, identity.email, sessionId, target.relPath);
  await appendSporeReceipt(env.DB, identity.email, sessionId, {
    action: "vfs.delete",
    target: res.path,
    outcome: "ok",
    detail: res.deleted ? "deleted" : "not_found",
  });
  return res;
}
