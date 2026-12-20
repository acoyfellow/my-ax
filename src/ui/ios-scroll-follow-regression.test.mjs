#!/usr/bin/env node
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

let chromium = null;
try {
  ({ chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright"));
} catch {}

if (!chromium) {
  console.log("skip: playwright not resolvable in this environment");
  process.exit(0);
}

const { build } = await import("esbuild");
const here = dirname(fileURLToPath(import.meta.url));
const entry = resolve(here, "scroll-follow.ts");

const bundled = await build({
  entryPoints: [entry],
  bundle: true,
  write: false,
  format: "iife",
  globalName: "ScrollFollowMod",
  platform: "browser",
});
const bundleCode = bundled.outputFiles[0].text;

const browser = await chromium.launch();
try {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  await page.setContent(`<!doctype html>
    <html>
      <head>
        <style>
          html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; }
          #log { height: 700px; overflow-y: auto; -webkit-overflow-scrolling: touch; }
          .msg { padding: 14px 16px; border-bottom: 1px solid #ddd; font: 15px/1.5 sans-serif; }
        </style>
      </head>
      <body>
        <div id="log"></div>
      </body>
    </html>`);
  await page.addScriptTag({ content: bundleCode });

  const result = await page.evaluate(async () => {
    const log = document.getElementById("log");
    for (let i = 0; i < 30; i++) {
      const div = document.createElement("div");
      div.className = "msg";
      div.textContent = `Message ${i} — initial transcript content`;
      log.appendChild(div);
    }

    const states = [];
    const follower = window.ScrollFollowMod.createScrollFollower(log, (s) => states.push({ ...s }));
    const overflowAnchorWhileActive = getComputedStyle(log).overflowAnchor;
    follower.snapToBottom();

    const waitFrames = (n) =>
      new Promise((resolveWait) => {
        let count = 0;
        const step = () => {
          count++;
          if (count >= n) resolveWait();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });

    const streamBox = document.createElement("div");
    streamBox.className = "msg";
    log.appendChild(streamBox);

    let streamChunks = 0;
    const streamTimer = setInterval(() => {
      streamChunks++;
      const p = document.createElement("p");
      p.textContent = `Streaming chunk ${streamChunks} — live agent response tokens arriving quickly.`;
      streamBox.appendChild(p);
      follower.followIfPinned();
    }, 16);

    await waitFrames(10);
    const pinnedBottomGap = log.scrollHeight - log.clientHeight - log.scrollTop;
    const pinnedFollowing = follower.following();

    const mkTouch = (y) => new Touch({ identifier: 1, target: log, clientX: 195, clientY: y });
    log.dispatchEvent(new TouchEvent("touchstart", { touches: [mkTouch(400)], changedTouches: [mkTouch(400)], bubbles: true }));
    const touchingDuringHold = follower.touching();

    const topAtTouchStart = log.scrollTop;
    await waitFrames(6);
    const topAfterMutationsWhileHolding = log.scrollTop;

    log.dispatchEvent(new TouchEvent("touchmove", { touches: [mkTouch(414)], changedTouches: [mkTouch(414)], bubbles: true }));
    log.scrollTop = Math.max(0, log.scrollTop - 160);
    log.dispatchEvent(new Event("scroll"));
    log.dispatchEvent(new TouchEvent("touchend", { touches: [], changedTouches: [mkTouch(414)], bubbles: true }));

    const followingAfterDragUp = follower.following();
    const topAfterDragUp = log.scrollTop;

    await waitFrames(15);
    const topAfterContinuedStreaming = log.scrollTop;
    const followingAfterContinuedStreaming = follower.following();

    clearInterval(streamTimer);

    follower.pin();
    await waitFrames(4);
    const followingAfterPin = follower.following();
    const gapAfterPin = log.scrollHeight - log.clientHeight - log.scrollTop;

    log.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, bubbles: true }));
    const followingAfterWheelUp = follower.following();

    log.scrollTop = 120;
    log.dispatchEvent(new Event("scroll"));
    const sentMsg = document.createElement("div");
    sentMsg.className = "msg";
    sentMsg.textContent = "User sent a message while detached";
    log.appendChild(sentMsg);
    follower.pin({ settleMs: 450 });
    await waitFrames(3);
    const followingAfterDetachedSubmit = follower.following();
    const gapAfterDetachedSubmit = log.scrollHeight - log.clientHeight - log.scrollTop;

    follower.pin({ settleMs: 600 });
    log.innerHTML = "";
    await waitFrames(2);
    for (let i = 0; i < 40; i++) {
      const div = document.createElement("div");
      div.className = "msg";
      div.textContent = `Switched conversation message ${i}`;
      log.appendChild(div);
    }
    follower.snapToBottom({ settleMs: 600 });
    await waitFrames(3);
    const lateWidget = document.createElement("div");
    lateWidget.className = "msg";
    lateWidget.style.height = "260px";
    lateWidget.textContent = "Late settled markdown image/widget";
    log.appendChild(lateWidget);
    await waitFrames(3);
    const followingAfterSwitchLoad = follower.following();
    const gapAfterSwitchLoad = log.scrollHeight - log.clientHeight - log.scrollTop;
    const scrollTopAfterSwitchLoad = log.scrollTop;

    follower.dispose();
    const overflowAnchorAfterDispose = log.style.overflowAnchor;
    return {
      overflowAnchorWhileActive,
      overflowAnchorAfterDispose,
      pinnedBottomGap,
      pinnedFollowing,
      touchingDuringHold,
      topAtTouchStart,
      topAfterMutationsWhileHolding,
      followingAfterDragUp,
      topAfterDragUp,
      topAfterContinuedStreaming,
      followingAfterContinuedStreaming,
      followingAfterPin,
      gapAfterPin,
      followingAfterWheelUp,
      followingAfterDetachedSubmit,
      gapAfterDetachedSubmit,
      followingAfterSwitchLoad,
      gapAfterSwitchLoad,
      scrollTopAfterSwitchLoad,
    };
  });

  assert.equal(result.overflowAnchorWhileActive, "none", "disables native overflow-anchor while scrollFollower is active");
  assert.equal(result.overflowAnchorAfterDispose, "", "restores overflow-anchor on dispose");
  assert.equal(result.pinnedFollowing, true, "follows live stream initially");
  assert.ok(result.pinnedBottomGap <= 80, `stays near bottom while following (gap=${result.pinnedBottomGap})`);
  assert.equal(result.touchingDuringHold, true, "tracks active touch");
  assert.equal(
    result.topAfterMutationsWhileHolding,
    result.topAtTouchStart,
    "never yanks scrollTop while finger is touching the glass",
  );
  assert.equal(result.followingAfterDragUp, false, "releases immediately on upward touch drag");
  assert.equal(
    result.topAfterContinuedStreaming,
    result.topAfterDragUp,
    "continued streaming never yanks user back down after release",
  );
  assert.equal(result.followingAfterContinuedStreaming, false, "stays unpinned while streaming continues");
  assert.equal(result.followingAfterPin, true, "explicit pin re-engages follow");
  assert.ok(result.gapAfterPin <= 2, `explicit pin lands cleanly at bottom (gap=${result.gapAfterPin})`);
  assert.equal(result.followingAfterWheelUp, false, "wheel up releases follow immediately");
  assert.equal(result.followingAfterDetachedSubmit, true, "submitting while detached immediately re-glues to bottom");
  assert.ok(result.gapAfterDetachedSubmit <= 2, `detached submit lands at bottom (gap=${result.gapAfterDetachedSubmit})`);
  assert.equal(result.followingAfterSwitchLoad, true, "switching into a long conversation stays pinned at latest bottom message");
  assert.ok(result.scrollTopAfterSwitchLoad > 500, `switched conversation does not land at top (scrollTop=${result.scrollTopAfterSwitchLoad})`);
  assert.ok(result.gapAfterSwitchLoad <= 2, `switched conversation settles cleanly at bottom after late widget (gap=${result.gapAfterSwitchLoad})`);
  console.log("✓ ios-scroll-follow-regression: mobile touch, anti-fight streaming, pin, and wheel-up verified");
} finally {
  await browser.close();
}
