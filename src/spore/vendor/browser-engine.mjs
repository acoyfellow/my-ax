import { IFC_LABELS } from "./ifc-lattice.mjs";

const SLASHES = String.fromCharCode(47, 47);
const FAKE_HOST = "https:" + SLASHES + "fake.host";
const ACTIONS = Object.freeze(["goto", "click", "type", "eval", "screenshot", "a11y", "console"]);
const MAX_SELECTOR = 512;
const MAX_EXPRESSION = 4096;
const MAX_TEXT = 8192;
const MAX_TEXT_OUT = 20000;
const VIEWPORT_LIMITS = Object.freeze({ minW: 320, maxW: 1920, minH: 240, maxH: 1200 });
const DEFAULT_VIEWPORT = Object.freeze({ width: 1280, height: 800 });
const PRIVATE_HOST = /^(127|10|0)\.|^192\.168\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\./;
const PRIVATE_V6 = /^(::1?|::ffff:|f[cd][0-9a-f]{2}:|fe80:)/;

function stripHtmlToText(html) {
  return String(html || "")
    .replaceAll(/<script[\s\S]*?<\/script>/gi, " ")
    .replaceAll(/<style[\s\S]*?<\/style>/gi, " ")
    .replaceAll(/<[^>]+>/g, " ")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll(/\s+/g, " ")
    .trim();
}

function extractTitle(html) {
  const match = String(html || "").match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return match ? stripHtmlToText(match[1]).slice(0, 200) : "(untitled)";
}

function extractLinks(html, baseUrl) {
  const out = [];
  const seen = new Set();
  const pattern = /href=["']([^"']+)["']/gi;
  let match = pattern.exec(String(html || ""));
  while (match && out.length < 40) {
    try {
      const resolved = new URL(match[1], baseUrl);
      const href = resolved.toString();
      if (validateBrowserUrl(href).ok && !seen.has(href)) {
        seen.add(href);
        out.push({ role: "link", name: stripHtmlToText(match[1]).slice(0, 120), href });
      }
    } catch {
      match = pattern.exec(String(html || ""));
      continue;
    }
    match = pattern.exec(String(html || ""));
  }
  return out;
}

export function validateBrowserUrl(raw, { allowHttp = false } = {}) {
  const text = String(raw ?? "").trim();
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    return { ok: false, error: "Invalid URL." };
  }
  const httpsOk = parsed.protocol === "https:";
  const httpOk = allowHttp === true && parsed.protocol === "http:";
  if (!httpsOk && !httpOk) {
    return { ok: false, error: "Only public https URLs are allowed." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "Credentials in URL are blocked." };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const isV6 = host.includes(":");
  const blocked =
    host === "" ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    PRIVATE_HOST.test(host) ||
    (isV6 && PRIVATE_V6.test(host));
  if (blocked) {
    return { ok: false, error: "Private or loopback addresses are blocked." };
  }
  return { ok: true, url: parsed.toString() };
}

function clamp(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) {return fallback;}
  return Math.min(max, Math.max(min, Math.round(number)));
}

export function clampViewport(viewport) {
  const source = viewport && typeof viewport === "object" ? viewport : {};
  return {
    width: clamp(source.width, VIEWPORT_LIMITS.minW, VIEWPORT_LIMITS.maxW, DEFAULT_VIEWPORT.width),
    height: clamp(source.height, VIEWPORT_LIMITS.minH, VIEWPORT_LIMITS.maxH, DEFAULT_VIEWPORT.height),
  };
}

export function validateBrowserAction(input) {
  const source = input && typeof input === "object" ? input : {};
  const action = source.action;
  if (!ACTIONS.includes(action)) {
    return { ok: false, error: "Unknown browser action." };
  }
  const value = { action, viewport: clampViewport(source.viewport) };
  if (source.url !== undefined && source.url !== null && source.url !== "") {
    const checked = validateBrowserUrl(source.url, { allowHttp: source.allowHttp === true });
    if (!checked.ok) {return checked;}
    value.url = checked.url;
  }
  if (source.selector !== undefined) {
    const selector = String(source.selector);
    if (selector.length === 0 || selector.length > MAX_SELECTOR) {
      return { ok: false, error: "Selector must be 1-" + MAX_SELECTOR + " characters." };
    }
    value.selector = selector;
  }
  if (source.expression !== undefined) {
    const expression = String(source.expression);
    if (expression.length === 0 || expression.length > MAX_EXPRESSION) {
      return { ok: false, error: "Expression must be 1-" + MAX_EXPRESSION + " characters." };
    }
    value.expression = expression;
  }
  if (source.text !== undefined) {
    const text = String(source.text);
    if (text.length > MAX_TEXT) {
      return { ok: false, error: "Text exceeds " + MAX_TEXT + " characters." };
    }
    value.text = text;
  }
  if (action === "goto" && !value.url) {return { ok: false, error: "goto requires url." };}
  if ((action === "click" || action === "type") && !value.selector) {
    return { ok: false, error: action + " requires selector." };
  }
  if (action === "type" && value.text === undefined) {return { ok: false, error: "type requires text." };}
  if (action === "eval" && !value.expression) {return { ok: false, error: "eval requires expression." };}
  return { ok: true, value };
}

function openWebSocketSession(socket) {
  let nextId = 0;
  let pageSessionId = null;
  const pending = new Map();
  const waiters = new Map();
  const consoleLogs = [];
  socket.accept();
  socket.addEventListener("message", (event) => {
    let message;
    try {
      message = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (message.id !== undefined && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) {reject(new Error(String(message.error.message || "CDP error")));}
      else {resolve(message.result || {});}
      return;
    }
    if (message.method && waiters.has(message.method)) {
      const list = waiters.get(message.method);
      waiters.delete(message.method);
      for (const fn of list) {fn(message.params || {});}
    }
    if (message.method === "Runtime.consoleAPICalled") {
      const args = message.params?.args || [];
      consoleLogs.push(args.map((arg) => String(arg.value ?? arg.description ?? "")).join(" "));
    }
  });
  const rejectAll = () => {
    for (const { reject } of pending.values()) {reject(new Error("CDP socket closed"));}
    pending.clear();
  };
  socket.addEventListener("close", rejectAll);
  socket.addEventListener("error", rejectAll);
  const rawSend = (method, params = {}, sid = null) => {
    nextId += 1;
    const id = nextId;
    const payload = sid ? { id, method, params, sessionId: sid } : { id, method, params };
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify(payload));
    });
  };
  return {
    consoleLogs,
    async attachPageTarget() {
      const created = await rawSend("Target.createTarget", { url: "about:blank" });
      if (!created?.targetId) {throw new Error("Target.createTarget returned no targetId");}
      const attached = await rawSend("Target.attachToTarget", { targetId: created.targetId, flatten: true });
      if (!attached?.sessionId) {throw new Error("Target.attachToTarget returned no sessionId");}
      pageSessionId = attached.sessionId;
    },
    waitForEvent(method, timeoutMs = 5000) {
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          const list = waiters.get(method) || [];
          waiters.set(method, list.filter((fn) => fn !== done));
          resolve(false);
        }, timeoutMs);
        const done = () => {
          clearTimeout(timer);
          resolve(true);
        };
        const list = waiters.get(method) || [];
        list.push(done);
        waiters.set(method, list);
      });
    },
    send(method, params = {}) {
      return rawSend(method, params, pageSessionId);
    },
    close() {
      socket.close();
    },
  };
}

async function acquireSession(browser) {
  let sessionId = null;
  // Prefer the current typed BrowserRun binding API (acquire + connectSession).
  if (typeof browser.acquire === "function" && typeof browser.connectSession === "function") {
    const acquired = await browser.acquire({ keepAlive: 60000 });
    sessionId = acquired?.sessionId ?? null;
    if (!sessionId) {throw new Error("Browser acquire returned no sessionId");}
    try {
      const conn = await browser.connectSession(sessionId);
      const wsRes = await conn.webSocket.fetch(FAKE_HOST + "/", { headers: { Upgrade: "websocket" } });
      if (!wsRes.webSocket) {throw new Error("Browser connectSession socket unavailable");}
      const cdp = openWebSocketSession(wsRes.webSocket);
      await cdp.attachPageTarget();
      return { sessionId, cdp };
    } catch (error) {
      await releaseSession(browser, sessionId);
      throw error;
    }
  }
  let acquired = await browser.fetch(FAKE_HOST + "/v1/acquire");
  if (acquired.status === 405) {
    acquired = await browser.fetch(FAKE_HOST + "/v1/acquire", { method: "POST" });
  }
  if (!acquired.ok) {throw new Error("Browser acquire failed: " + acquired.status);}
  const body = await acquired.json();
  sessionId = body.sessionId;
  if (!sessionId) {throw new Error("Browser acquire returned no sessionId");}
  try {
    if (Object.hasOwn(browser, "runCdp") && typeof browser.runCdp === "function") {
      const adapter = await browser.runCdp({ sessionId });
      return { sessionId, cdp: adapter };
    }
    let response = await browser.fetch(
      FAKE_HOST + "/v1/devtools/browser/" + encodeURIComponent(sessionId),
      { headers: { Upgrade: "websocket", "cf-brapi-client": "spore-browser@1.0.0" } },
    );
    if (!response.webSocket) {
      response = await browser.fetch(
        FAKE_HOST + "/v1/connectDevtools?browser_session=" + encodeURIComponent(sessionId),
        { headers: { Upgrade: "websocket" } },
      );
    }
    if (!response.webSocket) {throw new Error("Browser devtools socket unavailable");}
    const cdp = openWebSocketSession(response.webSocket);
    await cdp.attachPageTarget();
    return { sessionId, cdp };
  } catch (error) {
    await releaseSession(browser, sessionId);
    throw error;
  }
}

async function releaseSession(browser, sessionId) {
  try {
    if (typeof browser.closeSession === "function") {
      await browser.closeSession(sessionId);
      return;
    }
    await browser.fetch(FAKE_HOST + "/v1/release?browser_session=" + encodeURIComponent(sessionId), {
      method: "POST",
    });
  } catch {
    return;
  }
}

function bytesToBase64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

async function runKitesurfQuickAction(browser, request) {
  const { action, url, viewport } = request;
  if (!url || typeof browser.quickAction !== "function") {return null;}
  if (action === "goto") {
    const res = await browser.quickAction("content", { url, browser: "kitesurf" });
    if (!res.ok) {return null;}
    const json = await res.json().catch(() => null);
    const html = typeof json?.result === "string" ? json.result : "";
    if (!html) {return null;}
    return {
      title: extractTitle(html),
      text: stripHtmlToText(html).slice(0, MAX_TEXT_OUT),
      url,
      screenshotBase64: null,
      a11y: extractLinks(html, url),
      evalValue: undefined,
    };
  }
  if (action === "screenshot") {
    const res = await browser.quickAction("screenshot", {
      url,
      browser: "kitesurf",
      viewport: { width: viewport.width, height: viewport.height },
    });
    if (!res.ok) {return null;}
    const buf = new Uint8Array(await res.arrayBuffer());
    return {
      title: "",
      text: "",
      url,
      screenshotBase64: bytesToBase64(buf),
      a11y: [],
      evalValue: undefined,
    };
  }
  if (action === "a11y") {
    const res = await browser.quickAction("accessibilityTree", { url, browser: "kitesurf" });
    if (!res.ok) {return null;}
    const json = await res.json().catch(() => null);
    const rawTree = json?.result?.accessibilityTree;
    const flat = [];
    const walk = (node) => {
      if (!node || flat.length >= 200) {return;}
      if (node.role) {flat.push({ role: String(node.role), name: String(node.name ?? "") });}
      if (Array.isArray(node.children)) {for (const c of node.children) {walk(c);}}
    };
    walk(rawTree);
    return {
      title: String(rawTree?.name ?? ""),
      text: "",
      url,
      screenshotBase64: null,
      a11y: flat,
      evalValue: undefined,
    };
  }
  return null;
}

async function evaluateValue(cdp, expression) {
  const result = await cdp.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    throw new Error(String(result.exceptionDetails.text || "Evaluation failed"));
  }
  return result.result?.value;
}

async function findNodeId(cdp, selector) {
  const doc = await cdp.send("DOM.getDocument", { depth: 0 });
  const found = await cdp.send("DOM.querySelector", { nodeId: doc.root.nodeId, selector });
  if (!found.nodeId) {throw new Error("Selector matched nothing");}
  return found.nodeId;
}

async function clickNode(cdp, selector) {
  const nodeId = await findNodeId(cdp, selector);
  const box = await cdp.send("DOM.getBoxModel", { nodeId });
  const quad = box.model.content;
  const x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4;
  const y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4;
  for (const type of ["mousePressed", "mouseReleased"]) {
    await cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  }
}

async function typeIntoNode(cdp, selector, text) {
  const nodeId = await findNodeId(cdp, selector);
  await cdp.send("DOM.focus", { nodeId });
  await cdp.send("Input.insertText", { text });
}

function flattenAxTree(tree) {
  const nodes = Array.isArray(tree?.nodes) ? tree.nodes : [];
  return nodes
    .filter((node) => !node.ignored)
    .slice(0, 200)
    .map((node) => ({ role: String(node.role?.value ?? ""), name: String(node.name?.value ?? "") }));
}

async function driveCdp(cdp, request) {
  const { action, url, selector, text, expression, viewport } = request;
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  if (url) {
    const loadPromise = typeof cdp.waitForEvent === "function" ? cdp.waitForEvent("Page.loadEventFired", 5000) : null;
    await cdp.send("Page.navigate", { url });
    if (loadPromise) {await loadPromise;}
  }
  if (action === "click") {await clickNode(cdp, selector);}
  if (action === "type") {await typeIntoNode(cdp, selector, text);}
  const evalValue = action === "eval" ? await evaluateValue(cdp, expression) : undefined;
  const title = String((await evaluateValue(cdp, "document.title")) ?? "");
  const pageText = String(
    (await evaluateValue(cdp, "document.body ? document.body.innerText : ''")) ?? "",
  );
  const pageUrl = String((await evaluateValue(cdp, "location.href")) ?? url ?? "");
  const snapshot = {
    title,
    text: pageText.slice(0, MAX_TEXT_OUT),
    url: pageUrl,
    screenshotBase64: null,
    a11y: [],
    evalValue,
  };
  if (action === "screenshot") {
    const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
    snapshot.screenshotBase64 = String(shot.data || "");
  }
  if (action === "a11y") {
    snapshot.a11y = flattenAxTree(await cdp.send("Accessibility.getFullAXTree"));
  }
  return snapshot;
}

async function runFallback(request) {
  if (!request.url) {throw new Error("Fallback engine requires url.");}
  const response = await fetch(request.url, { redirect: "manual", headers: { Accept: "text/html" } });
  const html = await response.text();
  return {
    title: extractTitle(html),
    text: stripHtmlToText(html).slice(0, MAX_TEXT_OUT),
    url: request.url,
    screenshotBase64: null,
    a11y: extractLinks(html, request.url),
    evalValue: undefined,
  };
}

export async function runCdpBrowserAction({
  env,
  action,
  url,
  selector,
  text,
  expression,
  viewport,
  lattice,
  allowHttp,
  preferKitesurf = true,
}) {
  const started = Date.now();
  const checked = validateBrowserAction({ action, url, selector, text, expression, viewport, allowHttp });
  if (!checked.ok) {return { ok: false, error: checked.error, tainted: false, zeroContainers: true };}
  const request = checked.value;
  if (lattice) {lattice.join(IFC_LABELS.UNTRUSTED_WEB, "browser:" + request.action);}
  const base = { action: request.action, tainted: true, zeroContainers: true };
  // Tier 1: Kitesurf stateless Worker browser (zero containers, zero Chromium cold wake).
  if (preferKitesurf && env?.BROWSER?.quickAction && request.url && (request.action === "goto" || request.action === "screenshot" || request.action === "a11y")) {
    try {
      const ks = await runKitesurfQuickAction(env.BROWSER, request);
      if (ks) {
        return {
          ok: true,
          engine: "kitesurf",
          ...base,
          ...ks,
          consoleLogs: [],
          ms: Date.now() - started,
        };
      }
    } catch {
      // Fall through cleanly to Browser Run Chromium (e.g. WebGL, bot challenge, wrangler dev).
    }
  }
  if (env?.BROWSER?.acquire || env?.BROWSER?.fetch) {
    let session;
    try {
      session = await acquireSession(env.BROWSER);
      const snapshot = await driveCdp(session.cdp, request);
      const consoleLogs = [...(session.cdp.consoleLogs || [])];
      return {
        ok: true,
        engine: "cf-browser-rendering",
        ...base,
        ...snapshot,
        consoleLogs,
        ms: Date.now() - started,
      };
    } catch (error) {
      return {
        ok: false,
        engine: "cf-browser-rendering",
        ...base,
        error: String(error?.message || error),
        ms: Date.now() - started,
      };
    } finally {
      if (session) {
        try {
          await session.cdp.close?.();
        } catch {
          session.closeFailed = true;
        }
        await releaseSession(env.BROWSER, session.sessionId);
      }
    }
  }
  try {
    const snapshot = await runFallback(request);
    return {
      ok: true,
      engine: "edge-fetch-fallback",
      ...base,
      ...snapshot,
      consoleLogs: [],
      ms: Date.now() - started,
    };
  } catch (error) {
    return {
      ok: false,
      engine: "edge-fetch-fallback",
      ...base,
      error: String(error?.message || error),
      ms: Date.now() - started,
    };
  }
}

export function buildPlan9BrowserFiles(snapshot) {
  const source = snapshot && typeof snapshot === "object" ? snapshot : {};
  const a11y = Array.isArray(source.a11y) ? source.a11y : [];
  const logs = Array.isArray(source.consoleLogs) ? source.consoleLogs : [];
  return {
    "/workspace/browser/url": String(source.url ?? ""),
    "/workspace/browser/title": String(source.title ?? ""),
    "/workspace/browser/text": String(source.text ?? ""),
    "/workspace/browser/a11y.json": JSON.stringify(a11y),
    "/workspace/browser/console.log": logs.join("\n"),
    "/workspace/browser/taint": "UNTRUSTED_WEB",
  };
}
