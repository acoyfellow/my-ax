import { asBrowserRunRuntime, type BrowserRunRuntime } from "../browser-run-runtime";
import type { Hono } from "hono";
import type { AppEnv } from "../app-env";
import type { ApiResponse } from "../types";
import { jsonForHtml } from "../html-embed";
import { safePublicHttpUrl } from "../public-url";

function recordingUrl(env: Cloudflare.Env, sessionId: string): string {
  return `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/browser-rendering/recording/${encodeURIComponent(sessionId)}`;
}

const REPLAY_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const LIVE_VIEW_MODES = new Set(["tab", "full", "devtools"]);
const FAKE_WS_HOST = "https://fake.host/";

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

async function navigateSessionViaCdp(browser: BrowserRunRuntime, sessionId: string, targetUrl: string): Promise<void> {
  if (!browser.connectSession) throw new Error("Browser Run connectSession unavailable");
  const conn = await browser.connectSession(sessionId);
  const res = await conn.webSocket.fetch(FAKE_WS_HOST, { headers: { Upgrade: "websocket" } });
  const ws = res.webSocket;
  if (!ws) throw new Error("Browser Run connectSession WebSocket unavailable");
  ws.accept();
  let seq = 0;
  const pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  ws.addEventListener("message", (evt: MessageEvent) => {
    try {
      const msg = JSON.parse(String(evt.data)) as { id?: number; error?: { message?: string }; result?: Record<string, unknown> };
      if (msg.id !== undefined && pending.has(msg.id)) {
        const p = pending.get(msg.id)!;
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(String(msg.error.message || "CDP error")));
        else p.resolve(msg.result ?? {});
      }
    } catch {}
  });
  const send = (method: string, params: Record<string, unknown> = {}, pageSessionId?: string) => {
    const id = ++seq;
    const payload = pageSessionId ? { id, method, params, sessionId: pageSessionId } : { id, method, params };
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP timeout waiting for ${method}`));
      }, 15_000);
      pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      ws.send(JSON.stringify(payload));
    });
  };
  try {
    const targets = browser.devtools ? await browser.devtools.listTargets(sessionId).catch(() => []) : [];
    let pageTarget = targets.find((t) => t.type === "page");
    if (!pageTarget && browser.devtools) {
      pageTarget = await browser.devtools.newTarget(sessionId, targetUrl);
      return;
    }
    if (!pageTarget) throw new Error("No page target available in browser session");
    const attached = await send("Target.attachToTarget", { targetId: pageTarget.id, flatten: true });
    const pageSid = typeof attached.sessionId === "string" ? attached.sessionId : undefined;
    if (!pageSid) throw new Error("Target.attachToTarget returned no sessionId");
    await send("Page.enable", {}, pageSid);
    await send("Page.navigate", { url: targetUrl }, pageSid);
  } finally {
    try { ws.close(); } catch {}
  }
}

export function registerBrowserRoutes(app: Hono<AppEnv>) {
  // Capability + quota probe for diagnostics and canvas routing.
  app.get("/api/browser/status", async (c) => {
    const browser = asBrowserRunRuntime(c.env.BROWSER);
    const hasBrowserBinding = Boolean(browser);
    const hasReplayToken = Boolean(c.env.BROWSER_API_TOKEN);
    let limits: unknown = null;
    if (browser && typeof browser.limits === "function") {
      try { limits = await browser.limits(); } catch {}
    }
    return c.json<ApiResponse>({
      ok: true,
      command: c.req.path,
      result: {
        hasBrowserBinding,
        hasReplayToken,
        kitesurfAvailable: Boolean(browser && typeof browser.quickAction === "function"),
        liveViewAvailable: Boolean(browser && typeof browser.getLiveView === "function"),
        limits,
      },
      next_actions: [],
    });
  });

  // Tier 1: stateless Kitesurf screenshot preview (zero containers, zero Chromium wake).
  app.post("/api/browser/preview", async (c) => {
    const browser = asBrowserRunRuntime(c.env.BROWSER);
    if (!browser || typeof browser.quickAction !== "function") {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BROWSER_UNAVAILABLE", message: "Kitesurf quickAction binding unavailable" }, next_actions: [] }, 503);
    }
    const body = (await c.req.json().catch(() => ({}))) as { url?: unknown; width?: unknown; height?: unknown; fullPage?: unknown };
    const parsed = safePublicHttpUrl(String(body.url ?? ""));
    if (!parsed) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "INVALID_URL", message: "Public http/https URL required" }, next_actions: [] }, 400);
    }
    const width = Math.min(1920, Math.max(320, Math.round(Number(body.width) || 1280)));
    const height = Math.min(1200, Math.max(240, Math.round(Number(body.height) || 800)));
    const startedAt = Date.now();
    const res = await browser.quickAction("screenshot", {
      url: parsed.href,
      browser: "kitesurf",
      viewport: { width, height },
      ...(body.fullPage === true ? { screenshotOptions: { fullPage: true } } : {}),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "KITESURF_FAILED", message: `Kitesurf screenshot HTTP ${res.status}: ${detail.slice(0, 200)}` }, next_actions: [] }, 502);
    }
    const ct = (res.headers.get("content-type") || "image/png").split(";")[0].trim();
    const buf = new Uint8Array(await res.arrayBuffer());
    return c.json<ApiResponse>({
      ok: true,
      command: c.req.path,
      result: {
        engine: "kitesurf",
        url: parsed.href,
        elapsedMs: Date.now() - startedAt,
        contentType: ct,
        dataUrl: `data:${ct};base64,${bytesToBase64(buf)}`,
      },
      next_actions: [],
    });
  });

  // Tier 2: create a zero-container Browser Run Chromium session + Live View URL.
  app.post("/api/browser/sessions", async (c) => {
    const browser = asBrowserRunRuntime(c.env.BROWSER);
    if (!browser || typeof browser.acquire !== "function" || typeof browser.getLiveView !== "function") {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BROWSER_UNAVAILABLE", message: "Browser Run session API unavailable" }, next_actions: [] }, 503);
    }
    const body = (await c.req.json().catch(() => ({}))) as { url?: unknown; mode?: unknown; keepAliveMs?: unknown };
    const modeRaw = typeof body.mode === "string" ? body.mode.trim() : "tab";
    const mode = (LIVE_VIEW_MODES.has(modeRaw) ? modeRaw : "tab") as "tab" | "full" | "devtools";
    const keepAlive = Math.min(1_200_000, Math.max(60_000, Math.round(Number(body.keepAliveMs) || 600_000)));
    const rawUrl = typeof body.url === "string" ? body.url.trim() : "";
    const parsedUrl = rawUrl ? safePublicHttpUrl(rawUrl) : null;
    if (rawUrl && !parsedUrl) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "INVALID_URL", message: "Public http/https URL required" }, next_actions: [] }, 400);
    }
    const startedAt = Date.now();
    let sessionId: string | undefined;
    try {
      sessionId = (await browser.acquire({ keepAlive })).sessionId;
      const navigateError = parsedUrl
        ? await navigateSessionViaCdp(browser, sessionId, parsedUrl.href).then(() => undefined, (err) => err instanceof Error ? err.message : String(err))
        : undefined;
      const lv = await browser.getLiveView(sessionId, { mode });
      return c.json<ApiResponse>({
        ok: true,
        command: c.req.path,
        result: {
          sessionId,
          liveViewUrl: lv.devtoolsFrontendUrl,
          mode: lv.options?.mode ?? mode,
          url: parsedUrl?.href ?? "",
          ...(navigateError ? { navigateError } : {}),
          elapsedMs: Date.now() - startedAt,
        },
        next_actions: [],
      });
    } catch (err) {
      if (sessionId) await browser.closeSession?.(sessionId).catch(() => {});
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "SESSION_FAILED", message: err instanceof Error ? err.message : String(err) }, next_actions: [] }, 502);
    }
  });

  // Mint or refresh a signed Live View URL for an active Browser Run session.
  app.get("/api/browser/sessions/:id/live-view", async (c) => {
    const id = c.req.param("id");
    if (!REPLAY_ID_RE.test(id)) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "INVALID_ID", message: "Invalid session id" }, next_actions: [] }, 400);
    const browser = asBrowserRunRuntime(c.env.BROWSER);
    if (!browser || typeof browser.getLiveView !== "function") {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BROWSER_UNAVAILABLE", message: "Browser Run Live View unavailable" }, next_actions: [] }, 503);
    }
    const modeRaw = c.req.query("mode") ?? "tab";
    const mode = (LIVE_VIEW_MODES.has(modeRaw) ? modeRaw : "tab") as "tab" | "full" | "devtools";
    try {
      const lv = await browser.getLiveView(id, { mode });
      const targets = browser.devtools ? await browser.devtools.listTargets(id).catch(() => []) : [];
      const pageTarget = targets.find((t) => t.type === "page");
      return c.json<ApiResponse>({
        ok: true,
        command: c.req.path,
        result: {
          sessionId: id,
          liveViewUrl: lv.devtoolsFrontendUrl,
          mode: lv.options?.mode ?? mode,
          url: pageTarget?.url ?? "",
          title: pageTarget?.title ?? "",
        },
        next_actions: [],
      });
    } catch (err) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "LIVE_VIEW_FAILED", message: err instanceof Error ? err.message : String(err) }, next_actions: [] }, 502);
    }
  });

  // Navigate an existing zero-container Browser Run session via CDP.
  app.post("/api/browser/sessions/:id/navigate", async (c) => {
    const id = c.req.param("id");
    if (!REPLAY_ID_RE.test(id)) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "INVALID_ID", message: "Invalid session id" }, next_actions: [] }, 400);
    const browser = asBrowserRunRuntime(c.env.BROWSER);
    if (!browser || typeof browser.connectSession !== "function") {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BROWSER_UNAVAILABLE", message: "Browser Run connectSession unavailable" }, next_actions: [] }, 503);
    }
    const body = (await c.req.json().catch(() => ({}))) as { url?: unknown };
    const parsedUrl = safePublicHttpUrl(String(body.url ?? ""));
    if (!parsedUrl) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "INVALID_URL", message: "Public http/https URL required" }, next_actions: [] }, 400);
    }
    try {
      await navigateSessionViaCdp(browser, id, parsedUrl.href);
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { sessionId: id, url: parsedUrl.href }, next_actions: [] });
    } catch (err) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NAVIGATE_FAILED", message: err instanceof Error ? err.message : String(err) }, next_actions: [] }, 502);
    }
  });

  app.delete("/api/browser/sessions/:id", async (c) => {
    const id = c.req.param("id");
    if (!REPLAY_ID_RE.test(id)) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "INVALID_ID", message: "Invalid session id" }, next_actions: [] }, 400);
    const browser = asBrowserRunRuntime(c.env.BROWSER);
    if (!browser || typeof browser.closeSession !== "function") {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BROWSER_UNAVAILABLE", message: "Browser Run closeSession unavailable" }, next_actions: [] }, 503);
    }
    try {
      const closed = await browser.closeSession(id);
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { sessionId: id, status: closed.status }, next_actions: [] });
    } catch (err) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "CLOSE_FAILED", message: err instanceof Error ? err.message : String(err) }, next_actions: [] }, 502);
    }
  });

  app.get("/api/browser/recordings", async (c) => {
    const email = c.get("identity").email.toLowerCase();
    const rows = await c.env.DB.prepare(
      "SELECT id, session_id, created_at FROM browser_recordings WHERE owner_email = ? ORDER BY created_at DESC LIMIT 30",
    )
      .bind(email)
      .all<{ id: string; session_id: string; created_at: string }>();
    return c.json<ApiResponse>({
      ok: true,
      command: c.req.path,
      result: { recordings: rows.results ?? [] },
      next_actions: [],
    });
  });

  app.on("HEAD", "/api/browser/recordings/:id", async (c) => {
    const id = c.req.param("id");
    const email = c.get("identity").email.toLowerCase();
    const owned = await c.env.DB.prepare("SELECT id FROM browser_recordings WHERE id = ? AND owner_email = ?").bind(id, email).first<{ id: string }>();
    if (!owned) return new Response(null, { status: 404 });
    if (!c.env.BROWSER_API_TOKEN) return new Response(null, { status: 503 });
    return new Response(null, { status: 200, headers: { "Cache-Control": "private, max-age=300" } });
  });

  app.get("/api/browser/recordings/:id", async (c) => {
    const id = c.req.param("id");
    const email = c.get("identity").email.toLowerCase();
    const owned = await c.env.DB.prepare("SELECT id FROM browser_recordings WHERE id = ? AND owner_email = ?").bind(id, email).first<{ id: string }>();
    if (!owned) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "Browser recording not found" }, next_actions: [] }, 404);
    const token = c.env.BROWSER_API_TOKEN;
    if (!token) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BROWSER_REPLAY_NOT_CONFIGURED", message: "Browser Run recording is unavailable: BROWSER_API_TOKEN secret is not set on this worker. Set it with `wrangler secret put BROWSER_API_TOKEN` to enable replay." }, next_actions: [] }, 503);
    const response = await fetch(recordingUrl(c.env, id), { headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BROWSER_REPLAY_FAILED", message: `Browser Run recording returned HTTP ${response.status}` }, next_actions: [] }, 502);
    return new Response(response.body, { headers: { "Content-Type": "application/json", "Cache-Control": "private, max-age=60" } });
  });

  // Compact `?embed=1` variant uses Chrono warm tokens and adapts to light/dark mode.
  app.get("/browser/replay/:id", (c) => {
    const embed = c.req.query("embed") === "1";
    const rawId = c.req.param("id");
    if (!REPLAY_ID_RE.test(rawId)) return c.text("not found", 404);
    const id = jsonForHtml(rawId);
    const header = embed ? "" : `<header>my · ax · browser replay</header>`;
    const themeVars = `:root{--bg:#151413;--card:#1d1b19;--line:#34302c;--fg:#E2D7C3;--mut:#8A847C;--acc:#C85A17;--bad:#B3261E}@media(prefers-color-scheme:light){:root{--bg:#f3f1ed;--card:#eae5dc;--line:#cbc2b4;--fg:#1f1b17;--mut:#6b645c}}`;
    const layout = embed
      ? `${themeVars}html,body{margin:0;background:var(--bg);color:var(--fg);font:13px system-ui;overflow:hidden}#shell{position:relative;width:100vw;height:100vh;background:var(--bg)}#replay{display:grid;place-items:center;width:100%;height:100%}.loading,.error,.still{display:grid;place-items:center;gap:8px;height:100%;padding:20px;box-sizing:border-box;text-align:center}.error{color:var(--bad)}.still{color:var(--fg)}.still strong{font-size:14px}.still span{color:var(--mut);max-width:420px}.badge{position:absolute;top:10px;left:10px;z-index:10;border-radius:999px;background:var(--card);border:1px solid var(--line);color:var(--fg);padding:5px 10px;font-size:11px;font-weight:600;letter-spacing:.02em;pointer-events:none}.rr-player{max-height:100vh!important}.rr-player__frame{max-height:calc(100vh - 96px)!important}.rr-controller{position:sticky!important;bottom:0!important;z-index:5!important;box-sizing:border-box!important;height:96px!important;padding:8px 10px 10px!important;gap:7px!important;background:var(--card)!important;border-top:1px solid var(--line)!important;color:var(--fg)!important}.rr-timeline{width:100%!important;gap:8px!important}.rr-timeline__time{width:42px!important;color:var(--mut)!important;font:11px ui-monospace,monospace!important}.rr-progress{border-color:var(--bg)!important;background:var(--line)!important}.rr-progress__step{background:var(--acc)!important}.rr-controller__btns{gap:5px!important;color:var(--fg)!important}.rr-controller__btns button{color:var(--fg)!important}.rr-controller__btns button svg{fill:currentColor!important}.rr-controller__btns button:active{background:var(--line)!important}.rr-controller__btns button.active{color:#fff!important;background:var(--acc)!important}.switch .label{color:var(--fg)!important}@media(max-width:520px){.rr-controller{padding-inline:8px!important}.rr-controller__btns{width:100%!important;justify-content:space-between!important}.rr-controller__btns button:nth-of-type(4),.rr-controller__btns button:nth-of-type(5){display:none!important}.switch .label{display:none!important}}`
      : `${themeVars}html,body{margin:0;background:var(--bg);color:var(--fg);font:14px system-ui}header{padding:12px 16px;border-bottom:1px solid var(--line);background:var(--card)}#shell{position:relative}#replay{display:grid;place-items:center;min-height:calc(100dvh - 48px)}.loading,.error,.still{display:grid;place-items:center;gap:8px;padding:32px;text-align:center}.error{color:var(--bad)}.still span{color:var(--mut)}.badge{display:none}`;
    const playerSize = embed
      ? `width:Math.min(window.innerWidth,1200),height:Math.max(160,Math.min(window.innerHeight-96,1200))`
      : `width:Math.min(window.innerWidth-24,900),height:Math.min(window.innerHeight-80,700)`;
    return c.html(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Browser replay · my · ax</title><link rel="stylesheet" href="/static/vendor/rrweb-player.css"><style>${layout}</style>${header}<main id="shell"><div class="badge" id="badge">Loading playback…</div><div id="replay" class="loading">Loading replay…</div><noscript><div class="error" style="padding:32px;text-align:center">This replay needs JavaScript to render. Enable it, or open the raw recording below.</div></noscript></main><script type="module">const root=document.getElementById("replay");const badge=document.getElementById("badge");const id=${id};const clock=(ms)=>ms<1000?ms+" ms":(ms/1000).toFixed(ms<10000?1:0)+" s";const rawHref='/api/browser/recordings/'+encodeURIComponent(id);const fail=(msg)=>{badge?.remove();root.className='error';root.textContent='';const p=document.createElement('p');p.textContent=msg||'Replay could not be loaded.';const a=document.createElement('a');a.href=rawHref;a.textContent='Open the raw recording data';a.style.color='var(--acc)';a.target='_blank';a.rel='noreferrer';root.append(p,a);};let mounted=false;const watchdog=setTimeout(()=>{if(!mounted)fail('The replay did not load. This can happen if the player script was blocked or the recording is unavailable.');},12000);try{const rrwebPlayer=(await import("/static/vendor/rrweb-player.mjs")).default;const r=await fetch(rawHref);if(!r.ok)throw new Error((await r.json().catch(()=>null))?.error?.message||('Replay unavailable (HTTP '+r.status+')'));const body=await r.json();const events=Object.values((body.result||body).events||{})[0]||[];const times=events.map((event)=>event.timestamp).filter((value)=>Number.isFinite(value));const duration=times.length>1?Math.max(0,times[times.length-1]-times[0]):0;if(events.length<2){clearTimeout(watchdog);mounted=true;badge?.remove();root.className='still';root.innerHTML='<strong>No replay recorded</strong><span>This browser run did not capture enough frames to play back.</span>';}else if(duration<1000){clearTimeout(watchdog);mounted=true;badge?.remove();root.className='still';root.innerHTML='<strong>Snapshot captured</strong><span>This browser run finished in '+clock(duration)+' — there is no meaningful playback to scrub.</span>';}else{badge.textContent='Visual replay · '+clock(duration);root.className='';root.textContent='';new rrwebPlayer({target:root,props:{events,autoPlay:false,showController:true,skipInactive:false,${playerSize}}});clearTimeout(watchdog);mounted=true;}}catch(e){clearTimeout(watchdog);mounted=true;fail(e&&e.message);}</script>`, 200, {
      "Content-Security-Policy": "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    });
  });
}
