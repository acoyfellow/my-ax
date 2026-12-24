import { applyCosmPatchToNode, parseCosmTile, type CosmTileNode } from "./cosm-tile";

export type CosmUiAttrs = Record<string, string | number | boolean | undefined>;

export interface CosmUiElementBuilder<Out> {
  attrs(attrs: CosmUiAttrs): CosmUiElementBuilder<Out>;
  class(name: string): CosmUiElementBuilder<Out>;
  children(...kids: Array<Out | string>): Out;
}

/**
 * Structural subset of `effect/ui/html`'s `Html.H` vocabulary (`effect >= 4.2`).
 * Lets the exact same COSM interpreter target:
 *   1) real `effect/ui/html` in `spore` / upgraded `my-ax`
 *   2) pure escaped HTML strings inside `my-ax` (`effect@4.1.4`) today
 * Zero Kumo, zero Svelte, zero external dependencies.
 */
export interface CosmUiVocab<Out> {
  readonly div: CosmUiElementBuilder<Out>;
  readonly span: CosmUiElementBuilder<Out>;
  readonly h3: CosmUiElementBuilder<Out>;
  readonly p: CosmUiElementBuilder<Out>;
  readonly button: CosmUiElementBuilder<Out>;
  readonly hr: Omit<CosmUiElementBuilder<Out>, "children"> & { readonly children?: (...kids: Array<Out | string>) => Out };
}

const TONE_CLASS: Record<string, string> = {
  fg: "cosm-tone-fg",
  mut: "cosm-tone-mut",
  acc: "cosm-tone-acc",
  brand: "cosm-tone-brand",
  good: "cosm-tone-good",
  warn: "cosm-tone-warn",
  bad: "cosm-tone-bad",
};

const VARIANT_CLASS: Record<string, string> = {
  primary: "cosm-btn-primary",
  ghost: "cosm-btn-ghost",
  danger: "cosm-btn-danger",
};

function styleAttr(node: CosmTileNode): string | undefined {
  const parts: string[] = [];
  if (typeof node.gap === "number" && Number.isFinite(node.gap)) parts.push(`gap:${Math.max(0, Math.min(64, node.gap))}px`);
  if (typeof node.pad === "number" && Number.isFinite(node.pad)) parts.push(`padding:${Math.max(0, Math.min(64, node.pad))}px`);
  return parts.length ? parts.join(";") : undefined;
}

function baseAttrs(node: CosmTileNode): CosmUiAttrs {
  const attrs: CosmUiAttrs = {};
  if (node.id) attrs["data-cosm-id"] = node.id;
  const style = styleAttr(node);
  if (style) attrs.style = style;
  return attrs;
}

function renderNode<Out>(node: CosmTileNode, h: CosmUiVocab<Out>, onAction?: (id: string) => void): Out {
  void onAction;
  const attrs = baseAttrs(node);
  const toneCls = node.tone ? (TONE_CLASS[node.tone] ?? "") : "";
  switch (node.type) {
    case "row":
    case "col": {
      const cls = ["cosm-node", node.type === "row" ? "cosm-row" : "cosm-col", node.card ? "cosm-card" : "", toneCls].filter(Boolean).join(" ");
      const kids = (node.children ?? []).map((child) => renderNode(child, h, onAction));
      return h.div.attrs(attrs).class(cls).children(...kids);
    }
    case "heading":
      return h.h3.attrs(attrs).class(["cosm-heading", toneCls].filter(Boolean).join(" ")).children(node.text ?? node.label ?? "");
    case "text":
      return h.p.attrs(attrs).class(["cosm-text", toneCls].filter(Boolean).join(" ")).children(node.text ?? node.label ?? "");
    case "badge":
      return h.span.attrs({ ...attrs, "data-cosm-badge": node.tone ?? "mut" }).class(["cosm-badge", toneCls].filter(Boolean).join(" ")).children(node.text ?? node.label ?? "");
    case "button": {
      const cls = ["cosm-btn", VARIANT_CLASS[node.variant ?? "ghost"] ?? "cosm-btn-ghost"].join(" ");
      return h.button.attrs({ ...attrs, type: "button", ...(node.id ? { "data-cosm-action": node.id } : {}) }).class(cls).children(node.label ?? node.text ?? "Action");
    }
    case "metric": {
      const valText = `${node.value ?? ""}${node.unit ?? ""}`;
      return h.div
        .attrs({ ...attrs, "data-cosm-metric": node.id ?? "" })
        .class("cosm-metric")
        .children(
          h.span.class("cosm-metric__label").children(node.label ?? ""),
          h.span.class("cosm-metric__value").children(valText),
        );
    }
    case "progress": {
      const max = typeof node.max === "number" && node.max > 0 ? node.max : 100;
      const val = typeof node.value === "number" ? Math.max(0, Math.min(max, node.value)) : 0;
      const pct = Math.round((val / max) * 100);
      return h.div
        .attrs({ ...attrs, role: "progressbar", "aria-valuenow": val, "aria-valuemin": 0, "aria-valuemax": max })
        .class(["cosm-progress", toneCls].filter(Boolean).join(" "))
        .children(h.span.attrs({ style: `width:${pct}%` }).class("cosm-progress__fill").children(""));
    }
    case "divider": {
      const el = h.hr.attrs(attrs).class("cosm-divider");
      return typeof el.children === "function" ? el.children() : (el as unknown as Out);
    }
  }
}

export function renderCosmWithVocab<Out>(cosmOrNode: string | CosmTileNode, h: CosmUiVocab<Out>): Out {
  const node = typeof cosmOrNode === "string" ? parseCosmTile(cosmOrNode) : cosmOrNode;
  return renderNode(node, h);
}

export function patchCosmAndRender<Out>(cosm: string, patch: string, h: CosmUiVocab<Out>): { node: CosmTileNode; view: Out } {
  const node = applyCosmPatchToNode(parseCosmTile(cosm), patch);
  return { node, view: renderNode(node, h) };
}

function escapeHtml(raw: string): string {
  return String(raw)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function htmlBuilder(tag: string, voidTag = false): CosmUiElementBuilder<string> {
  const state: { attrs: CosmUiAttrs; cls: string } = { attrs: {}, cls: "" };
  const api: CosmUiElementBuilder<string> = {
    attrs(next) {
      Object.assign(state.attrs, next);
      return api;
    },
    class(name) {
      state.cls = state.cls ? `${state.cls} ${name}` : name;
      return api;
    },
    children(...kids) {
      const pairs: string[] = [];
      if (state.cls) pairs.push(`class="${escapeHtml(state.cls)}"`);
      for (const [k, v] of Object.entries(state.attrs)) {
        if (v === undefined || v === false) continue;
        if (v === true) pairs.push(escapeHtml(k));
        else pairs.push(`${escapeHtml(k)}="${escapeHtml(String(v))}"`);
      }
      const attrStr = pairs.length ? " " + pairs.join(" ") : "";
      if (voidTag) return `<${tag}${attrStr}>`;
      const body = kids.map((k) => (typeof k === "string" ? k : String(k))).join("");
      return `<${tag}${attrStr}>${body}</${tag}>`;
    },
  };
  return api;
}

/** Pure SSR HTML vocabulary using strictly escaped text/attributes. */
export const htmlStringVocab: CosmUiVocab<string> = {
  get div() { return htmlBuilder("div"); },
  get span() { return htmlBuilder("span"); },
  get h3() { return htmlBuilder("h3"); },
  get p() { return htmlBuilder("p"); },
  get button() { return htmlBuilder("button"); },
  get hr() { return htmlBuilder("hr", true); },
};

/** Safe HTML escape helper exported for callers rendering dynamic text nodes. */
export function renderCosmHtml(cosmOrNode: string | CosmTileNode): string {
  const node = typeof cosmOrNode === "string" ? parseCosmTile(cosmOrNode) : cosmOrNode;
  const escaped = cloneAndEscape(node);
  return renderCosmWithVocab(escaped, htmlStringVocab);
}

function cloneAndEscape(node: CosmTileNode): CosmTileNode {
  return {
    ...node,
    ...(typeof node.text === "string" ? { text: escapeHtml(node.text) } : {}),
    ...(typeof node.label === "string" ? { label: escapeHtml(node.label) } : {}),
    ...(typeof node.value === "string" ? { value: escapeHtml(node.value) } : {}),
    ...(typeof node.unit === "string" ? { unit: escapeHtml(node.unit) } : {}),
    ...(node.children ? { children: node.children.map(cloneAndEscape) } : {}),
  };
}

/** Minimal token stylesheet powered solely by my-ax's --s-* Chrono/TVA tokens (zero Kumo). */
export const COSM_TOKEN_CSS = `
.cosm-row { display: flex; flex-wrap: wrap; align-items: center; min-width: 0; }
.cosm-col { display: flex; flex-direction: column; min-width: 0; }
.cosm-card { background: var(--s-card, #fff); border: 1px solid var(--s-border, rgb(0 0 0 / 0.14)); border-radius: 12px; }
.cosm-heading { margin: 0; font-size: 16px; font-weight: 600; color: var(--s-fg, #1f1a17); }
.cosm-text { margin: 0; font-size: 14px; line-height: 1.5; color: var(--s-fg, #1f1a17); }
.cosm-tone-mut { color: var(--s-muted, #4d463f); }
.cosm-tone-brand { color: var(--s-brand-ink, #9a4310); }
.cosm-tone-good { color: var(--s-good, #136a34); }
.cosm-tone-warn { color: var(--s-warn, #7a5206); }
.cosm-tone-bad { color: var(--s-bad, #b3261e); }
.cosm-badge { display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px; font-size: 12px; font-weight: 500; border: 1px solid var(--s-border, rgb(0 0 0 / 0.14)); background: var(--s-track, #e6e4df); }
.cosm-btn { min-height: 34px; padding: 0 12px; border-radius: 999px; font-size: 13px; font-weight: 500; border: 1px solid var(--s-border, rgb(0 0 0 / 0.14)); background: transparent; color: var(--s-fg, #1f1a17); cursor: pointer; }
.cosm-btn-primary { background: var(--s-brand, #f6821f); border-color: var(--s-brand, #f6821f); color: var(--on-brand, #fff); font-weight: 600; }
.cosm-btn-danger { border-color: color-mix(in srgb, var(--s-bad, #b3261e) 55%, transparent); color: var(--s-bad, #b3261e); }
.cosm-metric { display: inline-flex; flex-direction: column; gap: 2px; font-variant-numeric: tabular-nums; }
.cosm-metric__label { font-size: 12px; color: var(--s-muted, #4d463f); }
.cosm-metric__value { font-size: 14px; font-weight: 600; color: var(--s-fg, #1f1a17); }
.cosm-progress { width: 100%; height: 6px; border-radius: 999px; background: var(--s-track, #e6e4df); overflow: hidden; }
.cosm-progress__fill { display: block; height: 100%; background: var(--s-brand, #f6821f); }
.cosm-divider { border: 0; border-top: 1px solid var(--s-border, rgb(0 0 0 / 0.14)); margin: 4px 0; }
`.trim();
