import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeReceiptHash,
  normalizeSporePath,
  SPORE_GENESIS_HASH,
  verifySporeReceiptChain,
} from "./cell";
import { classifyVfsPath } from "./vfs-path";
import { IFC_LABELS, ifcLabelNames, ifcSinkMatrix } from "./vendor/ifc-lattice.mjs";
import { detectPreviewEntrypoint, serveBoxLivePreview } from "./vendor/box-preview.mjs";
import { handleGitInfoRefs } from "./vendor/git-smart-http.mjs";
import { validateBrowserUrl } from "./vendor/browser-engine.mjs";

describe("spore integration in my-ax", () => {
  it("normalizes safe workspace paths and rejects traversal", () => {
    assert.equal(normalizeSporePath("/src//worker.js"), "src/worker.js");
    assert.throws(() => normalizeSporePath("../etc/passwd"));
    assert.throws(() => normalizeSporePath("a/\0/b"));
  });

  it("enforces IFC taint lattice sink rules", () => {
    const clean = ifcSinkMatrix(IFC_LABELS.CLEAN);
    assert.equal(clean.mcp_write.allowed, true);
    assert.equal(clean.net_egress.allowed, true);

    const webTainted = ifcSinkMatrix(IFC_LABELS.UNTRUSTED_WEB);
    assert.equal(webTainted.mcp_write.allowed, false);
    assert.deepEqual(webTainted.mcp_write.blockedBy, ["UNTRUSTED_WEB"]);
    assert.deepEqual(ifcLabelNames(IFC_LABELS.UNTRUSTED_WEB), ["UNTRUSTED_WEB"]);

    const secretTainted = ifcSinkMatrix(IFC_LABELS.SECRET_ENV);
    assert.equal(secretTainted.net_egress.allowed, false);
    assert.equal(secretTainted.email_out.allowed, false);
  });

  it("verifies SHA-256 hash-chained receipts and detects tampering", async () => {
    const h1 = await computeReceiptHash({
      seq: 1,
      action: "vfs.write",
      target: "worker.js",
      ifcMask: 0,
      prevHash: SPORE_GENESIS_HASH,
      outcome: "ok",
      detail: "wrote 42 bytes",
    });
    const h2 = await computeReceiptHash({
      seq: 2,
      action: "browser.goto",
      target: "https://example.com",
      ifcMask: IFC_LABELS.UNTRUSTED_WEB,
      prevHash: h1,
      outcome: "ok",
      detail: "status=200",
    });
    const rows = [
      { seq: 1, action: "vfs.write", target: "worker.js", ifc_mask: 0, prev_hash: SPORE_GENESIS_HASH, entry_hash: h1, outcome: "ok", detail: "wrote 42 bytes" },
      { seq: 2, action: "browser.goto", target: "https://example.com", ifc_mask: IFC_LABELS.UNTRUSTED_WEB, prev_hash: h1, entry_hash: h2, outcome: "ok", detail: "status=200" },
    ];
    const ok = await verifySporeReceiptChain(rows);
    assert.equal(ok.valid, true);
    assert.equal(ok.headHash, h2);

    const tampered = [rows[0], { ...rows[1], detail: "status=500" }];
    const bad = await verifySporeReceiptChain(tampered);
    assert.equal(bad.valid, false);
    assert.equal(bad.brokenAtSeq, 2);
  });

  it("classifies Plan 9 /mnt/* paths cleanly", () => {
    assert.deepEqual(classifyVfsPath("/mnt/canvas/board.json"), { mount: "canvas" });
    assert.deepEqual(classifyVfsPath("/mnt/scout/findings.json"), { mount: "scout" });
    assert.deepEqual(classifyVfsPath("/mnt/receipts/chain.json"), { mount: "receipts" });
    assert.deepEqual(classifyVfsPath("/mnt/ifc/state.json"), { mount: "ifc" });
    assert.deepEqual(classifyVfsPath("/mnt/workspace/worker.js"), { mount: "workspace", relPath: "worker.js" });
    assert.deepEqual(classifyVfsPath("index.html"), { mount: "workspace", relPath: "index.html" });
  });

  it("detects preview modes, serves static previews, serves Git Smart HTTP refs, and blocks SSRF", async () => {
    assert.deepEqual(detectPreviewEntrypoint({ "worker.js": "export default { fetch(){ return new Response('ok'); } };" }), {
      mode: "worker-js",
      entryPath: "worker.js",
    });
    const res = await serveBoxLivePreview({
      env: {},
      boxName: "sess1234",
      fileMap: { "index.html": "<h1>Spore in my-ax</h1>" },
      request: new Request("https://my-ax.example/api/sessions/sess1234/live/"),
      subpath: "/",
    });
    assert.equal(res.status, 200);
    assert.match(await res.text(), /Spore in my-ax/);

    const refs = await handleGitInfoRefs({
      service: "git-upload-pack",
      fileMap: { "README.md": "hello" },
      boxName: "sess1234",
    });
    assert.equal(refs.status, 200);
    assert.match(await refs.text(), /refs\/heads\/main/);

    assert.deepEqual(validateBrowserUrl("https://example.com/"), { ok: true, url: "https://example.com/" });
    assert.equal(validateBrowserUrl("http://127.0.0.1:8787/secret").ok, false);
    assert.equal(validateBrowserUrl("http://169.254.169.254/latest/meta-data").ok, false);
  });

  it("returns 502 error JSON when worker-js throws during preview smoke GET /", async () => {
    const fileMap = new Map([["worker.js", "export default { fetch() { throw new Error('no egress'); } };"]]);
    const res = await serveBoxLivePreview({
      env: {
        LOADER: {
          get() {
            return {
              getEntrypoint() {
                return {
                  async fetch() {
                    throw new Error("This worker is not permitted to access the internet via global functions like fetch().");
                  },
                };
              },
            };
          },
        },
      },
      boxName: "smoke-test",
      fileMap,
      request: new Request("https://preview.local/"),
      subpath: "/",
    });
    assert.equal(res.status, 502);
    assert.equal(res.ok, false);
    const body = (await res.json()) as { ok: boolean; error: string };
    assert.equal(body.ok, false);
    assert.match(body.error, /not permitted to access the internet/);
  });
});
