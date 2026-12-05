import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildComputerBrowserCommand,
  isBrowserOnlyComputer,
  normalizeBrowserUrl,
  parseComputerBrowserAction,
  VOXL_COMMAND,
} from "./computer-browser";

describe("computer-browser", () => {
  it("normalizes localhost and bare domain URLs while rejecting unsafe schemes", () => {
    assert.equal(normalizeBrowserUrl("localhost:3000"), "http://localhost:3000/");
    assert.equal(normalizeBrowserUrl("127.0.0.1:8787/test"), "http://127.0.0.1:8787/test");
    assert.equal(normalizeBrowserUrl("cloudflare.com/docs"), "https://cloudflare.com/docs");
    assert.equal(normalizeBrowserUrl("https://my.ax.example"), "https://my.ax.example/");
    assert.throws(() => normalizeBrowserUrl("javascript:alert(1)"));
    assert.throws(() => normalizeBrowserUrl("file:///etc/passwd"));
    assert.throws(() => normalizeBrowserUrl(""));
  });

  it("parses browser actions and builds safe shell commands", () => {
    const open = parseComputerBrowserAction({ action: "open", url: "example.com/a'b" });
    assert.deepEqual(open, { action: "open", url: "https://example.com/a'b" });
    const cmd = buildComputerBrowserCommand(open);
    assert.ok(cmd.includes("firefox --new-tab 'https://example.com/a'\\''b'"));
    assert.ok(cmd.includes("firefox --kiosk --width 1280 --height 800 'https://example.com/a'\\''b'"));

    assert.ok(buildComputerBrowserCommand(parseComputerBrowserAction({ action: "back" })).includes("alt+Left"));
    assert.ok(buildComputerBrowserCommand(parseComputerBrowserAction({ action: "forward" })).includes("alt+Right"));
    assert.ok(buildComputerBrowserCommand(parseComputerBrowserAction({ action: "reload" })).includes("ctrl+r"));
    assert.ok(buildComputerBrowserCommand(parseComputerBrowserAction({ action: "new_tab" })).includes("ctrl+t"));
  });

  it("disables voxl dynamic resize so multi-viewer streams never ping-pong Xvfb", () => {
    assert.ok(VOXL_COMMAND.includes("--enable-resize=false"));
    assert.ok(!VOXL_COMMAND.includes("--enable-resize=true"));
  });

  it("identifies dedicated browser containers even on subresource paths without mode query", () => {
    assert.equal(isBrowserOnlyComputer("browser"), true);
    assert.equal(isBrowserOnlyComputer("browser-1234"), true);
    assert.equal(isBrowserOnlyComputer("desk"), false);
    assert.equal(isBrowserOnlyComputer("desk", new URLSearchParams("mode=browser")), true);
  });
});
