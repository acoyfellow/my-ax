import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "./app-env";
import { renderScoutExtraInvariantsSnippet, renderScoutExtraObserversSnippet } from "./scout-extra-invariants";

export const SCOUT_SCRIPT_PATH = "/__scout/auto.js";

const PREVIEW_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\.0\.0\.1$/,
  /^::1$/,
  /^pr-\d+\./i,
  /^preview\./i,
  /\.preview\./i,
  /\.pages\.dev$/i,
  /\.workers\.dev$/i,
];

export function isScoutPreviewHost(hostname: string, search = ""): boolean {
  if (search.includes("scout=1")) return true;
  return PREVIEW_HOST_PATTERNS.some((pattern) => pattern.test(hostname));
}

export function hasOwnerAccessCredentials(request: Request): boolean {
  if (request.headers.get("cf-access-jwt-assertion")) return true;
  const cookie = request.headers.get("cookie") ?? "";
  return /(?:^|;\s*)CF_Authorization=[^;]+/.test(cookie);
}

export function shouldInjectScout(request: Request, authenticated = false): boolean {
  const url = new URL(request.url);
  if (url.pathname.startsWith("/api/artifacts/") || url.pathname.startsWith("/artifacts/") || url.pathname.startsWith("/api/machinectl/preview/")) return false;
  if (isScoutPreviewHost(url.hostname, url.search)) return true;
  return authenticated || hasOwnerAccessCredentials(request);
}

export function renderScoutPreviewScript(previewRef: string, gitSha: string): string {
  const refJson = JSON.stringify(previewRef);
  const shaJson = JSON.stringify(gitSha);

  return `(() => {
  if (typeof window === "undefined" || window.__SCOUT__) return;
  const SECRET_RE = /(token|secret|cookie|password|passwd|auth|apikey|api_key|session|jwt|bearer|cf_authorization)/i;
  const redact = (v) => {
    if (v === null || v === undefined) return v;
    if (Array.isArray(v)) return v.map(redact);
    if (typeof v === "object") {
      const o = {};
      for (const [k, val] of Object.entries(v)) o[k] = SECRET_RE.test(k) ? "[REDACTED]" : redact(val);
      return o;
    }
    return v;
  };
  const stable = (v) => {
    if (v === null || typeof v !== "object") return JSON.stringify(v);
    if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
    return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + stable(v[k])).join(",") + "}";
  };
  const hashState = (v) => {
    const s = stable(v);
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16).padStart(8, "0");
  };

  let seq = 0;
  const errors = [];
  const network = [];
  const problems = new Map();
  const noteProblem = (id, title, detail) => {
    const key = id + "|" + detail;
    const known = problems.get(key);
    if (known) { known.unsent += 1; return; }
    problems.set(key, { id, title, detail, unsent: 1, sends: 0, nextAt: 0 });
  };
  const pushError = (source, message) => {
    errors.push({ id: ++seq, source, message, timestamp: new Date().toISOString() });
    if (errors.length > 40) errors.shift();
    noteProblem("zero_console_errors", "Zero console errors or unhandled rejections", (source + ": " + message).replace(/\\s+/g, " ").slice(0, 300));
  };
  const pushNetwork = (entry) => {
    network.push(entry);
    if (network.length > 80) network.shift();
    if (entry.ok) return;
    const path = entry.url.split("?")[0].replace(/\\/(?:[0-9a-f]{8}-[0-9a-f-]{27,}|[0-9a-f]{16,}|[a-z]+_[0-9a-f]{8,}|\\d+)(?=\\/|$)/gi, "/:id");
    noteProblem("zero_failed_fetches", "No failed or swallowed HTTP requests", entry.method + " " + path.slice(0, 240) + " -> " + (entry.status || "ERR"));
  };
  const faults = [];
  const longTasks = [];
  let maxLongTaskMs = 0;
  const storageWriteTimes = [];
  let maxStorageBurst = 0;
  let lastStorageBurstKey = "";
  const storageWriteKeys = [];
  let storageWriteTopKeys = "";
  let maxRafGapMs = 0;
  let rafStallCount = 0;
  let sawLiveLayerVoice = false;
  let layerTraceLost = false;
  let layerTrackSession = location.search;
  const customInvariants = [];
  const customActions = [];

  if (typeof PerformanceObserver === "function") {
    try {
      const po = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const durationMs = Math.round(entry.duration || 0);
          if (durationMs > maxLongTaskMs) maxLongTaskMs = durationMs;
          longTasks.push({ id: ++seq, name: entry.name || "longtask", durationMs, atMs: Math.round(entry.startTime || 0) });
          if (longTasks.length > 25) longTasks.shift();
        }
      });
      po.observe({ entryTypes: ["longtask"] });
    } catch {}
  }
${renderScoutExtraObserversSnippet()}

  const origErr = console.error.bind(console);
  console.error = (...args) => {
    pushError("console", args.map((a) => typeof a === "string" ? a : JSON.stringify(a)).join(" ").slice(0, 400));
    origErr(...args);
  };
  // The browser fires this notice whenever a size change lands one frame late, which
  // is harmless. Only a page that keeps firing it is stuck in a layout loop.
  let resizeNotices = [];
  window.addEventListener("error", (e) => {
    const message = String(e.message || "Unhandled error").slice(0, 400);
    if (/^ResizeObserver loop/.test(message)) {
      const now = performance.now();
      resizeNotices = resizeNotices.filter((at) => now - at <= 5000);
      resizeNotices.push(now);
      if (resizeNotices.length < 30) return;
      resizeNotices = [];
      pushError("window", "Layout loop: ResizeObserver fired 30 times within 5s without settling");
      return;
    }
    pushError("window", message);
  });
  window.addEventListener("unhandledrejection", (e) => {
    const msg = String(e.reason || "Unhandled rejection").slice(0, 400);
    if (/ViewTransition|Transition was aborted|Skipping view transition/i.test(msg)) return;
    pushError("rejection", msg);
  });

  const rawOrigFetch = typeof window.fetch === "function" ? window.fetch.bind(window) : null;
  if (rawOrigFetch) {
    const origFetch = rawOrigFetch;
    window.fetch = async (input, init) => {
      const started = performance.now();
      const method = ((init && init.method) || "GET").toUpperCase();
      const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      let safeUrl = rawUrl;
      try {
        const u = new URL(rawUrl, document.baseURI || location.href);
        for (const k of Array.from(u.searchParams.keys())) {
          if (SECRET_RE.test(k)) u.searchParams.set(k, "REDACTED");
        }
        safeUrl = u.pathname + u.search;
      } catch {}

      const idx = faults.findIndex((r) => safeUrl.includes(r.match) || rawUrl.includes(r.match));
      const active = idx >= 0 ? faults[idx] : null;
      if (active && active.once) faults.splice(idx, 1);
      if (active && active.delayMs > 0) await new Promise((r) => setTimeout(r, active.delayMs));
      if (active && active.networkError) {
        pushNetwork({ id: ++seq, method, url: safeUrl, status: 0, ok: false, durationMs: Math.round(performance.now() - started), faultId: active.id, error: "Injected network error" });
        throw new Error("Injected network error (" + active.id + ")");
      }
      if (active && active.status >= 400) {
        const res = new Response(JSON.stringify({ error: "injected_fault_" + active.status, faultId: active.id }), { status: active.status, headers: { "Content-Type": "application/json" } });
        pushNetwork({ id: ++seq, method, url: safeUrl, status: res.status, ok: false, durationMs: Math.round(performance.now() - started), faultId: active.id });
        return res;
      }
      try {
        const res = await origFetch(input, init);
        pushNetwork({ id: ++seq, method, url: safeUrl, rawKey: method + " " + hashState(rawUrl), status: res.status, ok: res.ok || res.status === 304, durationMs: Math.round(performance.now() - started), atMs: Math.round(started), faultId: active ? active.id : null });
        return res;
      } catch (err) {
        const isAborted = Boolean((init && init.signal && init.signal.aborted) || (err && (err.name === "AbortError" || /aborted|AbortError/i.test(String(err)))));
        const isOfflineOrHidden = Boolean((typeof navigator !== "undefined" && navigator.onLine === false) || (typeof document !== "undefined" && document.visibilityState === "hidden"));
        if (!isAborted && !isOfflineOrHidden) {
          pushNetwork({ id: ++seq, method, url: safeUrl, status: 0, ok: false, durationMs: Math.round(performance.now() - started), atMs: Math.round(started), faultId: active ? active.id : null, error: String(err) });
        }
        throw err;
      }
    };
  }

  const isVisibleControl = (el) => {
    if (!el || el.closest("[aria-hidden='true'], [inert]")) return false;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.pointerEvents === "none" || parseFloat(style.opacity || "1") <= 0.01) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    if (rect.bottom <= 0 || rect.top >= window.innerHeight || rect.right <= 0 || rect.left >= window.innerWidth) return false;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    let parent = el.parentElement;
    while (parent && parent !== document.body) {
      const ps = getComputedStyle(parent);
      if (ps.visibility === "hidden" || ps.pointerEvents === "none" || parseFloat(ps.opacity || "1") <= 0.01) return false;
      const clipsX = ps.overflowX === "hidden" || ps.overflowX === "clip" || ps.overflowX === "auto" || ps.overflowX === "scroll";
      const clipsY = ps.overflowY === "hidden" || ps.overflowY === "clip" || ps.overflowY === "auto" || ps.overflowY === "scroll";
      if (clipsX || clipsY) {
        const pr = parent.getBoundingClientRect();
        if (clipsX && (cx <= pr.left + 1 || cx >= pr.right - 1)) return false;
        if (clipsY && (cy <= pr.top + 1 || cy >= pr.bottom - 1)) return false;
      }
      parent = parent.parentElement;
    }
    return true;
  };

  const findActiveDialogRoot = () => {
    const candidates = Array.from(document.querySelectorAll("[role='dialog'], [aria-modal='true'], dialog[open]")).filter((el) => {
      if (el.closest("[aria-hidden='true'], [inert]")) return false;
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden" || st.pointerEvents === "none" || parseFloat(st.opacity || "1") <= 0.01) return false;
      const r = el.getBoundingClientRect();
      return r.width > 40 && r.height > 40 && r.right > 0 && r.left < window.innerWidth && r.bottom > 0 && r.top < window.innerHeight;
    });
    return candidates.length ? candidates[candidates.length - 1] : null;
  };

  const findOccludedControls = () => {
    const blocked = [];
    const root = findActiveDialogRoot() || document;
    const els = Array.from(root.querySelectorAll("button, a[href], [role='button'], [data-scout-action]"));
    for (const el of els.slice(0, 60)) {
      if (!isVisibleControl(el)) continue;
      const rect = el.getBoundingClientRect();
      const cx = Math.min(window.innerWidth - 1, Math.max(0, rect.left + rect.width / 2));
      const cy = Math.min(window.innerHeight - 1, Math.max(0, rect.top + rect.height / 2));
      const top = document.elementFromPoint(cx, cy);
      if (top && top !== el && !el.contains(top) && !top.contains(el)) {
        blocked.push((el.getAttribute("aria-label") || el.textContent || el.tagName).trim().slice(0, 40));
      }
    }
    return blocked;
  };

  const findDuplicateFetches = () => {
    const bursts = new Map();
    const dups = [];
    for (const n of network) {
      if (n.method !== "GET" || !n.ok || n.faultId) continue;
      const key = n.rawKey || (n.method + " " + n.url);
      const times = bursts.get(key) || [];
      const recent = times.filter((t) => n.atMs - t <= 2500);
      recent.push(n.atMs);
      bursts.set(key, recent);
      if (recent.length === 2) dups.push(n.method + " " + n.url);
    }
    return dups;
  };

  const UNSAFE_ACTION_RE = /(sign out|log out|logout|delete|remove|destroy|erase|reset|pop out|open in new|new window|retry|regenerate|resend|send|submit|archive|pin|unpin|fork|branch|rename|copy)/i;

  const discoverDomActions = () => {
    const out = [];
    const seen = new Set();
    const els = Array.from(document.querySelectorAll("[data-scout-action], [role='tab'], nav button, header button, aside button"));
    for (const el of els) {
      if (!isVisibleControl(el) || el.disabled) continue;
      const explicit = el.getAttribute("data-scout-action");
      const label = (explicit || el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 32);
      if (!label || seen.has(label) || UNSAFE_ACTION_RE.test(label)) continue;
      seen.add(label);
      out.push({
        name: "click:" + label,
        description: "Click discovered UI control: " + label,
        examples: [{}],
        run: async () => {
          el.click();
          await new Promise((r) => setTimeout(r, 260));
          return { clicked: label, pathname: location.pathname };
        }
      });
      if (out.length >= 8) break;
    }
    return out;
  };

  const getState = () => {
    const customState = typeof window.__SCOUT_STATE__ === "function" ? window.__SCOUT_STATE__() : {};
    const overflowPx = Math.max(0, Math.round(document.documentElement.scrollWidth - window.innerWidth));
    const dialogs = document.querySelectorAll("[role='dialog'], dialog[open]").length;
    const taskTimerText = Array.from(document.querySelectorAll("[data-task-timer]")).map((el) => el.textContent || "").join(" ");
    const hasRunningTimer = /Running for \\d+/.test(taskTimerText);
    const hasStopButton = Boolean(document.querySelector("button[aria-label*='Stop' i], button[aria-label*='Cancel' i], button[data-primary-action='stop'], button[data-stop-turn], [data-turn-active='true']"));
    const domNodeCount = document.getElementsByTagName("*").length;
    const msgCount = document.querySelectorAll(".msg").length;
    const iframeCount = document.querySelectorAll("iframe").length;
    const hiddenIframeCount = findHiddenIframes().length;
    return redact({
      pathname: location.pathname,
      search: location.search,
      title: document.title,
      viewport: { w: window.innerWidth, h: window.innerHeight },
      overflowPx,
      openDialogs: dialogs,
      hasRunningTimer,
      hasStopButton,
      domNodeCount,
      msgCount,
      iframeCount,
      hiddenIframeCount,
      maxStorageBurst,
      rafStallCount,
      maxRafGapMs,
      layerTraceLost,
      longTaskCount: longTasks.length,
      maxLongTaskMs,
      errorCount: errors.length,
      failedFetchCount: network.filter((n) => !n.ok).length,
      ...customState
    });
  };

  const evaluateInvariants = () => {
    const checks = [];
    for (const def of customInvariants) {
      try {
        checks.push({ id: def.id, title: def.title, severity: def.severity || "high", ...def.check() });
      } catch (err) {
        checks.push({ id: def.id, title: def.title, severity: "high", ok: false, expected: "invariant without error", actual: String(err), detail: "Invariant threw exception." });
      }
    }
    const state = getState();
    checks.push({
      id: "zero_console_errors",
      title: "Zero console errors or unhandled rejections",
      severity: "high",
      ok: errors.length === 0,
      expected: "0 runtime errors",
      actual: errors.length + " error(s)",
      detail: errors.length === 0 ? "No runtime errors observed." : errors.slice(-3).map((e) => e.source + ": " + e.message).join("; ")
    });
    const failed = network.filter((n) => !n.ok);
    checks.push({
      id: "zero_failed_fetches",
      title: "No failed or swallowed HTTP requests",
      severity: "high",
      ok: failed.length === 0,
      expected: "0 failed fetch requests",
      actual: failed.length + " failed request(s)",
      detail: failed.length === 0 ? "All fetch requests returned 2xx." : failed.slice(-4).map((f) => f.method + " " + f.url + " -> " + (f.status || "ERR")).join("; ")
    });
    checks.push({
      id: "no_horizontal_overflow",
      title: "Zero horizontal layout overflow",
      severity: "medium",
      ok: state.overflowPx <= 2,
      expected: "scrollWidth <= innerWidth (+2px)",
      actual: state.overflowPx + "px overflow",
      detail: state.overflowPx <= 2 ? "Document fits viewport cleanly." : "Document overflows horizontally by " + state.overflowPx + "px."
    });
    const blocked = findOccludedControls();
    checks.push({
      id: "no_occluded_controls",
      title: "Visible primary controls are clickable (not occluded)",
      severity: "medium",
      ok: blocked.length === 0,
      expected: "0 occluded visible controls",
      actual: blocked.length + " occluded control(s)",
      detail: blocked.length === 0 ? "All sampled visible controls pass elementFromPoint." : "Occluded controls: " + blocked.slice(0, 5).join(", ")
    });
    const dupFetches = findDuplicateFetches();
    checks.push({
      id: "no_duplicate_fetches",
      title: "No redundant identical GET bursts within 2.5s",
      severity: "low",
      ok: dupFetches.length === 0,
      expected: "0 duplicate GET bursts",
      actual: dupFetches.length + " duplicate burst(s)",
      detail: dupFetches.length === 0 ? "No duplicate GET requests within 2.5s." : "Duplicate GET bursts: " + dupFetches.slice(0, 4).join(", ")
    });
    checks.push({
      id: "no_stuck_running_timer",
      title: "Running timer clears once no active turn is in flight",
      severity: "high",
      ok: !(state.hasRunningTimer && !state.hasStopButton),
      expected: "No 'Running for ...' indicator without an active stoppable turn",
      actual: "hasRunningTimer=" + state.hasRunningTimer + ", hasStopButton=" + state.hasStopButton,
      detail: state.hasRunningTimer && !state.hasStopButton ? "Stale Running timer detected while no active turn is stoppable." : "Turn timer state is consistent."
    });
    checks.push({
      id: "no_severe_long_tasks",
      title: "Main thread stays free of severe (>250ms) long tasks",
      severity: "medium",
      ok: maxLongTaskMs < 250,
      expected: "maxLongTaskMs < 250ms",
      actual: "maxLongTaskMs=" + maxLongTaskMs + "ms (" + longTasks.length + " long tasks)",
      detail: maxLongTaskMs < 250 ? "No severe main-thread stalls observed." : "Observed main-thread stall up to " + maxLongTaskMs + "ms across " + state.domNodeCount + " DOM nodes."
    });
${renderScoutExtraInvariantsSnippet()}
    return checks;
  };

  const getAllActions = () => [...customActions, ...discoverDomActions()];
  const ref = ${refJson} || location.host;

  const callTool = async (name, input = {}) => {
    if (name === "diag_state") {
      const state = getState();
      return { appName: "my-ax-preview", previewRef: ref, redacted: true, stateHash: hashState(state), state };
    }
    if (name === "diag_health") {
      const failed = network.filter((n) => !n.ok);
      return {
        appName: "my-ax",
        previewRef: ref,
        gitSha: ${shaJson},
        errorCount: errors.length,
        failedFetchCount: failed.length,
        activeFaultCount: faults.length,
        domNodeCount: document.getElementsByTagName("*").length,
        msgCount: document.querySelectorAll(".msg").length,
        iframeCount: document.querySelectorAll("iframe").length,
        hiddenIframeCount: findHiddenIframes().length,
        maxStorageBurst,
        rafStallCount,
        maxRafGapMs,
        layerTraceLost,
        longTaskCount: longTasks.length,
        maxLongTaskMs,
        recentLongTasks: longTasks.slice(-10),
        overflowPx: Math.max(0, Math.round(document.documentElement.scrollWidth - window.innerWidth)),
        errors: errors.slice(-10),
        failedFetches: failed.slice(-10),
        recentFetches: network.slice(-10)
      };
    }
    if (name === "diag_invariants") {
      const checks = evaluateInvariants();
      const failing = checks.filter((c) => !c.ok);
      return { appName: "my-ax-preview", previewRef: ref, stateHash: hashState(getState()), ok: failing.length === 0, passedCount: checks.length - failing.length, failingCount: failing.length, failingIds: failing.map((c) => c.id), checks };
    }
    if (name === "diag_actions") {
      return { appName: "my-ax-preview", previewRef: ref, supportsReset: true, actions: getAllActions().map((a) => ({ name: a.name, description: a.description, examples: a.examples || [{}] })) };
    }
    if (name === "diag_action") {
      const actionName = String(input.name || "");
      if (actionName === "__reset__") {
        errors.length = 0;
        network.length = 0;
        faults.length = 0;
        try {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
          document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        } catch {}
        await new Promise((r) => setTimeout(r, 180));
        if (typeof window.__SCOUT_RESET__ === "function") await window.__SCOUT_RESET__();
        return { action: "__reset__", ok: true, stateHash: hashState(getState()) };
      }
      const action = getAllActions().find((a) => a.name === actionName);
      if (!action) return { ok: false, error: "unknown_action", available: getAllActions().map((a) => a.name) };
      const result = await action.run(input.params || {});
      return { action: action.name, ok: true, stateHash: hashState(getState()), result: redact(result) };
    }
    if (name === "diag_fault") {
      if (input.clear === true) { faults.length = 0; return { ok: true, activeFaults: [] }; }
      if (!input.match) return { ok: true, activeFaults: [...faults] };
      const rule = { id: input.id || ("fault_" + (++seq)), match: String(input.match), status: input.status, delayMs: input.delayMs, once: Boolean(input.once), networkError: Boolean(input.networkError) };
      faults.push(rule);
      return { ok: true, added: rule, activeFaults: [...faults] };
    }
    if (name === "diag_repro_ticket") {
      const checks = evaluateInvariants();
      const failing = checks.filter((c) => !c.ok);
      const state = getState();
      const hash = hashState(state);
      const lines = [
        "## [my-ax-preview] " + failing.length + " invariant failure(s) on " + ref,
        "- State hash: \`" + hash + "\`",
        ...(failing.length === 0 ? ["- All invariants passed."] : failing.map((f) => "- **" + f.id + "** (" + f.severity + "): " + f.detail))
      ];
      return { title: "[my-ax-preview] " + failing.length + " failure(s) on " + ref, failingCount: failing.length, failingIds: failing.map((f) => f.id), stateHash: hash, markdown: lines.join("\\n"), stateSnapshot: state };
    }
    return { error: "unknown_tool", tool: name };
  };

  const toolNames = ["diag_state", "diag_health", "diag_invariants", "diag_actions", "diag_action", "diag_fault", "diag_repro_ticket"];
  window.__SCOUT__ = {
    appName: "my-ax-preview",
    previewRef: ref,
    tools: toolNames,
    callTool,
    registerInvariant: (def) => { customInvariants.push(def); },
    registerAction: (def) => { customActions.push(def); }
  };

  const registerHost = (host) => {
    if (!host) return;
    const tools = toolNames.map((n) => ({ name: n, description: "scout WebMCP tool " + n, inputSchema: { type: "object" }, execute: (a) => callTool(n, a || {}) }));
    try {
      if (typeof host.provideContext === "function") host.provideContext({ tools });
      else if (typeof host.registerTool === "function") tools.forEach((t) => host.registerTool(t));
    } catch {}
  };
  registerHost(document.modelContext);
  registerHost(navigator.modelContext);

  const isLocalHost = /^(localhost|127\\.0\\.0\\.1|::1)$/i.test(location.hostname);
  const autoReportEnabled = !isLocalHost && !/[?&](scout=silent|scout_sweep=1)(?:&|$)/.test(location.search);
  if (autoReportEnabled && rawOrigFetch) {
    const sentKeys = new Set();
    const storageKey = "myax:scout-sent:" + String(${shaJson}).slice(0, 12);
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) || "[]");
      if (Array.isArray(saved)) saved.forEach((k) => sentKeys.add(String(k)));
    } catch {}
    let watchTimer = null;
    let reporting = false;
    let clock = 0;
    let retryTicks = 0;
    let pauseUntil = 0;
    const reportKey = (item) => item.id === "no_storage_write_storm"
      ? item.id + ":" + String(item.detail || "").split("last key: ").pop().split(":")[0].slice(0, 48)
      : item.id + ":" + String(item.detail || "").slice(0, 80);
    const EVENT_CHECKS = ["zero_console_errors", "zero_failed_fetches"];
    // A new problem goes out at once. Its repeats follow as counts, further apart each time.
    const runProactiveWatchdog = async () => {
      watchTimer = null;
      if (reporting || document.visibilityState === "hidden") return;
      const steady = evaluateInvariants().filter((c) => !c.ok && c.severity === "high" && !EVENT_CHECKS.includes(c.id) && !sentKeys.has(reportKey(c)));
      const due = Array.from(problems.values()).filter((p) => p.unsent > 0 && clock >= p.nextAt);
      const batch = [
        ...steady.map((c) => ({ check: c, finding: { id: c.id, title: c.title, severity: c.severity, detail: c.detail, actual: c.actual, expected: c.expected } })),
        ...due.map((p) => ({ problem: p, finding: { id: p.id, title: p.title, severity: "high", detail: p.detail, count: p.unsent } })),
      ].slice(0, 10);
      if (batch.length === 0) return;
      reporting = true;
      const taken = batch.map((item) => {
        if (item.problem) item.problem.unsent -= item.finding.count;
        return item;
      });
      const sent = await rawOrigFetch("/api/scout/report", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          gitSha: ${shaJson},
          pathname: location.pathname,
          search: location.search,
          stateHash: hashState(getState()),
          findings: taken.map((item) => item.finding),
        }),
        keepalive: true,
      }).then((res) => res.ok || (res.status >= 400 && res.status < 500 && res.status !== 429), () => false);
      reporting = false;
      for (const item of taken) {
        if (item.problem && sent) {
          item.problem.nextAt = clock + Math.min(180, 3 * 2 ** item.problem.sends);
          item.problem.sends += 1;
        } else if (item.problem) {
          item.problem.unsent += item.finding.count;
        } else if (sent) {
          sentKeys.add(reportKey(item.check));
        }
      }
      if (!sent) {
        retryTicks = Math.min(15, retryTicks * 2 + 1);
        pauseUntil = clock + retryTicks;
        return;
      }
      retryTicks = 0;
      try { sessionStorage.setItem(storageKey, JSON.stringify(Array.from(sentKeys).slice(-40))); } catch {}
    };
    const scheduleWatchdog = (delayMs) => {
      if (watchTimer !== null || pauseUntil > clock) return;
      watchTimer = setTimeout(runProactiveWatchdog, delayMs);
    };
    window.addEventListener("error", () => scheduleWatchdog(3500));
    window.addEventListener("unhandledrejection", () => scheduleWatchdog(3500));
    setInterval(() => {
      clock += 1;
      if (document.visibilityState === "visible") scheduleWatchdog(250);
    }, 20000);
    setTimeout(() => scheduleWatchdog(250), 6000);
  }
})();
`;
}

export async function injectScoutIntoHtmlResponse(
  request: Request,
  response: Response,
  gitSha = "preview",
  authenticated = false,
): Promise<Response> {
  const url = new URL(request.url);
  if (!shouldInjectScout(request, authenticated)) {
    return response;
  }

  if (url.pathname === SCOUT_SCRIPT_PATH) {
    return new Response(renderScoutPreviewScript(url.host, gitSha), {
      status: 200,
      headers: {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/html")) {
    return response;
  }

  const tag = `<script type="module" src="${SCOUT_SCRIPT_PATH}"></script>`;
  if (typeof HTMLRewriter !== "undefined") {
    return new HTMLRewriter()
      .on("head", {
        element(el) {
          el.append(tag, { html: true });
        },
      })
      .transform(response);
  }

  const html = await response.text();
  const body = html.includes("</head>") ? html.replace("</head>", `${tag}</head>`) : `${tag}${html}`;
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(body, { status: response.status, headers });
}

export const scoutPreviewMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const url = new URL(c.req.url);
  const gitSha = c.env.CF_VERSION_METADATA?.id ?? "preview";
  if (url.pathname === SCOUT_SCRIPT_PATH) {
    if (!shouldInjectScout(c.req.raw, false)) {
      await next();
      return;
    }
    return new Response(renderScoutPreviewScript(url.host, gitSha), {
      status: 200,
      headers: {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  await next();
  const authenticated = Boolean(c.get("identity")?.email);
  if (c.res && shouldInjectScout(c.req.raw, authenticated)) {
    c.res = await injectScoutIntoHtmlResponse(c.req.raw, c.res, gitSha, authenticated);
  }
};
