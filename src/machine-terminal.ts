import { TERMINAL_MAX_COLS, TERMINAL_MAX_ROWS } from "./terminal-protocol";

export const MAX_MACHINE_TERMINALS = 8;
export const TERMINAL_OPEN_TIMEOUT_MS = 10_000;
const TERMINAL_TAG = "terminal";
const INPUT_FRAME_BYTES = 32 * 1024;
const INPUT_MESSAGE_BYTES = 1024 * 1024;
const OUTPUT_DATA_CHARS = 1024 * 1024;
const SOCKET_OPEN = 1;

export type PtyDownFrame =
  | { type: "pty_open"; ptyId: string; cols: number; rows: number; session?: string }
  | { type: "pty_in"; ptyId: string; data: string }
  | { type: "pty_resize"; ptyId: string; cols: number; rows: number }
  | { type: "pty_close"; ptyId: string };

export type PtyUpFrame =
  | { type: "pty_out"; ptyId: string; data: string }
  | { type: "pty_exit"; ptyId: string; code: number; error?: string };

export type TerminalAttachment = { kind: "terminal"; ptyId: string; generation: string; ready: boolean };
export type TerminalRequest = { cols: number; rows: number; session: string };

type SocketHost = Pick<DurableObjectState, "acceptWebSocket" | "getWebSockets">;
type Laptop = { socket: WebSocket; generation: string };

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

export function base64ToBytes(data: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

export function parsePtyUpFrame(value: unknown): PtyUpFrame | null {
  const frame = value as Partial<Record<"type" | "ptyId" | "data" | "code" | "error", unknown>> | null;
  if (!frame || typeof frame !== "object" || typeof frame.ptyId !== "string" || !frame.ptyId || frame.ptyId.length > 64) return null;
  if (frame.type === "pty_out" && typeof frame.data === "string" && frame.data.length <= OUTPUT_DATA_CHARS) {
    return { type: "pty_out", ptyId: frame.ptyId, data: frame.data };
  }
  if (frame.type === "pty_exit" && typeof frame.code === "number") {
    return { type: "pty_exit", ptyId: frame.ptyId, code: frame.code, ...(typeof frame.error === "string" ? { error: frame.error.slice(0, 500) } : {}) };
  }
  return null;
}

function resizeRequest(message: string): { cols: number; rows: number } | null {
  try {
    const frame = JSON.parse(message) as { type?: unknown; cols?: unknown; rows?: unknown } | null;
    if (frame?.type !== "resize" || !Number.isInteger(frame.cols) || !Number.isInteger(frame.rows)) return null;
    const cols = frame.cols as number;
    const rows = frame.rows as number;
    return cols > 0 && rows > 0 ? { cols: Math.min(cols, TERMINAL_MAX_COLS), rows: Math.min(rows, TERMINAL_MAX_ROWS) } : null;
  } catch {
    return null;
  }
}

// Carries many browser terminals over one laptop socket. All routing state is
// in socket tags and attachments, so it survives Durable Object hibernation.
export class MachineTerminals {
  private readonly openTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly host: SocketHost, private readonly laptop: () => Laptop | null) {}

  owns(socket: WebSocket): boolean {
    return this.attachment(socket) !== null;
  }

  get size(): number {
    return this.sockets().length;
  }

  open(browser: WebSocket, request: TerminalRequest): string {
    const laptop = this.laptop();
    if (!laptop) throw new Error("the machine is not connected");
    const ptyId = crypto.randomUUID();
    browser.serializeAttachment({ kind: "terminal", ptyId, generation: laptop.generation, ready: false } satisfies TerminalAttachment);
    this.host.acceptWebSocket(browser, [TERMINAL_TAG, `pty:${ptyId}`]);
    this.openTimers.set(ptyId, setTimeout(() => {
      this.openTimers.delete(ptyId);
      this.toLaptop({ type: "pty_close", ptyId });
      this.fail(browser, "The machine did not open a terminal. Update machinectl on that machine and try again.");
    }, TERMINAL_OPEN_TIMEOUT_MS));
    if (!this.toLaptop({ type: "pty_open", ptyId, ...request })) this.fail(browser, "The machine disconnected before the terminal opened.");
    return ptyId;
  }

  fromBrowser(browser: WebSocket, message: ArrayBuffer | string): void {
    const attachment = this.attachment(browser);
    if (!attachment) return;
    const { ptyId } = attachment;
    if (this.laptop()?.generation !== attachment.generation) return this.fail(browser, "The machine disconnected. Reconnect to resume the session.");
    if (typeof message === "string") {
      const size = resizeRequest(message);
      if (size) this.toLaptop({ type: "pty_resize", ptyId, ...size });
      else browser.send(JSON.stringify({ type: "error", message: "Invalid control message" }));
      return;
    }
    if (message.byteLength > INPUT_MESSAGE_BYTES) {
      browser.send(JSON.stringify({ type: "error", message: "That paste is too large for the terminal (1 MB limit)." }));
      return;
    }
    const bytes = new Uint8Array(message);
    for (let at = 0; at < bytes.length; at += INPUT_FRAME_BYTES) {
      if (!this.toLaptop({ type: "pty_in", ptyId, data: bytesToBase64(bytes.subarray(at, at + INPUT_FRAME_BYTES)) })) {
        return this.fail(browser, "The machine disconnected. Reconnect to resume the session.");
      }
    }
  }

  browserClosed(browser: WebSocket): void {
    const attachment = this.attachment(browser);
    if (!attachment) return;
    this.clearTimer(attachment.ptyId);
    if (this.laptop()?.generation === attachment.generation) this.toLaptop({ type: "pty_close", ptyId: attachment.ptyId });
    // Finishes the close handshake; without it the browser waits until it times out.
    try { browser.close(1000); } catch {}
  }

  fromLaptop(generation: string | undefined, value: unknown): void {
    const frame = parsePtyUpFrame(value);
    if (!frame || !generation || this.laptop()?.generation !== generation) return;
    const browser = this.host.getWebSockets(`pty:${frame.ptyId}`).find((socket) => socket.readyState === SOCKET_OPEN);
    const attachment = browser ? this.attachment(browser) : null;
    if (!browser || !attachment || attachment.generation !== generation) {
      if (frame.type === "pty_out") this.toLaptop({ type: "pty_close", ptyId: frame.ptyId });
      return;
    }
    if (frame.type === "pty_exit") {
      if (frame.error) return this.fail(browser, frame.error);
      this.clearTimer(frame.ptyId);
      try { browser.close(1000, `terminal exited with code ${frame.code}`); } catch {}
      return;
    }
    const bytes = base64ToBytes(frame.data);
    if (!bytes) return;
    try {
      if (!attachment.ready) {
        this.clearTimer(frame.ptyId);
        browser.serializeAttachment({ ...attachment, ready: true } satisfies TerminalAttachment);
        browser.send(JSON.stringify({ type: "ready" }));
      }
      browser.send(bytes);
    } catch {
      this.toLaptop({ type: "pty_close", ptyId: frame.ptyId });
    }
  }

  laptopGone(generation: string | undefined, message: string): void {
    for (const socket of this.sockets()) {
      if (this.attachment(socket)?.generation === generation) this.fail(socket, message);
    }
  }

  private sockets(): WebSocket[] {
    return this.host.getWebSockets(TERMINAL_TAG).filter((socket) => socket.readyState === SOCKET_OPEN);
  }

  private attachment(socket: WebSocket): TerminalAttachment | null {
    const value = socket.deserializeAttachment() as Partial<TerminalAttachment> | null;
    return value?.kind === "terminal" ? value as TerminalAttachment : null;
  }

  private fail(browser: WebSocket, message: string): void {
    const attachment = this.attachment(browser);
    if (attachment) this.clearTimer(attachment.ptyId);
    try {
      browser.send(JSON.stringify({ type: "error", message }));
      browser.close(1011, "terminal failed");
    } catch {}
  }

  private toLaptop(frame: PtyDownFrame): boolean {
    const laptop = this.laptop();
    if (!laptop) return false;
    try {
      laptop.socket.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }

  private clearTimer(ptyId: string): void {
    const timer = this.openTimers.get(ptyId);
    if (timer) clearTimeout(timer);
    this.openTimers.delete(ptyId);
  }
}
