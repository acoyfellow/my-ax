import { terminalSessionName } from "../terminal-protocol";

export const TERMINAL_ENDPOINT = "/api/workspace/terminal";
export const MACHINE_TERMINAL_ENDPOINT = "/api/machinectl/terminal";
export const TERMINAL_RECONNECT_DELAY_MS = 1200;

export type TerminalStatus = "connecting" | "ready" | "closed" | "error";

export interface TerminalSocketHooks {
  onBytes: (bytes: Uint8Array) => void;
  onStatus: (status: TerminalStatus, detail?: string) => void;
  openSocket?: (url: string) => WebSocket;
}

export type TerminalTarget = { kind: "sandbox" } | { kind: "machine"; machine: string; session: string };
export type TerminalMachine = { name: string; title: string };

export const SANDBOX_TARGET: TerminalTarget = { kind: "sandbox" };

export function terminalTarget(machine: string, session: string): TerminalTarget | null {
  if (!machine) return SANDBOX_TARGET;
  const name = terminalSessionName(session);
  return name ? { kind: "machine", machine, session: name } : null;
}

export function terminalMachines(body: unknown): TerminalMachine[] {
  const machines = (body as { machines?: unknown } | null)?.machines;
  if (!Array.isArray(machines)) return [];
  return machines
    .filter((machine) => machine?.connected === true && typeof machine.name === "string" && Array.isArray(machine.tools) && machine.tools.includes("shell"))
    .map((machine) => ({ name: machine.name, title: typeof machine.title === "string" && machine.title ? machine.title : machine.name }));
}

export function terminalUrl(origin: string, cols: number, rows: number, target: TerminalTarget = SANDBOX_TARGET): string {
  const base = origin.replace(/^http:/, "ws:").replace(/^https:/, "wss:");
  if (target.kind === "machine") {
    return `${base}${MACHINE_TERMINAL_ENDPOINT}?${new URLSearchParams({ machine: target.machine, cols: String(cols), rows: String(rows), session: target.session })}`;
  }
  return `${base}${TERMINAL_ENDPOINT}?cols=${cols}&rows=${rows}`;
}

export class TerminalSocket {
  private socket: WebSocket | null = null;
  private failed = false;

  constructor(private readonly hooks: TerminalSocketHooks) {}

  connect(url: string): void {
    this.failed = false;
    this.hooks.onStatus("connecting");
    const socket = this.hooks.openSocket ? this.hooks.openSocket(url) : new WebSocket(url);
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    // A replaced socket still reports its close later; it must not touch the new one.
    socket.onmessage = (event: MessageEvent) => {
      if (this.socket === socket) this.receive(event.data);
    };
    socket.onerror = () => {
      if (this.socket === socket) this.hooks.onStatus("error", "the terminal connection failed");
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      if (!this.failed) this.hooks.onStatus("closed", "the terminal connection closed");
    };
  }

  private receive(data: unknown): void {
    if (typeof data === "string") {
      try {
        const frame = JSON.parse(data) as { type?: string; message?: string };
        if (frame.type === "ready") {
          this.failed = false;
          this.hooks.onStatus("ready");
        } else if (frame.type === "error") {
          this.failed = true;
          this.hooks.onStatus("error", frame.message ?? "the terminal reported an error");
        }
      } catch {
        this.hooks.onStatus("error", "the terminal sent an unreadable status frame");
      }
      return;
    }
    if (data instanceof ArrayBuffer) {
      this.hooks.onBytes(new Uint8Array(data));
      return;
    }
    if (data instanceof Uint8Array) this.hooks.onBytes(data);
  }

  send(bytes: Uint8Array): boolean {
    if (!this.socket || this.socket.readyState !== 1) return false;
    this.socket.send(bytes);
    return true;
  }

  resize(cols: number, rows: number): boolean {
    if (!this.socket || this.socket.readyState !== 1) return false;
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols <= 0 || rows <= 0) return false;
    this.socket.send(JSON.stringify({ type: "resize", cols, rows }));
    return true;
  }

  close(): void {
    const socket = this.socket;
    this.socket = null;
    if (!socket) return;
    socket.close();
    this.hooks.onStatus("closed");
  }
}
