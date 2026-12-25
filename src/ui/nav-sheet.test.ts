import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sheetCloses, sheetOffset } from "./nav-sheet";

const shell = readFileSync(new URL("./AppShell.svelte", import.meta.url), "utf8");
const sheet = readFileSync(new URL("./NavSheet.svelte", import.meta.url), "utf8");

test("the sheet follows a pull down and barely moves up", () => {
  assert.equal(sheetOffset(80), 80);
  assert.equal(sheetOffset(-20), -4);
  assert.equal(sheetOffset(-900), -14);
});

test("a long pull or a flick closes it, a nudge does not", () => {
  assert.equal(sheetCloses(120, 900, 240), true);
  assert.equal(sheetCloses(50, 60, 240), true);
  assert.equal(sheetCloses(50, 900, 240), false);
  assert.equal(sheetCloses(10, 5, 240), false);
  assert.equal(sheetCloses(-14, 5, 240), false);
});

test("everything a phone's app bar hides is still in the sheet", () => {
  const phone = shell.slice(shell.indexOf("@media (max-width: 559px)"), shell.indexOf("@media (max-width: 359px)"));
  assert.match(phone, /\.appbar-desk, \.appbar-pip, \.appbar-tools \{ display: none; \}/);
  assert.match(shell, /<span class="appbar-tools">[\s\S]*data-agent-settings-trigger[\s\S]*id="settings-button"/);
  assert.match(shell, /<NavSheet hasSession=\{Boolean\(sessionState\.id\)\}/);
  for (const row of ["my-ax:desk-open", "choose(onAgentSettings)", "choose(onSettings)", "[data-app-popout]"]) assert.ok(sheet.includes(row), row);
});

test("phone app bar buttons are full-size touch targets", () => {
  const phone = shell.slice(shell.indexOf("@media (max-width: 559px)"), shell.indexOf("@media (max-width: 359px)"));
  assert.match(phone, /width: 44px; height: 44px/);
});
