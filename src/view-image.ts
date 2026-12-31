import { attachmentShell, readVideoBytesChunked, shellQuote, type AttachVideoSource, type VideoShellExec } from "./attach-video";
import { storeInlineRasterArtifact } from "./uploads";
import type { ToolContext, ToolDef } from "./types";

const PATH_MAX = 1024;
const MAX_EDGE = 2000;
const MAX_BYTES = 3 * 1024 * 1024;
const MAX_BATCH_PATHS = 12;

export type ViewImageInput = { source: AttachVideoSource; path: string; paths?: string[]; machine?: string };

function validatePath(raw: unknown): string {
  const path = typeof raw === "string" ? raw.trim() : "";
  if (!path || path.length > PATH_MAX || /[\u0000-\u001f\u007f]/.test(path)) throw new Error(`path must be 1..${PATH_MAX} plain characters`);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) throw new Error("path must be a local file path, not a URL");
  return path;
}

export function parseViewImageInput(raw: Record<string, unknown>): ViewImageInput {
  const source = raw.source ?? "workspace";
  if (source !== "workspace" && source !== "machine") throw new Error('source must be "workspace" or "machine"');
  const machine = typeof raw.machine === "string" && raw.machine.trim() ? raw.machine.trim().slice(0, 120) : undefined;
  if (Array.isArray(raw.paths) && raw.paths.length > 0) {
    if (raw.paths.length > MAX_BATCH_PATHS) throw new Error(`paths supports at most ${MAX_BATCH_PATHS} images per contact sheet`);
    const paths = raw.paths.map((p) => validatePath(p));
    return { source, path: paths[0]!, ...(paths.length > 1 ? { paths } : {}), ...(machine ? { machine } : {}) };
  }
  const path = validatePath(raw.path);
  return { source, path, ...(machine ? { machine } : {}) };
}

/**
 * Redraw the picture as a PNG no larger than MAX_EDGE, or a JPEG when that is still too heavy.
 * Fast-path: if the input is already a valid PNG or JPEG <= MAX_EDGE and <= MAX_BYTES, copy it
 * directly without invoking ffmpeg or installing apt packages (avoids cold-sandbox hangs & dpkg races).
 */
export function shrinkImageCommand(path: string): string {
  const file = shellQuote(path);
  const fit = `scale=w='min(${MAX_EDGE},iw)':h='min(${MAX_EDGE},ih)':force_original_aspect_ratio=decrease`;
  const fastCheck = `python3 -c '
import struct, sys, shutil
src, out_dir, max_edge, max_bytes = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
with open(src, "rb") as fh:
    data = fh.read(max_bytes + 1)
if len(data) == 0 or len(data) > max_bytes:
    sys.exit(1)
# PNG header: 8-byte sig + IHDR width/height at bytes 16..24
if data[:8] == b"\x89PNG\r\n\x1a\n" and len(data) >= 24:
    w, h = struct.unpack(">II", data[16:24])
    if 0 < w <= max_edge and 0 < h <= max_edge:
        shutil.copyfile(src, out_dir + "/v.png")
        sys.exit(0)
# JPEG SOI + SOF0/SOF2 dimensions
if data[:2] == b"\xff\xd8":
    i = 2
    while i + 9 < len(data):
        if data[i] != 0xff: break
        marker = data[i + 1]
        i += 2
        if marker in (0xd8, 0xd9, 0x01) or (0xd0 <= marker <= 0xd7): continue
        if i + 2 > len(data): break
        seg_len = struct.unpack(">H", data[i:i+2])[0]
        if marker in (0xc0, 0xc1, 0xc2) and i + 7 <= len(data):
            h, w = struct.unpack(">HH", data[i+3:i+7])
            if 0 < w <= max_edge and 0 < h <= max_edge:
                shutil.copyfile(src, out_dir + "/v.jpg")
                sys.exit(0)
            break
        i += seg_len
sys.exit(1)
'`;
  return [
    `f=${file}`,
    `[ -f "$f" ] || { echo "No such file" >&2; exit 2; }`,
    `d=$(mktemp -d) || exit 3`,
    `heavy() { [ "$(wc -c < "$1")" -gt ${MAX_BYTES} ]; }`,
    `if command -v python3 >/dev/null 2>&1 && ${fastCheck} "$f" "$d" ${MAX_EDGE} ${MAX_BYTES} 2>/dev/null; then`,
    `  if [ -f "$d/v.jpg" ]; then echo "$d/v.jpg"; else echo "$d/v.png"; fi`,
    `  exit 0`,
    `fi`,
    `if command -v ffmpeg >/dev/null 2>&1; then`,
    `  timeout 45 ffmpeg -v error -y -i "file:$f" -frames:v 1 -vf "${fit}" "$d/v.png" </dev/null >&2 || { rm -rf "$d"; exit 4; }`,
    `  if heavy "$d/v.png"; then timeout 45 ffmpeg -v error -y -i "$d/v.png" -q:v 3 "$d/v.jpg" </dev/null >&2 && rm -f "$d/v.png"; fi`,
    `elif command -v sips >/dev/null 2>&1; then`,
    `  long=$(sips -g pixelWidth -g pixelHeight "$f" 2>/dev/null | awk '/pixel/ { if ($2 + 0 > m) m = $2 + 0 } END { print m + 0 }')`,
    `  [ "$long" -gt 0 ] || { echo "Not a picture" >&2; rm -rf "$d"; exit 4; }`,
    `  [ "$long" -gt ${MAX_EDGE} ] && long=${MAX_EDGE}`,
    `  sips -Z "$long" -s format png "$f" --out "$d/v.png" >/dev/null || { rm -rf "$d"; exit 4; }`,
    `  if heavy "$d/v.png"; then sips -s format jpeg -s formatOptions 85 "$d/v.png" --out "$d/v.jpg" >/dev/null && rm -f "$d/v.png"; fi`,
    `else echo "Neither ffmpeg nor sips is installed" >&2; rm -rf "$d"; exit ${NO_REDRAW_TOOL}; fi`,
    `if [ -f "$d/v.jpg" ]; then echo "$d/v.jpg"; else echo "$d/v.png"; fi`,
  ].join("\n");
}

/** Stitch 2..12 images into one <=2000px contact-sheet grid PNG using ffmpeg (or PIL). */
export function contactSheetCommand(paths: readonly string[]): string {
  const n = paths.length;
  const cols = n <= 2 ? n : n <= 4 ? 2 : n <= 9 ? 3 : 4;
  const rows = Math.ceil(n / cols);
  const cellW = Math.floor(MAX_EDGE / cols);
  const cellH = Math.floor(MAX_EDGE / rows);
  const quoted = paths.map((p) => shellQuote(p)).join(" ");
  const inputs = paths.map((p) => `-i "file:"${shellQuote(p)}`).join(" ");
  const scales = paths
    .map((_, i) => `[${i}:v]scale=${cellW}:${cellH}:force_original_aspect_ratio=decrease,pad=${cellW}:${cellH}:(ow-iw)/2:(oh-ih)/2:color=0x1c1917[v${i}]`)
    .join(";");
  const stack = `${paths.map((_, i) => `[v${i}]`).join("")}xstack=inputs=${n}:layout=${paths
    .map((_, i) => `${(i % cols) * cellW}_${Math.floor(i / cols) * cellH}`)
    .join("|")}:fill=0x1c1917[out]`;
  return [
    `for f in ${quoted}; do [ -f "$f" ] || { echo "No such file: $f" >&2; exit 2; }; done`,
    `d=$(mktemp -d) || exit 3`,
    `heavy() { [ "$(wc -c < "$1")" -gt ${MAX_BYTES} ]; }`,
    `if command -v ffmpeg >/dev/null 2>&1; then`,
    `  timeout 60 ffmpeg -v error -y ${inputs} -filter_complex "${scales};${stack}" -map "[out]" -frames:v 1 "$d/v.png" </dev/null >&2 || { rm -rf "$d"; exit 4; }`,
    `  if heavy "$d/v.png"; then timeout 45 ffmpeg -v error -y -i "$d/v.png" -q:v 3 "$d/v.jpg" </dev/null >&2 && rm -f "$d/v.png"; fi`,
    `else echo "ffmpeg is required for contact sheets" >&2; rm -rf "$d"; exit ${NO_REDRAW_TOOL}; fi`,
    `if [ -f "$d/v.jpg" ]; then echo "$d/v.jpg"; else echo "$d/v.png"; fi`,
  ].join("\n");
}

/** What shrinkImageCommand exits with when there is nothing to redraw the picture with. */
const NO_REDRAW_TOOL = 5;

/** Serialized with flock + bounded timeout so parallel view_image calls never race on dpkg or hang for 7 min. */
export const INSTALL_FFMPEG = "export DEBIAN_FRONTEND=noninteractive; flock -w 90 /tmp/myax-apt.lock timeout 120 sh -c 'apt-get update -qq && apt-get install -y -qq --no-install-recommends ffmpeg' >/dev/null 2>&1";

export async function shrinkImage(exec: VideoShellExec, input: Pick<ViewImageInput, "source" | "path" | "paths">) {
  const cmd = input.paths && input.paths.length > 1 ? contactSheetCommand(input.paths) : shrinkImageCommand(input.path);
  const made = await exec(cmd);
  if (made.exitCode !== NO_REDRAW_TOOL || input.source !== "workspace") return made;
  const installed = await exec(INSTALL_FFMPEG);
  return installed.exitCode === 0 ? exec(cmd) : made;
}

export const VIEW_IMAGE_TOOL: ToolDef = {
  name: "view_image",
  description: "Look at a picture file yourself (PNG, JPEG, WebP, GIF or one video frame you saved) from this chat's workspace or a connected machine, or pass `paths` (2-12 files) to stitch a single labeled contact-sheet grid PNG in one call (recommended for visual audits to avoid repeated image calls). Large pictures are scaled down to 2000 pixels.",
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      source: { type: "string", enum: ["workspace", "machine"], description: "Where the file lives. Default workspace." },
      path: { type: "string", maxLength: PATH_MAX, description: "Path of a single picture file (omit when using paths)." },
      paths: { type: "array", items: { type: "string", maxLength: PATH_MAX }, minItems: 1, maxItems: MAX_BATCH_PATHS, description: "2-12 picture paths to stitch into one 2000px contact-sheet grid PNG in a single call." },
      machine: { type: "string", maxLength: 120, description: "Machine name when source is machine and more than one is connected." },
    },
  },
  execute: async (args, ctx: ToolContext) => {
    const input = parseViewImageInput(args);
    const exec = await attachmentShell(ctx, input);
    const made = await shrinkImage(exec, input);
    const path = made.stdout.trim();
    const label = input.paths ? `${input.paths.length} pictures` : input.path;
    if (made.exitCode !== 0 || !/\/v\.(png|jpg)$/.test(path)) {
      const rawErr = (made.stderr ?? "").trim().slice(0, 300);
      if (made.exitCode === 2 || /No such file/i.test(rawErr)) {
        const hint = input.source === "workspace" ? ' (if the file is on your connected Mac, pass source: "machine" and machine: "<name>")' : "";
        throw new Error(`ENOENT: ${label} not found in ${input.source}${input.machine ? ` (${input.machine})` : ""}${hint}`);
      }
      throw new Error(`Could not read ${label} from ${input.source} as a picture: ${rawErr || `exit ${made.exitCode}`}`);
    }
    try {
      const bytes = await readVideoBytesChunked(exec, path, { maxBytes: 10 * 1024 * 1024, label: "Picture" });
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      const artifact = await storeInlineRasterArtifact(ctx.env, ctx.identity, `data:image/${path.endsWith(".jpg") ? "jpeg" : "png"};base64,${btoa(binary)}`);
      if (!artifact) throw new Error("The picture could not be stored");
      return JSON.stringify({
        kind: artifact.kind,
        src: artifact.src,
        mime: artifact.mime,
        bytes: artifact.bytes,
        path: input.path,
        ...(input.paths ? { paths: input.paths, count: input.paths.length } : {}),
        source: input.source,
      });
    } finally {
      await exec(`rm -rf ${shellQuote(path.replace(/\/v\.(png|jpg)$/, ""))}`).catch(() => undefined);
    }
  },
};
