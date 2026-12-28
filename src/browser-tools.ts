import { asBrowserRunRuntime } from "./browser-run-runtime";
import puppeteer from "@cloudflare/puppeteer";
import type { ToolDef } from "./types";
import { saveBrowserRecording, type RecordDb } from "./domain/records";
import { storeInlineRasterArtifact } from "./uploads";
import { safePublicHttpUrl } from "./public-url";
import { formatKilledByOwner } from "./killable-shell";

const MAX_PREVIEW = 2_000;
const REPLAY_SETTLE_MS = 700;
/** An interactive session outlives the tool call. Browser Run closes it after this long without activity, same as the canvas browser card. */
export const INTERACTIVE_KEEP_ALIVE_MS = 600_000;

export type BrowserRunEngine = "kitesurf" | "chromium";

export interface BrowserRunResult {
  kind: "browser-run";
  status: "done" | "error";
  engine?: BrowserRunEngine;
  elapsedMs?: number;
  url: string;
  title?: string;
  textPreview?: string;
  sessionId?: string;
  liveViewUrl?: string;
  /** Set only when the session was left open: idle time before Browser Run closes it. */
  keepAliveMs?: number;
  recorded: boolean;
  recordingFormat: "rrweb";
  note: string;
  replayUrl?: string;
  screenshotSrc?: string;
  replayMotion?: "inspection-scroll";
  error?: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function sleepOrAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function tryKitesurfQuickOpen(
  ctx: Parameters<ToolDef["execute"]>[1],
  targetUrl: string,
  startedAt: number,
): Promise<BrowserRunResult | null> {
  const browser = asBrowserRunRuntime(ctx.env.BROWSER);
  if (!browser || typeof browser.quickAction !== "function") return null;
  try {
    const [shotSettled, mdSettled] = await Promise.allSettled([
      browser.quickAction("screenshot", {
        url: targetUrl,
        browser: "kitesurf",
        viewport: { width: 1280, height: 800 },
      }),
      browser.quickAction("markdown", {
        url: targetUrl,
        browser: "kitesurf",
      }),
    ]);

    let screenshotSrc: string | undefined;
    if (shotSettled.status === "fulfilled" && shotSettled.value.ok) {
      const ct = (shotSettled.value.headers.get("content-type") || "image/png").split(";")[0].trim();
      const buf = new Uint8Array(await shotSettled.value.arrayBuffer());
      if (buf.byteLength > 0) {
        const mime = ct === "image/jpeg" || ct === "image/webp" ? ct : "image/png";
        const artifact = await storeInlineRasterArtifact(ctx.env, ctx.identity, `data:${mime};base64,${bytesToBase64(buf)}`);
        screenshotSrc = artifact?.src;
      }
    }

    let textPreview = "";
    let title = "";
    if (mdSettled.status === "fulfilled" && mdSettled.value.ok) {
      const body = (await mdSettled.value.json().catch(() => null)) as { result?: unknown } | null;
      const md = typeof body?.result === "string" ? body.result : "";
      textPreview = md.trim().slice(0, MAX_PREVIEW);
      const heading = /^#\s+(.+)$/m.exec(md);
      if (heading) title = heading[1].trim().slice(0, 200);
    }

    if (!screenshotSrc && !textPreview) return null;

    return {
      kind: "browser-run",
      status: "done",
      engine: "kitesurf",
      elapsedMs: Date.now() - startedAt,
      url: targetUrl,
      title: title || undefined,
      textPreview: textPreview || undefined,
      recorded: false,
      recordingFormat: "rrweb",
      note: "Rendered by Cloudflare Kitesurf (stateless Workers isolate, zero container wake).",
      screenshotSrc,
    };
  } catch {
    return null;
  }
}

export const BROWSER_OPEN_TOOL: ToolDef = {
  name: "browser_open",
  description:
    "Open a public web page using Kitesurf (fast stateless Workers browser, zero container wake) by default, or Browser Run Chromium (mode='interactive' or 'replay') for JS/WebGL/video apps, Live View takeover, or recorded rrweb playback. Do not claim authenticated access.",
  parameters: {
    type: "object",
    properties: {
      url: { type: "string", description: "Public http/https URL to open" },
      mode: {
        type: "string",
        enum: ["fast", "interactive", "replay"],
        description: "fast = Kitesurf instant screenshot + markdown (default); interactive = Browser Run Chromium + Live View; replay = Browser Run with rrweb recording (when BROWSER_API_TOKEN is configured).",
      },
    },
    required: ["url"],
  },
  execute: async (input, ctx) => {
    const startedAt = Date.now();
    const signal = ctx.signal;
    const raw = String(input.url ?? "");
    const mode = input.mode === "interactive" || input.mode === "replay" ? input.mode : "fast";
    const url = safePublicHttpUrl(raw);
    if (!url) {
      return JSON.stringify({
        kind: "browser-run",
        status: "error",
        url: raw,
        recorded: false,
        recordingFormat: "rrweb",
        note: "Browser Run did not start.",
        error: "URL must be public http/https without credentials or private/loopback addressing.",
      } satisfies BrowserRunResult);
    }
    if (signal?.aborted) return formatKilledByOwner({ tool: "browser_open", elapsedMs: 0, terminated: true });

    // Tier 1: Kitesurf fast path (zero Chromium cold wake, zero 2.8s wiggle tax).
    if (mode === "fast") {
      const fast = await tryKitesurfQuickOpen(ctx, url.href, startedAt);
      if (fast) return JSON.stringify(fast);
    }

    const canRecord = Boolean(ctx.env.BROWSER_API_TOKEN);
    const shouldRecord = mode === "replay" && canRecord;
    const browser = await puppeteer.launch(
      ctx.env.BROWSER,
      shouldRecord ? { recording: true } : mode === "interactive" ? { keep_alive: INTERACTIVE_KEEP_ALIVE_MS } : undefined,
    );
    const sessionId = browser.sessionId();
    const closeBrowser = () => { void browser.close().catch(() => browser.disconnect()); };
    signal?.addEventListener("abort", closeBrowser, { once: true });
    // True only once a working Live View is about to be handed back. Every other way out closes the session.
    let handedOver = false;
    try {
      if (signal?.aborted) return formatKilledByOwner({ tool: "browser_open", elapsedMs: Date.now() - startedAt, terminated: true });
      const page = await browser.newPage();
      await page.setRequestInterception(true);
      page.on("request", (request) => {
        if (!signal?.aborted && safePublicHttpUrl(request.url())) void request.continue();
        else void request.abort("blockedbyclient");
      });
      await page.setViewport({ width: 1280, height: 800 });
      await page.goto(url.href, { waitUntil: "load", timeout: 20_000 });
      if (signal?.aborted) return formatKilledByOwner({ tool: "browser_open", elapsedMs: Date.now() - startedAt, terminated: true });
      const finalUrl = safePublicHttpUrl(page.url());
      if (!finalUrl) throw new Error("Navigation redirected to a forbidden private or non-http destination.");
      const title = await page.title();
      const textPreview = await page.evaluate((limit) => document.body?.innerText?.slice(0, limit) ?? "", MAX_PREVIEW);

      let screenshotSrc: string | undefined;
      try {
        const screenshot = await page.screenshot({ type: "png", encoding: "base64" }) as string;
        const artifact = await storeInlineRasterArtifact(ctx.env, ctx.identity, `data:image/png;base64,${screenshot}`);
        screenshotSrc = artifact?.src;
      } catch {}

      let liveViewUrl: string | undefined;
      const runtime = asBrowserRunRuntime(ctx.env.BROWSER);
      if (mode === "interactive" && runtime?.getLiveView) {
        try {
          const lv = await runtime.getLiveView(sessionId, { mode: "tab" });
          if (lv?.devtoolsFrontendUrl) liveViewUrl = lv.devtoolsFrontendUrl;
        } catch {}
        if (liveViewUrl) await page.setRequestInterception(false);
        if (signal?.aborted) return formatKilledByOwner({ tool: "browser_open", elapsedMs: Date.now() - startedAt, terminated: true });
        handedOver = Boolean(liveViewUrl);
      }

      let replayUrl: string | undefined;
      if (shouldRecord) {
        try {
          await saveBrowserRecording(ctx.env.DB as unknown as RecordDb, sessionId, ctx.identity.email.toLowerCase(), ctx.sessionId);
          replayUrl = `/browser/replay/${encodeURIComponent(sessionId)}`;
        } catch {
          replayUrl = undefined;
        }
        await sleepOrAbort(REPLAY_SETTLE_MS, signal);
        await page.mouse.move(16, 16);
        await sleepOrAbort(REPLAY_SETTLE_MS, signal);
        await page.mouse.move(210, 180, { steps: 10 });
        await page.evaluate(() => window.scrollTo({ top: Math.min(240, document.documentElement.scrollHeight), behavior: "smooth" }));
        await sleepOrAbort(REPLAY_SETTLE_MS, signal);
        await page.mouse.move(360, 620, { steps: 10 });
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
        await sleepOrAbort(REPLAY_SETTLE_MS, signal);
      }

      return JSON.stringify({
        kind: "browser-run",
        status: "done",
        engine: "chromium",
        elapsedMs: Date.now() - startedAt,
        url: page.url(),
        title,
        textPreview,
        sessionId,
        liveViewUrl,
        ...(handedOver ? { keepAliveMs: INTERACTIVE_KEEP_ALIVE_MS } : {}),
        recorded: shouldRecord && Boolean(replayUrl),
        recordingFormat: "rrweb",
        note: shouldRecord && replayUrl
          ? "Rendered and recorded by Cloudflare Browser Run Chromium."
          : handedOver
            ? "Rendered by Cloudflare Browser Run Chromium. The Live View stays open until 10 minutes pass without activity."
            : "Rendered by Cloudflare Browser Run Chromium (fast snapshot without recording delay).",
        ...(shouldRecord && replayUrl ? { replayMotion: "inspection-scroll" as const, replayUrl } : {}),
        screenshotSrc,
      } satisfies BrowserRunResult);
    } catch (error) {
      if (signal?.aborted) {
        return formatKilledByOwner({ tool: "browser_open", elapsedMs: Date.now() - startedAt, terminated: true });
      }
      return JSON.stringify({
        kind: "browser-run",
        status: "error",
        engine: "chromium",
        elapsedMs: Date.now() - startedAt,
        url: url.href,
        sessionId,
        recorded: false,
        recordingFormat: "rrweb",
        note: "Browser Run encountered an error.",
        error: error instanceof Error ? error.message : String(error),
      } satisfies BrowserRunResult);
    } finally {
      signal?.removeEventListener("abort", closeBrowser);
      if (handedOver) await browser.disconnect();
      else await browser.close().catch(() => browser.disconnect());
    }
  },
};
