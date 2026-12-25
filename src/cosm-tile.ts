import { parseCOSM, type Cosm2Node } from "./ui/vendor/cosm2-parser.js";

export type CosmTileNode = {
  type: "col" | "row" | "text" | "heading" | "badge" | "button" | "metric" | "progress" | "divider";
  id?: string;
  text?: string;
  label?: string;
  value?: string | number;
  unit?: string;
  max?: number;
  tone?: string;
  variant?: string;
  gap?: number;
  pad?: number;
  card?: boolean;
  /** Set on on/off labels only. */
  on?: boolean;
  /** Metric rows that may take a second line instead of being cut off. */
  wrap?: boolean;
  children?: CosmTileNode[];
};

export interface CosmTileRead {
  node: CosmTileNode;
  /** Why the card would show nothing. Unset when it draws. */
  error?: string;
  /** Lines that were skipped because the first word is not a tile element. */
  ignored: string[];
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

function tokenize(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < line.length) {
    while (i < line.length && /\s/.test(line[i])) i++;
    if (i >= line.length) break;
    const ch = line[i];
    if (ch === '"' || ch === "'") {
      const q = ch;
      let s = "";
      i++;
      while (i < line.length && line[i] !== q) {
        if (line[i] === "\\" && i + 1 < line.length) { s += line[i + 1]; i += 2; continue; }
        s += line[i++];
      }
      if (i < line.length) i++;
      out.push('"' + s + '"');
    } else {
      let tok = "";
      while (i < line.length && !/\s/.test(line[i])) {
        if (line[i] === '"' || line[i] === "'") {
          const q = line[i++];
          tok += q;
          while (i < line.length && line[i] !== q) {
            if (line[i] === "\\" && i + 1 < line.length) { tok += line[i] + line[i + 1]; i += 2; continue; }
            tok += line[i++];
          }
          if (i < line.length) tok += line[i++];
        } else {
          tok += line[i++];
        }
      }
      out.push(tok);
    }
  }
  return out;
}

function unquote(tok: string): string {
  if (tok.length >= 2 && ((tok.startsWith('"') && tok.endsWith('"')) || (tok.startsWith("'") && tok.endsWith("'")))) {
    return tok.slice(1, -1);
  }
  return tok;
}

function parseScalar(raw: string): string | number | boolean {
  const s = unquote(raw);
  if (raw !== s) return s;
  if (s === "true") return true;
  if (s === "false") return false;
  if (/^-?\d+(?:\.\d+)?$/.test(s)) return Number(s);
  return s;
}

const KIND_MAP: Record<string, CosmTileNode["type"]> = {
  c: "col",
  col: "col",
  w: "col",
  win: "col",
  r: "row",
  row: "row",
  t: "text",
  text: "text",
  h: "heading",
  heading: "heading",
  b: "badge",
  badge: "badge",
  btn: "button",
  button: "button",
  m: "metric",
  metric: "metric",
  tgl: "badge",
  prog: "progress",
  progress: "progress",
  hr: "divider",
  divider: "divider",
};

const TONES = new Set(["fg", "mut", "acc", "brand", "good", "warn", "bad"]);
const VARIANTS = new Set(["primary", "ghost", "danger"]);

/** A container written with brackets, `c[h Deploy;r[m p95 42]]`, on any line. */
const COMPACT_LINE = /^[ \t]*(?:c|col|r|row|w|win)(?:[ \t]+(?:"(?:\\.|[^"\\\r\n])*"|[^\s"[\];]+))*[ \t]*\[/m;

function onOffLabel(node: CosmTileNode, on: boolean): void {
  node.on = on;
  node.text = `${node.label ?? ""} ${on ? "on" : "off"}`.trim();
  node.tone = on ? "good" : "mut";
}

function fromCompact(n: Cosm2Node): CosmTileNode {
  const id = n.id ? { id: n.id } : {};
  switch (n.type) {
    case "h": return { type: "heading", ...id, text: n.text ?? "" };
    case "t": return { type: "text", ...id, text: n.text ?? "" };
    case "m": return { type: "metric", ...id, label: n.label ?? "", value: n.value ?? "" };
    case "btn": return { type: "button", ...id, label: n.label ?? "", ...(n.variant ? { variant: n.variant === "secondary" ? "ghost" : n.variant } : {}) };
    case "tgl": {
      const node: CosmTileNode = { type: "badge", ...id, label: n.label ?? "" };
      onOffLabel(node, n.on === true);
      return node;
    }
    case "win": return { type: "col", ...id, children: [{ type: "heading", text: n.title ?? "" }, ...(n.children ?? []).map(fromCompact)] };
    case "row": {
      const children = (n.children ?? []).map(fromCompact);
      return { type: "row", ...id, ...(children.filter((c) => c.type === "metric").length > 2 ? { wrap: true } : {}), children };
    }
    case "col": return { type: "col", ...id, children: (n.children ?? []).map(fromCompact) };
  }
}

/** The same card in compact brackets. Badges become text and progress bars become numbers, which is all brackets have. */
export function toCompactCosm(root: CosmTileNode): string {
  let made = 0;
  const quote = (v: unknown) => `"${String(v ?? "").replace(/[\r\n]+/g, " ").replace(/["\\]/g, "\\$&")}"`;
  const write = (n: CosmTileNode): string => {
    const id = n.id && /^[A-Za-z_]/.test(n.id) ? ` #${n.id}` : "";
    const needsId = () => id || ` #x${++made}`;
    switch (n.type) {
      case "col":
      case "row": return `${n.type === "col" ? "c" : "r"}${id}[${(n.children ?? []).map(write).filter(Boolean).join(";")}]`;
      case "heading": return `h${id} ${quote(n.text ?? n.label)}`;
      case "badge": if (n.on !== undefined) return `tgl${needsId()} ${quote(n.label)} ${n.on ? "on" : "off"}`;
      // falls through
      case "text": return `t${id} ${quote(n.text ?? n.label)}`;
      case "button": return `btn${needsId()} ${quote(n.label)}${n.variant === "primary" || n.variant === "ghost" || n.variant === "danger" ? ` ${n.variant}` : ""}`;
      case "metric":
      case "progress": return `m${id} ${quote(n.label)} ${quote(`${n.value ?? ""}${n.unit ?? ""}`)}`;
      case "divider": return "";
    }
  };
  return write(root.children ? root : { type: "col", children: [root] });
}

function drawsSomething(node: CosmTileNode): boolean {
  return node.children ? node.children.some(drawsSomething) : true;
}

/** Reads both card styles: one element per line with indentation, or compact brackets. Never throws. */
export function readCosmTile(cosm: string): CosmTileRead {
  const text = String(cosm ?? "");
  let compactError = "";
  if (COMPACT_LINE.test(text)) {
    try {
      const node = fromCompact(parseCOSM(text.replace(/^[ \t]*#.*$/gm, "")).root);
      return drawsSomething(node) ? { node, ignored: [] } : { node, error: "the card is empty", ignored: [] };
    } catch (cause) {
      const at = /^L(\d+):/.exec(cause instanceof Error ? cause.message : "");
      compactError = `could not read this compact card${at ? ` (line ${at[1]})` : ""}. Inside brackets use h "text", t "text", m "label" value, tgl #id "label" on|off, btn #id "label" primary|ghost|danger, and close every bracket. Badges, progress bars, gap= and card= need one element per line with indentation`;
    }
  }
  const ignored: string[] = [];
  const node = parseIndentedTile(text, ignored);
  if (compactError) return { node, error: compactError, ignored };
  return drawsSomething(node) ? { node, ignored } : { node, error: "no tile elements found in the card", ignored };
}

export function parseCosmTile(cosm: string): CosmTileNode {
  return readCosmTile(cosm).node;
}

function parseIndentedTile(cosm: string, ignored: string[]): CosmTileNode {
  const rawLines = String(cosm ?? "").replace(/\r\n/g, "\n").split("\n");
  const root: CosmTileNode = { type: "col", gap: 4, pad: 0, children: [] };
  const stack: Array<{ indent: number; node: CosmTileNode }> = [{ indent: -1, node: root }];

  for (const raw of rawLines) {
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const indent = raw.match(/^\s*/)?.[0].length ?? 0;
    const tokens = tokenize(raw.trim());
    if (!tokens.length) continue;
    const mapped = KIND_MAP[tokens[0]];
    if (!mapped) {
      ignored.push(raw.trim().slice(0, 80));
      continue;
    }

    const node: CosmTileNode = { type: mapped };
    if (mapped === "col" || mapped === "row") node.children = [];

    const positional: string[] = [];
    for (let i = 1; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.startsWith("#") && SAFE_ID.test(tok.slice(1))) {
        node.id = tok.slice(1);
        continue;
      }
      const eq = tok.indexOf("=");
      if (eq > 0 && /^[a-zA-Z_]\w*$/.test(tok.slice(0, eq))) {
        const k = tok.slice(0, eq);
        const v = parseScalar(tok.slice(eq + 1));
        if (k === "text" || k === "label" || k === "unit" || k === "tone" || k === "variant") {
          (node as Record<string, unknown>)[k] = String(v);
        } else if (k === "value") {
          node.value = typeof v === "boolean" ? String(v) : v;
        } else if (k === "gap" || k === "pad" || k === "max") {
          if (typeof v === "number" && Number.isFinite(v)) (node as Record<string, unknown>)[k] = v;
        } else if (k === "card") {
          node.card = v === true || v === "true";
        }
        continue;
      }
      positional.push(tok);
    }

    const pos = positional.slice();
    if (tokens[0] === "win" || tokens[0] === "w") {
      if (pos.length) node.children!.push({ type: "heading", text: unquote(pos.shift()!) });
    } else if (tokens[0] === "tgl") {
      if (pos.length) node.label = unquote(pos.shift()!);
      onOffLabel(node, pos[0] === "on" || pos[0] === "1");
    } else if (mapped === "text" || mapped === "heading" || mapped === "badge") {
      if (pos.length) node.text = unquote(pos.shift()!);
      if (pos.length && TONES.has(pos[0])) node.tone = pos.shift();
    } else if (mapped === "button") {
      if (pos.length) node.label = unquote(pos.shift()!);
      if (pos.length && VARIANTS.has(pos[0])) node.variant = pos.shift();
    } else if (mapped === "metric") {
      if (pos.length) node.label = unquote(pos.shift()!);
      if (pos.length) node.value = parseScalar(pos.shift()!) as string | number;
      if (pos.length) node.unit = unquote(pos.shift()!);
    } else if (mapped === "progress") {
      if (pos.length) {
        const first = parseScalar(pos.shift()!);
        if (typeof first === "number") node.value = first;
        else {
          node.label = String(first);
          if (pos.length) {
            const second = parseScalar(pos.shift()!);
            if (typeof second === "number") node.value = second;
          }
        }
      }
      if (pos.length && TONES.has(pos[0])) node.tone = pos.shift();
    }

    while (stack.length > 1 && stack[stack.length - 1].indent >= indent) stack.pop();
    const parent = stack[stack.length - 1].node;
    if (parent.children) parent.children.push(node);
    if (mapped === "col" || mapped === "row") stack.push({ indent, node });
  }

  return root.children && root.children.length === 1 ? root.children[0] : root;
}

export function applyCosmPatchToNode(root: CosmTileNode, patch: string): CosmTileNode {
  const clone: CosmTileNode = JSON.parse(JSON.stringify(root));
  const byId = new Map<string, CosmTileNode>();
  const parentOf = new Map<string, { parent: CosmTileNode; idx: number }>();

  const index = (node: CosmTileNode) => {
    if (node.id) byId.set(node.id, node);
    if (node.children) {
      node.children.forEach((child, idx) => {
        if (child.id) parentOf.set(child.id, { parent: node, idx });
        index(child);
      });
    }
  };
  index(clone);

  for (const raw of String(patch ?? "").replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const tokens = tokenize(line);
    const op = tokens[0];
    if (op === "set" && tokens[1]?.startsWith("#")) {
      const target = byId.get(tokens[1].slice(1));
      if (!target) continue;
      for (let i = 2; i < tokens.length; i++) {
        const eq = tokens[i].indexOf("=");
        if (eq <= 0) continue;
        const k = tokens[i].slice(0, eq);
        const v = parseScalar(tokens[i].slice(eq + 1));
        if (k === "text" || k === "label" || k === "unit" || k === "tone" || k === "variant") {
          (target as Record<string, unknown>)[k] = String(v);
        } else if (k === "value") {
          target.value = typeof v === "boolean" ? String(v) : v;
        } else if (k === "on") {
          if (target.on !== undefined) onOffLabel(target, v === true || v === 1 || v === "on");
        } else if (k === "max" || k === "gap" || k === "pad") {
          if (typeof v === "number" && Number.isFinite(v)) (target as Record<string, unknown>)[k] = v;
        }
      }
    } else if (op === "del" && tokens[1]?.startsWith("#")) {
      const loc = parentOf.get(tokens[1].slice(1));
      if (loc && loc.parent.children) {
        loc.parent.children.splice(loc.idx, 1);
      }
    }
  }
  return clone;
}

export function compileCosmTileSvelte(cosm: string, title = "COSM Tile"): { source: string; spec: CosmTileNode; error?: string; ignored: string[] } {
  const { node: spec, error, ignored } = readCosmTile(cosm);
  const specJson = JSON.stringify(spec).replace(/</g, "\\u003c");
  const titleJson = JSON.stringify(title).replace(/</g, "\\u003c");

  const source = `<script>
  const INITIAL_SPEC = ${specJson};
  const TILE_TITLE = ${titleJson};

  let state = $state(window.myAxTile?.state ?? {});
  let boxW = $state(232);
  let boxH = $state(74);
  let rootEl = $state(null);

  function clone(v) { return JSON.parse(JSON.stringify(v)); }

  function applyPatch(base, patchText) {
    const next = clone(base);
    if (!patchText || typeof patchText !== "string") return next;
    const byId = new Map();
    const parentOf = new Map();
    function walk(n) {
      if (n && n.id) byId.set(n.id, n);
      if (n && Array.isArray(n.children)) {
        n.children.forEach((c, idx) => {
          if (c && c.id) parentOf.set(c.id, { parent: n, idx });
          walk(c);
        });
      }
    }
    walk(next);
    for (const raw of patchText.split(/\\r?\\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const tokens = line.match(/"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|\\S+/g) || [];
      const op = tokens[0];
      if (op === "set" && tokens[1] && tokens[1].startsWith("#")) {
        const target = byId.get(tokens[1].slice(1));
        if (!target) continue;
        for (let i = 2; i < tokens.length; i++) {
          const eq = tokens[i].indexOf("=");
          if (eq <= 0) continue;
          const k = tokens[i].slice(0, eq);
          let v = tokens[i].slice(eq + 1);
          const quoted = (v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"));
          if (quoted) v = v.slice(1, -1);
          const val = !quoted && /^-?\\d+(?:\\.\\d+)?$/.test(v) ? Number(v) : v;
          if (k === "text" || k === "label" || k === "unit" || k === "tone" || k === "variant") target[k] = String(val);
          else if (k === "on" && target.on !== undefined) {
            target.on = val === "true" || val === "on" || val === 1;
            target.text = ((target.label ?? "") + (target.on ? " on" : " off")).trim();
            target.tone = target.on ? "good" : "mut";
          }
          else if (k === "value" || k === "max" || k === "gap" || k === "pad") target[k] = val;
        }
      } else if (op === "del" && tokens[1] && tokens[1].startsWith("#")) {
        const loc = parentOf.get(tokens[1].slice(1));
        if (loc) loc.parent.children.splice(loc.idx, 1);
      }
    }
    return next;
  }

  let spec = $derived(state?.cosmPatch ? applyPatch(INITIAL_SPEC, state.cosmPatch) : INITIAL_SPEC);
  let compact = $derived(boxH <= 36 || boxW <= 140);

  $effect(() => window.myAxTile?.onUpdate((s) => { state = s; }));
  $effect(() => {
    if (!rootEl || typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r) { boxW = Math.round(r.width); boxH = Math.round(r.height); }
    });
    ro.observe(rootEl);
    return () => ro.disconnect();
  });

  function toneColor(t) {
    if (t === "brand" || t === "acc") return "var(--brand)";
    if (t === "good") return "var(--good)";
    if (t === "warn") return "var(--warn)";
    if (t === "bad") return "var(--bad)";
    if (t === "mut") return "var(--fg-mut)";
    return "var(--fg)";
  }
  function sendBtn(n) {
    window.myAxTile?.send?.(n.label || n.id || "tap");
  }
</script>

{#snippet renderNode(n)}
  {#if n.type === "col"}
    <div class="c-col" class:c-card={Boolean(n.card)} style={"gap:" + (compact ? 2 : (n.gap ?? 4)) + "px;padding:" + (n.pad ?? 0) + "px"}>
      {#each n.children ?? [] as child}{#if child}{@render renderNode(child)}{/if}{/each}
    </div>
  {:else if n.type === "row"}
    <div class="c-row" class:c-wrap={Boolean(n.wrap) && !compact} class:c-card={Boolean(n.card)} style={"gap:" + (compact ? 4 : (n.gap ?? 6)) + "px;padding:" + (n.pad ?? 0) + "px"}>
      {#each n.children ?? [] as child}{#if child}{@render renderNode(child)}{/if}{/each}
    </div>
  {:else if n.type === "heading"}
    <div class="c-head">{n.text ?? ""}</div>
  {:else if n.type === "text"}
    <span class="c-text" style={"color:" + toneColor(n.tone)}>{n.text ?? ""}</span>
  {:else if n.type === "badge"}
    <span class="c-badge" class:c-onoff={n.on !== undefined} style={"color:" + toneColor(n.tone) + ";border-color:" + toneColor(n.tone)}>{n.text ?? ""}</span>
  {:else if n.type === "metric"}
    <div class="c-metric">
      {#if !compact}<span class="c-label">{n.label ?? ""}</span>{/if}
      <strong class="c-val">{n.value ?? ""}{n.unit ?? ""}</strong>
    </div>
  {:else if n.type === "progress"}
    <div class="c-prog" role="progressbar" aria-valuenow={Number(n.value ?? 0)} aria-valuemin={0} aria-valuemax={Number(n.max ?? 100)} aria-label={n.label ?? "Progress"}>
      <div class="c-prog-fill" style={"width:" + Math.max(0, Math.min(100, (Number(n.value ?? 0) / Number(n.max ?? 100)) * 100)) + "%;background:" + toneColor(n.tone || "brand")}></div>
    </div>
  {:else if n.type === "button"}
    <button type="button" class="c-btn" class:c-btn-primary={n.variant !== "ghost" && n.variant !== "danger"} class:c-btn-danger={n.variant === "danger"} onclick={() => sendBtn(n)}>{n.label ?? "Run"}</button>
  {:else if n.type === "divider"}
    <hr class="c-hr" />
  {/if}
{/snippet}

<div bind:this={rootEl} class="cosm-tile" class:compact role="region" aria-label={TILE_TITLE} aria-live="polite">
  {@render renderNode(spec)}
</div>

<style>
  .cosm-tile {
    width: 100%; height: 100%; overflow: hidden;
    display: flex; flex-direction: column; justify-content: center;
    font-family: -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
    font-size: 11px; line-height: 1.25; color: var(--fg);
  }
  .cosm-tile.compact { font-size: 10px; }
  .c-col { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
  .c-row { display: flex; align-items: center; justify-content: space-between; min-width: 0; }
  .c-wrap { flex-wrap: wrap; justify-content: flex-start; row-gap: 1px !important; column-gap: 10px !important; }
  .c-wrap .c-metric { max-width: 100%; }
  .c-wrap .c-label { flex: none; }
  .c-wrap .c-val { overflow: hidden; text-overflow: ellipsis; }
  .c-card { border: 1px solid var(--line); border-radius: 6px; background: color-mix(in srgb, var(--fg) 4%, transparent); }
  .c-head { font-weight: 600; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .c-text { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .c-badge {
    display: inline-flex; align-items: center; flex: none;
    padding: 0 5px; height: 16px; border-radius: 999px;
    border: 1px solid var(--line); font-size: 9.5px; font-weight: 600;
    white-space: nowrap;
  }
  .c-onoff { align-self: center; }
  .c-col > .c-onoff { align-self: flex-start; }
  .c-metric { display: flex; align-items: baseline; gap: 4px; min-width: 0; }
  .c-label { color: var(--fg-mut); font-size: 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .c-val { font-variant-numeric: tabular-nums; font-size: 12px; color: var(--fg); white-space: nowrap; }
  .c-prog { width: 100%; height: 4px; border-radius: 999px; background: var(--line); overflow: hidden; }
  .c-prog-fill { height: 100%; border-radius: 999px; }
  .c-btn {
    border: 1px solid var(--line); background: transparent; color: var(--fg);
    border-radius: 6px; padding: 2px 7px; font-size: 10px; font-weight: 600; cursor: pointer; flex: none;
  }
  .c-btn-primary { background: var(--brand); border-color: var(--brand); color: #fff; }
  .c-btn-danger { border-color: var(--bad); color: var(--bad); }
  .c-btn:focus-visible { outline: 2px solid var(--brand); outline-offset: 1px; }
  .c-hr { border: 0; border-top: 1px solid var(--line); margin: 2px 0; width: 100%; }
</style>`;

  return { source, spec, ...(error ? { error } : {}), ignored };
}
