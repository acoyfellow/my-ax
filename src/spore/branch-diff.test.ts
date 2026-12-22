import assert from "node:assert/strict";
import test from "node:test";
import { diffSporeFileMaps } from "./cell";

test("diffSporeFileMaps reports added, removed, modified line deltas, and unchanged counts", () => {
  const diff = diffSporeFileMaps(
    {
      "app.ts": "a\nb\nc",
      "old.ts": "legacy",
      "same.ts": "ok",
    },
    {
      "app.ts": "a\nb\nc\nd\ne",
      "new.ts": "fresh",
      "same.ts": "ok",
    },
  );
  assert.deepEqual(diff.added, ["new.ts"]);
  assert.deepEqual(diff.removed, ["old.ts"]);
  assert.equal(diff.unchanged, 1);
  assert.deepEqual(diff.modified, [{ path: "app.ts", leftLines: 3, rightLines: 5, deltaLines: 2 }]);
});
