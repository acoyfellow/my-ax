import type { Env } from "../types";
import type { AccessIdentity } from "../auth";
import { getRasterArtifact } from "../uploads";
import { imageSize } from "../image-size";

/**
 * Tools save their pictures as owner-private artifacts and return a link in JSON. The transcript keeps
 * only that reference; the bytes are loaded for each model request, so history stays small.
 */
export type ToolImageBlock = { type: "image"; data: ""; mimeType: string; artifactId: string };

type Part = { type: string; [key: string]: unknown };
type Message = { role: string; content: unknown };

const ARTIFACT_SRC_RE = /^\/api\/artifacts\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;
const MAX_PER_RESULT = 4;
/** Old pictures leave in groups of DROP_STEP, so the cached start of the prompt changes rarely. */
export const TOOL_IMAGE_KEEP = 4;
const DROP_STEP = 2;
export const TOOL_IMAGE_KEEP_USER_TURNS = 2;
export const STALE_TOOL_TEXT_KEEP_USER_TURNS = 6;
export const STALE_TOOL_TEXT_MAX_CHARS = 4096;
/** Providers reject larger pictures, and a rejected picture would fail every later request in the chat. */
const MAX_IMAGE_BYTES = 3.5 * 1024 * 1024;
const MAX_IMAGE_EDGE = 8000;
/** Above this many pictures in one request, providers allow only small ones. */
const MAX_REQUEST_IMAGES = 20;

const goneFor = (id: string) => `[Earlier screenshot omitted: /api/artifacts/${id} — re-read with view_image if needed]`;
const UNAVAILABLE = "[Picture unavailable.]";
const TOO_LARGE = "[Picture too large to show you. Capture a smaller area or a smaller width.]";

/** Pictures named by a tool's JSON result. Only structured fields count, never links inside text. */
export function toolImageBlocks(text: string): ToolImageBlock[] {
  if (!text.includes("/api/artifacts/")) return [];
  let root: unknown;
  try { root = JSON.parse(text); } catch { return []; }
  const found = new Map<string, ToolImageBlock>();
  const add = (src: unknown, mime: unknown) => {
    const id = typeof src === "string" ? ARTIFACT_SRC_RE.exec(src)?.[1] : undefined;
    if (!id || found.has(id) || found.size >= MAX_PER_RESULT) return;
    found.set(id, { type: "image", data: "", mimeType: typeof mime === "string" && mime.startsWith("image/") ? mime : "image/png", artifactId: id });
  };
  const visit = (value: unknown, depth: number) => {
    if (!value || typeof value !== "object" || depth > 6) return;
    if (Array.isArray(value)) { for (const item of value) visit(item, depth + 1); return; }
    const record = value as Record<string, unknown>;
    if (record.kind === "raster-artifact") add(record.src, record.mime);
    if (record.kind === "browser-run") add(record.screenshotSrc, undefined);
    for (const item of Object.values(record)) visit(item, depth + 1);
  };
  visit(root, 0);
  return [...found.values()];
}

/** Put the newest tool pictures into a request, within what is left of its size and count limits. */
export async function loadToolImages<M extends Message>(
  messages: M[],
  options: { env: Env; owner: AccessIdentity; encode: (bytes: Uint8Array) => string; bytesLeft: number; imagesUsed: number; signal?: AbortSignal },
): Promise<M[]> {
  const refs: Array<{ message: number; part: number; id: string }> = [];
  messages.forEach((message, index) => {
    if (message.role !== "toolResult" || !Array.isArray(message.content)) return;
    (message.content as Part[]).forEach((part, at) => {
      if (part.type === "image" && !part.data && typeof part.artifactId === "string") refs.push({ message: index, part: at, id: part.artifactId });
    });
  });
  if (!refs.length) return messages;
  const dropped = refs.length > TOOL_IMAGE_KEEP ? Math.ceil((refs.length - TOOL_IMAGE_KEEP) / DROP_STEP) * DROP_STEP : 0;
  const userIndices: number[] = [];
  messages.forEach((m, idx) => { if (m.role === "user") userIndices.push(idx); });
  const recencyCutoff = userIndices.length > TOOL_IMAGE_KEEP_USER_TURNS
    ? userIndices[userIndices.length - TOOL_IMAGE_KEEP_USER_TURNS]!
    : 0;
  const output = [...messages];
  const put = (ref: { message: number; part: number }, part: Part) => {
    const content = [...(output[ref.message].content as Part[])];
    content[ref.part] = part;
    output[ref.message] = { ...output[ref.message], content };
  };
  let bytesLeft = options.bytesLeft;
  let slots = Math.max(0, MAX_REQUEST_IMAGES - options.imagesUsed);
  for (let i = refs.length - 1; i >= 0; i--) {
    const ref = refs[i];
    if (options.signal?.aborted) throw new Error("Image load cancelled");
    if (i < dropped || ref.message < recencyCutoff || slots <= 0) { put(ref, { type: "text", text: goneFor(ref.id) }); continue; }
    // A missing or oversized picture must never fail the turn: the text of the result still stands.
    const object = await getRasterArtifact(options.env, options.owner, ref.id).catch(() => null);
    const mimeType = object?.httpMetadata?.contentType ?? "";
    if (!object || !mimeType.startsWith("image/")) {
      await object?.body?.cancel().catch(() => undefined);
      put(ref, { type: "text", text: UNAVAILABLE });
      continue;
    }
    if (object.size > MAX_IMAGE_BYTES || object.size > bytesLeft) {
      await object.body?.cancel().catch(() => undefined);
      put(ref, { type: "text", text: object.size > MAX_IMAGE_BYTES ? TOO_LARGE : goneFor(ref.id) });
      continue;
    }
    const bytes = await object.arrayBuffer().then((buffer) => new Uint8Array(buffer)).catch(() => null);
    const size = bytes && imageSize(bytes);
    if (!bytes || !size) { put(ref, { type: "text", text: UNAVAILABLE }); continue; }
    if (Math.max(size.width, size.height) > MAX_IMAGE_EDGE) { put(ref, { type: "text", text: TOO_LARGE }); continue; }
    bytesLeft -= object.size;
    slots--;
    put(ref, { type: "image", mimeType, data: options.encode(bytes) });
  }
  return output;
}

/**
 * Deterministically collapse oversized (>4 KB) toolResult text blocks older than the last
 * STALE_TOOL_TEXT_KEEP_USER_TURNS user turns. Small tool outputs (<=4 KB) are untouched so
 * prompt caches stay warm; UI transcript is never mutated.
 */
export function pruneStaleToolResults<M extends Message>(messages: M[]): M[] {
  const userIndices: number[] = [];
  messages.forEach((m, idx) => { if (m.role === "user") userIndices.push(idx); });
  if (userIndices.length <= STALE_TOOL_TEXT_KEEP_USER_TURNS) return messages;
  const cutoff = userIndices[userIndices.length - STALE_TOOL_TEXT_KEEP_USER_TURNS]!;
  let changed = false;
  const out = messages.map((message, idx) => {
    if (idx >= cutoff || message.role !== "toolResult" || !Array.isArray(message.content)) return message;
    let msgChanged = false;
    const content = (message.content as Part[]).map((part) => {
      if (part.type !== "text" || typeof part.text !== "string" || part.text.length <= STALE_TOOL_TEXT_MAX_CHARS) return part;
      msgChanged = true;
      const omitted = part.text.length - 900;
      return {
        ...part,
        text: `${part.text.slice(0, 600)}\n\n[... ${omitted} chars omitted from earlier tool output ...]\n\n${part.text.slice(-300)}`,
      };
    });
    if (!msgChanged) return message;
    changed = true;
    return { ...message, content };
  });
  return changed ? out : messages;
}
