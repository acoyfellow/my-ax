import { readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { join, resolve } from "node:path";
import { render } from "svelte/server";

const uiDir = resolve("src/ui");
const files = readdirSync(uiDir)
  .filter((name) => name.endsWith(".ssr.mjs"))
  .sort();

if (!files.length) {
  console.error("verify-ssr-smoke: no src/ui/*.ssr.mjs files found (run npm run build:assets first)");
  process.exit(1);
}

let failed = 0;
for (const file of files) {
  const full = join(uiDir, file);
  try {
    const mod = await import(pathToFileURL(full).href);
    const Comp = mod.default;
    if (typeof Comp !== "function") {
      console.error(`✗ ${file}: default export is not a component function`);
      failed += 1;
      continue;
    }
    const out = render(Comp, { props: {} });
    const bytes = typeof out?.body === "string" ? out.body.length : 0;
    console.log(`✓ ${file}: rendered ${bytes} bytes`);
  } catch (err) {
    failed += 1;
    console.error(`✗ ${file}: SSR render threw:`, err instanceof Error ? err.stack || err.message : String(err));
  }
}

if (failed > 0) {
  console.error(`verify-ssr-smoke: ${failed}/${files.length} component(s) failed`);
  process.exit(1);
}
console.log(`verify-ssr-smoke: ${files.length}/${files.length} components passed`);
