import assert from "node:assert/strict";
import test from "node:test";
import { formatShellLegible } from "./shell-legible";
import { toolArgFields } from "./tool-row";

test("formatShellLegible splits chained shell steps cleanly without breaking quoted pipes", () => {
  const out = formatShellLegible('cd repo && grep "a|b" file.txt | head -n 5 && echo ok');
  assert.equal(out, 'cd repo &&\n  grep "a|b" file.txt |\n  head -n 5 &&\n  echo ok');
});

test("formatShellLegible leaves short single commands untouched", () => {
  assert.equal(formatShellLegible("git status -s"), "git status -s");
});

test("toolArgFields formats command/cmd fields using pi-legible display formatting", () => {
  const [cmd] = toolArgFields({ command: "npm test && npm run build" });
  assert.equal(cmd?.key, "command");
  assert.equal(cmd?.value, "npm test &&\n  npm run build");
  assert.equal(cmd?.block, true);
});
