import { base64ToBytes, bytesToBase64 } from "./machine-terminal";

export const PREVIEW_MIN_PORT = 1024;
export const PREVIEW_MAX_PORT = 65535;
export const PREVIEW_BODY_BYTES = 10 * 1024 * 1024;
export const PREVIEW_ANSWER_TIMEOUT_MS = 35_000;
export const MAX_MACHINE_PREVIEWS = 128;
const REQUEST_FRAME_BYTES = 64 * 1024;
const RESPONSE_DATA_CHARS = 1024 * 1024;
const NO_BODY_STATUS = new Set([204, 205, 304]);

export type HttpDownFrame =
  | { type: "http_req"; id: string; port: number; method: string; path: string; headers: [string, string][]; more?: boolean }
  | { type: "http_req_data"; id: string; data: string; last?: boolean }
  | { type: "http_cancel"; id: string };

export type HttpUpFrame =
  | { type: "http_res"; id: string; status: number; headers: [string, string][]; error?: string }
  | { type: "http_res_data"; id: string; data: string }
  | { type: "http_res_end"; id: string; error?: string };

export type PreviewRequest = { port: number; method: string; path: string; headers: [string, string][]; body: ReadableStream<Uint8Array> | null };
type Laptop = { socket: Pick<WebSocket, "send">; generation: string };
type OpenPreview = {
  generation: string;
  method: string;
  received: number;
  answer: (response: Response) => void;
  timer: ReturnType<typeof setTimeout>;
  body: ReadableStreamDefaultController<Uint8Array> | null;
};

export function previewPort(raw: string | null | undefined): number | null {
  if (!raw || !/^[1-9]\d{3,4}$/.test(raw)) return null;
  const port = Number(raw);
  return port >= PREVIEW_MIN_PORT && port <= PREVIEW_MAX_PORT ? port : null;
}

const LOGIN_AND_HOP_HEADERS = new Set([
  "accept-encoding", "authorization", "connection", "content-length", "cookie", "expect", "forwarded", "host", "keep-alive", "origin",
  "proxy-authorization", "referer", "te", "trailer", "transfer-encoding", "true-client-ip", "upgrade", "x-real-ip",
]);
const LOGIN_AND_HOP_PREFIXES = ["cf-", "sec-fetch-", "x-forwarded-", "x-machinectl-"];

export function previewRequestHeaders(headers: Headers): [string, string][] {
  return [...headers].filter(([name]) => !LOGIN_AND_HOP_HEADERS.has(name) && !LOGIN_AND_HOP_PREFIXES.some((prefix) => name.startsWith(prefix)));
}

// The preview shares my-ax's origin, so its pages run in a sandbox without
// allow-same-origin. Otherwise any script on the port could act as the owner.
export const PREVIEW_CSP = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads";
const DROPPED_RESPONSE_HEADERS = [
  "access-control-allow-credentials", "access-control-allow-origin", "alt-svc", "clear-site-data", "connection", "content-security-policy",
  "content-security-policy-report-only", "keep-alive", "nel", "public-key-pins", "refresh", "report-to", "reporting-endpoints",
  "service-worker-allowed", "set-cookie", "set-cookie2", "strict-transport-security", "transfer-encoding", "x-frame-options",
];

export function previewLocation(location: string, machine: string, port: number, path: string): string | null {
  try {
    const target = new URL(location, `http://localhost:${port}${path.replace(/^\/+/, "/")}`);
    const targetPort = previewPort(target.port);
    if (target.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(target.hostname) || !targetPort) return null;
    return `/api/machinectl/preview/${encodeURIComponent(machine)}/${targetPort}${target.pathname}${target.search}${target.hash}`;
  } catch {
    return null;
  }
}

export function containPreview(response: Response, machine: string, port: number, path: string): Response | null {
  const headers = new Headers(response.headers);
  const location = headers.get("location");
  if (location !== null) {
    const inside = previewLocation(location, machine, port, path);
    if (!inside) return null;
    headers.set("location", inside);
  }
  for (const name of DROPPED_RESPONSE_HEADERS) headers.delete(name);
  headers.set("content-security-policy", PREVIEW_CSP);
  headers.set("x-content-type-options", "nosniff");
  headers.set("referrer-policy", "no-referrer");
  headers.set("cache-control", "private, no-store");
  return new Response(response.body, { status: response.status, headers });
}

export function parseHttpUpFrame(value: unknown): HttpUpFrame | null {
  const frame = value as Partial<Record<"type" | "id" | "status" | "headers" | "data" | "error", unknown>> | null;
  if (!frame || typeof frame !== "object" || typeof frame.id !== "string" || !frame.id || frame.id.length > 64) return null;
  const error = typeof frame.error === "string" ? { error: frame.error.slice(0, 500) } : {};
  if (frame.type === "http_res" && Number.isInteger(frame.status) && Array.isArray(frame.headers)) {
    const headers = frame.headers.filter((pair): pair is [string, string] => Array.isArray(pair) && typeof pair[0] === "string" && typeof pair[1] === "string");
    return { type: "http_res", id: frame.id, status: frame.status as number, headers, ...error };
  }
  if (frame.type === "http_res_data" && typeof frame.data === "string" && frame.data.length <= RESPONSE_DATA_CHARS) return { type: "http_res_data", id: frame.id, data: frame.data };
  if (frame.type === "http_res_end") return { type: "http_res_end", id: frame.id, ...error };
  return null;
}

export const PREVIEW_ERROR_HEADER = "x-machinectl-preview-error";

function failed(status: number, message: string): Response {
  return new Response(message, { status, headers: { [PREVIEW_ERROR_HEADER]: "1", "content-type": "text/plain; charset=utf-8" } });
}

// Carries many preview requests over one laptop socket. An open request keeps
// the Durable Object awake, so this state can live in memory.
export class MachinePreviews {
  private readonly open = new Map<string, OpenPreview>();

  constructor(private readonly laptop: () => Laptop | null, private readonly timeoutMs = PREVIEW_ANSWER_TIMEOUT_MS) {}

  get size(): number {
    return this.open.size;
  }

  async request(request: PreviewRequest): Promise<Response> {
    const laptop = this.laptop();
    if (!laptop) return failed(502, "The machine is not connected.");
    if (this.open.size >= MAX_MACHINE_PREVIEWS) return failed(429, "Too many preview requests are open on this machine.");
    const id = crypto.randomUUID();
    const { body, ...head } = request;
    const answered = new Promise<Response>((resolve) => {
      const timer = setTimeout(() => {
        this.toLaptop({ type: "http_cancel", id });
        this.finish(id, 504, `Port ${request.port} did not answer in time. If other ports fail too, update machinectl on that machine.`);
      }, this.timeoutMs);
      this.open.set(id, { generation: laptop.generation, method: request.method, received: 0, answer: resolve, timer, body: null });
    });
    if (!this.toLaptop({ type: "http_req", id, ...head, ...(body ? { more: true } : {}) })) this.finish(id, 502, "The machine disconnected before the request was sent.");
    else if (body) void this.upload(id, body);
    return answered;
  }

  fromLaptop(generation: string | undefined, value: unknown): void {
    const frame = parseHttpUpFrame(value);
    if (!frame) return;
    const entry = this.open.get(frame.id);
    if (!entry) {
      if (frame.type !== "http_res_end" && generation === this.laptop()?.generation) this.toLaptop({ type: "http_cancel", id: frame.id });
      return;
    }
    if (entry.generation !== generation) return;
    if (frame.type === "http_res") return this.start(frame, entry);
    if (frame.type === "http_res_end") return this.finish(frame.id, 502, frame.error);
    const bytes = base64ToBytes(frame.data);
    if (!bytes || !entry.body) return;
    entry.received += bytes.length;
    if (entry.received > PREVIEW_BODY_BYTES) {
      this.toLaptop({ type: "http_cancel", id: frame.id });
      return this.finish(frame.id, 502, "The response is larger than the preview limit.");
    }
    entry.body.enqueue(bytes);
  }

  laptopGone(generation: string | undefined, message: string): void {
    for (const [id, entry] of [...this.open]) {
      if (entry.generation === generation) this.finish(id, 502, message);
    }
  }

  private start(frame: Extract<HttpUpFrame, { type: "http_res" }>, entry: OpenPreview): void {
    if (entry.body) return;
    const { id } = frame;
    if (frame.error !== undefined) return this.finish(id, frame.status >= 400 && frame.status <= 599 ? frame.status : 502, frame.error);
    if (frame.status < 200 || frame.status > 599) {
      this.toLaptop({ type: "http_cancel", id });
      return this.finish(id, 502, "The dev server sent a status that a preview cannot show.");
    }
    clearTimeout(entry.timer);
    const headers = new Headers();
    for (const [name, value] of frame.headers) {
      try { headers.append(name, value); } catch {}
    }
    headers.delete(PREVIEW_ERROR_HEADER);
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => { entry.body = controller; },
      cancel: () => {
        this.open.delete(id);
        this.toLaptop({ type: "http_cancel", id });
      },
    });
    const bodyless = entry.method === "HEAD" || NO_BODY_STATUS.has(frame.status);
    entry.answer(new Response(bodyless ? null : stream, { status: frame.status, headers }));
  }

  private async upload(id: string, body: ReadableStream<Uint8Array>): Promise<void> {
    const reader = body.getReader();
    let sent = 0;
    try {
      while (this.open.has(id)) {
        const { done, value } = await reader.read();
        if (done) {
          this.toLaptop({ type: "http_req_data", id, data: "", last: true });
          return;
        }
        sent += value.length;
        if (sent > PREVIEW_BODY_BYTES) {
          this.toLaptop({ type: "http_cancel", id });
          return this.finish(id, 413, "The request is larger than the 10 MB preview limit.");
        }
        for (let at = 0; at < value.length; at += REQUEST_FRAME_BYTES) {
          this.toLaptop({ type: "http_req_data", id, data: bytesToBase64(value.subarray(at, at + REQUEST_FRAME_BYTES)) });
        }
      }
    } catch {
      this.toLaptop({ type: "http_cancel", id });
      this.finish(id, 502, "The request body stopped early.");
    } finally {
      await reader.cancel().catch(() => {});
    }
  }

  private finish(id: string, status: number, error: string | undefined): void {
    const entry = this.open.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.open.delete(id);
    if (!entry.body) return entry.answer(failed(status, error ?? "The dev server sent no response."));
    if (error) entry.body.error(new Error(error));
    else entry.body.close();
  }

  private toLaptop(frame: HttpDownFrame): boolean {
    const laptop = this.laptop();
    if (!laptop) return false;
    try {
      laptop.socket.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }
}


export type WsDownFrame =
  | { type: "ws_open"; id: string; port: number; path: string }
  | { type: "ws_data"; id: string; data: string; binary?: boolean }
  | { type: "ws_close"; id: string; code?: number; reason?: string };

export type WsUpFrame =
  | { type: "ws_opened"; id: string }
  | { type: "ws_data"; id: string; data: string; binary?: boolean }
  | { type: "ws_closed"; id: string; code?: number; reason?: string };

export function parseWsUpFrame(value: unknown): WsUpFrame | null {
  const frame = value as Partial<Record<"type" | "id" | "data" | "binary" | "code" | "reason", unknown>> | null;
  if (!frame || typeof frame !== "object" || typeof frame.id !== "string" || !frame.id || frame.id.length > 64) return null;
  if (frame.type === "ws_opened") return { type: "ws_opened", id: frame.id };
  if (frame.type === "ws_data" && typeof frame.data === "string") return { type: "ws_data", id: frame.id, data: frame.data, binary: Boolean(frame.binary) };
  if (frame.type === "ws_closed") return { type: "ws_closed", id: frame.id, ...(typeof frame.code === "number" ? { code: frame.code } : {}), ...(typeof frame.reason === "string" ? { reason: frame.reason.slice(0, 120) } : {}) };
  return null;
}

/** Bidirectional loopback WebSocket bridge over the existing laptop tunnel socket. */
export class MachineSockets {
  private readonly open = new Map<string, { generation: string; browser: WebSocket; ready: boolean; pending: Array<{ data: string; binary: boolean }> }>();

  constructor(private readonly laptop: () => Laptop | null) {}

  attach(port: number, path: string, browser: WebSocket): boolean {
    const laptop = this.laptop();
    if (!laptop || this.open.size >= 32) return false;
    const id = crypto.randomUUID();
    const entry = { generation: laptop.generation, browser, ready: false, pending: [] as Array<{ data: string; binary: boolean }> };
    this.open.set(id, entry);
    browser.accept();
    browser.addEventListener("message", (event) => {
      const raw = event.data;
      const binary = typeof raw !== "string";
      const data = binary ? bytesToBase64(new Uint8Array(raw as ArrayBuffer)) : raw;
      if (!entry.ready) {
        if (entry.pending.length < 32) entry.pending.push({ data, binary });
        return;
      }
      this.toLaptop({ type: "ws_data", id, data, binary });
    });
    browser.addEventListener("close", (event) => {
      if (!this.open.delete(id)) return;
      this.toLaptop({ type: "ws_close", id, code: event.code, reason: event.reason });
    });
    if (!this.toLaptop({ type: "ws_open", id, port, path })) {
      this.open.delete(id);
      try { browser.close(1011, "machine offline"); } catch {}
      return false;
    }
    return true;
  }

  fromLaptop(generation: string | undefined, value: unknown): void {
    const frame = parseWsUpFrame(value);
    if (!frame) return;
    const entry = this.open.get(frame.id);
    if (!entry || entry.generation !== generation) return;
    if (frame.type === "ws_opened") {
      entry.ready = true;
      for (const item of entry.pending) this.toLaptop({ type: "ws_data", id: frame.id, data: item.data, binary: item.binary });
      entry.pending.length = 0;
      return;
    }
    if (frame.type === "ws_data") {
      try {
        if (frame.binary) {
          const bytes = base64ToBytes(frame.data);
          if (bytes) entry.browser.send(bytes);
        } else {
          entry.browser.send(frame.data);
        }
      } catch {}
      return;
    }
    if (frame.type === "ws_closed") {
      this.open.delete(frame.id);
      try { entry.browser.close(frame.code && frame.code >= 1000 && frame.code <= 4999 ? frame.code : 1000, frame.reason || ""); } catch {}
    }
  }

  laptopGone(generation: string | undefined, reason: string): void {
    for (const [id, entry] of [...this.open]) {
      if (entry.generation !== generation) continue;
      this.open.delete(id);
      try { entry.browser.close(1011, reason.slice(0, 120)); } catch {}
    }
  }

  private toLaptop(frame: WsDownFrame): boolean {
    const laptop = this.laptop();
    if (!laptop) return false;
    try {
      laptop.socket.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }
}
