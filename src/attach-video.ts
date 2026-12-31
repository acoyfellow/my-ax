import { MAX_VIDEO_BYTES, storeVideoArtifactBytes } from "./uploads";
import type { ToolContext, ToolDef } from "./types";

const VIDEO_PATH_MAX = 1024;
const VIDEO_EXT_RE = /\.(mp4|m4v|webm|mov)$/i;
// 128 KiB raw -> 174,764 base64 bytes per chunk, leaving 87 KiB headroom under machinectl's 256 KiB stdout cap.
export const VIDEO_READ_CHUNK_BYTES = 131_072;

export type AttachVideoSource = "workspace" | "machine";

export type AttachVideoInput = {
  source: AttachVideoSource;
  path: string;
  title?: string;
  machine?: string;
};

export type VideoShellResult = {
  exitCode: number;
  stdout: string;
  stderr?: string;
};

export type VideoShellExec = (command: string) => Promise<VideoShellResult>;

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function safeVideoBasename(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  const base = normalized.slice(normalized.lastIndexOf("/") + 1);
  return base.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 120) || "Video";
}

export function parseAttachVideoInput(raw: unknown): AttachVideoInput {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("attach_video requires an object with source and path");
  }
  const obj = raw as Record<string, unknown>;
  const source = obj.source;
  if (source !== "workspace" && source !== "machine") {
    throw new Error('source must be "workspace" or "machine"');
  }
  const path = typeof obj.path === "string" ? obj.path.trim() : "";
  if (!path || path.length > VIDEO_PATH_MAX) {
    throw new Error(`path must be 1..${VIDEO_PATH_MAX} characters`);
  }
  if (/[\u0000-\u001f\u007f]/.test(path)) {
    throw new Error("path must not contain control characters");
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) {
    throw new Error("path must be a local file path, not a URL");
  }
  if (!VIDEO_EXT_RE.test(path)) {
    throw new Error("path must end in .mp4, .m4v, .webm, or .mov");
  }
  const title = typeof obj.title === "string" && obj.title.trim()
    ? obj.title.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 120)
    : undefined;
  const machine = typeof obj.machine === "string" && obj.machine.trim()
    ? obj.machine.trim().slice(0, 120)
    : undefined;
  return { source, path, ...(title ? { title } : {}), ...(machine ? { machine } : {}) };
}

function decodeBase64(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, "");
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export async function readVideoBytesChunked(
  exec: VideoShellExec,
  path: string,
  opts?: { maxBytes?: number; chunkBytes?: number; label?: string },
): Promise<Uint8Array> {
  const maxBytes = opts?.maxBytes ?? MAX_VIDEO_BYTES;
  const chunkBytes = opts?.chunkBytes ?? VIDEO_READ_CHUNK_BYTES;
  const quoted = shellQuote(path);
  const label = opts?.label ?? "Video";

  const sizeRes = await exec(`wc -c < ${quoted}`);
  if (sizeRes.exitCode !== 0) {
    throw new Error(`${label} file not readable: ${path}`);
  }
  const totalSize = Number.parseInt(sizeRes.stdout.trim(), 10);
  if (!Number.isFinite(totalSize) || totalSize <= 0) {
    throw new Error(`${label} file is empty or invalid: ${path}`);
  }
  if (totalSize > maxBytes) {
    throw new Error(`${label} file is ${(totalSize / (1024 * 1024)).toFixed(1)} MB; max supported is ${Math.floor(maxBytes / (1024 * 1024))} MB`);
  }

  const out = new Uint8Array(totalSize);
  let offset = 0;
  let chunkIndex = 0;
  while (offset < totalSize) {
    const expectedLen = Math.min(chunkBytes, totalSize - offset);
    const cmd = `dd if=${quoted} bs=${chunkBytes} skip=${chunkIndex} count=1 status=none | base64 | tr -d '\n'`;
    const res = await exec(cmd);
    if (res.exitCode !== 0) {
      throw new Error(`Failed reading ${label.toLowerCase()} chunk ${chunkIndex} of ${path}`);
    }
    const chunk = decodeBase64(res.stdout);
    if (chunk.length === 0) break;
    if (chunk.length !== expectedLen) {
      throw new Error(`${label} chunk ${chunkIndex} truncated: expected ${expectedLen} bytes, got ${chunk.length}`);
    }
    out.set(chunk, offset);
    offset += chunk.length;
    chunkIndex += 1;
  }
  if (offset !== totalSize) {
    throw new Error(`Incomplete ${label.toLowerCase()} read: expected ${totalSize} bytes, got ${offset}`);
  }
  return out;
}

export const ATTACH_VIDEO_TOOL: ToolDef = {
  name: "attach_video",
  description: "Attach a local MP4, WebM, or MOV video file from this chat's Linux workspace or a connected machine (machinectl) to owner-private R2 and render an inline HTML5 <video controls playsinline> player in chat (with HTTP Range seeking). Does not accept external URLs.",
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      source: {
        type: "string",
        enum: ["workspace", "machine"],
        description: "Where the file lives: workspace (Linux sandbox) or machine (connected machinectl computer).",
      },
      path: {
        type: "string",
        maxLength: VIDEO_PATH_MAX,
        description: "Local file path ending in .mp4, .m4v, .webm, or .mov.",
      },
      title: {
        type: "string",
        maxLength: 120,
        description: "Optional display label shown under the player (defaults to filename).",
      },
      machine: {
        type: "string",
        maxLength: 120,
        description: "Optional machine name when source is 'machine' and more than one machine is connected.",
      },
    },
    required: ["source", "path"],
  },
  execute: async (args, ctx: ToolContext) => {
    const input = parseAttachVideoInput(args);
    const exec = await attachmentShell(ctx, input);
    const bytes = await readVideoBytesChunked(exec, input.path);
    const receipt = await storeVideoArtifactBytes(ctx.env, ctx.identity, bytes, {
      title: input.title ?? safeVideoBasename(input.path),
    });
    return JSON.stringify({ ...receipt, source: input.source });
  },
};

/** A shell where the file lives: this chat's workspace or the owner's connected machine. */
export async function attachmentShell(ctx: ToolContext, input: { source: AttachVideoSource; machine?: string }): Promise<VideoShellExec> {
  let exec: VideoShellExec;
  if (input.source === "workspace") {
    exec = async (command) => {
      const res = await ctx.shellExec(command, { timeout: 60_000 });
      return { exitCode: res.exitCode ?? 0, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
    };
  } else {
    const { createMachineWorkProvider } = await import("./routes/machinectl");
    const provider = await createMachineWorkProvider(ctx, input.machine);
    if (!provider.connected) throw new Error((provider as { error?: string; message?: string }).error || (provider as { message?: string }).message || "My Machine is not connected (if multiple machines are online, pass machine: \"<name>\")");
    const shell = provider.fns.shell;
    if (!shell) throw new Error("My Machine must publish shell to read a file");
    exec = async (command) => {
      const raw = await shell({ command });
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        throw new Error("My Machine returned an invalid shell result");
      }
      const out = raw as { exitCode?: unknown; stdout?: unknown; stderr?: unknown };
      return {
        exitCode: typeof out.exitCode === "number" ? out.exitCode : 1,
        stdout: typeof out.stdout === "string" ? out.stdout : "",
        stderr: typeof out.stderr === "string" ? out.stderr : "",
      };
    };
  }
  return exec;
}
