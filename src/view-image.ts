import { attachmentShell, readVideoBytesChunked, shellQuote, type AttachVideoSource, type VideoShellExec } from "./attach-video";
import { storeInlineRasterArtifact } from "./uploads";
import type { ToolContext, ToolDef } from "./types";

const PATH_MAX = 1024;
const MAX_EDGE = 2000;
const MAX_BYTES = 3 * 1024 * 1024;

export type ViewImageInput = { source: AttachVideoSource; path: string; machine?: string };

export function parseViewImageInput(raw: Record<string, unknown>): ViewImageInput {
  const source = raw.source ?? "workspace";
  if (source !== "workspace" && source !== "machine") throw new Error('source must be "workspace" or "machine"');
  const path = typeof raw.path === "string" ? raw.path.trim() : "";
  if (!path || path.length > PATH_MAX || /[\u0000-\u001f\u007f]/.test(path)) throw new Error(`path must be 1..${PATH_MAX} plain characters`);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) throw new Error("path must be a local file path, not a URL");
  const machine = typeof raw.machine === "string" && raw.machine.trim() ? raw.machine.trim().slice(0, 120) : undefined;
  return { source, path, ...(machine ? { machine } : {}) };
}

/**
 * Redraw the picture as a PNG no larger than MAX_EDGE, or a JPEG when that is still too heavy. Redrawing
 * also proves the file decodes: a damaged picture would make the provider reject the whole request.
 * Prints the output path and its type.
 */
export function shrinkImageCommand(path: string): string {
  const file = shellQuote(path);
  const fit = `scale=w='min(${MAX_EDGE},iw)':h='min(${MAX_EDGE},ih)':force_original_aspect_ratio=decrease`;
  return [
    `f=${file}`,
    `[ -f "$f" ] || { echo "No such file" >&2; exit 2; }`,
    `d=$(mktemp -d) || exit 3`,
    `heavy() { [ "$(wc -c < "$1")" -gt ${MAX_BYTES} ]; }`,
    `if command -v ffmpeg >/dev/null 2>&1; then`,
    `  ffmpeg -v error -y -i "file:$f" -frames:v 1 -vf "${fit}" "$d/v.png" </dev/null >&2 || { rm -rf "$d"; exit 4; }`,
    `  if heavy "$d/v.png"; then ffmpeg -v error -y -i "$d/v.png" -q:v 3 "$d/v.jpg" </dev/null >&2 && rm -f "$d/v.png"; fi`,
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

/** What shrinkImageCommand exits with when there is nothing to redraw the picture with. */
const NO_REDRAW_TOOL = 5;

/** A new workspace comes without ffmpeg. Only ever run there: the owner's own machines are left as they are. */
export const INSTALL_FFMPEG = "export DEBIAN_FRONTEND=noninteractive; { apt-get update -qq && apt-get install -y -qq --no-install-recommends ffmpeg; } >/dev/null 2>&1";

export async function shrinkImage(exec: VideoShellExec, input: Pick<ViewImageInput, "source" | "path">) {
  const made = await exec(shrinkImageCommand(input.path));
  if (made.exitCode !== NO_REDRAW_TOOL || input.source !== "workspace") return made;
  const installed = await exec(INSTALL_FFMPEG);
  return installed.exitCode === 0 ? exec(shrinkImageCommand(input.path)) : made;
}

export const VIEW_IMAGE_TOOL: ToolDef = {
  name: "view_image",
  description: "Look at a picture file yourself (PNG, JPEG, WebP, GIF or one video frame you saved) from this chat's workspace or a connected machine. You see the picture, and it is shown in the chat. Use it to check how something really looks. Large pictures are scaled down to 2000 pixels.",
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      source: { type: "string", enum: ["workspace", "machine"], description: "Where the file lives. Default workspace." },
      path: { type: "string", maxLength: PATH_MAX, description: "Path of the picture file." },
      machine: { type: "string", maxLength: 120, description: "Machine name when source is machine and more than one is connected." },
    },
    required: ["path"],
  },
  execute: async (args, ctx: ToolContext) => {
    const input = parseViewImageInput(args);
    const exec = await attachmentShell(ctx, input);
    const made = await shrinkImage(exec, input);
    const path = made.stdout.trim();
    if (made.exitCode !== 0 || !/\/v\.(png|jpg)$/.test(path)) throw new Error(`Could not read ${input.path} as a picture: ${(made.stderr ?? "").trim().slice(0, 300) || `exit ${made.exitCode}`}`);
    try {
      const bytes = await readVideoBytesChunked(exec, path, { maxBytes: 10 * 1024 * 1024, label: "Picture" });
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      const artifact = await storeInlineRasterArtifact(ctx.env, ctx.identity, `data:image/${path.endsWith(".jpg") ? "jpeg" : "png"};base64,${btoa(binary)}`);
      if (!artifact) throw new Error("The picture could not be stored");
      return JSON.stringify({ kind: artifact.kind, src: artifact.src, mime: artifact.mime, bytes: artifact.bytes, path: input.path, source: input.source });
    } finally {
      await exec(`rm -rf ${shellQuote(path.replace(/\/v\.(png|jpg)$/, ""))}`).catch(() => undefined);
    }
  },
};
