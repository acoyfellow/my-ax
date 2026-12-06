import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("TokenUsage refreshes whenever Settings opens via toggle, shortcut, or event", () => {
  const settings = readFileSync(new URL("./Settings.svelte", import.meta.url), "utf8");
  const tokenUsage = readFileSync(new URL("./TokenUsage.svelte", import.meta.url), "utf8");
  assert.match(settings, /<TokenUsage\s+\{open\}\s*\/>/);
  assert.match(tokenUsage, /let\s+\{\s*open\s*=\s*false\s*\}/);
  assert.match(tokenUsage, /\$effect\(\(\) => \{\s*if \(open\) void refresh\(\);\s*\}\);/);
});
