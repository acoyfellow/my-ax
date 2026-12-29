import assert from "node:assert/strict";
import test from "node:test";
import { bloodtermCard, isBloodtermCard } from "./bloodterm-card";
import { BROWSER_ENGINES, browserCard, browserEngineOf, browserUrlOf, DEFAULT_BROWSER_URL, firefoxScreenSrc, withBrowserEngine } from "./browser-engine";
import { addCanvasCard, parseCanvasBoard, serializeCanvasBoard, type CanvasCard } from "./canvas-board";

const reload = (card: CanvasCard) => parseCanvasBoard(serializeCanvasBoard(addCanvasCard({ cards: [] }, card)).json).cards[0];
const placed: CanvasCard = { ...browserCard(), url: "https://a.dev/x", size: { cols: 3, rows: 7, full: false }, pinned: true };

test("a new browser card is on Chromium, also after the board is saved before it started", () => {
  assert.deepEqual(BROWSER_ENGINES.map((engine) => engine.id), ["chromium", "firefox", "bloodterm"]);
  assert.equal(browserEngineOf(browserCard()), "chromium");
  assert.equal(browserEngineOf(reload(browserCard())), "chromium");
});

test("cards saved before the switcher keep their engine", () => {
  const size = placed.size;
  assert.equal(browserEngineOf(reload({ id: "a", kind: "browser", title: "Live", liveSessionId: "live-1", size })), "chromium");
  assert.equal(browserEngineOf(reload({ id: "b", kind: "browser", title: "Browser", computerId: "browser", size })), "firefox");
  assert.equal(browserEngineOf(reload(bloodtermCard())), "bloodterm");
  assert.equal(browserEngineOf(reload({ id: "c", kind: "browser", title: "Replay", recordingId: "rec", size })), null);
  assert.equal(browserEngineOf({ id: "d", kind: "embed", title: "Page", url: "https://a.dev/", size }), null);
});

test("every switch keeps the card's place and carries nothing over from the old engine", () => {
  for (const from of BROWSER_ENGINES) {
    for (const to of BROWSER_ENGINES) {
      const start = withBrowserEngine(placed, from.id, "https://a.dev/x", "live-1");
      const card = reload(withBrowserEngine(start, to.id, "https://b.dev/", to.id === "chromium" ? "live-2" : undefined));
      const step = `${from.id} to ${to.id}`;
      assert.equal(browserEngineOf(card), to.id, step);
      assert.deepEqual([card.id, card.size, card.pinned], [placed.id, placed.size, true], step);
      assert.equal(card.liveSessionId, to.id === "chromium" ? "live-2" : undefined, step);
      assert.equal(card.computerId, to.id === "firefox" ? "browser" : undefined, step);
      if (to.id === "bloodterm") assert.ok(isBloodtermCard(card), step);
      else assert.equal(card.url, "https://b.dev/", step);
    }
  }
});

test("a title the owner chose survives a switch", () => {
  assert.equal(withBrowserEngine({ ...placed, title: "Docs" }, "bloodterm", "https://a.dev/").title, "Docs");
  assert.equal(withBrowserEngine(placed, "bloodterm", "https://a.dev/").title, "Bloodterm");
});

test("the page comes from the address bar, then the card, then the default", () => {
  assert.equal(browserUrlOf(placed, "b.dev"), "https://b.dev/");
  assert.equal(browserUrlOf(placed, "javascript:alert(1)"), "https://a.dev/x");
  assert.equal(browserUrlOf(bloodtermCard()), DEFAULT_BROWSER_URL);
});

test("the Firefox screen address carries only a web address", () => {
  assert.equal(firefoxScreenSrc("browser", "https://a.dev/?q=1&r=2"), "/api/computers/browser/screen/?mode=browser&url=https%3A%2F%2Fa.dev%2F%3Fq%3D1%26r%3D2");
  for (const url of [undefined, "", "javascript:alert(1)", "file:///etc/passwd"]) {
    assert.equal(firefoxScreenSrc("browser", url), "/api/computers/browser/screen/?mode=browser");
  }
});
