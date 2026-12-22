import type { Env } from "../types";
import { IFC_LABELS, ifcLabelNames, ifcMaskHex, ifcSinkMatrix } from "./vendor/ifc-lattice.mjs";

export const SPORE_GENESIS_HASH = "0".repeat(64);
export const MAX_SPORE_FILE_BYTES = 512 * 1024;
export const MAX_SPORE_FILES_PER_SESSION = 128;

export interface SporeFileRow {
  path: string;
  content: string;
  updated_at: string;
}

export interface SporeCheckpointRow {
  id: string;
  session_id: string;
  label: string;
  files_json: string;
  canvas_json: string | null;
  ifc_mask: number;
  receipt_head: string;
  created_at: string;
}

export interface SporeReceiptRow {
  id: string;
  session_id: string;
  seq: number;
  action: string;
  target: string;
  ifc_mask: number;
  prev_hash: string;
  entry_hash: string;
  outcome: string;
  detail: string;
  created_at: string;
}

const encoder = new TextEncoder();

export function normalizeSporePath(raw: string): string {
  const cleaned = String(raw ?? "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\/+/g, "/")
    .trim();
  if (!cleaned || cleaned.length > 240) throw new Error("path must be 1 to 240 characters");
  if (cleaned.includes("\0")) throw new Error("path contains null byte");
  const segments = cleaned.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === "..")) {
    throw new Error(`unsafe workspace path: ${raw}`);
  }
  return segments.join("/");
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function computeReceiptHash(entry: {
  seq: number;
  action: string;
  target: string;
  ifcMask: number;
  prevHash: string;
  outcome: string;
  detail: string;
}): Promise<string> {
  const payload = JSON.stringify([
    entry.seq,
    entry.action,
    entry.target,
    entry.ifcMask,
    entry.prevHash,
    entry.outcome,
    entry.detail,
  ]);
  return sha256Hex(payload);
}

export async function verifySporeReceiptChain(
  rows: ReadonlyArray<Pick<SporeReceiptRow, "seq" | "action" | "target" | "ifc_mask" | "prev_hash" | "entry_hash" | "outcome" | "detail">>,
): Promise<{ valid: boolean; count: number; headHash: string; brokenAtSeq: number | null }> {
  let prev = SPORE_GENESIS_HASH;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (row.prev_hash !== prev) {
      return { valid: false, count: rows.length, headHash: prev, brokenAtSeq: row.seq };
    }
    const expected = await computeReceiptHash({
      seq: row.seq,
      action: row.action,
      target: row.target,
      ifcMask: row.ifc_mask,
      prevHash: row.prev_hash,
      outcome: row.outcome,
      detail: row.detail,
    });
    if (expected !== row.entry_hash) {
      return { valid: false, count: rows.length, headHash: prev, brokenAtSeq: row.seq };
    }
    prev = row.entry_hash;
  }
  return { valid: true, count: rows.length, headHash: prev, brokenAtSeq: null };
}

export async function listSporeFiles(
  db: Env["DB"],
  ownerEmail: string,
  sessionId: string,
): Promise<Array<{ path: string; bytes: number; updatedAt: string }>> {
  const res = await db
    .prepare(
      `SELECT path, LENGTH(content) AS bytes, updated_at
       FROM session_spore_files
       WHERE owner_email = ? AND session_id = ?
       ORDER BY path ASC`,
    )
    .bind(ownerEmail.toLowerCase(), sessionId)
    .all<{ path: string; bytes: number; updated_at: string }>();
  return (res.results ?? []).map((row) => ({
    path: row.path,
    bytes: Number(row.bytes ?? 0),
    updatedAt: row.updated_at,
  }));
}

export async function loadSporeFileMap(
  db: Env["DB"],
  ownerEmail: string,
  sessionId: string,
): Promise<Record<string, string>> {
  const res = await db
    .prepare(
      `SELECT path, content
       FROM session_spore_files
       WHERE owner_email = ? AND session_id = ?
       ORDER BY path ASC`,
    )
    .bind(ownerEmail.toLowerCase(), sessionId)
    .all<{ path: string; content: string }>();
  const map: Record<string, string> = {};
  for (const row of res.results ?? []) {
    map[row.path] = row.content;
  }
  return map;
}

export async function readSporeFile(
  db: Env["DB"],
  ownerEmail: string,
  sessionId: string,
  rawPath: string,
): Promise<SporeFileRow | null> {
  const path = normalizeSporePath(rawPath);
  const row = await db
    .prepare(
      `SELECT path, content, updated_at
       FROM session_spore_files
       WHERE owner_email = ? AND session_id = ? AND path = ?`,
    )
    .bind(ownerEmail.toLowerCase(), sessionId, path)
    .first<SporeFileRow>();
  return row ?? null;
}

export async function writeSporeFile(
  db: Env["DB"],
  ownerEmail: string,
  sessionId: string,
  rawPath: string,
  content: string,
): Promise<{ path: string; bytes: number }> {
  const path = normalizeSporePath(rawPath);
  const text = String(content ?? "");
  const bytes = encoder.encode(text).byteLength;
  if (bytes > MAX_SPORE_FILE_BYTES) {
    throw new Error(`file exceeds ${MAX_SPORE_FILE_BYTES} byte cap`);
  }
  const email = ownerEmail.toLowerCase();
  const countRow = await db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM session_spore_files
       WHERE owner_email = ? AND session_id = ? AND path != ?`,
    )
    .bind(email, sessionId, path)
    .first<{ cnt: number }>();
  if (Number(countRow?.cnt ?? 0) >= MAX_SPORE_FILES_PER_SESSION) {
    throw new Error(`workspace file limit (${MAX_SPORE_FILES_PER_SESSION}) reached`);
  }
  await db
    .prepare(
      `INSERT INTO session_spore_files(session_id, owner_email, path, content, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(session_id, owner_email, path)
       DO UPDATE SET content = excluded.content, updated_at = datetime('now')`,
    )
    .bind(sessionId, email, path, text)
    .run();
  return { path, bytes };
}

export async function deleteSporeFile(
  db: Env["DB"],
  ownerEmail: string,
  sessionId: string,
  rawPath: string,
): Promise<{ path: string; deleted: boolean }> {
  const path = normalizeSporePath(rawPath);
  const res = await db
    .prepare(
      `DELETE FROM session_spore_files
       WHERE owner_email = ? AND session_id = ? AND path = ?`,
    )
    .bind(ownerEmail.toLowerCase(), sessionId, path)
    .run();
  const changes = Number((res as { meta?: { changes?: number } })?.meta?.changes ?? 0);
  return { path, deleted: changes > 0 };
}

export async function replaceSporeFileMap(
  db: Env["DB"],
  ownerEmail: string,
  sessionId: string,
  files: Record<string, string | Uint8Array>,
): Promise<number> {
  const email = ownerEmail.toLowerCase();
  const decoder = new TextDecoder();
  const normalized: Array<[string, string]> = [];
  for (const [rawPath, rawContent] of Object.entries(files)) {
    if (normalized.length >= MAX_SPORE_FILES_PER_SESSION) break;
    const path = normalizeSporePath(rawPath);
    const content = typeof rawContent === "string" ? rawContent : decoder.decode(rawContent);
    if (encoder.encode(content).byteLength > MAX_SPORE_FILE_BYTES) continue;
    normalized.push([path, content]);
  }
  await db
    .prepare("DELETE FROM session_spore_files WHERE owner_email = ? AND session_id = ?")
    .bind(email, sessionId)
    .run();
  for (const [path, content] of normalized) {
    await db
      .prepare(
        `INSERT INTO session_spore_files(session_id, owner_email, path, content, updated_at)
         VALUES (?, ?, ?, ?, datetime('now'))`,
      )
      .bind(sessionId, email, path, content)
      .run();
  }
  return normalized.length;
}

export async function grepSporeFiles(
  db: Env["DB"],
  ownerEmail: string,
  sessionId: string,
  pattern: string,
  limit = 40,
): Promise<Array<{ path: string; line: number; text: string }>> {
  const needle = String(pattern ?? "").trim();
  if (!needle) return [];
  const lower = needle.toLowerCase();
  const files = await loadSporeFileMap(db, ownerEmail, sessionId);
  const hits: Array<{ path: string; line: number; text: string }> = [];
  for (const [path, content] of Object.entries(files)) {
    const lines = content.split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].toLowerCase().includes(lower)) {
        hits.push({ path, line: i + 1, text: lines[i].slice(0, 220) });
        if (hits.length >= limit) return hits;
      }
    }
  }
  return hits;
}

export async function currentSporeIfcState(
  db: Env["DB"],
  ownerEmail: string,
  sessionId: string,
): Promise<{
  mask: number;
  maskHex: string;
  labels: string[];
  sinks: Record<string, { allowed: boolean; blockedBy: string[] }>;
  headHash: string;
  seq: number;
}> {
  const last = await db
    .prepare(
      `SELECT seq, ifc_mask, entry_hash
       FROM session_spore_receipts
       WHERE owner_email = ? AND session_id = ?
       ORDER BY seq DESC
       LIMIT 1`,
    )
    .bind(ownerEmail.toLowerCase(), sessionId)
    .first<{ seq: number; ifc_mask: number; entry_hash: string }>();
  const mask = Number(last?.ifc_mask ?? IFC_LABELS.CLEAN);
  return {
    mask,
    maskHex: ifcMaskHex(mask),
    labels: ifcLabelNames(mask),
    sinks: ifcSinkMatrix(mask),
    headHash: last?.entry_hash ?? SPORE_GENESIS_HASH,
    seq: Number(last?.seq ?? 0),
  };
}

export async function appendSporeReceipt(
  db: Env["DB"],
  ownerEmail: string,
  sessionId: string,
  entry: {
    action: string;
    target: string;
    joinTaintBit?: number;
    overrideMask?: number;
    outcome: "ok" | "blocked" | "error";
    detail: string;
  },
): Promise<SporeReceiptRow> {
  const email = ownerEmail.toLowerCase();
  const state = await currentSporeIfcState(db, email, sessionId);
  const seq = state.seq + 1;
  const ifcMask =
    typeof entry.overrideMask === "number"
      ? entry.overrideMask
      : state.mask | (entry.joinTaintBit ?? 0);
  const detail = String(entry.detail ?? "").slice(0, 360);
  const target = String(entry.target ?? "").slice(0, 180);
  const action = String(entry.action ?? "").slice(0, 64);
  const entryHash = await computeReceiptHash({
    seq,
    action,
    target,
    ifcMask,
    prevHash: state.headHash,
    outcome: entry.outcome,
    detail,
  });
  const id = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO session_spore_receipts(id, session_id, owner_email, seq, action, target, ifc_mask, prev_hash, entry_hash, outcome, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
    )
    .bind(id, sessionId, email, seq, action, target, ifcMask, state.headHash, entryHash, entry.outcome, detail)
    .run();
  return {
    id,
    session_id: sessionId,
    seq,
    action,
    target,
    ifc_mask: ifcMask,
    prev_hash: state.headHash,
    entry_hash: entryHash,
    outcome: entry.outcome,
    detail,
    created_at: new Date().toISOString(),
  };
}

export async function readSporeReceipts(
  db: Env["DB"],
  ownerEmail: string,
  sessionId: string,
  limit = 100,
): Promise<{
  receipts: SporeReceiptRow[];
  verification: { valid: boolean; count: number; headHash: string; brokenAtSeq: number | null };
  ifc: { mask: number; maskHex: string; labels: string[]; sinks: Record<string, { allowed: boolean; blockedBy: string[] }> };
}> {
  const res = await db
    .prepare(
      `SELECT id, session_id, seq, action, target, ifc_mask, prev_hash, entry_hash, outcome, detail, created_at
       FROM session_spore_receipts
       WHERE owner_email = ? AND session_id = ?
       ORDER BY seq ASC
       LIMIT ?`,
    )
    .bind(ownerEmail.toLowerCase(), sessionId, Math.min(Math.max(limit, 1), 500))
    .all<SporeReceiptRow>();
  const receipts = res.results ?? [];
  const verification = await verifySporeReceiptChain(receipts);
  const mask = receipts.length > 0 ? Number(receipts[receipts.length - 1].ifc_mask) : IFC_LABELS.CLEAN;
  return {
    receipts,
    verification,
    ifc: {
      mask,
      maskHex: ifcMaskHex(mask),
      labels: ifcLabelNames(mask),
      sinks: ifcSinkMatrix(mask),
    },
  };
}

export async function createSporeCheckpoint(
  db: Env["DB"],
  ownerEmail: string,
  sessionId: string,
  label: string,
): Promise<{ id: string; label: string; fileCount: number; ifcMask: number; receiptHead: string }> {
  const email = ownerEmail.toLowerCase();
  const files = await loadSporeFileMap(db, email, sessionId);
  const sessionRow = await db
    .prepare("SELECT canvas_json FROM sessions WHERE id = ? AND owner_email = ?")
    .bind(sessionId, email)
    .first<{ canvas_json: string | null }>();
  const ifc = await currentSporeIfcState(db, email, sessionId);
  const id = `cp_${crypto.randomUUID().slice(0, 12)}`;
  const cleanLabel = String(label || "checkpoint").trim().slice(0, 96) || "checkpoint";
  await db
    .prepare(
      `INSERT INTO session_spore_checkpoints(id, session_id, owner_email, label, files_json, canvas_json, ifc_mask, receipt_head, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
    )
    .bind(id, sessionId, email, cleanLabel, JSON.stringify(files), sessionRow?.canvas_json ?? null, ifc.mask, ifc.headHash)
    .run();
  await appendSporeReceipt(db, email, sessionId, {
    action: "checkpoint.create",
    target: id,
    outcome: "ok",
    detail: `label=${cleanLabel} files=${Object.keys(files).length}`,
  });
  return {
    id,
    label: cleanLabel,
    fileCount: Object.keys(files).length,
    ifcMask: ifc.mask,
    receiptHead: ifc.headHash,
  };
}

export async function listSporeCheckpoints(
  db: Env["DB"],
  ownerEmail: string,
  sessionId: string,
  limit = 25,
): Promise<Array<{ id: string; label: string; fileCount: number; ifcMask: number; receiptHead: string; createdAt: string }>> {
  const res = await db
    .prepare(
      `SELECT id, label, files_json, ifc_mask, receipt_head, created_at
       FROM session_spore_checkpoints
       WHERE owner_email = ? AND session_id = ?
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .bind(ownerEmail.toLowerCase(), sessionId, Math.min(Math.max(limit, 1), 100))
    .all<{ id: string; label: string; files_json: string; ifc_mask: number; receipt_head: string; created_at: string }>();
  return (res.results ?? []).map((row) => {
    let count = 0;
    try {
      count = Object.keys(JSON.parse(row.files_json) as Record<string, unknown>).length;
    } catch {}
    return {
      id: row.id,
      label: row.label,
      fileCount: count,
      ifcMask: Number(row.ifc_mask ?? 0),
      receiptHead: row.receipt_head,
      createdAt: row.created_at,
    };
  });
}

export async function rewindSporeCheckpoint(
  db: Env["DB"],
  ownerEmail: string,
  sessionId: string,
  checkpointId: string,
): Promise<{
  id: string;
  label: string;
  restoredFiles: number;
  canvasJson: string | null;
  ifcMask: number;
} | null> {
  const email = ownerEmail.toLowerCase();
  const row = await db
    .prepare(
      `SELECT id, label, files_json, canvas_json, ifc_mask
       FROM session_spore_checkpoints
       WHERE owner_email = ? AND session_id = ? AND id = ?`,
    )
    .bind(email, sessionId, checkpointId)
    .first<{ id: string; label: string; files_json: string; canvas_json: string | null; ifc_mask: number }>();
  if (!row) return null;
  let parsedFiles: Record<string, string> = {};
  try {
    const raw = JSON.parse(row.files_json) as Record<string, unknown>;
    if (raw && typeof raw === "object") {
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v === "string") parsedFiles[k] = v;
      }
    }
  } catch {}
  const restoredFiles = await replaceSporeFileMap(db, email, sessionId, parsedFiles);
  await appendSporeReceipt(db, email, sessionId, {
    action: "checkpoint.rewind",
    target: row.id,
    overrideMask: Number(row.ifc_mask ?? 0),
    outcome: "ok",
    detail: `rewound to ${row.label} (${restoredFiles} files)`,
  });
  return {
    id: row.id,
    label: row.label,
    restoredFiles,
    canvasJson: row.canvas_json,
    ifcMask: Number(row.ifc_mask ?? 0),
  };
}

export type SporeBranchDiff = {
  added: string[];
  removed: string[];
  modified: Array<{ path: string; leftLines: number; rightLines: number; deltaLines: number }>;
  unchanged: number;
};

export function diffSporeFileMaps(
  left: Readonly<Record<string, string>>,
  right: Readonly<Record<string, string>>,
): SporeBranchDiff {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  const added: string[] = [];
  const removed: string[] = [];
  const modified: SporeBranchDiff["modified"] = [];
  let unchanged = 0;
  for (const key of [...keys].sort()) {
    const l = left[key];
    const r = right[key];
    if (l === undefined && r !== undefined) {
      added.push(key);
    } else if (l !== undefined && r === undefined) {
      removed.push(key);
    } else if (l !== r) {
      const leftLines = l ? l.split("\n").length : 0;
      const rightLines = r ? r.split("\n").length : 0;
      modified.push({ path: key, leftLines, rightLines, deltaLines: rightLines - leftLines });
    } else {
      unchanged += 1;
    }
  }
  return { added, removed, modified, unchanged };
}

export async function diffSporeSessions(
  db: Env["DB"],
  ownerEmail: string,
  leftSessionId: string,
  rightSessionId: string,
): Promise<SporeBranchDiff> {
  const email = ownerEmail.toLowerCase();
  const [left, right] = await Promise.all([
    loadSporeFileMap(db, email, leftSessionId),
    loadSporeFileMap(db, email, rightSessionId),
  ]);
  return diffSporeFileMaps(left, right);
}

export async function cloneSporeStateAtTurn(
  db: Env["DB"],
  ownerEmail: string,
  sourceSessionId: string,
  targetSessionId: string,
  entryId: number,
): Promise<{ mode: "checkpoint" | "live" | "empty"; checkpointId: string | null; restoredFiles: number }> {
  const email = ownerEmail.toLowerCase();
  const label = `turn:${entryId}`;
  const cp = await db
    .prepare(
      `SELECT id, files_json, canvas_json, ifc_mask
       FROM session_spore_checkpoints
       WHERE owner_email = ? AND session_id = ? AND label = ?
       ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(email, sourceSessionId, label)
    .first<{ id: string; files_json: string; canvas_json: string | null; ifc_mask: number }>();

  let files: Record<string, string> = {};
  let canvasJson: string | null = null;
  let ifcMask = 0;
  let mode: "checkpoint" | "live" | "empty" = "empty";
  let checkpointId: string | null = null;

  if (cp) {
    mode = "checkpoint";
    checkpointId = cp.id;
    canvasJson = cp.canvas_json;
    ifcMask = Number(cp.ifc_mask ?? 0);
    try {
      const parsed = JSON.parse(cp.files_json) as Record<string, unknown>;
      if (parsed && typeof parsed === "object") {
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === "string") files[k] = v;
        }
      }
    } catch {}
  } else {
    files = await loadSporeFileMap(db, email, sourceSessionId);
    const sRow = await db
      .prepare("SELECT canvas_json FROM sessions WHERE id = ? AND owner_email = ?")
      .bind(sourceSessionId, email)
      .first<{ canvas_json: string | null }>();
    canvasJson = sRow?.canvas_json ?? null;
    if (Object.keys(files).length > 0 || canvasJson) mode = "live";
  }

  if (mode === "empty") return { mode, checkpointId: null, restoredFiles: 0 };

  const restoredFiles = await replaceSporeFileMap(db, email, targetSessionId, files);
  if (canvasJson !== null) {
    await db
      .prepare("UPDATE sessions SET canvas_json = ? WHERE id = ? AND owner_email = ?")
      .bind(canvasJson, targetSessionId, email)
      .run();
  }
  await appendSporeReceipt(db, email, targetSessionId, {
    action: "checkpoint.rewind",
    target: checkpointId ?? `fork:${sourceSessionId}:${entryId}`,
    overrideMask: ifcMask,
    outcome: "ok",
    detail: `cloned ${mode} state from ${sourceSessionId}@${entryId} (${restoredFiles} files)`,
  });
  return { mode, checkpointId, restoredFiles };
}
