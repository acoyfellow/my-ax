import assert from "node:assert/strict";
import test from "node:test";
import { applyCosmPatchToNode, compileCosmTileSvelte, parseCosmTile } from "./cosm-tile";
import { isSafeMcpAppRenderUrl, sanitizeCanvasCard } from "./canvas-board";

test("parseCosmTile parses rows, badges, metrics, progress, buttons and ids", () => {
  const tree = parseCosmTile(`
row #root gap=6 pad=4 card=true
  b #status "live" good
  m #lat "p95" 42 "ms"
  prog #pct 75 brand
  btn #go "Run" primary
`);
  assert.equal(tree.type, "row");
  assert.equal(tree.id, "root");
  assert.equal(tree.card, true);
  assert.equal(tree.children?.length, 4);
  assert.deepEqual(tree.children?.[0], { type: "badge", id: "status", text: "live", tone: "good" });
  assert.deepEqual(tree.children?.[1], { type: "metric", id: "lat", label: "p95", value: 42, unit: "ms" });
  assert.equal(tree.children?.[2].value, 75);
  assert.equal(tree.children?.[3].label, "Run");
});

test("applyCosmPatchToNode mutates attributes and deletes nodes by #id", () => {
  const base = parseCosmTile(`
row #r
  b #st "idle" mut
  t #msg "ready"
`);
  const patched = applyCosmPatchToNode(base, 'set #st text="live" tone=good\ndel #msg');
  assert.equal(patched.children?.length, 1);
  assert.equal(patched.children?.[0].text, "live");
  assert.equal(patched.children?.[0].tone, "good");
});

test("compileCosmTileSvelte emits accessible ResizeObserver Svelte 5 tile", () => {
  const { source } = compileCosmTileSvelte('row #r\n  t #t "hello"', "My Tile");
  assert.match(source, /role="region"/);
  assert.match(source, /aria-live="polite"/);
  assert.match(source, /ResizeObserver/);
  assert.match(source, /window\.myAxTile\?\.onUpdate/);
  assert.match(source, /focus-visible/);
});

test("sanitizeCanvasCard accepts same-origin mcp_app render URLs and drops unsafe URLs", () => {
  assert.equal(isSafeMcpAppRenderUrl("/api/mcp-apps/render?server=customer0_3&uri=ui%3A%2F%2Fcosmic%2Fapp"), true);
  assert.equal(isSafeMcpAppRenderUrl("https://evil.example/api/mcp-apps/render?x=1"), false);
  assert.equal(isSafeMcpAppRenderUrl("javascript:alert(1)"), false);

  const ok = sanitizeCanvasCard({
    id: "mcp-app-customer0_3-cosmic_render",
    kind: "mcp_app",
    title: "COSM",
    url: "/api/mcp-apps/render?server=customer0_3&uri=ui%3A%2F%2Fcosmic%2Fapp&theme=dark",
  });
  assert.equal(ok?.kind, "mcp_app");
  assert.equal(ok?.url, "/api/mcp-apps/render?server=customer0_3&uri=ui%3A%2F%2Fcosmic%2Fapp&theme=dark");

  const bad = sanitizeCanvasCard({
    id: "mcp-app-bad",
    kind: "mcp_app",
    title: "Bad",
    url: "https://evil.example/",
  });
  assert.equal(bad?.url, undefined);
});

test("sanitizeCanvasCard accepts https and same-origin embed URLs and drops unsafe schemes", () => {
  const okHttps = sanitizeCanvasCard({ id: "embed:1", kind: "embed", title: "Lab", url: "https://example.com/lab" });
  assert.equal(okHttps?.kind, "embed");
  assert.equal(okHttps?.url, "https://example.com/lab");
  const okRel = sanitizeCanvasCard({ id: "embed:2", kind: "embed", title: "Local", url: "/brand/lab/" });
  assert.equal(okRel?.url, "/brand/lab/");
  const badHttp = sanitizeCanvasCard({ id: "embed:3", kind: "embed", title: "Bad", url: "http://example.com" });
  assert.equal(badHttp?.url, undefined);
  const badJs = sanitizeCanvasCard({ id: "embed:4", kind: "embed", title: "XSS", url: "javascript:alert(1)" });
  assert.equal(badJs?.url, undefined);
});
