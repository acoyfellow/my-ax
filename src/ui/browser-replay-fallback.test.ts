import assert from "node:assert/strict";
import test from "node:test";
import { browserReplayRecordingHref, resolveToolResultWidget } from "./tool-result-widgets";

const browserRun = (extra: Record<string, unknown> = {}) => ({
  kind: "browser-run",
  status: "done",
  url: "https://example.com",
  title: "Example",
  textPreview: "hello",
  recorded: true,
  recordingFormat: "rrweb",
  note: "recorded",
  ...extra,
});

test("a browser run with screenshot only renders no replay iframe", () => {
  const widget = resolveToolResultWidget(browserRun({
    screenshotSrc: "/api/artifacts/00000000-0000-4000-8000-000000000000",
  }), "browser_open");
  assert.equal(widget.kind, "browser-run");
  assert.equal(widget.replaySrc, undefined);
  assert.ok(widget.screenshotSrc);
});

test("a browser run with a registered replay keeps both sources", () => {
  const widget = resolveToolResultWidget(browserRun({
    replayUrl: "/browser/replay/abc123",
    screenshotSrc: "/api/artifacts/00000000-0000-4000-8000-000000000000",
  }), "browser_open");
  assert.equal(widget.kind, "browser-run");
  assert.equal(widget.replaySrc, "/browser/replay/abc123?embed=1");
  assert.ok(widget.screenshotSrc);
});

test("an external replay url is never embedded", () => {
  const widget = resolveToolResultWidget(browserRun({
    replayUrl: "https://evil.example/replay/abc123",
    screenshotSrc: "/api/artifacts/00000000-0000-4000-8000-000000000000",
  }), "browser_open");
  assert.equal(widget.kind, "browser-run");
  assert.equal(widget.replaySrc, undefined);
  assert.ok(widget.screenshotSrc);
});

test("recording href maps an internal replay to the recordings API", () => {
  assert.equal(browserReplayRecordingHref("/browser/replay/abc123?embed=1"), "/api/browser/recordings/abc123");
  assert.equal(browserReplayRecordingHref("/browser/replay/abc123"), "/api/browser/recordings/abc123");
  assert.equal(browserReplayRecordingHref("https://evil.example/replay/abc123"), undefined);
  assert.equal(browserReplayRecordingHref(undefined), undefined);
});
test("browser-run widget preserves engine, elapsedMs, and strictly allowlists live.browser.run URLs", () => {
  const safe = resolveToolResultWidget(browserRun({
    engine: "kitesurf",
    elapsedMs: 412,
    liveViewUrl: "https://live.browser.run/?mode=tab&wss=abc",
    screenshotSrc: "/api/artifacts/00000000-0000-4000-8000-000000000000",
  }), "browser_open");
  assert.equal(safe.kind, "browser-run");
  assert.equal(safe.engine, "kitesurf");
  assert.equal(safe.elapsedMs, 412);
  assert.equal(safe.liveViewUrl, "https://live.browser.run/?mode=tab&wss=abc");

  const unsafe = resolveToolResultWidget(browserRun({
    engine: "chromium",
    liveViewUrl: "https://evil.example/?mode=tab",
  }), "browser_open");
  assert.equal(unsafe.kind, "browser-run");
  assert.equal(unsafe.liveViewUrl, undefined);
});
