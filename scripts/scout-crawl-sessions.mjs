import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

function argValue(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : "";
}

function hasFlag(flag) {
  return process.argv.includes(flag);
}

function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_PACKAGE_JSON,
    path.resolve(process.cwd(), "../scout/package.json"),
    path.resolve(process.cwd(), "package.json"),
    path.resolve(process.cwd(), "../do/package.json"),
  ].filter((p) => p && existsSync(p));

  for (const pkgPath of candidates) {
    try {
      return createRequire(pkgPath)("playwright");
    } catch {}
  }
  return null;
}

function resolveAccessToken(baseUrl) {
  const fromEnv = (process.env.SCOUT_CF_ACCESS_TOKEN || process.env.MYAX_VERIFY_TOKEN || "").trim();
  if (fromEnv) return fromEnv;
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(baseUrl)) return "";
  try {
    return execFileSync("cloudflared", ["access", "token", `-app=${baseUrl}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

function auditPageDom() {
  const isSrOnly = (el, s) => {
    if (el.classList.contains("sr-only")) return true;
    if (s.clip === "rect(0px, 0px, 0px, 0px)" || s.clipPath === "inset(50%)") return true;
    const r = el.getBoundingClientRect();
    return r.width <= 1 && r.height <= 1 && s.overflow === "hidden";
  };

  const isVisible = (el) => {
    const s = getComputedStyle(el);
    if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) < 0.05) return false;
    if (el.closest("[inert], [aria-hidden='true']")) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const describe = (el) => {
    const tag = el.tagName.toLowerCase();
    const tid = el.getAttribute("data-testid");
    if (tid) return `${tag}[data-testid="${tid}"]`;
    if (el.id) return `${tag}#${el.id}`;
    const cls =
      typeof el.className === "string" && el.className.trim()
        ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".")
        : "";
    return `${tag}${cls}`.slice(0, 64);
  };

  const accessibleName = (el) => {
    const aria = el.getAttribute("aria-label");
    if (aria && aria.trim()) return aria.trim();
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const parts = labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
        .filter(Boolean);
      if (parts.length > 0) return parts.join(" ");
    }
    if (el.id) {
      const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lbl?.textContent?.trim()) return lbl.textContent.trim();
    }
    const parentLabel = el.closest("label");
    if (parentLabel?.textContent?.trim()) return parentLabel.textContent.trim();
    const title = el.getAttribute("title");
    if (title && title.trim()) return title.trim();
    const imgAlt = el.querySelector("img[alt]")?.getAttribute("alt");
    if (imgAlt && imgAlt.trim()) return imgAlt.trim();
    return (el.textContent ?? "").trim();
  };

  const bugs = [];
  const seen = new Set();
  const addBug = (kind, key, detail) => {
    const dedup = `${kind}:${key}`;
    if (seen.has(dedup)) return;
    seen.add(dedup);
    bugs.push({ kind, key, detail });
  };

  const overflowPx = Math.round(document.documentElement.scrollWidth - window.innerWidth);
  if (overflowPx > 4) {
    addBug("layout_overflow", `${window.innerWidth}x${window.innerHeight}`, `Horizontal overflow +${overflowPx}px at ${window.innerWidth}x${window.innerHeight}`);
  }

  for (const img of Array.from(document.querySelectorAll("img"))) {
    if (!isVisible(img)) continue;
    const role = img.getAttribute("role");
    if (role !== "presentation" && role !== "none" && !img.hasAttribute("alt")) {
      addBug("a11y_image_alt", describe(img), `Visible <img> missing alt (${(img.getAttribute("src") || "").slice(0, 60)})`);
    }
    if (img.complete && img.naturalWidth === 0 && img.getAttribute("src")) {
      addBug("broken_image", (img.getAttribute("src") || "").slice(0, 80), `Broken <img> failed to load: ${(img.getAttribute("src") || "").slice(0, 80)}`);
    }
  }

  for (const el of Array.from(document.querySelectorAll("button, a[href], [role='button'], [role='link'], [role='tab']"))) {
    if (!isVisible(el)) continue;
    const s = getComputedStyle(el);
    if (isSrOnly(el, s)) continue;
    const name = accessibleName(el);
    if (!name) {
      addBug("a11y_unnamed_control", describe(el), `Interactive ${describe(el)} has no accessible name`);
    }
    const r = el.getBoundingClientRect();
    const isInlineLink = el.tagName === "A" && Boolean(el.closest("p, li, dd, blockquote, td, .markdown-body"));
    if (!isInlineLink && (r.width < 24 || r.height < 24)) {
      addBug(
        "a11y_target_size",
        `${describe(el)}:${(name || "").slice(0, 32)}`,
        `Control "${(name || describe(el)).slice(0, 40)}" (${describe(el)}) is ${Math.round(r.width)}x${Math.round(r.height)}px (< 24px)`,
      );
    }
  }

  for (const inp of Array.from(document.querySelectorAll("input:not([type='hidden']):not([type='submit']):not([type='button']):not([type='reset']), select, textarea"))) {
    if (!isVisible(inp)) continue;
    const s = getComputedStyle(inp);
    if (isSrOnly(inp, s)) continue;
    if (!accessibleName(inp)) {
      addBug("a11y_unlabeled_input", describe(inp), `Form control ${describe(inp)} missing label/aria-label`);
    }
  }

  const idCounts = new Map();
  for (const el of Array.from(document.querySelectorAll("[id]"))) {
    if (el.id) idCounts.set(el.id, (idCounts.get(el.id) || 0) + 1);
  }
  for (const [id, count] of idCounts.entries()) {
    if (count > 1) {
      addBug("a11y_duplicate_id", `#${id}`, `Duplicate DOM id #${id} (${count}x)`);
    }
  }

  const iframeCount = document.querySelectorAll("iframe").length;
  const mcpFrames = document.querySelectorAll("iframe[data-tool-widget-frame='mcp-app']").length;
  const decisions = document.querySelectorAll("[data-decision-widget]").length;

  return {
    bugs,
    meta: {
      title: document.title,
      iframeCount,
      mcpFrames,
      decisions,
      overflowPx,
    },
  };
}

async function measureIdleMutations(page, durationMs = 700) {
  return page.evaluate(
    (ms) =>
      new Promise((resolve) => {
        let count = 0;
        const culprits = new Map();
        const mo = new MutationObserver((records) => {
          count += records.length;
          for (const rec of records) {
            const t = rec.target;
            const label =
              t && t.nodeType === 1
                ? `${t.tagName.toLowerCase()}${t.id ? "#" + t.id : ""}:${rec.type}${rec.attributeName ? ":" + rec.attributeName : ""}`
                : rec.type;
            culprits.set(label, (culprits.get(label) || 0) + 1);
          }
        });
        mo.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
        setTimeout(() => {
          mo.disconnect();
          const rate = Math.round((count * 1000) / ms);
          const top = Array.from(culprits.entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, 3)
            .map(([k, v]) => `${v}x ${k}`)
            .join(", ");
          resolve({ count, rate, top });
        }, ms);
      }),
    durationMs,
  );
}

async function fetchRealSessions(baseUrl, token) {
  const headers = token ? { "cf-access-token": token } : {};
  const res = await fetch(`${baseUrl}/api/sessions`, { headers });
  if (!res.ok) {
    throw new Error(`GET /api/sessions failed: HTTP ${res.status}`);
  }
  const body = await res.json();
  const list = body?.result?.sessions;
  if (!Array.isArray(list)) {
    throw new Error("GET /api/sessions did not return result.sessions array");
  }
  return list;
}

async function createScopedContext(browser, baseOrigin, token, viewport) {
  const context = await browser.newContext({ viewport });
  if (token) {
    await context.route("**/*", async (route) => {
      const req = route.request();
      try {
        const reqOrigin = new URL(req.url()).origin;
        if (reqOrigin === baseOrigin) {
          await route.continue({
            headers: {
              ...req.headers(),
              "cf-access-token": token,
              "cf-access-jwt-assertion": token,
            },
          });
          return;
        }
      } catch {}
      await route.continue();
    });
  }
  return context;
}

function recordIssue(issueMap, bug, sessionLabel) {
  const sig = `${bug.kind}::${bug.key}`;
  const existing = issueMap.get(sig);
  if (existing) {
    if (!existing.sessions.includes(sessionLabel)) {
      existing.sessions.push(sessionLabel);
    }
    return;
  }
  issueMap.set(sig, {
    kind: bug.kind,
    key: bug.key,
    detail: bug.detail,
    severity: bug.severity || "medium",
    sessions: [sessionLabel],
  });
}

async function auditSessionPage(page, baseUrl, baseOrigin, session, issueMap, sandboxCspBlocks) {
  const label = `${session.id.slice(0, 8)} (${(session.name || "Untitled").slice(0, 36)})`;
  const pageErrors = [];
  const consoleErrors = [];
  const failedSameOrigin = [];

  const onPageError = (err) => pageErrors.push(err.message);
  const onConsole = (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  };
  const onResponse = (res) => {
    if (res.status() < 400) return;
    try {
      const u = new URL(res.url());
      if (u.origin === baseOrigin) {
        failedSameOrigin.push(`${res.request().method()} ${u.pathname} -> ${res.status()}`);
      }
    } catch {}
  };

  page.on("pageerror", onPageError);
  page.on("console", onConsole);
  page.on("response", onResponse);

  try {
    const url = `${baseUrl}/?session=${encodeURIComponent(session.id)}&scout_sweep=1`;
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25_000 });
    await page.waitForSelector(".grok-composer", { timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(1_400);

    for (const pe of pageErrors) {
      recordIssue(issueMap, { kind: "pageerror", key: pe.slice(0, 120), detail: pe, severity: "high" }, label);
    }

    for (const ce of consoleErrors) {
      const normalized = ce.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, "<uuid>").slice(0, 140);
      if (/WebSocket connection to .* Unexpected response code: 302/i.test(ce)) continue;
      if (/Loading the script .*__scout\/auto\.js.*Content Security Policy/i.test(ce)) continue;
      if (/violates the following Content Security Policy directive: "(connect-src 'none'|img-src data:)"/i.test(ce)) {
        sandboxCspBlocks.push({ session: label, detail: ce.slice(0, 180) });
        continue;
      }
      recordIssue(issueMap, { kind: "console_error", key: normalized, detail: ce.slice(0, 240), severity: "high" }, label);
    }

    for (const fail of failedSameOrigin) {
      const normalized = fail.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, "<uuid>");
      recordIssue(issueMap, { kind: "http_error", key: normalized, detail: fail, severity: "high" }, label);
    }

    const domAudit = await page.evaluate(auditPageDom);
    for (const b of domAudit.bugs) {
      const sev = b.kind.startsWith("broken_") || b.kind === "layout_overflow" || b.kind === "a11y_unnamed_control" || b.kind === "a11y_unlabeled_input" ? "high" : "medium";
      recordIssue(issueMap, { ...b, severity: sev }, label);
    }

    const scoutInvariants = await page
      .evaluate(async () => {
        if (!window.__SCOUT__ || typeof window.__SCOUT__.callTool !== "function") return null;
        return window.__SCOUT__.callTool("diag_invariants");
      })
      .catch(() => null);

    if (scoutInvariants && Array.isArray(scoutInvariants.checks)) {
      for (const chk of scoutInvariants.checks) {
        if (chk.ok) continue;
        if (chk.id === "zero_failed_fetches" && /\/api\/version/.test(String(chk.detail || ""))) continue;
        recordIssue(
          issueMap,
          {
            kind: `invariant_${chk.id}`,
            key: String(chk.detail || chk.id).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, "<uuid>").slice(0, 120),
            detail: `${chk.id}: ${chk.detail}`,
            severity: chk.severity === "high" ? "high" : "medium",
          },
          label,
        );
      }
    }

    const mut = await measureIdleMutations(page, 650).catch(() => ({ count: 0, rate: 0, top: "" }));
    if (mut.rate > 120) {
      recordIssue(
        issueMap,
        {
          kind: "idle_mutation_storm",
          key: mut.top || "dom",
          detail: `Idle DOM mutation storm: ${mut.rate} mut/s (${mut.top})`,
          severity: "high",
        },
        label,
      );
    }

    return { id: session.id, name: session.name, ok: true, meta: domAudit.meta };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    recordIssue(issueMap, { kind: "crawl_error", key: msg.slice(0, 120), detail: msg, severity: "high" }, label);
    return { id: session.id, name: session.name, ok: false, error: msg };
  } finally {
    page.off("pageerror", onPageError);
    page.off("console", onConsole);
    page.off("response", onResponse);
  }
}

async function auditGlobalUiStates(browser, baseUrl, baseOrigin, token, primarySession, issueMap) {
  const ctx = await createScopedContext(browser, baseOrigin, token, { width: 1440, height: 900 });
  const page = await ctx.newPage();
  const stateErrors = [];
  page.on("pageerror", (e) => stateErrors.push(e.message));

  try {
    await page.goto(`${baseUrl}/?session=${encodeURIComponent(primarySession.id)}&scout_sweep=1`, {
      waitUntil: "domcontentloaded",
      timeout: 25_000,
    });
    await page.waitForSelector(".grok-composer", { timeout: 15_000 });
    await page.waitForTimeout(1_200);

    const checkVisibleDialogs = async () =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll("dialog[open], [role='dialog']")).filter((d) => {
          const s = getComputedStyle(d);
          if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) < 0.05) return false;
          if (d.hasAttribute("inert") || d.getAttribute("aria-hidden") === "true" || d.closest("[inert], [aria-hidden='true']")) return false;
          const r = d.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        }).map((d) => d.id || d.getAttribute("aria-label") || d.className.slice(0, 40)),
      );

    const preDialogs = await checkVisibleDialogs();
    const settingsBtn = page.locator("#settings-button").first();
    if ((await settingsBtn.count()) > 0 && (await settingsBtn.isVisible())) {
      await settingsBtn.click();
      await page.waitForTimeout(600);
      const settingsDom = await page.evaluate(auditPageDom);
      for (const b of settingsDom.bugs) {
        recordIssue(issueMap, { ...b, severity: b.kind === "layout_overflow" || b.kind === "a11y_unnamed_control" ? "high" : "medium" }, "state:settings-open");
      }
      const tabs = page.locator("#settings-panel [role='tab'], #settings-panel button[data-tab], [role='dialog'] [role='tab']");
      const tabCount = Math.min(await tabs.count(), 10);
      for (let i = 0; i < tabCount; i++) {
        const t = tabs.nth(i);
        if (await t.isVisible().catch(() => false)) {
          const tName = ((await t.textContent().catch(() => "")) || `tab-${i}`).trim().slice(0, 24);
          await t.click().catch(() => {});
          await page.waitForTimeout(350);
          const tabDom = await page.evaluate(auditPageDom);
          for (const b of tabDom.bugs) {
            recordIssue(issueMap, { ...b, severity: b.kind === "layout_overflow" || b.kind === "a11y_unnamed_control" ? "high" : "medium" }, `state:settings-tab:${tName}`);
          }
        }
      }
      await page.keyboard.press("Escape");
      await page.waitForTimeout(450);
      const postDialogs = await checkVisibleDialogs();
      if (postDialogs.length > preDialogs.length) {
        recordIssue(
          issueMap,
          {
            kind: "dialog_symmetry",
            key: `#settings-button:${postDialogs.join(",")}`,
            detail: `Closing Settings with Escape left visible dialog(s): ${postDialogs.join(", ")} (before: ${preDialogs.length}, after: ${postDialogs.length})`,
            severity: "high",
          },
          "state:settings-close",
        );
      }
    }

    const canvasBtn = page.locator("button[aria-label='Toggle canvas'], button[data-artifacts-toggle]").first();
    if ((await canvasBtn.count()) > 0 && (await canvasBtn.isVisible())) {
      await canvasBtn.click();
      await page.waitForTimeout(600);
      const canvasDom = await page.evaluate(auditPageDom);
      for (const b of canvasDom.bugs) {
        recordIssue(issueMap, { ...b, severity: b.kind === "layout_overflow" || b.kind === "a11y_unnamed_control" ? "high" : "medium" }, "state:canvas-open");
      }
      await canvasBtn.click();
      await page.waitForTimeout(300);
    }

    await page.keyboard.press("Meta+k").catch(() => {});
    await page.waitForTimeout(350);
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(250);

    await page.goto(`${baseUrl}/new?prompt=Audit%E2%80%8B%20link&model=sonnet&scout_sweep=1`, {
      waitUntil: "domcontentloaded",
      timeout: 25_000,
    });
    await page.waitForSelector(".grok-composer", { timeout: 15_000 });
    await page.waitForTimeout(800);
    const promptLinkDom = await page.evaluate(auditPageDom);
    for (const b of promptLinkDom.bugs) {
      recordIssue(issueMap, { ...b, severity: b.kind === "layout_overflow" || b.kind === "a11y_unnamed_control" ? "high" : "medium" }, "state:prompt-link");
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${baseUrl}/?session=${encodeURIComponent(primarySession.id)}&scout_sweep=1`, {
      waitUntil: "domcontentloaded",
      timeout: 25_000,
    });
    await page.waitForSelector(".grok-composer", { timeout: 15_000 });
    await page.waitForTimeout(1_000);
    const mobileDom = await page.evaluate(auditPageDom);
    for (const b of mobileDom.bugs) {
      recordIssue(issueMap, { ...b, severity: b.kind === "layout_overflow" || b.kind === "a11y_unnamed_control" ? "high" : "medium" }, "state:mobile-390x844");
    }

    for (const pe of stateErrors) {
      recordIssue(issueMap, { kind: "pageerror", key: pe.slice(0, 120), detail: pe, severity: "high" }, "state:global-walk");
    }
  } finally {
    await ctx.close();
  }
}

async function main() {
  const rawUrl = argValue("--url") || process.env.SCOUT_SMOKE_URL || "";
  if (!rawUrl) {
    console.error("Usage: node scripts/scout-crawl-sessions.mjs --url https://your-host [--concurrency 4] [--limit N] [--out /tmp/report.json] [--strict]");
    process.exit(2);
  }
  const baseUrl = rawUrl.replace(/\/+$/, "");
  const baseOrigin = new URL(baseUrl).origin;
  const concurrency = Math.max(1, Math.min(8, Number(argValue("--concurrency") || "4")));
  const limit = Number(argValue("--limit") || "0");
  const outPath = argValue("--out") || "/tmp/scout-crawl-report.json";
  const strict = hasFlag("--strict");

  const pw = loadPlaywright();
  if (!pw) {
    console.error("Playwright not found.");
    process.exit(2);
  }

  const token = resolveAccessToken(baseUrl);
  const allSessions = await fetchRealSessions(baseUrl, token);
  const targetSessions = limit > 0 ? allSessions.slice(0, limit) : allSessions;

  console.log(`[scout-crawl] target=${baseUrl} real_sessions=${allSessions.length} crawling=${targetSessions.length} concurrency=${concurrency}`);

  const startedAt = Date.now();
  const browser = await pw.chromium.launch({ headless: true });
  const issueMap = new Map();
  const sandboxCspBlocks = [];
  const results = [];

  try {
    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, targetSessions.length || 1) }, async () => {
      const ctx = await createScopedContext(browser, baseOrigin, token, { width: 1440, height: 900 });
      const page = await ctx.newPage();
      try {
        while (cursor < targetSessions.length) {
          const idx = cursor++;
          const session = targetSessions[idx];
          const r = await auditSessionPage(page, baseUrl, baseOrigin, session, issueMap, sandboxCspBlocks);
          results.push(r);
          if ((results.length % 10 === 0) || results.length === targetSessions.length) {
            console.log(`[scout-crawl] progress ${results.length}/${targetSessions.length} sessions | unique_issues=${issueMap.size}`);
          }
        }
      } finally {
        await ctx.close();
      }
    });
    await Promise.all(workers);

    if (targetSessions.length > 0) {
      await auditGlobalUiStates(browser, baseUrl, baseOrigin, token, targetSessions[0], issueMap);
    }
  } finally {
    await browser.close();
  }

  const issues = Array.from(issueMap.values()).sort((a, b) => {
    const rank = (s) => (s === "high" ? 2 : 1);
    return rank(b.severity) - rank(a.severity) || b.sessions.length - a.sessions.length;
  });

  const elapsedMs = Date.now() - startedAt;
  const report = {
    baseUrl,
    crawledAt: new Date().toISOString(),
    elapsedMs,
    totalRealSessions: allSessions.length,
    crawledSessions: results.length,
    uniqueIssues: issues.length,
    highCount: issues.filter((i) => i.severity === "high").length,
    mediumCount: issues.filter((i) => i.severity === "medium").length,
    sandboxCspBlocksCount: sandboxCspBlocks.length,
    issues,
  };

  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(report, null, 2));

  console.log(`\n=== SCOUT CRAWL SUMMARY (${(elapsedMs / 1000).toFixed(1)}s) ===`);
  console.log(`Crawled ${results.length}/${allSessions.length} real sessions + global UI states | unique_issues=${issues.length} (high=${report.highCount}, medium=${report.mediumCount}, sandbox_csp_blocks=${sandboxCspBlocks.length})`);
  for (const iss of issues) {
    const sampleSessions = iss.sessions.slice(0, 3).join(", ");
    const more = iss.sessions.length > 3 ? ` (+${iss.sessions.length - 3} more)` : "";
    console.log(`  [${iss.severity.toUpperCase()}] ${iss.kind} (${iss.sessions.length}x): ${iss.detail}`);
    console.log(`    where: ${sampleSessions}${more}`);
  }
  console.log(`Report written: ${outPath}`);

  if (strict && issues.length > 0) {
    process.exit(1);
  }
}

await main();
