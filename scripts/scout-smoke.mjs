import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import path from "node:path";

function argValue(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : "";
}

function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_PACKAGE_JSON,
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
  const fromEnv = (process.env.MYAX_VERIFY_TOKEN || "").trim();
  if (fromEnv) return fromEnv;
  try {
    return execFileSync("cloudflared", ["access", "token", `-app=${baseUrl}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

async function main() {
  const rawUrl = argValue("--url") || process.env.SCOUT_SMOKE_URL || "";
  if (!rawUrl) {
    console.error("Usage: node scripts/scout-smoke.mjs --url https://your-host");
    process.exit(2);
  }

  const baseUrl = rawUrl.replace(/\/+$/, "");
  const pw = loadPlaywright();
  if (!pw) {
    console.log("[scout-smoke] playwright not found — skipping browser invariant sweep");
    process.exit(0);
  }

  const token = resolveAccessToken(baseUrl);
  const extraHTTPHeaders = token ? { "cf-access-token": token } : {};

  const browser = await pw.chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    extraHTTPHeaders,
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  try {
    const targetUrl = `${baseUrl}/?scout_sweep=1`;
    await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 25_000 });
    await page.waitForFunction(() => Boolean(window.__SCOUT__), null, { timeout: 15_000 });
    await page.waitForSelector(".grok-composer", { timeout: 15_000 });
    await page.waitForTimeout(1_500);

    const chatAudit = await page.evaluate(async () => {
      const invariants = await window.__SCOUT__.callTool("diag_invariants");
      const health = await window.__SCOUT__.callTool("diag_health");
      const ticket = await window.__SCOUT__.callTool("diag_repro_ticket");
      return { invariants, health, ticket };
    });

    const drawerToggle = page.locator("button[aria-label='Toggle canvas'], button[data-artifacts-toggle]").first();
    let drawerAudit = null;
    if ((await drawerToggle.count()) > 0) {
      await drawerToggle.click().catch(() => {});
      await page.waitForTimeout(600);
      drawerAudit = await page.evaluate(async () => window.__SCOUT__.callTool("diag_invariants"));
    }

    const combinedChecks = [
      ...(chatAudit.invariants?.checks || []),
      ...((drawerAudit?.checks || []).filter((c) => !c.ok)),
    ];
    const highFailures = combinedChecks.filter((c) => !c.ok && c.severity === "high");
    const nonHighFailures = combinedChecks.filter((c) => !c.ok && c.severity !== "high");

    console.log(
      `[scout-smoke] ${baseUrl} | passed=${chatAudit.invariants?.passedCount ?? 0} high_fail=${highFailures.length} warn=${nonHighFailures.length} page_errors=${pageErrors.length}`,
    );
    for (const w of nonHighFailures) {
      console.log(`  warn [${w.id}] (${w.severity}): ${w.detail}`);
    }

    if (highFailures.length > 0 || pageErrors.length > 0) {
      console.error("[scout-smoke] FAILED high-severity frontend invariants:");
      for (const f of highFailures) {
        console.error(`  FAIL [${f.id}]: ${f.detail}`);
      }
      for (const pe of pageErrors) {
        console.error(`  PAGEERROR: ${pe}`);
      }
      if (chatAudit.ticket?.markdown) {
        console.error("\n" + chatAudit.ticket.markdown);
      }
      process.exit(1);
    }
  } finally {
    await browser.close();
  }
}

await main();
