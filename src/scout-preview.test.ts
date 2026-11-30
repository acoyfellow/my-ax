import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SCOUT_SCRIPT_PATH,
  injectScoutIntoHtmlResponse,
  isScoutPreviewHost,
  renderScoutPreviewScript,
} from "./scout-preview";

describe("scout preview auto-injector", () => {
  it("refuses production hosts and enables on PR preview and localhost hosts", () => {
    assert.equal(isScoutPreviewHost("my-ax.example.com"), false);
    assert.equal(isScoutPreviewHost("app.example.dev"), false);
    assert.equal(isScoutPreviewHost("pr-479.example.dev"), true);
    assert.equal(isScoutPreviewHost("preview.example.dev"), true);
    assert.equal(isScoutPreviewHost("localhost"), true);
    assert.equal(isScoutPreviewHost("app.example.dev", "?scout=1"), true);
  });

  it("leaves production HTML untouched and injects /__scout/auto.js only on preview HTML", async () => {
    const html = "<!doctype html><html><head><title>App</title></head><body>ok</body></html>";

    const prod = await injectScoutIntoHtmlResponse(
      new Request("https://app.example.dev/"),
      new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } }),
    );
    assert.equal(await prod.text(), html);

    const preview = await injectScoutIntoHtmlResponse(
      new Request("https://pr-479.example.dev/"),
      new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } }),
    );
    assert.match(await preview.text(), new RegExp(`<script type="module" src="${SCOUT_SCRIPT_PATH}"></script>`));

    const jsonApi = await injectScoutIntoHtmlResponse(
      new Request("https://pr-479.example.dev/api/health"),
      Response.json({ ok: true }),
    );
    assert.equal(await jsonApi.text(), '{"ok":true}');
  });

  it("serves the self-contained scout preview bundle with my-ax invariants", async () => {
    const res = await injectScoutIntoHtmlResponse(
      new Request(`https://pr-479.example.dev${SCOUT_SCRIPT_PATH}`),
      new Response("Not Found", { status: 404 }),
      "6dd4f0e2",
    );
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /application\/javascript/);
    const body = await res.text();
    assert.match(body, /window\.__SCOUT__/);
    assert.match(body, /no_stuck_running_timer/);
    assert.match(body, /no_occluded_controls/);
    assert.match(body, /zero_failed_fetches/);
    assert.match(renderScoutPreviewScript("pr-479.example.dev", "6dd4f0e2"), /diag_fault/);
  });
});
