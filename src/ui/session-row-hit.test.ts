import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ROW_SWITCH_IGNORE_SELECTOR, shouldIgnoreRowSwitchTarget } from "./session-row-hit";

function fakeElement(matchedSelectors: readonly string[]) {
  const matched = new Set(matchedSelectors);
  return {
    closest(selector: string) {
      const tokens = selector.split(",").map((part) => part.trim());
      return tokens.some((token) => matched.has(token)) ? this : null;
    },
  };
}

test("shouldIgnoreRowSwitchTarget allows full row/tile surface, padding, status dot, and title clicks", () => {
  assert.equal(shouldIgnoreRowSwitchTarget(null), false);
  assert.equal(shouldIgnoreRowSwitchTarget(fakeElement([]) as unknown as EventTarget), false);
  assert.equal(shouldIgnoreRowSwitchTarget(fakeElement([".session-row"]) as unknown as EventTarget), false);
  assert.equal(shouldIgnoreRowSwitchTarget(fakeElement([".session-tile"]) as unknown as EventTarget), false);
  assert.equal(shouldIgnoreRowSwitchTarget(fakeElement([".session-row__status"]) as unknown as EventTarget), false);
  assert.equal(shouldIgnoreRowSwitchTarget(fakeElement([".session-row__main"]) as unknown as EventTarget), false);
  const textNodeInTitle = { parentElement: fakeElement([".session-row__title"]) };
  assert.equal(shouldIgnoreRowSwitchTarget(textNodeInTitle as unknown as EventTarget), false);
});

test("shouldIgnoreRowSwitchTarget ignores nested interactive controls and menus", () => {
  for (const token of [
    "button",
    "a",
    "input",
    "textarea",
    "select",
    "[data-resize-handle]",
    "[data-bento-handle]",
    "[data-no-row-switch]",
    ".session-menu",
  ]) {
    assert.ok(ROW_SWITCH_IGNORE_SELECTOR.includes(token), `selector should include ${token}`);
    assert.equal(shouldIgnoreRowSwitchTarget(fakeElement([token]) as unknown as EventTarget), true);
    const textNodeInControl = { parentElement: fakeElement([token]) };
    assert.equal(shouldIgnoreRowSwitchTarget(textNodeInControl as unknown as EventTarget), true);
  }
});

test("Sessions.svelte attaches click and prefetch on outer row/tile without double-firing on inner main", () => {
  const sessions = readFileSync(new URL("./Sessions.svelte", import.meta.url), "utf8");
  const css = readFileSync(new URL("../styles/app.css", import.meta.url), "utf8");

  const rowStart = sessions.indexOf('<svelte:element\n          this={pinnedGroup ? "li" : "div"}');
  assert.ok(rowStart > 0);
  const statusStart = sessions.indexOf('<span class="session-row__status"', rowStart);
  const mainStart = sessions.indexOf('<div\n            class="session-row__main"', statusStart);
  const titleStart = sessions.indexOf('<span class="session-row__title">', mainStart);

  const outerHeader = sessions.slice(rowStart, statusStart);
  const mainHeader = sessions.slice(mainStart, titleStart);

  assert.match(outerHeader, /onpointerdown=\{\(e\) => onRowPointerPrefetch\(e, row\)\}/);
  assert.match(outerHeader, /ontouchstart=\{\(e\) => onRowPointerPrefetch\(e, row\)\}/);
  assert.match(outerHeader, /onclick=\{\(e\) => onRowClick\(e, row\)\}/);

  assert.doesNotMatch(mainHeader, /onclick=/);
  assert.doesNotMatch(mainHeader, /onpointerdown=/);
  assert.doesNotMatch(mainHeader, /ontouchstart=/);
  assert.match(mainHeader, /tabindex="0"/);
  assert.match(mainHeader, /role="button"/);
  assert.match(mainHeader, /aria-label=\{unread \? `Switch to \$\{title\}, unread` : `Switch to \$\{title\}`\}/);
  assert.match(mainHeader, /onkeydown=/);

  assert.match(css, /\.session-row,\s*\.session-tile\s*\{[\s\S]*cursor:\s*pointer;/);
  assert.match(css, /\.session-tile \.session-row__main\s*\{[\s\S]*align-self:\s*stretch;/);
  assert.match(sessions, /:global\(\.session-row__main\) \{[^}]*align-self:\s*center;[^}]*height:\s*auto;/);
  assert.match(sessions, /:global\(\.session-tile \.session-row__status\) \{[^}]*top:\s*12px;/);
});

test("every conversation row in the list shows its time, on phones and while hovered, and a long name gives way to it", () => {
  const style = readFileSync(new URL("./Sessions.svelte", import.meta.url), "utf8").split("<style")[1];
  const hiding = [...style.matchAll(/([^{}]*\.session-row__meta[^{}]*)\{([^{}]*)\}/g)]
    .filter(([, , body]) => /visibility:\s*hidden|display:\s*none|opacity:\s*0\b/.test(body))
    .flatMap(([, selectors]) => selectors.split(/,\s*(?=:global)/))
    .filter((selector) => !/:global\(\.session-tile\b/.test(selector));
  assert.deepEqual(hiding, []);
  assert.match(style, /:global\(\.session-row__meta\) \{[^}]*flex:\s*none;/);
});
