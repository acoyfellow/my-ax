import assert from "node:assert/strict";

const playwrightPath = process.env.PLAYWRIGHT_MODULE || "playwright";
const { chromium } = await import(playwrightPath);
const baseUrl = process.env.MY_AX_URL || "http://127.0.0.1:8798";

const NOW = new Date().toISOString();
const MOCK_SESSIONS = [
  { id: "11111111-1111-4111-8111-111111111111", name: "Pinned Alpha", engine: "pi", pinned: 1, pin_rank: 1, pin_size: "1x1", updated_at: NOW, status: "active" },
  { id: "22222222-2222-4222-8222-222222222222", name: "Pinned Beta", engine: "pi", pinned: 1, pin_rank: 2, pin_size: "2x2", updated_at: NOW, status: "active" },
  { id: "33333333-3333-4333-8333-333333333333", name: "Parent Row", engine: "pi", pinned: 0, updated_at: NOW, status: "active" },
  { id: "44444444-4444-4444-8444-444444444444", name: "Child Row", engine: "pi", pinned: 0, parent_session_id: "33333333-3333-4333-8333-333333333333", updated_at: NOW, status: "active" },
  { id: "55555555-5555-4555-8555-555555555555", name: "Solo Row", engine: "pi", pinned: 0, updated_at: NOW, status: "active" },
];

const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();

  await page.route("**/api/sessions**", async (route) => {
    const url = route.request().url();
    if (/\/api\/sessions(\?|$)/.test(url)) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, result: { sessions: MOCK_SESSIONS } }),
      });
    }
    return route.continue();
  });

  await page.route("**/api/pi/chats/*/live", async (route) => {
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, result: { busy: false, model: "m", entries: [], partial: null, tools: [], queued: 0 } }),
    });
  });

  await page.addInitScript(() => {
    window.__switches = [];
    window.addEventListener("my-ax:switch-session", (event) => {
      window.__switches.push(event.detail?.id ?? null);
    });
  });

  await page.goto(`${baseUrl}/?s=11111111-1111-4111-8111-111111111111`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('textarea[aria-label="Message"]', { timeout: 20000 });
  await page.evaluate(() => window.dispatchEvent(new Event("my-ax:sessions-open")));
  await page.waitForSelector('.session-row[data-session-id="55555555-5555-4555-8555-555555555555"]', { timeout: 15000 });

  const soloRow = page.locator('.session-row[data-session-id="55555555-5555-4555-8555-555555555555"]').first();
  const parentRow = page.locator('.session-row[data-session-id="33333333-3333-4333-8333-333333333333"]').first();
  const betaTile = page.locator('.session-tile[data-session-id="22222222-2222-4222-8222-222222222222"]').first();

  const cursors = await page.evaluate(() => ({
    row: getComputedStyle(document.querySelector('.session-row[data-session-id="55555555-5555-4555-8555-555555555555"]')).cursor,
    tile: getComputedStyle(document.querySelector('.session-tile[data-session-id="22222222-2222-4222-8222-222222222222"]')).cursor,
  }));
  assert.equal(cursors.row, "pointer");
  assert.equal(cursors.tile, "pointer");

  const resetSwitches = () => page.evaluate(() => { window.__switches = []; });
  const getSwitches = () => page.evaluate(() => window.__switches.slice());

  const soloBox = await soloRow.boundingBox();
  assert.ok(soloBox && soloBox.height >= 36);

  await resetSwitches();
  await page.mouse.click(soloBox.x + soloBox.width * 0.4, soloBox.y + 2);
  assert.deepEqual(await getSwitches(), ["55555555-5555-4555-8555-555555555555"], "top padding edge should switch once");

  const parentBox = await parentRow.boundingBox();
  assert.ok(parentBox);
  await resetSwitches();
  await page.mouse.click(parentBox.x + parentBox.width * 0.35, parentBox.y + parentBox.height - 2);
  assert.deepEqual(await getSwitches(), ["33333333-3333-4333-8333-333333333333"], "bottom padding edge should switch once");

  const statusBox = await soloRow.locator(".session-row__status").boundingBox();
  assert.ok(statusBox);
  await resetSwitches();
  await page.mouse.click(statusBox.x + statusBox.width / 2, statusBox.y + statusBox.height / 2);
  assert.deepEqual(await getSwitches(), ["55555555-5555-4555-8555-555555555555"], "left status dot should switch once");

  await resetSwitches();
  await page.mouse.click(parentBox.x + parentBox.width - 70, parentBox.y + parentBox.height / 2);
  assert.deepEqual(await getSwitches(), ["33333333-3333-4333-8333-333333333333"], "right empty area should switch once");

  const tileBox = await betaTile.boundingBox();
  assert.ok(tileBox);
  await resetSwitches();
  await page.mouse.click(tileBox.x + 6, tileBox.y + 3);
  assert.deepEqual(await getSwitches(), ["22222222-2222-4222-8222-222222222222"], "pinned tile top-left padding should switch once");

  await resetSwitches();
  const toggleBtn = parentRow.locator(".session-tree-toggle");
  const expandedBefore = await toggleBtn.getAttribute("aria-expanded");
  await toggleBtn.click();
  const expandedAfter = await toggleBtn.getAttribute("aria-expanded");
  assert.notEqual(expandedAfter, expandedBefore, "tree toggle should flip aria-expanded");
  assert.deepEqual(await getSwitches(), [], "tree toggle must not trigger conversation switch");

  await resetSwitches();
  await soloRow.hover();
  await soloRow.locator(".session-row__more").click();
  await page.waitForSelector('.session-row[data-session-id="55555555-5555-4555-8555-555555555555"] .session-menu');
  assert.deepEqual(await getSwitches(), [], "more actions button must not trigger conversation switch");

  await page.keyboard.press("Escape");
  await resetSwitches();
  const soloMain = soloRow.locator(".session-row__main");
  await soloMain.focus();
  await page.keyboard.press("Enter");
  assert.deepEqual(await getSwitches(), ["55555555-5555-4555-8555-555555555555"], "Enter on main should switch once");

  await resetSwitches();
  const parentMain = parentRow.locator(".session-row__main");
  await parentMain.focus();
  await page.keyboard.press(" ");
  assert.deepEqual(await getSwitches(), ["33333333-3333-4333-8333-333333333333"], "Space on main should switch once");

  const assertVerticalAlignment = async (label) => {
    const deltas = await page.evaluate(() => {
      return [...document.querySelectorAll(".session-row[data-session-id]")].map((row) => {
        const st = row.querySelector(".session-row__status")?.getBoundingClientRect();
        const title = row.querySelector(".session-row__title")?.getBoundingClientRect();
        const stCenter = st ? st.y + st.height / 2 : 0;
        const titleCenter = title ? title.y + title.height / 2 : 0;
        return {
          id: row.getAttribute("data-session-id"),
          pinned: row.classList.contains("session-tile"),
          bentoRows: row.getAttribute("data-bento-rows"),
          deltaPx: +(stCenter - titleCenter).toFixed(2),
        };
      });
    });
    assert.ok(deltas.length >= 4, `${label}: expected rows to measure`);
    for (const row of deltas) {
      assert.ok(
        Math.abs(row.deltaPx) <= 1,
        `${label}: expected |statusCenterY - titleCenterY| <= 1px for ${JSON.stringify(row)}`,
      );
    }
    return deltas;
  };

  const desktopDeltas = await assertVerticalAlignment("desktop");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.dispatchEvent(new Event("my-ax:sessions-open")));
  await page.waitForTimeout(250);
  const mobileDeltas = await assertVerticalAlignment("mobile");

  console.log("✓ session-row-hit-browser: all hit-area, control-isolation, keyboard, and <=1px vertical alignment checks passed", {
    desktopMaxDeltaPx: Math.max(...desktopDeltas.map((d) => Math.abs(d.deltaPx))),
    mobileMaxDeltaPx: Math.max(...mobileDeltas.map((d) => Math.abs(d.deltaPx))),
  });
} finally {
  await browser.close();
}
