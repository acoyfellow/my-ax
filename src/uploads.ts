import type { Attachment, Env } from "./types";
import type { AccessIdentity } from "./auth";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 64 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const INLINE_RASTER_RE = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\r\n]+)$/;
const INLINE_MEDIA_RE = /^data:((?:image\/(?:png|jpeg|webp|gif))|(?:video\/(?:quicktime|mp4|webm)));base64,([A-Za-z0-9+/=\r\n]+)$/;
const ARTIFACT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IMAGE_SIGNATURE_BYTES = 12;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const WEBP_RIFF_SIGNATURE = [0x52, 0x49, 0x46, 0x46];
const WEBP_SIGNATURE = [0x57, 0x45, 0x42, 0x50];
const GIF87A_SIGNATURE = [0x47, 0x49, 0x46, 0x38, 0x37, 0x61];
const GIF89A_SIGNATURE = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61];
const FTYP_SIGNATURE = [0x66, 0x74, 0x79, 0x70]; // "ftyp"
const QT_BRAND = [0x71, 0x74, 0x20, 0x20]; // "qt  "
const WEBM_EBML_SIGNATURE = [0x1a, 0x45, 0xdf, 0xa3];

export type SupportedVideoMime = "video/mp4" | "video/webm" | "video/quicktime";

export function detectVideoMime(bytes: Uint8Array): SupportedVideoMime | null {
  if (matchesSignature(bytes, WEBM_EBML_SIGNATURE, 0)) return "video/webm";
  if (matchesSignature(bytes, FTYP_SIGNATURE, 4)) {
    if (matchesSignature(bytes, QT_BRAND, 8)) return "video/quicktime";
    return "video/mp4";
  }
  return null;
}

function matchesSignature(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  return bytes.length >= offset + signature.length && signature.every((byte, index) => bytes[offset + index] === byte);
}

function matchesImageSignature(type: string, bytes: Uint8Array): boolean {
  if (type === "image/png") return matchesSignature(bytes, PNG_SIGNATURE);
  if (type === "image/jpeg") return matchesSignature(bytes, JPEG_SIGNATURE);
  if (type === "image/webp") return matchesSignature(bytes, WEBP_RIFF_SIGNATURE) && matchesSignature(bytes, WEBP_SIGNATURE, 8);
  return matchesSignature(bytes, GIF87A_SIGNATURE) || matchesSignature(bytes, GIF89A_SIGNATURE);
}

function uploadsBucket(env: Env): R2Bucket {
  const bucket = (env as Env & { USER_UPLOADS?: R2Bucket }).USER_UPLOADS;
  if (!bucket) throw new Error("USER_UPLOADS R2 binding is not configured");
  return bucket;
}

// Canonical upload keys are exactly `uploads/<owner>/<one session segment>/<uuid>.<ext>`
// (see storeImageUpload). Guarding only the owner prefix let any same-owner R2
// key through (e.g. uploads/<owner>/private/cache.bin, or a bare prefix), so we
// pin the full structure and reject anything else.
const UPLOAD_KEY_SUFFIX_RE = /^[^/]+\/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:png|jpg|jpeg|webp|gif)$/i;

export function assertOwnedUploadKey(identity: AccessIdentity, key: string): void {
  const prefix = `uploads/${identity.email.toLowerCase()}/`;
  if (!key.startsWith(prefix) || key.includes("..")) throw new Error("upload not found");
  if (!UPLOAD_KEY_SUFFIX_RE.test(key.slice(prefix.length))) throw new Error("upload not found");
}

function extForType(type: string): string {
  if (type === "image/jpeg") return "jpg";
  if (type === "video/quicktime") return "mov";
  return type.split("/")[1] ?? "bin";
}

export async function storeImageUpload(
  env: Env,
  identity: AccessIdentity,
  sessionId: string,
  file: File,
): Promise<Attachment> {
  if (!IMAGE_TYPES.has(file.type)) throw new Error("Only PNG, JPEG, WebP, or GIF images are supported");
  if (file.size <= 0 || file.size > MAX_IMAGE_BYTES) throw new Error("Image must be between 1 byte and 10 MB");
  const leadingBytes = new Uint8Array(await file.slice(0, IMAGE_SIGNATURE_BYTES).arrayBuffer());
  if (!matchesImageSignature(file.type, leadingBytes)) throw new Error("Image contents do not match its declared type");
  const id = crypto.randomUUID();
  // Session IDs originate in the client. Keep them a single R2 key segment so
  // every returned key remains readable through assertOwnedUploadKey.
  const safeSession = encodeURIComponent(sessionId || "draft").replace(/\./g, "%2E");
  const key = `uploads/${identity.email.toLowerCase()}/${safeSession}/${id}.${extForType(file.type)}`;
  await uploadsBucket(env).put(key, file.stream(), {
    httpMetadata: { contentType: file.type },
    customMetadata: { originalName: file.name || "image", owner: identity.email.toLowerCase() },
  });
  return { id, kind: "image", mime: file.type, key, name: file.name || "image", bytes: file.size };
}

export async function getUploadObject(env: Env, identity: AccessIdentity, key: string): Promise<R2ObjectBody | null> {
  assertOwnedUploadKey(identity, key);
  return uploadsBucket(env).get(key);
}

export async function readUploadBytes(env: Env, identity: AccessIdentity, attachment: Attachment): Promise<Uint8Array> {
  assertOwnedUploadKey(identity, attachment.key);
  const obj = await uploadsBucket(env).get(attachment.key);
  if (!obj) throw new Error(`Missing image attachment: ${attachment.name ?? attachment.id}`);
  return new Uint8Array(await obj.arrayBuffer());
}

/** Normalize a laptop/tool screenshot out of transcript-sized base64 into an
 * owner-scoped R2 artifact. Returns null for non-raster tool output. */
export async function storeInlineRasterArtifact(env: Env, identity: AccessIdentity, value: string) {
  const artifact = await storeInlineMediaArtifact(env, identity, value);
  return artifact?.kind === "raster-artifact" ? artifact : null;
}

export async function storeInlineMediaArtifact(env: Env, identity: AccessIdentity, value: string) {
  const match = INLINE_MEDIA_RE.exec(value);
  if (!match) return null;
  const mime = match[1];
  const bytes = Uint8Array.from(atob(match[2].replace(/[\r\n]/g, "")), (char) => char.charCodeAt(0));
  const isVideo = mime.startsWith("video/");
  const max = isVideo ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
  if (bytes.length <= 0 || bytes.length > max) throw new Error(`${isVideo ? "Video" : "Screenshot"} artifact must be between 1 byte and ${max / (1024 * 1024)} MB`);
  const id = crypto.randomUUID();
  const key = `artifacts/${identity.email.toLowerCase()}/${id}.${extForType(mime)}`;
  await uploadsBucket(env).put(key, bytes, {
    httpMetadata: { contentType: mime },
    customMetadata: { owner: identity.email.toLowerCase(), kind: isVideo ? "tool-video" : "tool-screenshot" },
  });
  return {
    kind: isVideo ? "video-artifact" as const : "raster-artifact" as const,
    src: `/api/artifacts/${id}`,
    mime,
    bytes: bytes.length,
    workspacePath: `/home/user/.my-ax/screenshots/${id}.${extForType(mime)}`,
  };
}

const ARTIFACT_EXTS = ["png", "jpeg", "jpg", "webp", "gif", "mov", "mp4", "webm"] as const;

export type VideoArtifactReceipt = {
  kind: "video-artifact";
  artifactId: string;
  src: string;
  mime: SupportedVideoMime;
  bytes: number;
  title?: string;
};

export async function storeVideoArtifactBytes(
  env: Env,
  identity: AccessIdentity,
  bytes: Uint8Array,
  opts?: { title?: string },
): Promise<VideoArtifactReceipt> {
  if (bytes.length <= 0 || bytes.length > MAX_VIDEO_BYTES) {
    throw new Error(`Video must be between 1 byte and ${MAX_VIDEO_BYTES / (1024 * 1024)} MB`);
  }
  const mime = detectVideoMime(bytes);
  if (!mime) {
    throw new Error("Unsupported or invalid video contents (expected MP4, WebM, or QuickTime MOV)");
  }
  const id = crypto.randomUUID();
  const ext = extForType(mime);
  const owner = identity.email.toLowerCase();
  const key = `artifacts/${owner}/${id}.${ext}`;
  const cleanTitle = opts?.title?.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 120);
  await uploadsBucket(env).put(key, bytes, {
    httpMetadata: { contentType: mime },
    customMetadata: {
      owner,
      kind: "tool-video",
      ...(cleanTitle ? { title: cleanTitle } : {}),
    },
  });
  return {
    kind: "video-artifact",
    artifactId: id,
    src: `/api/artifacts/${id}`,
    mime,
    bytes: bytes.length,
    ...(cleanTitle ? { title: cleanTitle } : {}),
  };
}

export async function headRasterArtifact(env: Env, identity: AccessIdentity, id: string): Promise<{ key: string; head: R2Object } | null> {
  if (!ARTIFACT_ID_RE.test(id)) throw new Error("artifact not found");
  const prefix = `artifacts/${identity.email.toLowerCase()}/${id}.`;
  for (const ext of ARTIFACT_EXTS) {
    const key = prefix + ext;
    const head = await uploadsBucket(env).head(key);
    if (head) return { key, head };
  }
  return null;
}

export async function getRasterArtifactByKey(env: Env, key: string, options?: R2GetOptions): Promise<R2ObjectBody | null> {
  return uploadsBucket(env).get(key, options);
}

export async function getRasterArtifact(env: Env, identity: AccessIdentity, id: string, options?: R2GetOptions): Promise<R2ObjectBody | null> {
  if (!ARTIFACT_ID_RE.test(id)) throw new Error("artifact not found");
  const prefix = `artifacts/${identity.email.toLowerCase()}/${id}.`;
  for (const ext of ARTIFACT_EXTS) {
    const obj = await uploadsBucket(env).get(prefix + ext, options);
    if (obj) return obj;
  }
  return null;
}
