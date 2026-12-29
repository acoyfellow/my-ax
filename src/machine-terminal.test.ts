import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";
import { base64ToBytes, bytesToBase64, MachineTerminals, parsePtyUpFrame, TERMINAL_OPEN_TIMEOUT_MS, type PtyDownFrame } from "./machine-terminal";
import { isStatusFrame, terminalSessionName } from "./terminal-protocol";

class FakeSocket {
  readyState = 1;
  sent: Array<string | Uint8Array> = [];
  closed: { code?: number; reason?: string } | null = null;
  tags: string[] = [];
  private stored: unknown = null;
  serializeAttachment(value: unknown) { this.stored = structuredClone(value); }
  deserializeAttachment() { return structuredClone(this.stored); }
  send(data: string | Uint8Array) {
    if (this.readyState !== 1) throw new Error("socket is closed");
    this.sent.push(data);
  }
  close(code?: number, reason?: string) { this.readyState = 3; this.closed = { code, reason }; }
  statuses() { return this.sent.filter((data): data is string => typeof data === "string").map((data) => JSON.parse(data) as { type: string; message?: string }); }
  text() { return this.sent.filter((data): data is Uint8Array => typeof data !== "string").map((data) => new TextDecoder().decode(data)).join(""); }
}

const ws = (socket: FakeSocket) => socket as unknown as WebSocket;
const buffer = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;
const encode = (text: string) => bytesToBase64(new TextEncoder().encode(text));

function world() {
  const accepted: FakeSocket[] = [];
  const host = {
    acceptWebSocket(socket: WebSocket, tags: string[] = []) { (socket as unknown as FakeSocket).tags = tags; accepted.push(socket as unknown as FakeSocket); },
    getWebSockets: (tag?: string) => accepted.filter((socket) => !tag || socket.tags.includes(tag)).map(ws),
  };
  let laptop: { socket: FakeSocket; generation: string } | null = { socket: new FakeSocket(), generation: "g1" };
  const current = () => laptop && laptop.socket.readyState === 1 ? { socket: ws(laptop.socket), generation: laptop.generation } : null;
  const create = () => new MachineTerminals(host as unknown as ConstructorParameters<typeof MachineTerminals>[0], current);
  const down = () => (laptop?.socket.sent ?? []).map((data) => JSON.parse(data as string) as PtyDownFrame);
  return { create, down, laptop: () => laptop!, replaceLaptop(generation: string) { laptop = { socket: new FakeSocket(), generation }; }, dropLaptop() { laptop = null; } };
}

function opened(session = "main") {
  const w = world();
  const terminals = w.create();
  const browser = new FakeSocket();
  const ptyId = terminals.open(ws(browser), { cols: 100, rows: 30, session });
  return { ...w, terminals, browser, ptyId };
}

test("opening a terminal sends one pty_open, and the first output makes the browser ready", () => {
  const { terminals, browser, ptyId, down } = opened("pi");
  assert.deepEqual(down(), [{ type: "pty_open", ptyId, cols: 100, rows: 30, session: "pi" }]);
  assert.equal(browser.sent.length, 0);
  terminals.fromLaptop("g1", { type: "pty_out", ptyId, data: encode("hi ") });
  terminals.fromLaptop("g1", { type: "pty_out", ptyId, data: encode("there") });
  assert.deepEqual(browser.statuses(), [{ type: "ready" }]);
  assert.equal(isStatusFrame(browser.sent[0]), true);
  assert.ok(browser.sent[1] instanceof Uint8Array);
  assert.equal(browser.text(), "hi there");
});

test("keystrokes become pty_in and a resize frame becomes pty_resize", () => {
  const { terminals, browser, ptyId, down } = opened();
  terminals.fromBrowser(ws(browser), buffer("ls\r\x03é"));
  terminals.fromBrowser(ws(browser), JSON.stringify({ type: "resize", cols: 9999, rows: 50 }));
  assert.deepEqual(down().slice(1), [
    { type: "pty_in", ptyId, data: encode("ls\r\x03é") },
    { type: "pty_resize", ptyId, cols: 500, rows: 50 },
  ]);
});

test("a browser cannot send any other text frame to the machine", () => {
  const { terminals, browser, down } = opened();
  for (const text of ["ls\r", "null", JSON.stringify({ type: "call", tool: "shell" }), JSON.stringify({ type: "hello", tools: [] }), JSON.stringify({ type: "resize", cols: 0, rows: 5 }), JSON.stringify({ type: "resize", cols: 1.5, rows: 5 })]) {
    terminals.fromBrowser(ws(browser), text);
  }
  assert.equal(down().length, 1);
  assert.equal(browser.statuses().length, 6);
  assert.ok(browser.statuses().every((frame) => frame.type === "error" && frame.message === "Invalid control message"));
});

test("a large paste is split in order, and an oversized one is refused", () => {
  const { terminals, browser, down } = opened();
  const paste = "0123456789".repeat(10_000);
  terminals.fromBrowser(ws(browser), buffer(paste));
  const parts = down().slice(1).map((frame) => frame.type === "pty_in" ? new TextDecoder().decode(base64ToBytes(frame.data)!) : assert.fail());
  assert.equal(parts.length, 4);
  assert.equal(parts.join(""), paste);
  terminals.fromBrowser(ws(browser), new ArrayBuffer(1024 * 1024 + 1));
  assert.equal(down().length, 5);
  assert.match(browser.statuses()[0].message ?? "", /too large/);
});

test("two browsers share one laptop socket without mixing bytes", () => {
  const { terminals, browser, ptyId } = opened();
  const other = new FakeSocket();
  const otherId = terminals.open(ws(other), { cols: 80, rows: 24, session: "pi" });
  assert.notEqual(otherId, ptyId);
  assert.equal(terminals.size, 2);
  terminals.fromLaptop("g1", { type: "pty_out", ptyId: otherId, data: encode("for pi") });
  terminals.fromLaptop("g1", { type: "pty_out", ptyId, data: encode("for main") });
  assert.equal(browser.text(), "for main");
  assert.equal(other.text(), "for pi");
});

test("split UTF-8 and raw bytes pass through unchanged", () => {
  const { terminals, browser, ptyId } = opened();
  const bytes = Uint8Array.from([0xf0, 0x9f, 0x9a, 0x80, 0x00, 0xff, 0x1b]);
  for (const part of [bytes.subarray(0, 2), bytes.subarray(2)]) terminals.fromLaptop("g1", { type: "pty_out", ptyId, data: bytesToBase64(part) });
  const got = browser.sent.filter((data): data is Uint8Array => typeof data !== "string").flatMap((data) => [...data]);
  assert.deepEqual(got, [...bytes]);
});

test("closing the browser detaches the PTY, and late output asks for it again", () => {
  const { terminals, browser, ptyId, down } = opened();
  browser.readyState = 2;
  terminals.browserClosed(ws(browser));
  assert.equal(browser.closed?.code, 1000, "the close handshake must be finished");
  assert.deepEqual(down().at(-1), { type: "pty_close", ptyId });
  terminals.fromLaptop("g1", { type: "pty_out", ptyId, data: encode("late") });
  assert.equal(down().filter((frame) => frame.type === "pty_close").length, 2);
  terminals.fromLaptop("g1", { type: "pty_exit", ptyId, code: 0 });
  assert.equal(down().length, 3);
  assert.equal(browser.sent.length, 0);
});

test("a clean exit closes the browser socket, and a failed one says why first", () => {
  const clean = opened();
  clean.terminals.fromLaptop("g1", { type: "pty_exit", ptyId: clean.ptyId, code: 0 });
  assert.equal(clean.browser.closed?.code, 1000);
  assert.deepEqual(clean.browser.statuses(), []);
  const failed = opened();
  failed.terminals.fromLaptop("g1", { type: "pty_exit", ptyId: failed.ptyId, code: 126, error: "The terminal is off on this machine." });
  assert.deepEqual(failed.browser.statuses(), [{ type: "error", message: "The terminal is off on this machine." }]);
  assert.equal(failed.browser.closed?.code, 1011);
});

test("losing the machine fails its terminals, but not those of the next connection", () => {
  const { terminals, browser, replaceLaptop } = opened();
  replaceLaptop("g2");
  const next = new FakeSocket();
  terminals.open(ws(next), { cols: 80, rows: 24, session: "main" });
  terminals.laptopGone("g1", "The machine disconnected.");
  assert.deepEqual(browser.statuses(), [{ type: "error", message: "The machine disconnected." }]);
  assert.equal(browser.closed?.code, 1011);
  assert.equal(next.closed, null);
});

test("a replaced laptop socket can no longer write to a browser", () => {
  const { terminals, browser, ptyId, replaceLaptop, down } = opened();
  replaceLaptop("g2");
  terminals.fromLaptop("g1", { type: "pty_out", ptyId, data: encode("stale") });
  terminals.fromLaptop(undefined, { type: "pty_out", ptyId, data: encode("stale") });
  terminals.fromLaptop("g2", { type: "pty_out", ptyId, data: encode("wrong") });
  assert.equal(browser.sent.length, 0);
  assert.deepEqual(down(), [{ type: "pty_close", ptyId }]);
  terminals.fromBrowser(ws(browser), buffer("rm -rf x\r"));
  assert.equal(down().length, 1, "keys typed for the old connection must not reach the new one");
  assert.equal(browser.closed?.code, 1011);
});

test("routing survives hibernation, because a new instance reads it from the sockets", () => {
  const { create, terminals, browser, ptyId, down } = opened();
  terminals.fromLaptop("g1", { type: "pty_out", ptyId, data: encode("a") });
  const woken = create();
  assert.equal(woken.owns(ws(browser)), true);
  woken.fromLaptop("g1", { type: "pty_out", ptyId, data: encode("b") });
  woken.fromBrowser(ws(browser), buffer("x"));
  assert.equal(browser.text(), "ab");
  assert.equal(browser.statuses().length, 1, "ready is sent once");
  assert.deepEqual(down().at(-1), { type: "pty_in", ptyId, data: encode("x") });
});

test("an old machinectl that ignores pty_open gives a clear error instead of hanging", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const silent = opened();
    const live = opened();
    live.terminals.fromLaptop("g1", { type: "pty_out", ptyId: live.ptyId, data: encode("$ ") });
    mock.timers.tick(TERMINAL_OPEN_TIMEOUT_MS);
    assert.match(silent.browser.statuses()[0].message ?? "", /Update machinectl/);
    assert.equal(silent.browser.closed?.code, 1011);
    assert.deepEqual(silent.down().at(-1), { type: "pty_close", ptyId: silent.ptyId });
    assert.equal(live.browser.closed, null);
  } finally {
    mock.timers.reset();
  }
});

test("opening with no machine throws before the socket is accepted", () => {
  const w = world();
  w.dropLaptop();
  const terminals = w.create();
  assert.throws(() => terminals.open(ws(new FakeSocket()), { cols: 80, rows: 24, session: "main" }), /not connected/);
  assert.equal(terminals.size, 0);
});

test("malformed machine frames are dropped", () => {
  for (const value of [null, 4, {}, { type: "pty_out" }, { type: "pty_out", ptyId: "a" }, { type: "pty_out", ptyId: "", data: "" }, { type: "pty_exit", ptyId: "a", code: "0" }, { type: "result", ptyId: "a" }]) {
    assert.equal(parsePtyUpFrame(value), null);
  }
  assert.equal(base64ToBytes("***"), null);
});

test("session names are safe for tmux and default to main", () => {
  assert.equal(terminalSessionName(undefined), "main");
  assert.equal(terminalSessionName(" pi "), "pi");
  for (const bad of ["-L", "a:1", "a.b", "a b", "$(id)", "x".repeat(65)]) assert.equal(terminalSessionName(bad), null);
});

test("MachineHost sorts terminal sockets out before it reads laptop frames", () => {
  const source = readFileSync(new URL("./machinectl-host.ts", import.meta.url), "utf8");
  for (const handler of ["webSocketMessage", "webSocketClose", "webSocketError"]) {
    assert.match(source, new RegExp(`async ${handler}\\([^)]*\\): Promise<void> \\{\\s*if \\(this\\.terminals\\.owns\\(ws\\)\\) return`), handler);
  }
});
