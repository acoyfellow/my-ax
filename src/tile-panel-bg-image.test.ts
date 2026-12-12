import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { extractTileBgImage, sanitizeTileBgImage } from "./tile-panel";

describe("tile-panel bgImage", () => {
  const id = "5ea0fa6c-011b-44a4-8bcb-df39f601408e";

  it("accepts raw UUIDs and same-origin /api/artifacts or /api/widgets paths", () => {
    assert.equal(sanitizeTileBgImage(id), `/api/artifacts/${id}`);
    assert.equal(sanitizeTileBgImage(`/api/artifacts/${id}`), `/api/artifacts/${id}`);
    assert.equal(sanitizeTileBgImage(`/api/widgets/${id}`), `/api/artifacts/${id}`);
    assert.equal(extractTileBgImage({ bgImage: id }), `/api/artifacts/${id}`);
  });

  it("rejects external URLs, data URIs, and CSS injection", () => {
    assert.equal(sanitizeTileBgImage("https://evil.example/a.png"), null);
    assert.equal(sanitizeTileBgImage("javascript:alert(1)"), null);
    assert.equal(sanitizeTileBgImage(`/api/artifacts/${id}') ; background: red`), null);
    assert.equal(sanitizeTileBgImage(""), null);
    assert.equal(extractTileBgImage({ bgImage: "" }), null);
  });
});
