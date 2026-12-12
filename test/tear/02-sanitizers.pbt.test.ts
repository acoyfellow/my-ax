import assert from "node:assert/strict";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import { sanitizeTileColor } from "../../src/tile-panel";
import { sanitizeLayerIds } from "../../src/model-layers";

// Tear #2: Pure sanitizers — never allow CSS/JS injection or invalid IDs.
propTest(
  "sanitizeTileColor never emits semicolons, braces, quotes, url(), or expression()",
  property(gen.string({ maxLength: 80 }), (raw) => {
    const out = sanitizeTileColor(raw);
    if (out !== null) {
      assert.doesNotMatch(out, /[;{}<>'"\\]/);
      assert.doesNotMatch(out, /url\s*\(|expression\s*\(|javascript:/i);
      assert.equal(sanitizeTileColor(out), out, "sanitizeTileColor must be idempotent");
    }
  }),
);

propTest(
  "sanitizeTileColor accepts valid 6-digit hex colors verbatim",
  property(
    gen.int({ min: 0, max: 0xffffff }),
    (n) => {
      const hex = `#${n.toString(16).padStart(6, "0")}`;
      assert.equal(sanitizeTileColor(hex), hex);
    },
  ),
);

propTest(
  "sanitizeLayerIds is idempotent and deduplicates arbitrary arrays",
  property(
    gen.array(gen.string({ maxLength: 24 }), { maxLength: 16 }),
    (ids) => {
      const clean = sanitizeLayerIds(ids);
      assert.equal(new Set(clean).size, clean.length, "layer IDs must be unique");
      assert.deepEqual(sanitizeLayerIds(clean), clean, "sanitizeLayerIds must be idempotent");
    },
  ),
);
