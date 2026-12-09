import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();

test("Layout.tsx catches every ServiceWorker registration.update() promise rejection", () => {
  const layout = readFileSync(path.join(root, "src/views/Layout.tsx"), "utf8");
  const uncaughtUpdates = layout.match(/r\.update\(\)(?!\.catch)/g) ?? [];
  assert.equal(uncaughtUpdates.length, 0);
  const caughtUpdates = layout.match(/r\.update\(\)\.catch\(/g) ?? [];
  assert.ok(caughtUpdates.length >= 3);
});

test("Sessions.svelte prevents occlusion of .session-tree-toggle and keeps WCAG 24px target height", () => {
  const sessions = readFileSync(path.join(root, "src/ui/Sessions.svelte"), "utf8");
  assert.match(sessions, /session-row\[data-has-children="1"\]:not\(\.session-tile\)\)\s*\{\s*padding-right:\s*32px;/);
  assert.match(sessions, /\.session-tree-toggle\s*\{[^}]*min-height:\s*24px;/);
  assert.match(sessions, /\.session-group-toggle\s*\{[^}]*min-height:\s*24px;/);
});

test("Settings.svelte labels model search input and meets WCAG touch target floor", () => {
  const settings = readFileSync(path.join(root, "src/ui/Settings.svelte"), "utf8");
  assert.match(settings, /placeholder="Search models"\s+aria-label="Search models"/);
  assert.match(settings, /github\.com\/acoyfellow\/my-ax[\s\S]{0,200}min-h-6/);
});

test("artifacts preview route serves a clean 200 fallback when inline=1 and artifact is deleted", () => {
  const artifacts = readFileSync(path.join(root, "src/routes/artifacts.ts"), "utf8");
  assert.match(artifacts, /if \(lookup\.status === "missing"\)[\s\S]{0,250}c\.req\.query\("inline"\) === "1"/);
  assert.match(artifacts, /Artifact no longer available\./);
});

test("pi-engine live route returns a full empty PiSnapshot for owned non-pi sessions without 404 noise", () => {
  const piRoutes = readFileSync(path.join(root, "src/pi-engine/routes.ts"), "utf8");
  assert.match(piRoutes, /SELECT id, engine FROM sessions WHERE id = \? AND owner_email = \?/);
  assert.match(piRoutes, /if \(row\.engine !== "pi"\)[\s\S]{0,260}tools:\s*\[\][\s\S]{0,160}entryTimes:\s*\{\}/);
  const transcript = readFileSync(path.join(root, "src/ui/pi-transcript.ts"), "utf8");
  assert.match(transcript, /for \(const tool of snapshot\.tools \?\? \[\]\)/);
});

test("session tile resize handle and overflow menu meet WCAG 24px target size", () => {
  const sessions = readFileSync(path.join(root, "src/ui/Sessions.svelte"), "utf8");
  assert.match(sessions, /\.session-row__more\)\s*\{[^}]*width:\s*24px;\s*height:\s*24px;/);
  assert.match(sessions, /\.bento-handle--corner\)\s*\{[^}]*width:\s*24px;\s*height:\s*24px;/);
});

test("pi-chat websocket route authorizes any owned session so legacy think sessions never hit 404 reconnect loops", () => {
  const index = readFileSync(path.join(root, "src/index.tsx"), "utf8");
  const match = index.match(/app\.get\("\/agents\/pi-chat\/:id"[\s\S]{0,500}/);
  assert.ok(match, "expected /agents/pi-chat/:id route");
  assert.doesNotMatch(match[0], /AND engine = 'pi'/);
});

test("Chat.svelte hides the branch-off fork button on retired think sessions so users never hit 410", () => {
  const chat = readFileSync(path.join(root, "src/ui/Chat.svelte"), "utf8");
  assert.match(chat, /\{#if sessionState\.engine === "pi"\}\s*<button[^>]*onclick=\{\(\) => forkFromMessage\(m\)\}/);
});
