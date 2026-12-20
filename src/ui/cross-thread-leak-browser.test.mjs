import assert from "node:assert/strict";

const BASE = process.env.MY_AX_URL ?? "http://127.0.0.1:18793";
const PLAYWRIGHT_MODULE = process.env.PLAYWRIGHT_MODULE ?? "playwright";
const { chromium } = await import(PLAYWRIGHT_MODULE);

const SESSION_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SESSION_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SENTINEL_A = "UNIQUE_CONVO_A_SENTINEL_MSG_9482";
const SENTINEL_B = "EXISTING_CONVO_B_HISTORY_MSG_1107";
const LATE_FRAME_A = "LATE_CLOSING_SOCKET_LEAK_7741";
const NOW = new Date().toISOString();

const SNAPSHOT_A = {
  engine: "pi",
  busy: false,
  model: "openai/gpt-5.4",
  entries: [
    { id: 1, kind: "pi.user", model: [{ role: "user", content: [{ type: "text", text: "Initial A question" }] }] },
    { id: 2, kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "text", text: "Initial A answer" }] }] },
  ],
  partial: null,
  tools: [],
  queued: 0,
  entryTimes: { "1": Date.now() - 20_000, "2": Date.now() - 18_000 },
  olderCount: 0,
};

const SNAPSHOT_B = {
  engine: "pi",
  busy: false,
  model: "openai/gpt-5.4",
  entries: [
    { id: 1, kind: "pi.user", model: [{ role: "user", content: [{ type: "text", text: SENTINEL_B }] }] },
    { id: 2, kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "text", text: "Existing B answer" }] }] },
  ],
  partial: null,
  tools: [],
  queued: 0,
  entryTimes: { "1": Date.now() - 10_000, "2": Date.now() - 8_000 },
  olderCount: 0,
};

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.addInitScript(({ sessionA, sessionB, snapA, snapB, lateA }) => {
    if (sessionStorage.getItem("my-ax-start-fresh-once") !== "1") {
      sessionStorage.setItem("my-ax-session-id", sessionA);
      localStorage.setItem("my-ax-session-id", sessionA);
      localStorage.setItem(`my-ax-engine:${sessionA}`, "pi");
      localStorage.setItem(`my-ax-engine:${sessionB}`, "pi");
      localStorage.setItem(`my-ax-pi-snapshot:${sessionB}`, JSON.stringify(snapB));
      localStorage.setItem("my-ax-pi-snapshot-index", JSON.stringify([sessionB]));
    }
    window.__wsLog = [];
    window.__wsInstances = {};
    const NativeWS = window.WebSocket;
    class FakeWebSocket extends EventTarget {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      constructor(url) {
        super();
        this.url = String(url);
        this.readyState = FakeWebSocket.CONNECTING;
        this.onopen = null;
        this.onmessage = null;
        this.onclose = null;
        this.onerror = null;
        const sid = this.url.split("/").pop();
        window.__wsInstances[sid] = this;
        setTimeout(() => {
          if (this.readyState === FakeWebSocket.CLOSED) return;
          this.readyState = FakeWebSocket.OPEN;
          const openEv = new Event("open");
          if (this.onopen) this.onopen(openEv);
          else this.dispatchEvent(openEv);
          const view = sid === sessionB ? snapB : snapA;
          const delay = sid === sessionB ? 180 : 15;
          setTimeout(() => {
            if (this.readyState !== FakeWebSocket.OPEN) return;
            const msgEv = new MessageEvent("message", {
              data: JSON.stringify({ type: "pi_snapshot", view }),
            });
            if (this.onmessage) this.onmessage(msgEv);
            else this.dispatchEvent(msgEv);
          }, delay);
        }, 10);
      }
      send(raw) {
        window.__wsLog.push({ url: this.url, raw });
      }
      close() {
        const sid = this.url.split("/").pop();
        if (sid === sessionA) {
          const lateEv = new MessageEvent("message", {
            data: JSON.stringify({
              type: "pi_events",
              events: [
                {
                  type: "entry_appended",
                  entry: {
                    id: 99,
                    kind: "pi.user",
                    model: [{ role: "user", content: [{ type: "text", text: lateA }] }],
                  },
                },
              ],
            }),
          });
          setTimeout(() => {
            if (this.onmessage) this.onmessage(lateEv);
            else this.dispatchEvent(lateEv);
          }, 25);
        }
        this.readyState = FakeWebSocket.CLOSED;
      }
    }
    window.__nativeWS = NativeWS;
    window.WebSocket = FakeWebSocket;
  }, { sessionA: SESSION_A, sessionB: SESSION_B, snapA: SNAPSHOT_A, snapB: SNAPSHOT_B, lateA: LATE_FRAME_A });

  await page.route("**/api/sessions*", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/sessions") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          result: {
            sessions: [
              { id: SESSION_A, name: "Convo A", engine: "pi", pinned: 0, updated_at: NOW, status: "active" },
              { id: SESSION_B, name: "Convo B", engine: "pi", pinned: 0, updated_at: NOW, status: "active" },
            ],
            nextCursor: null,
          },
        }),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, result: {} }) });
  });

  await page.route("**/api/pi/chats/*/live", async (route) => {
    const isB = route.request().url().includes(SESSION_B);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, result: isB ? SNAPSHOT_B : SNAPSHOT_A }),
    });
  });

  await page.route("**/api/decisions/pending*", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, result: { decision: null } }) });
  });

  await page.goto(`${BASE}/?session=${SESSION_A}`, { waitUntil: "domcontentloaded" });
  const composer = page.locator('textarea[aria-label="Message"]');
  await composer.waitFor({ state: "visible", timeout: 25_000 });
  await page.waitForFunction(() => document.body.innerText.includes("Initial A answer"), null, { timeout: 15_000 });

  await composer.fill(SENTINEL_A);
  await composer.press("Enter");
  await page.waitForFunction((text) => document.body.innerText.includes(text), SENTINEL_A, { timeout: 5_000 });

  await page.locator(`.session-row[data-session-id="${SESSION_B}"]`).click();

  await page.waitForFunction((text) => document.body.innerText.includes(text), SENTINEL_B, { timeout: 5_000 });

  const immediateTextB = await page.evaluate(() => document.body.innerText);
  assert.equal(immediateTextB.includes(SENTINEL_A), false, "Convo A optimistic message leaked into cached Convo B immediately on switch");

  await page.waitForTimeout(350);
  const settledTextB = await page.evaluate(() => document.body.innerText);
  assert.equal(settledTextB.includes(SENTINEL_B), true, "Convo B history should remain visible after live snapshot");
  assert.equal(settledTextB.includes(SENTINEL_A), false, "Convo A optimistic message leaked into Convo B after live pi_snapshot");
  assert.equal(settledTextB.includes(LATE_FRAME_A), false, "Delayed frame from closing Convo A socket leaked into Convo B");

  await page.locator(`.session-row[data-session-id="${SESSION_A}"]`).click();
  await page.waitForFunction(() => document.body.innerText.includes("Initial A answer"), null, { timeout: 5_000 });

  await composer.fill(SENTINEL_A);
  await composer.press("Enter");
  await page.waitForFunction((text) => document.body.innerText.includes(text), SENTINEL_A, { timeout: 5_000 });

  await page.evaluate(() => {
    sessionStorage.setItem("my-ax-pending-first-message", "STALE_PENDING_FIRST");
    sessionStorage.setItem("my-ax-pending-first-session", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  });

  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 15_000 }),
    page.locator('button[aria-label="New conversation"], button[title*="New conversation"]').first().click(),
  ]);
  await composer.waitFor({ state: "visible", timeout: 20_000 });
  await page.waitForTimeout(200);

  const newChatState = await page.evaluate((sentinel) => ({
    hasSentinel: document.body.innerText.includes(sentinel),
    hasStaleFirst: document.body.innerText.includes("STALE_PENDING_FIRST"),
    pendingMsg: sessionStorage.getItem("my-ax-pending-first-message"),
    pendingSession: sessionStorage.getItem("my-ax-pending-first-session"),
  }), SENTINEL_A);
  assert.equal(newChatState.hasSentinel, false, "Convo A message leaked into brand-new Convo C");
  assert.equal(newChatState.hasStaleFirst, false, "Stale pending first message leaked into Convo C");
  assert.equal(newChatState.pendingMsg, null, "New chat must clear my-ax-pending-first-message");
  assert.equal(newChatState.pendingSession, null, "New chat must clear my-ax-pending-first-session");
  assert.deepEqual(pageErrors, [], "Expected zero uncaught page errors");

  console.log("✓ cross-thread-leak-browser: send in A -> switch to cached B / late A frame / new chat C all leaked 0 messages");
} finally {
  await browser.close();
}
