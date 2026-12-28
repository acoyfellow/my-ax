import type { Hono } from "hono";
import type { AppEnv } from "../app-env";
import type { ApiResponse } from "../types";
import { deleteOwnedArtifact, listOwnedArtifacts, readOwnedSvelteArtifact, readOwnedSvelteArtifactForPreview, renameOwnedArtifact, updateOwnedArtifactSource } from "../artifacts";
import { ARTIFACT_RUNTIME_JS } from "../artifact-runtime";
import { ARTIFACT_THEME_CSS } from "../artifact-theme";
import { artifactPwaIconSvg, artifactPwaShellHtml, artifactWebManifest } from "../artifact-pwa";
import { renderMonogramIconPng } from "../pwa-icon-png";
import { TILE_BASE_CSS, TILE_RUNTIME_JS } from "../tile-panel";
import { ARTIFACT_SVELTE_IMPORT_MAP, ARTIFACT_SVELTE_VERSION } from "../ui/artifact-svelte-runtime.generated";
import { VERSION as SVELTE_COMPILER_VERSION } from "svelte/compiler";

export const ARTIFACT_SVELTE_RUNTIME = `self-hosted:svelte@${ARTIFACT_SVELTE_VERSION || SVELTE_COMPILER_VERSION}`;

// The page around a widget's own code: bump when the runtime or the CSP changes, or a
// browser that kept a widget would answer its own 304 with the old ones.
const PREVIEW_REV = "r4";
const previewTag = (sourceHash: string) => `"${sourceHash}-${PREVIEW_REV}"`;
/** The source a browser already holds, if it holds it with today's page around it. */
const heldSource = (tag?: string) => (tag?.endsWith(`-${PREVIEW_REV}"`) ? tag.replace(`-${PREVIEW_REV}"`, '"') : null);
const MEDIA_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ARTIFACT_IMPORT_MAP_JSON = JSON.stringify({ imports: ARTIFACT_SVELTE_IMPORT_MAP });

function artifactPreview(
  manifest: { title: string; clientJs: string; css: string },
  options: { inline?: boolean; shared?: boolean } = {},
): string {
  const css = manifest.css.replace(/<\/style/gi, "<\\/style");
  const moduleUrl = `data:application/javascript;charset=utf-8,${encodeURIComponent(manifest.clientJs)}`;
  const title = manifest.title.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);
  const layoutCss = options.inline
    ? "html,body{width:100%;overflow:auto}#app{width:100%}"
    : "html,body{width:100%;min-height:100%;overflow:auto}body{display:flex;align-items:stretch;justify-content:stretch;min-height:100dvh}#app{width:100%;min-height:100dvh}";
  if (options.shared) {
    const bootJs = `(function(){var booted=false;function ask(){if(booted)return;try{window.parent.postMessage({type:"my-ax:widget-need-runtime"},"*");}catch(_){}}window.addEventListener("message",function(e){var d=e.data;if(booted||!d||d.type!=="my-ax:widget-runtime"||!d.map)return;booted=true;var im=document.createElement("script");im.type="importmap";im.textContent=JSON.stringify({imports:d.map});document.head.appendChild(im);var m=document.createElement("script");m.type="module";m.textContent="import Component from "+${JSON.stringify(JSON.stringify(moduleUrl))}+";import { mount } from \\"svelte\\";mount(Component,{target:document.getElementById(\\"app\\")});";document.body.appendChild(m);});ask();setTimeout(ask,150);})();`;
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="my-ax-svelte-runtime" content="${ARTIFACT_SVELTE_RUNTIME}"><title>${title}</title><style>${ARTIFACT_THEME_CSS}${layoutCss}${css}</style></head><body><div id="app"></div><script>${ARTIFACT_RUNTIME_JS}</script><script>${bootJs}</script></body></html>`;
  }
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="my-ax-svelte-runtime" content="${ARTIFACT_SVELTE_RUNTIME}"><title>${title}</title><script type="importmap">${ARTIFACT_IMPORT_MAP_JSON}</script><style>${ARTIFACT_THEME_CSS}${layoutCss}${css}</style></head><body><div id="app"></div><script>${ARTIFACT_RUNTIME_JS}</script><script type="module">import Component from ${JSON.stringify(moduleUrl)}; import { mount } from "svelte"; mount(Component,{target:document.getElementById("app")});</script></body></html>`;
}

function tilePreview(manifest: { title: string; clientJs: string; css: string }, options: { shared?: boolean } = {}): string {
  const css = manifest.css.replace(/<\/style/gi, "<\\/style");
  const moduleUrl = `data:application/javascript;charset=utf-8,${encodeURIComponent(manifest.clientJs)}`;
  const title = manifest.title.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);
  if (options.shared) {
    const bootJs = `(function(){var booted=false;window.addEventListener("message",function(e){var d=e.data;if(booted||!d||d.type!=="my-ax:tile-runtime"||!d.map)return;booted=true;var im=document.createElement("script");im.type="importmap";im.textContent=JSON.stringify({imports:d.map});document.head.appendChild(im);var m=document.createElement("script");m.type="module";m.textContent="import Component from "+${JSON.stringify(JSON.stringify(moduleUrl))}+";import { mount } from \\"svelte\\";mount(Component,{target:document.getElementById(\\"app\\")});try{window.parent.postMessage({type:\\"my-ax:tile-ready\\"},\\"*\\");}catch(_){}";document.body.appendChild(m);});try{window.parent.postMessage({type:"my-ax:tile-need-runtime"},"*");}catch(_){}})();`;
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="my-ax-svelte-runtime" content="${ARTIFACT_SVELTE_RUNTIME}"><title>${title}</title><style>${TILE_BASE_CSS}${css}</style></head><body><div id="app"></div><script>${TILE_RUNTIME_JS}</script><script>${bootJs}</script></body></html>`;
  }
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="my-ax-svelte-runtime" content="${ARTIFACT_SVELTE_RUNTIME}"><title>${title}</title><script type="importmap">${ARTIFACT_IMPORT_MAP_JSON}</script><style>${TILE_BASE_CSS}${css}</style></head><body><div id="app"></div><script>${TILE_RUNTIME_JS}</script><script type="module">import Component from ${JSON.stringify(moduleUrl)}; import { mount } from "svelte"; mount(Component,{target:document.getElementById("app")});</script></body></html>`;
}

export function registerArtifactRoutes(app: Hono<AppEnv>) {
  // Backend preparation for a future Artifact Library. There is deliberately
  // no library UI yet; this owner-scoped index makes the durable objects
  // observable and proves conversation cleanup.
  app.get("/api/artifacts", async (c) => {
    const raw = Number.parseInt(c.req.query("limit") ?? "100", 10);
    const artifacts = await listOwnedArtifacts(c.env, c.get("identity"), raw);
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { artifacts }, next_actions: [] });
  });

  app.patch("/api/artifacts/:id", async (c) => {
    const body: { title?: string; source?: string } = await c.req.json<{ title?: string; source?: string }>().catch(() => ({}));
    try {
      if (typeof body.source === "string") {
        const updated = await updateOwnedArtifactSource(c.env, c.get("identity"), c.req.param("id"), body.source);
        if (!updated) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "Artifact not found" }, next_actions: [] }, 404);
        if (typeof body.title !== "string") return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { updated }, next_actions: [] });
      }
      const renamed = await renameOwnedArtifact(c.env, c.get("identity"), c.req.param("id"), body.title ?? "");
      if (!renamed) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "Artifact not found" }, next_actions: [] }, 404);
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { renamed: true }, next_actions: [] });
    } catch (error) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "BAD_REQUEST", message: error instanceof Error ? error.message : String(error) }, next_actions: [] }, 400);
    }
  });

  app.get("/api/artifacts/:id/source", async (c) => {
    const manifest = await readOwnedSvelteArtifact(c.env, c.get("identity"), c.req.param("id"));
    if (!manifest) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "Artifact not found" }, next_actions: [] }, 404);
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { id: manifest.id, title: manifest.title, source: manifest.source }, next_actions: [] });
  });

  app.delete("/api/artifacts/:id", async (c) => {
    const deleted = await deleteOwnedArtifact(c.env, c.get("identity"), c.req.param("id"));
    if (!deleted) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "Artifact not found" }, next_actions: [] }, 404);
    return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { deleted: true }, next_actions: [] });
  });

  app.get("/api/artifacts/:id/preview", async (c) => {
    const lookup = await readOwnedSvelteArtifactForPreview(
      c.env,
      c.get("identity"),
      c.req.param("id"),
      heldSource(c.req.header("If-None-Match")),
    );
    if (lookup.status === "missing") {
      if (c.req.query("inline") === "1") {
        return c.html(
          '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;padding:12px;font:12px/1.4 system-ui,sans-serif;color:#737373;background:transparent;}</style></head><body>Artifact no longer available.</body></html>',
          200,
          {
            "Cache-Control": "private, no-cache",
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors *; base-uri 'none'; form-action 'none'",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
          },
        );
      }
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "Artifact not found" }, next_actions: [] }, 404);
    }
    const sourceHash = lookup.status === "not-modified" ? lookup.sourceHash : lookup.manifest.sourceHash;
    const etag = previewTag(sourceHash);
    const versionParam = c.req.query("v")?.trim() ?? "";
    const isImmutableVersion = versionParam.length > 0 && versionParam === sourceHash;
    const cacheHeaders = {
      "Cache-Control": isImmutableVersion ? "private, max-age=31536000, immutable" : "private, no-cache",
      ETag: etag,
    };
    if (lookup.status === "not-modified") return c.body(null, 304, cacheHeaders);
    const shared = c.req.query("shared") === "1";
    const html = c.req.query("tile") === "1"
      ? tilePreview(lookup.manifest, { shared })
      : artifactPreview(lookup.manifest, { inline: c.req.query("inline") === "1", shared });
    return c.html(html, 200, {
      ...cacheHeaders,
      "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline'; connect-src 'none'; img-src data: blob:; media-src blob:; font-src 'none'; object-src 'none'; frame-ancestors *; base-uri 'none'; form-action 'none'; sandbox allow-scripts allow-downloads allow-forms allow-popups allow-popups-to-escape-sandbox",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    });
  });

  // A picture or video for a sandboxed widget, fetched by the page around it
  // (ui/widget-media-host.ts). A widget may only have files its own saved source
  // names; the file itself is then served, owner-checked, by /api/artifacts/:id.
  app.get("/api/artifacts/:id/media/:mediaId", async (c) => {
    const mediaId = c.req.param("mediaId").toLowerCase();
    const manifest = MEDIA_ID_RE.test(mediaId) ? await readOwnedSvelteArtifact(c.env, c.get("identity"), c.req.param("id")) : null;
    if (!manifest || !manifest.source.toLowerCase().includes(mediaId)) {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "Media not found" }, next_actions: [] }, 404, { "Cache-Control": "private, no-store" });
    }
    return c.body(null, 307, { Location: `/api/artifacts/${mediaId}`, "Cache-Control": "private, no-store" });
  });

  app.get("/apps/:id/manifest.webmanifest", async (c) => {
    const manifest = await readOwnedSvelteArtifact(c.env, c.get("identity"), c.req.param("id"));
    if (!manifest) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "Artifact not found" }, next_actions: [] }, 404);
    const origin = new URL(c.req.url).origin;
    return c.body(JSON.stringify(artifactWebManifest({ id: manifest.id, title: manifest.title, origin })), 200, {
      "Content-Type": "application/manifest+json; charset=utf-8",
      "Cache-Control": "private, no-cache",
      "X-Content-Type-Options": "nosniff",
    });
  });

  app.get("/apps/:id/icon.svg", async (c) => {
    const manifest = await readOwnedSvelteArtifact(c.env, c.get("identity"), c.req.param("id"));
    if (!manifest) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "Artifact not found" }, next_actions: [] }, 404);
    return c.body(artifactPwaIconSvg(manifest.id, manifest.title), 200, {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "private, no-cache",
      "X-Content-Type-Options": "nosniff",
    });
  });

  app.get("/apps/:id/icon.png", async (c) => {
    const manifest = await readOwnedSvelteArtifact(c.env, c.get("identity"), c.req.param("id"));
    if (!manifest) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "Artifact not found" }, next_actions: [] }, 404);
    const png = renderMonogramIconPng(manifest.id, manifest.title, 180);
    return c.body(png.buffer as ArrayBuffer, 200, {
      "Content-Type": "image/png",
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    });
  });

  app.get("/apps/:id", async (c) => {
    const manifest = await readOwnedSvelteArtifact(c.env, c.get("identity"), c.req.param("id"));
    if (!manifest) return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { code: "NOT_FOUND", message: "Artifact not found" }, next_actions: [] }, 404);
    const origin = new URL(c.req.url).origin;
    return c.html(artifactPwaShellHtml({ id: manifest.id, title: manifest.title, origin }), 200, {
      "Cache-Control": "private, no-cache",
      "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-src 'self'; manifest-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    });
  });
}
