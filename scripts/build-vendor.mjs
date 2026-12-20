import { cp, mkdir } from "node:fs/promises";

await mkdir("public/static/vendor/tsrs", { recursive: true });
await Promise.all([
  cp("node_modules/rrweb-player/dist/rrweb-player.js", "public/static/vendor/rrweb-player.mjs"),
  cp("node_modules/rrweb-player/dist/style.css", "public/static/vendor/rrweb-player.css"),
  // tsrs preflight engine (src/tsrs-loader-engine.ts): served via ASSETS and
  // instantiated in a Worker Loader isolate, never bundled into the main Worker.
  cp("node_modules/@tsrs/wasm/core.js", "public/static/vendor/tsrs/core.js"),
  cp("node_modules/@tsrs/wasm/tsrs.wasm", "public/static/vendor/tsrs/tsrs.wasm"),
  cp("node_modules/@tsrs/wasm/LICENSE", "public/static/vendor/tsrs/LICENSE"),
  cp("node_modules/@tsrs/wasm/NOTICE.txt", "public/static/vendor/tsrs/NOTICE.txt"),
]);
console.log("✓ vendored rrweb-player + tsrs assets");
