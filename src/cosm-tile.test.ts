import assert from "node:assert/strict";
import test from "node:test";
import { compile } from "svelte/compiler";
import { applyCosmPatchToNode, compileCosmTileSvelte, parseCosmTile, readCosmTile } from "./cosm-tile";
import { renderCosmHtml } from "./cosm-effect-ui";
import { EMITTERS, emitTool } from "./ui/vendor/cosm-emitters.js";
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

test("compact cards keep their contents, ids and nesting", () => {
  const { node, error } = readCosmTile('c[h Deploy;r #stats[m #lat p95 42;m errors 0];t "all good";btn #go "Run it" primary]');
  assert.equal(error, undefined);
  assert.deepEqual(node, {
    type: "col",
    children: [
      { type: "heading", text: "Deploy" },
      { type: "row", id: "stats", children: [
        { type: "metric", id: "lat", label: "p95", value: "42" },
        { type: "metric", label: "errors", value: "0" },
      ] },
      { type: "text", text: "all good" },
      { type: "button", id: "go", label: "Run it", variant: "primary" },
    ],
  });
  assert.match(renderCosmHtml(node), /Deploy[\s\S]*p95[\s\S]*42/);
});

test("a bracketed row inside an indented card is read too", () => {
  const { node, error } = readCosmTile("c\n  h Deploy\n  r[m p95 42;m errors 0]");
  assert.equal(error, undefined);
  assert.equal(node.children?.[1].children?.length, 2);
});

test("win becomes a titled column and tgl an on/off label, in both styles", () => {
  for (const card of ['win "Spore r7"[tgl #auto "Auto ship" on]', 'win "Spore r7"\n  tgl #auto "Auto ship" on']) {
    const node = parseCosmTile(card);
    assert.equal(node.type, "col");
    assert.deepEqual(node.children?.[0], { type: "heading", text: "Spore r7" });
    assert.deepEqual(node.children?.[1], { type: "badge", id: "auto", label: "Auto ship", on: true, text: "Auto ship on", tone: "good" });
    const off = applyCosmPatchToNode(node, "set #auto on=false").children?.[1];
    assert.equal(off?.text, "Auto ship off");
    assert.equal(off?.tone, "mut");
  }
});

test("short names c and r work with indentation, and b stays a badge", () => {
  const node = parseCosmTile('c gap=2\n  r gap=6\n    b #st "live" good\n    m "p95" 42 "ms"');
  assert.equal(node.type, "col");
  assert.equal(node.gap, 2);
  assert.deepEqual(node.children?.[0].children?.[0], { type: "badge", id: "st", text: "live", tone: "good" });
});

test("live patches reach converted compact cards", () => {
  const node = parseCosmTile("c[h #title Deploy;r[m #lat p95 42;m errors 0]]");
  const next = applyCosmPatchToNode(node, 'set #lat value=97\nset #title text="Slow"');
  assert.equal(next.children?.[0].text, "Slow");
  assert.equal(next.children?.[1].children?.[0].value, 97);
});

test("unreadable and empty cards say why instead of saving a blank tile", () => {
  assert.match(readCosmTile("c[h Deploy;r[m p95 42]").error ?? "", /could not read this compact card \(line 1\)/);
  assert.match(readCosmTile("c[h Deploy;prog 75]").error ?? "", /progress bars/);
  assert.equal(readCosmTile("c[]").error, "the card is empty");
  assert.equal(readCosmTile("sparkline 1 2 3").error, "no tile elements found in the card");
  assert.match(compileCosmTileSvelte("c[h").error ?? "", /could not read/);
  const partly = readCosmTile('row\n  t "ok"\n  swarm 40');
  assert.equal(partly.error, undefined);
  assert.deepEqual(partly.ignored, ["swarm 40"]);
});

test("brackets inside text do not switch the reader", () => {
  const card = 'row #root gap=6\n  t #a "c[h nope]"\n  t #b [beta]';
  assert.equal(readCosmTile(card).error, undefined);
  assert.equal(parseCosmTile(card).children?.[0].text, "c[h nope]");
  assert.doesNotThrow(() => parseCosmTile('col #strip gap=8\n  t #p "first\nr[ second"'));
});

test("every cosmic receipt card reads and compiles as a tile", () => {
  const samples: Record<string, unknown> = {
    firstlight: { ok: true, defects: [{ caught: true }], claimId: "claim-1", sha256: "ab".repeat(32) },
    scout: { grade: "A", score: 96, url: "https://example.com/a/long/path/for/wrapping", findings: [{ title: 'odd "quote" ; ] [' }] },
    assay: { status: "PASS", passCount: 3, total: 4, winner: "seat-2", chainDigest: "cd".repeat(20) },
    spore: { rev: 7, checkpoint: "cp_1", smoke: 200 },
  };
  assert.deepEqual(Object.keys(EMITTERS).sort(), Object.keys(samples).sort());
  for (const [tool, data] of Object.entries(samples)) {
    const { source, spec, error } = compileCosmTileSvelte(emitTool(tool, data));
    assert.equal(error, undefined, tool);
    assert.equal(spec.children?.[0].type, "heading", tool);
    assert.ok((spec.children?.[1].children?.length ?? 0) >= 3, tool);
    assert.equal(spec.children?.[1].wrap, true, tool);
    assert.doesNotThrow(() => compile(source, { filename: "Tile.svelte" }), tool);
  }
});
