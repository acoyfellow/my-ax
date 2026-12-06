import { defineConfig } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { cloudflareChunks } from "vite-plugin-cloudflare-chunks";

export default defineConfig({
  plugins: [
    cloudflare(),
    cloudflareChunks({
      strategy: "adaptive",
      stableChunkNames: true,
      onDemandWrapping: true,
      report: process.env.CF_CHUNKS_REPORT === "1",
      extraGroups: [
        {
          name: "gen-ui-bundles",
          test: /src\/ui\/bundles\.generated\.ts$/,
          priority: 40,
        },
        {
          name: "gen-artifact-runtime",
          test: /src\/ui\/artifact-svelte-runtime\.generated\.ts$/,
          priority: 40,
        },
        {
          name: "gen-ssr-views",
          test: /src\/ui\/.*\.ssr\.mjs$/,
          priority: 35,
        },
        {
          name: "gen-docs",
          test: /src\/docs-content\.generated\.ts$/,
          priority: 35,
        },
      ],
    }),
  ],
});
