import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import type { AppEnv } from "../app-env";
import { MY_AX_DESIGN_SKILL_MD, registerBrandRoutes, renderBrandPageHtml } from "./brand";

describe("GET /brand page", () => {
  it("renders Settings modal light/dark warm-stone tokens, rules, skill, and brand marks", () => {
    const html = renderBrandPageHtml("testnonce123", "light");
    assert.ok(html.includes('<html lang="en" class="light">'));
    assert.ok(html.includes("--s-canvas: #f3f1ed"));
    assert.ok(html.includes("--s-canvas: #151413"));
    assert.ok(html.includes("/static/brand/wordmark.svg"));
    assert.ok(html.includes("/static/brand/wordmark-dark.svg"));
    assert.ok(html.includes('nonce="testnonce123"'));
    assert.ok(html.includes("Settings modal anatomy"));
    assert.ok(html.includes("Design rules"));
    assert.ok(html.includes("My AX design skill"));
    assert.ok(html.includes("/brand/skill.md"));
    assert.ok(html.includes('"Inter"'));
    assert.ok(html.includes("Obel Mono"));
    assert.ok(html.includes("/static/fonts/inter-latin-wght.woff2"));
    assert.ok(html.includes("/static/fonts/obel-mono-vf.woff2"));
    assert.ok(!html.includes("Mozilla Headline"));
    assert.ok(!html.includes("JetBrains Mono"));
    assert.ok(!html.includes("Google Sans"));
    assert.ok(!html.includes("—"));
  });

  it("shows every archive pigment, a readable dark mark, and valid control fonts", () => {
    const html = renderBrandPageHtml("testnonce123", "dark");
    for (const hex of ["#C85A17", "#D49A29", "#8A847C", "#4A2B18", "#555A3A", "#E2D7C3", "#E65100"]) {
      assert.ok(html.includes(`data-copy="${hex}"`), `missing ${hex}`);
    }
    assert.ok(html.includes('src="/static/brand/cloudflare-ax-dark.svg"'));
    assert.doesNotMatch(html, /font: \d+ [^;]*\binherit;/, "inherit is invalid inside a font shorthand with other values");
  });

  it("supports dark initial theme class", () => {
    const html = renderBrandPageHtml("darknonce", "dark");
    assert.ok(html.includes('<html lang="en" class="dark">'));
  });

  it("serves raw markdown at GET /brand/skill.md", async () => {
    const app = new Hono<AppEnv>();
    registerBrandRoutes(app);
    const res = await app.request("http://localhost/brand/skill.md");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "text/markdown; charset=utf-8");
    const body = await res.text();
    assert.equal(body, MY_AX_DESIGN_SKILL_MD);
    assert.ok(body.includes("name: my-ax-design"));
    assert.ok(body.includes("Inter"));
    assert.ok(body.includes("Obel Mono"));
  });
});
