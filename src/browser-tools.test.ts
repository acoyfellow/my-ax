import assert from "node:assert/strict";
import test from "node:test";
import puppeteer from "@cloudflare/puppeteer";
import { BROWSER_OPEN_TOOL, INTERACTIVE_KEEP_ALIVE_MS } from "./browser-tools";

type Ctx = Parameters<typeof BROWSER_OPEN_TOOL.execute>[1];
const LIVE = "https://live.browser.run/ui/view?mode=tab";

/** A stand-in browser that writes down what happens to its session, in order. */
function setup(options: { liveView?: "ok" | "fails"; gotoFails?: boolean; onLiveView?: () => void } = {}) {
  const calls: string[] = [];
  let launchOptions: unknown;
  const page = {
    setRequestInterception: async (on: boolean) => void calls.push(`intercept:${on}`),
    on: () => {},
    setViewport: async () => {},
    goto: async () => { if (options.gotoFails) throw new Error("net::ERR_FAILED"); },
    url: () => "https://example.com/",
    title: async () => "Example",
    evaluate: async () => "text",
    screenshot: async () => { throw new Error("no picture in tests"); },
  };
  const browser = {
    sessionId: () => "session-1",
    newPage: async () => page,
    close: async () => void calls.push("close"),
    disconnect: async () => void calls.push("disconnect"),
  };
  const original = puppeteer.launch;
  puppeteer.launch = (async (_endpoint: unknown, launch: unknown) => { launchOptions = launch; return browser; }) as unknown as typeof puppeteer.launch;
  const controller = new AbortController();
  const env = {
    BROWSER: {
      getLiveView: async (id: string) => {
        calls.push(`liveView:${id}`);
        options.onLiveView?.();
        if (options.liveView === "fails") throw new Error("no live view");
        return { devtoolsFrontendUrl: LIVE };
      },
    },
  };
  const ctx = { env, identity: { email: "owner@example.com" }, sessionId: "chat-1", signal: controller.signal } as unknown as Ctx;
  return { calls, ctx, controller, launched: () => launchOptions, restore: () => { puppeteer.launch = original; } };
}

async function open(mode: string, options: Parameters<typeof setup>[0] = {}, prepare?: (s: ReturnType<typeof setup>) => void) {
  const s = setup(options);
  prepare?.(s);
  try {
    const text = String(await BROWSER_OPEN_TOOL.execute({ url: "https://example.com", mode }, s.ctx));
    let result: Record<string, unknown> = {};
    try { result = JSON.parse(text); } catch {}
    return { ...s, text, result };
  } finally {
    s.restore();
  }
}

test("interactive leaves the session open, so the Live View it returns works (regression: 410 Gone)", async () => {
  const { calls, launched, result } = await open("interactive");
  assert.deepEqual(launched(), { keep_alive: INTERACTIVE_KEEP_ALIVE_MS });
  assert.equal(INTERACTIVE_KEEP_ALIVE_MS, 600_000);
  assert.ok(!calls.includes("close"), `must not close the session, got ${calls.join(", ")}`);
  // Interception has to be off before hanging up, or nobody is left to let the page's requests through.
  assert.deepEqual(calls, ["intercept:true", "liveView:session-1", "intercept:false", "disconnect"]);
  assert.equal(result.sessionId, "session-1");
  assert.equal(result.liveViewUrl, LIVE);
  assert.equal(result.keepAliveMs, 600_000);
});

test("interactive closes the session when there is no Live View to hand back", async () => {
  const { calls, result } = await open("interactive", { liveView: "fails" });
  assert.equal(result.status, "done");
  assert.equal(result.liveViewUrl, undefined);
  assert.equal(result.keepAliveMs, undefined);
  assert.ok(calls.includes("close"));
});

test("interactive closes the session when the page fails to open", async () => {
  const { calls, result } = await open("interactive", { gotoFails: true });
  assert.equal(result.status, "error");
  assert.ok(calls.includes("close"));
});

test("interactive closes the session when the owner stops it, even at the last moment", async () => {
  let stop = () => {};
  const { calls, text } = await open("interactive", { onLiveView: () => stop() }, (s) => { stop = () => s.controller.abort(); });
  assert.ok(calls.includes("close"));
  assert.ok(!text.includes(LIVE));
});

for (const mode of ["fast", "replay"]) {
  test(`${mode} still closes its Chromium session and asks for no keep-alive`, async () => {
    const { calls, launched, result } = await open(mode);
    assert.equal(launched(), undefined);
    assert.equal(result.keepAliveMs, undefined);
    assert.ok(calls.includes("close"));
    assert.ok(!calls.some((c) => c.startsWith("liveView")));
  });
}
