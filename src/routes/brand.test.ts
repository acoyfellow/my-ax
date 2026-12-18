import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { renderBrandPageHtml } from "./brand";

describe("GET /brand page", () => {
  it("renders Settings modal light/dark warm-stone tokens, interactive controls, and brand marks", () => {
    const html = renderBrandPageHtml("testnonce123", "light");
    assert.ok(html.includes('<html lang="en" class="light">'));
    assert.ok(html.includes("--s-canvas: #f3f1ec"));
    assert.ok(html.includes("--s-canvas: #151514"));
    assert.ok(html.includes("/static/brand/wordmark.svg"));
    assert.ok(html.includes("/static/brand/wordmark-dark.svg"));
    assert.ok(html.includes('nonce="testnonce123"'));
    assert.ok(html.includes("Settings Modal Anatomy"));
  });

  it("supports dark initial theme class", () => {
    const html = renderBrandPageHtml("darknonce", "dark");
    assert.ok(html.includes('<html lang="en" class="dark">'));
  });
});
