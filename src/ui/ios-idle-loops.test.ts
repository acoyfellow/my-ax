import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { recordingAvailable } from "./tool-result-widgets";

const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

test("a browser recording is checked once per page, however often the chat re-renders", async () => {
  let calls = 0;
  const load = (async () => { calls += 1; return new Response("{}", { status: 200 }); }) as typeof fetch;
  const href = `/api/browser/recordings/${crypto.randomUUID()}`;
  const results = await Promise.all(Array.from({ length: 50 }, () => recordingAvailable(href, load)));
  assert.equal(calls, 1);
  assert.ok(results.every(Boolean));
});

test("a missing recording is remembered as missing", async () => {
  let calls = 0;
  const load = (async () => { calls += 1; return new Response("{}", { status: 502 }); }) as typeof fetch;
  const href = `/api/browser/recordings/${crypto.randomUUID()}`;
  assert.equal(await recordingAvailable(href, load), false);
  assert.equal(await recordingAvailable(href, load), false);
  assert.equal(calls, 1);
});

test("the replay check runs from a derived href, not from every new result object", () => {
  const widget = read("./ToolResultWidget.svelte");
  assert.match(widget, /let recordingHref = \$derived\(/);
  assert.match(widget, /recordingAvailable\(href\)/);
  assert.doesNotMatch(widget, /fetch\(href/);
});

test("opening a chat warms only a few recent chats, when the phone is idle and visible", () => {
  const chat = read("./Chat.svelte");
  const sessions = read("./Sessions.svelte");
  assert.match(chat, /const PREFETCH_CHAT_LIMIT = 8;/);
  assert.match(chat, /whenIdle\(\(\) => void prefetchRecentChats\(\)\)/);
  assert.match(chat, /document\.visibilityState !== "visible"\) return;/);
  assert.doesNotMatch(chat, /setTimeout\(\(\) => void prefetchRecentChats\(\), 1500\)/);
  assert.match(chat, /if \(!cleanTitle\) void refreshActiveSessionTitle\(id\);/);
  assert.match(chat, /deferredSwitchMetaTimer = setTimeout\(/);
  assert.match(chat, /my-ax:prefetch-session/);
  assert.match(sessions, /animate:flipRow=\{\{ duration: 160 \}\}/);
  assert.match(sessions, /easing: cubicOut/);
  assert.match(sessions, /prefers-reduced-motion: reduce/);
  assert.match(sessions, /onpointerdown=\{\(e\) => onRowPointerPrefetch\(e, row\)\}/);
  assert.match(sessions, /ontouchstart=\{\(e\) => onRowPointerPrefetch\(e, row\)\}/);
  assert.match(sessions, /detail: \{ id, title: knownTitle \}/);
});

test("the viewport debug probe only runs while debug is on", () => {
  const app = read("./BetaApp.svelte");
  assert.match(app, /if \(!on\) return;\n\s*measure\(\);\n\s*id = setInterval\(measure, 500\);/);
  assert.match(app, /sync\(startOn\);/);
});

test("hovering a session row preloads and revalidates stale caches with a subtle syncing bar", () => {
  const chat = read("./Chat.svelte");
  const sessions = read("./Sessions.svelte");
  assert.match(sessions, /onpointerenter=\{\(e\) => onRowHoverPrefetch\(e, row\)\}/);
  assert.match(sessions, /onfocusin=\{\(e\) => onRowPointerPrefetch\(e, row\)\}/);
  assert.match(sessions, /event\.pointerType === "touch"/);
  assert.match(chat, /const PREFETCH_STALE_MS = 10_000;/);
  assert.match(chat, /if \(piTranscript\) \{ setThreadSyncing\(true\); fetchLiveSnapshot\(id\); \}/);
  assert.match(chat, /data-thread-syncing="1"/);
  assert.match(chat, /@media \(prefers-reduced-motion: reduce\)/);
});
