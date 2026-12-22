import type { Hono } from "hono";
import type { AppEnv } from "../app-env";

const BRAND_CSS_TOKENS = `:root {
  --s-canvas: #f3f1ed;
  --s-sidebar: #eae8e3;
  --s-card: #fefefd;
  --s-track: #e6e4df;
  --s-selected: #fefefd;
  --s-fg: #1f1a17;
  --s-muted: #4d463f;
  --s-border: rgb(74 43 24 / 0.14);
  --s-border-strong: rgb(74 43 24 / 0.28);
  --s-brand: #f6821f;
  --s-good: #136a34;
  --s-warn: #7a5206;
  --s-bad: #b3261e;
  --s-shadow: 0 28px 80px rgb(74 43 24 / 0.16), 0 2px 10px rgb(74 43 24 / 0.08);
  --s-radius-shell: 20px;
  --s-radius-card: 12px;
  --s-radius-control: 9px;
  --s-radius-thumb: 6px;
  --s-radius-pill: 999px;
  --s-font-sans: "Inter", system-ui, -apple-system, sans-serif;
  --s-font-mono: "Obel Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
}

.dark {
  --s-canvas: #151413;
  --s-sidebar: #0e0e0d;
  --s-card: #1d1c1a;
  --s-track: #111110;
  --s-selected: #2d2a26;
  --s-fg: #f7f5f2;
  --s-muted: #b7b1a9;
  --s-border: rgb(226 215 195 / 0.11);
  --s-border-strong: rgb(226 215 195 / 0.24);
  --s-brand: #f6821f;
  --s-good: #4ade80;
  --s-warn: #d49a29;
  --s-bad: #f87171;
  --s-shadow: 0 36px 110px rgb(0 0 0 / 0.56), 0 6px 20px rgb(0 0 0 / 0.26);
}`;

export const MY_AX_DESIGN_SKILL_MD = `---
name: my-ax-design
description: "Design, build, or review My AX interfaces, Settings panels, Canvas artifacts, companion pages, and brand assets. Enforces Inter and Obel Mono typography, Warm Linen and Obsidian surfaces, concentric geometry, instant hover states, honest status reporting, and single-operator Access safety."
metadata:
  version: "1.0.0"
---

# Design like My AX

Build and review My AX surfaces with quiet precision. My AX is a single-operator agent environment running on Cloudflare behind Access. Every panel, Settings view, Canvas card, and companion page inherits one shared grammar: tactile warm stone in light mode, low-glare obsidian in dark mode, one orange accent, two self-hosted variable fonts, and honest operational evidence.

## Priority order

When requirements compete, protect them in this order:

1. Preserve Access authentication, owner scoping, CSP boundaries, real receipts, and factual state.
2. Preserve host routes, file structure, self-hosted assets, and existing Svelte or Hono conventions.
3. Make the operator's task, current state, and primary action clear in the first viewport.
4. Apply the My AX visual system: Warm Linen and Obsidian surfaces, Inter, Obel Mono, and concentric geometry.
5. Remove any border, card, badge, label, or motion that does not earn its space.

## Typography

Use two self-hosted variable faces from \`/static/fonts/\` with \`font-display: swap\` and zero external font CDN requests:

- **Inter** (\`/static/fonts/inter-latin-wght.woff2\`, weights \`100 900\`): the single sans face for hero titles, headings, body copy, labels, controls, tables, counts, dates, and KPIs. Keep \`font-optical-sizing: auto\`.
- **Obel Mono** (\`/static/fonts/obel-mono-vf.woff2\`, weights \`100 900\`, SIL OFL 1.1): used strictly for code, commands, file paths, CSS tokens, keycaps, timestamps, commit SHAs, model IDs, and operational identifiers. Set only the identifier in mono, never full prose sentences.

Typography rules:

- **14px content floor.** Body copy, controls, row titles, buttons, and table cells stay at \`14px\`. Reserve \`16px\` and above for headings and subheadings.
- **Scale inline mono to 0.9em.** Inline \`<code>\` inside prose uses \`font-size: 0.9em\` so monospace glyphs sit optically level with Inter.
- **Always sentence-case headings.** Never Title Case or ALL-CAPS headings or group labels. Preserve proper product names (\`My AX\`, \`Cloudflare\`, \`Settings\`, \`Canvas\`, \`Workers\`).
- **Never use \`font-bold\` (700).** Use \`400\` for body text, \`500\` for controls, inline emphasis, and display hero titles, and \`600\` for pane and section headings.
- **Keep natural font tracking.** Never add wide \`tracking-*\` to labels, eyebrows, or body copy. Rely on \`Inter\` optical sizing.
- **Use tabular numerals.** Apply \`font-variant-numeric: tabular-nums\` on counts, timestamps, metrics, and aligned columns.

## Color and surfaces

Design primarily in neutral stone tones. Spend color only to signal focus, active state, or real operational status, paired with a non-color cue:

- **Warm Linen (light):** sidebar \`#eae8e3\`, canvas \`#f3f1ed\`, card and selected \`#fefefd\`, track \`#e6e4df\`, primary ink \`#1f1a17\`, muted ink \`#4d463f\`, hairline \`rgb(74 43 24 / 0.14)\`.
- **Obsidian (dark):** sidebar \`#0e0e0d\`, canvas \`#151413\`, card \`#1d1c1a\`, track \`#111110\`, selected \`#2d2a26\`, primary ink \`#f7f5f2\`, muted ink \`#b7b1a9\`, hairline \`rgb(226 215 195 / 0.11)\`.
- **Semantic accents:** brand focus and active dot \`#f6821f\`, good \`#136a34\` (light) / \`#4ade80\` (dark), warn \`#7a5206\` (light) / \`#d49a29\` (dark), danger \`#b3261e\` (light) / \`#f87171\` (dark).

- **Archive pigments:** burnt amber \`#C85A17\`, ochre mustard \`#D49A29\`, concrete grey \`#8A847C\`, walnut wood \`#4A2B18\`, avocado olive \`#555A3A\`, aged parchment \`#E2D7C3\`, safety orange \`#E65100\`. Use them for hairlines, activity bars, and fills. On light surfaces, amber, ochre, concrete, and safety orange fail text contrast, so set text in \`#9a4310\` or \`#7a5206\`.
- **Show branching with a hairline.** Connect child sessions to their parent with a 1px concrete line, and turn only the active branch burnt amber.

Surface rules:

- **Never stack cards inside cards.** Earn every container. Prefer spacing and hairlines before adding another box.
- **Never mix \`border\` with drop shadows.** On elevated floating surfaces (modals, popovers, command shells), replace \`border\` with a crisp 1px ring inside \`box-shadow: 0 0 0 1px var(--s-border), var(--s-shadow)\`.
- **Separate sticky headers with a 1px hairline.** Use a crisp \`border-bottom: 1px solid var(--s-border)\`, not an ornamental drop shadow.

## Layout, spacing, and concentric radii

Distance encodes structure. Give every vertical gap one clear owner:

- **Put related text closer together.** Pair a row title and description tightly (\`2px\` to \`4px\`), separate sibling rows by \`14px\`, groups by \`18px\` to \`24px\`, and major sections by \`48px\`.
- **A heading belongs to what follows.** Space above a heading must be at least twice the space below it.
- **Optically align spacing around text.** Account for line-height: vertical padding inside buttons, pills, and badges stays slightly tighter than horizontal padding.
- **Use concentric border radii.** When nested borders sit \`8px\` or less apart, obey \`outer radius = inner radius + padding\`. Example: segmented track \`9px\` with \`3px\` padding holds \`6px\` active buttons (\`6 + 3 = 9\`).
- **Align inline icons with the first line of text.** Size inline icons to match cap height and wrap in an \`align-items: center; height: 1lh\` container so multi-line text never drags the icon to the middle.
- **Pin primary actions and keep secondary actions overflow-safe.** Keep the primary button and \`•••\` trigger on row 1 with \`flex-shrink: 0\`; expand secondary actions into a full-width wrapped tray below the row divider.
- **Respect mobile touch targets.** Enforce \`min-height: 44px\` and \`min-width: 44px\` on interactive controls under \`(pointer: coarse)\`. Never clip tables or code blocks at \`390px\` viewport width; scroll them inside their own container.

## Interaction and motion

- **Instant hover states.** Never transition \`color\`, \`background-color\`, or \`border-color\` on hover. Hover feedback must snap at \`0ms\` so the interface feels immediate.
- **Default to stillness.** Never add decorative pulsing indicators, auto-scrolling marquees, gradients, glows, or hover lifts. Animate only spatial continuity (disclosure chevron rotation, modal enter, toast reveal) and honor \`prefers-reduced-motion\`.
- **Maintain content size during collapse.** Prevent inner text reflow while an accordion or tray opens or closes.
- **Never conditionally unmount animated dialogs.** Keep dialog roots mounted and toggle visibility via an \`open\` state so enter and exit transitions stay intact.

## Copy, marks, and honesty

- **Write like a trusted operator.** Concrete nouns, active verbs, direct sentences. Name every action with a verb and its object (\`Save files\`, \`Open receipt\`, \`Copy CSS tokens\`).
- **Avoid em dashes and hype words.** Never write seamless, effortless, powerful, robust, blazing, or supercharge. State what the system actually does.
- **Status pills never lie.** Never show an all-clear or connected badge when a probe failed, timed out, or has not run.
- **The wordmark stands alone.** Use \`/static/brand/wordmark.svg\` on light surfaces and \`/static/brand/wordmark-dark.svg\` on dark surfaces. Keep clear space around the mark and never attach improvised pills or lockup badges beside it.

## Reject generated-design reflexes

Do not ship any of these defaults in My AX:

- All-caps tracked eyebrows, kickers, or decorative section numbers.
- Em dashes in headings, labels, or interface descriptions.
- \`font-bold\` (700) headings or body emphasis.
- Transitions on hover color or background changes.
- Nested cards inside cards, or borders combined with drop shadows.
- Decorative gradients, glass blur panels, colored icon tiles, or fake screenshots.
- External font CDNs or unauthenticated routes on employee deployments.

## Verify before handoff

Render the real page locally in Chromium at desktop (\`1280px\`) and mobile (\`390px\`) widths in both Light and Dark themes:

1. Confirm \`document.fonts\` loads \`Inter\` and \`Obel Mono\` with zero 4xx/5xx network errors and zero CSP violations.
2. Confirm headings use sentence case, inline code renders at \`0.9em\`, and no horizontal overflow occurs at \`390px\`.
3. Confirm both Light (Warm Linen) and Dark (Obsidian) preserve clear hierarchy and contrast.
4. Run \`npm run build:assets\`, \`npm run typecheck\`, and the route unit tests.
`;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[ch] ?? ch);
}

function brandCsp(nonce: string): string {
  return `default-src 'none'; script-src 'self' 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'`;
}

export function renderBrandPageHtml(nonce: string, initialTheme: "light" | "dark" = "light"): string {
  const htmlClass = initialTheme === "dark" ? "dark" : "light";
  const script = `(() => {
    const root = document.documentElement;
    const themeBtns = [...document.querySelectorAll("[data-brand-theme]")];
    const applyTheme = (mode) => {
      root.classList.toggle("dark", mode === "dark");
      root.classList.toggle("light", mode !== "dark");
      themeBtns.forEach((btn) => {
        const active = btn.getAttribute("data-brand-theme") === mode;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-pressed", String(active));
      });
    };
    themeBtns.forEach((btn) => btn.addEventListener("click", () => applyTheme(btn.getAttribute("data-brand-theme") || "light")));

    document.addEventListener("keydown", (event) => {
      if (event.defaultPrevented || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key.toLowerCase() !== "d") return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select, [contenteditable]"))) return;
      event.preventDefault();
      applyTheme(root.classList.contains("dark") ? "light" : "dark");
    });

    const navBtns = [...document.querySelectorAll("[data-demo-nav]")];
    const panes = [...document.querySelectorAll("[data-demo-pane]")];
    navBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.getAttribute("data-demo-nav");
        navBtns.forEach((b) => b.classList.toggle("is-active", b === btn));
        panes.forEach((p) => { p.hidden = p.getAttribute("data-demo-pane") !== target; });
      });
    });

    document.querySelectorAll("[data-seg-group]").forEach((group) => {
      const btns = [...group.querySelectorAll("button")];
      btns.forEach((btn) => {
        btn.addEventListener("click", () => {
          btns.forEach((b) => {
            const on = b === btn;
            b.classList.toggle("is-active", on);
            b.setAttribute("aria-pressed", String(on));
          });
        });
      });
    });

    const moreBtn = document.getElementById("demo-more-btn");
    const actionTray = document.getElementById("demo-action-tray");
    if (moreBtn && actionTray) {
      moreBtn.addEventListener("click", () => {
        const open = !actionTray.hidden;
        actionTray.hidden = open;
        moreBtn.setAttribute("aria-expanded", String(!open));
      });
    }

    const toast = document.getElementById("copy-toast");
    let toastTimer = null;
    const notify = (msg) => {
      if (!toast) return;
      toast.textContent = msg;
      toast.classList.add("is-shown");
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => toast.classList.remove("is-shown"), 1600);
    };

    document.querySelectorAll("[data-copy]").forEach((el) => {
      el.addEventListener("click", async () => {
        const value = el.getAttribute("data-copy") || "";
        try {
          await navigator.clipboard.writeText(value);
          notify("Copied " + value);
        } catch {
          notify(value);
        }
      });
    });

    const wireCopyPre = (btnId, preId, okMsg, fallbackMsg) => {
      const btn = document.getElementById(btnId);
      const pre = document.getElementById(preId);
      if (!btn || !pre) return;
      btn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(pre.textContent || "");
          notify(okMsg);
        } catch {
          notify(fallbackMsg);
        }
      });
    };

    wireCopyPre("copy-tokens-btn", "tokens-css-code", "Copied CSS tokens", "Select and copy the CSS block");
    wireCopyPre("copy-skill-btn", "skill-md-code", "Copied My AX SKILL.md", "Select and copy the skill markdown");
  })();`;

  return `<!doctype html>
<html lang="en" class="${htmlClass}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>My AX · Brand and UI system</title>
  <link rel="icon" type="image/png" href="/static/brand/favicon-32.png" />
  <style>
    @font-face {
      font-family: "Inter";
      font-style: normal;
      font-weight: 100 900;
      font-display: swap;
      src: url("/static/fonts/inter-latin-wght.woff2") format("woff2");
    }
    @font-face {
      font-family: "Obel Mono";
      font-style: normal;
      font-weight: 100 900;
      font-display: swap;
      src: url("/static/fonts/obel-mono-vf.woff2") format("woff2");
    }

    :root, html.light {
      color-scheme: light;
      --s-canvas: #f3f1ed;
      --s-sidebar: #eae8e3;
      --s-card: #fefefd;
      --s-track: #e6e4df;
      --s-selected: #fefefd;
      --s-fg: #1f1a17;
      --s-muted: #4d463f;
      --s-border: rgb(74 43 24 / 0.14);
      --s-border-strong: rgb(74 43 24 / 0.28);
      --s-surface-2: rgb(74 43 24 / 0.06);
      --s-brand: #f6821f;
      --s-brand-ink: #9a4310;
      --s-good: #136a34;
      --s-good-bg: rgb(19 106 52 / 0.09);
      --s-good-border: rgb(19 106 52 / 0.26);
      --s-warn: #7a5206;
      --s-warn-bg: rgb(212 154 41 / 0.12);
      --s-warn-border: rgb(122 82 6 / 0.28);
      --s-bad: #b3261e;
      --s-bad-bg: rgb(179 38 30 / 0.08);
      --s-bad-border: rgb(179 38 30 / 0.24);
      --s-shadow: 0 28px 80px rgb(74 43 24 / 0.14), 0 2px 10px rgb(74 43 24 / 0.08);
    }

    html.dark {
      color-scheme: dark;
      --s-canvas: #151413;
      --s-sidebar: #0e0e0d;
      --s-card: #1d1c1a;
      --s-track: #111110;
      --s-selected: #2d2a26;
      --s-fg: #f7f5f2;
      --s-muted: #b7b1a9;
      --s-border: rgb(226 215 195 / 0.11);
      --s-border-strong: rgb(226 215 195 / 0.24);
      --s-surface-2: rgb(226 215 195 / 0.07);
      --s-brand: #f6821f;
      --s-brand-ink: #f6821f;
      --s-good: #4ade80;
      --s-good-bg: color-mix(in srgb, #4ade80 10%, #111110);
      --s-good-border: color-mix(in srgb, #4ade80 32%, transparent);
      --s-warn: #d49a29;
      --s-warn-bg: color-mix(in srgb, #d49a29 10%, #111110);
      --s-warn-border: color-mix(in srgb, #d49a29 35%, transparent);
      --s-bad: #f87171;
      --s-bad-bg: color-mix(in srgb, #f87171 12%, #111110);
      --s-bad-border: color-mix(in srgb, #f87171 35%, transparent);
      --s-shadow: 0 36px 110px rgb(0 0 0 / 0.56), 0 6px 20px rgb(0 0 0 / 0.26);
    }

    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: var(--s-canvas);
      color: var(--s-fg);
      font-family: "Inter", system-ui, -apple-system, sans-serif;
      font-size: 14px;
      line-height: 1.5;
      font-optical-sizing: auto;
      -webkit-font-smoothing: antialiased;
    }
    a { color: inherit; }
    code, pre, kbd, .mono { font-family: "Obel Mono", ui-monospace, SFMono-Regular, Menlo, monospace; }
    code:not(pre code) {
      font-size: 0.9em;
      padding: 1px 5px;
      border-radius: 5px;
      background: var(--s-surface-2);
    }

    .skip-link {
      position: absolute;
      left: 16px;
      top: -64px;
      z-index: 40;
      padding: 8px 14px;
      border-radius: 8px;
      background: var(--s-fg);
      color: var(--s-canvas);
      font-size: 14px;
      font-weight: 500;
      text-decoration: none;
    }
    .skip-link:focus { top: 12px; }

    body::after {
      content: "";
      position: fixed;
      inset: 0;
      z-index: 30;
      pointer-events: none;
      opacity: 0.02;
      background-image: url("data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20width=%22220%22%20height=%22220%22%3E%3Cfilter%20id=%22g%22%3E%3CfeTurbulence%20type=%22fractalNoise%22%20baseFrequency=%220.8%22%20numOctaves=%223%22%20stitchTiles=%22stitch%22/%3E%3CfeColorMatrix%20values=%220%200%200%200%200.45%200%200%200%200%200.3%200%200%200%200%200.18%204%200%200%200%20-1.5%22/%3E%3C/filter%3E%3Crect%20width=%22220%22%20height=%22220%22%20filter=%22url%28%23g%29%22/%3E%3C/svg%3E");
    }
    html.dark body::after { opacity: 0.025; }
    @media (prefers-contrast: more), (forced-colors: active), print { body::after { display: none; } }
    .brand-topbar {
      position: sticky;
      top: 0;
      z-index: 20;
      border-bottom: 1px solid var(--s-border);
      background: var(--s-canvas);
    }
    .brand-topbar__inner {
      max-width: 1080px;
      margin: 0 auto;
      padding: 12px 24px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
    }
    .brand-lockup { display: inline-flex; align-items: center; text-decoration: none; padding: 2px 0; }
    .brand-lockup img { height: 22px; width: auto; display: block; }
    html.dark .logo-for-light { display: none; }
    html.light .logo-for-dark { display: none; }
    .brand-nav { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; font-size: 14px; color: var(--s-muted); }
    .brand-nav a { display: inline-flex; align-items: center; min-height: 24px; padding: 2px 4px; text-decoration: none; font-weight: 500; }
    .brand-nav a:hover { color: var(--s-fg); }

    .page { max-width: 1080px; margin: 0 auto; padding: 40px 24px 96px; }
    .hero { padding: 8px 0 48px; border-bottom: 1px solid var(--s-border); }
    .hero h1 {
      margin: 0 0 12px;
      max-width: 24ch;
      font-size: clamp(32px, 5vw, 48px);
      line-height: 1.08;
      letter-spacing: -0.02em;
      font-weight: 500;
      font-optical-sizing: auto;
    }
    .lede { margin: 0 0 28px; max-width: 64ch; font-size: 15px; line-height: 1.6; color: var(--s-muted); }

    .section { padding: 48px 0; border-bottom: 1px solid var(--s-border); }
    .section:last-of-type { border-bottom: 0; }
    .section h2 { margin: 0 0 6px; font-size: 22px; font-weight: 600; line-height: 1.25; }
    .section__lede { margin: 0 0 24px; max-width: 66ch; font-size: 14px; line-height: 1.55; color: var(--s-muted); }

    .settings-shell {
      border: 0;
      border-radius: 20px;
      background: var(--s-canvas);
      box-shadow: 0 0 0 1px var(--s-border), var(--s-shadow);
      overflow: hidden;
    }
    .settings-header {
      height: 60px;
      padding: 0 16px 0 20px;
      border-bottom: 1px solid var(--s-border);
      display: flex;
      align-items: center;
      gap: 12px;
      background: var(--s-canvas);
    }
    .settings-title { margin: 0; font-size: 16px; font-weight: 600; }
    .settings-search {
      display: flex;
      align-items: center;
      gap: 8px;
      height: 36px;
      width: min(320px, 100%);
      margin-left: auto;
      padding: 0 8px 0 11px;
      border: 1px solid var(--s-border);
      border-radius: 9px;
      background: var(--s-card);
      color: var(--s-muted);
    }
    .settings-search:focus-within {
      color: var(--s-fg);
      border-color: color-mix(in srgb, var(--s-brand) 65%, var(--s-border));
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--s-brand) 14%, transparent);
    }
    .settings-search input {
      border: 0;
      outline: 0;
      background: transparent;
      color: var(--s-fg);
      font: inherit;
      font-size: 14px;
      flex: 1;
      min-width: 0;
    }
    .settings-search kbd {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      height: 22px;
      padding: 0 6px;
      border: 1px solid var(--s-border);
      border-radius: 6px;
      background: var(--s-canvas);
      color: var(--s-muted);
      font-size: 11px;
    }

    .settings-layout {
      display: grid;
      grid-template-columns: 224px minmax(0, 1fr);
      min-height: 360px;
    }
    @media (max-width: 720px) {
      .settings-layout { grid-template-columns: 1fr; }
      .settings-sidebar { border-right: 0 !important; border-bottom: 1px solid var(--s-border); }
    }
    .settings-sidebar {
      border-right: 1px solid var(--s-border);
      background: var(--s-sidebar);
      padding: 14px 10px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .settings-group-label {
      margin: 0;
      padding: 0 10px 6px;
      font-size: 12px;
      font-weight: 500;
      color: var(--s-muted);
    }
    .settings-nav-item {
      display: flex;
      align-items: center;
      gap: 9px;
      width: 100%;
      min-height: 36px;
      padding: 0 10px;
      border: 0;
      border-radius: 9px;
      background: transparent;
      color: var(--s-muted);
      font: 500 14px/1 "Inter", system-ui, -apple-system, sans-serif;
      text-align: left;
      cursor: pointer;
    }
    .settings-nav-item:hover { color: var(--s-fg); background: var(--s-surface-2); }
    .settings-nav-item.is-active {
      color: var(--s-fg);
      background: var(--s-card);
      box-shadow: 0 1px 2px rgb(0 0 0 / 0.06), inset 0 0 0 1px var(--s-border);
    }
    .settings-nav-item.is-active .nav-dot { background: var(--s-brand); }
    .nav-dot { width: 7px; height: 7px; border-radius: 999px; background: currentColor; opacity: 0.55; flex: none; }
    .settings-nav-item.is-active .nav-dot { opacity: 1; }
    .settings-nav-badge {
      margin-left: auto;
      padding: 2px 7px;
      border-radius: 999px;
      background: var(--s-surface-2);
      color: var(--s-muted);
      font-size: 11px;
      font-variant-numeric: tabular-nums;
    }
    .settings-content { padding: 24px 28px 28px; background: var(--s-canvas); min-width: 0; }
    .settings-pane[hidden] { display: none; }
    .settings-pane-title { margin: 0; font-size: 20px; font-weight: 600; line-height: 1.25; }
    .settings-pane-subtitle { margin: 4px 0 18px; font-size: 14px; color: var(--s-muted); }

    .settings-card {
      border: 1px solid var(--s-border);
      border-radius: 12px;
      background: var(--s-card);
      overflow: hidden;
    }
    .settings-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 14px 16px;
      border-bottom: 1px solid color-mix(in srgb, var(--s-border) 80%, transparent);
    }
    .settings-row:last-child { border-bottom: 0; }
    .row-title { display: block; font-size: 14px; font-weight: 500; line-height: 1.35; }
    .row-desc { display: block; margin-top: 2px; font-size: 13px; line-height: 1.45; color: var(--s-muted); }

    .settings-segmented {
      display: inline-grid;
      grid-auto-flow: column;
      grid-auto-columns: 1fr;
      gap: 3px;
      padding: 3px;
      border: 1px solid var(--s-border);
      border-radius: 9px;
      background: var(--s-track);
    }
    .settings-segmented__btn {
      min-height: 32px;
      padding: 0 12px;
      border: 0;
      border-radius: 6px;
      background: transparent;
      color: var(--s-muted);
      font: 500 13px/1 "Inter", system-ui, -apple-system, sans-serif;
      cursor: pointer;
    }
    .settings-segmented__btn:hover { color: var(--s-fg); }
    .settings-segmented__btn.is-active {
      color: var(--s-fg);
      font-weight: 600;
      background: var(--s-selected);
      box-shadow: 0 0 0 1px var(--s-border-strong), 0 1px 3px rgb(0 0 0 / 0.14);
    }

    .settings-field {
      width: 100%;
      min-height: 40px;
      padding: 0 12px;
      border: 1px solid var(--s-border-strong);
      border-radius: 9px;
      background: var(--s-track);
      color: var(--s-fg);
      font: 400 14px/1.2 "Inter", system-ui, -apple-system, sans-serif;
    }
    select.settings-field {
      appearance: none;
      -webkit-appearance: none;
      padding-right: 34px;
      cursor: pointer;
      background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='%238c8982' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");
      background-repeat: no-repeat;
      background-position: right 11px center;
    }
    .settings-field:focus {
      outline: none;
      border-color: color-mix(in srgb, var(--s-brand) 70%, var(--s-border));
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--s-brand) 14%, transparent);
    }

    .settings-btn-primary {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 36px;
      padding: 0 14px;
      border: 0;
      border-radius: 8px;
      background: var(--s-fg);
      color: var(--s-canvas);
      font: 500 14px/1 "Inter", system-ui, -apple-system, sans-serif;
      text-decoration: none;
      cursor: pointer;
    }
    .settings-btn-primary:hover { opacity: 0.88; }
    .job-action-button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 34px;
      padding: 0 12px;
      border: 1px solid var(--s-border);
      border-radius: 8px;
      background: var(--s-card);
      color: var(--s-fg);
      font: 500 14px/1 "Inter", system-ui, -apple-system, sans-serif;
      text-decoration: none;
      cursor: pointer;
    }
    .job-action-button:hover { border-color: var(--s-border-strong); background: var(--s-surface-2); }
    .job-action-button.is-danger { color: var(--s-bad); }
    .settings-link-btn {
      padding: 6px 10px;
      border: 0;
      border-radius: 6px;
      background: transparent;
      color: var(--s-brand-ink);
      font: 500 14px/1 "Inter", system-ui, -apple-system, sans-serif;
      cursor: pointer;
    }
    .settings-link-btn:hover { background: color-mix(in srgb, var(--s-brand) 12%, transparent); }

    .status-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 28px;
      padding: 0 10px;
      border-radius: 999px;
      border: 1px solid var(--s-border);
      background: var(--s-track);
      color: var(--s-muted);
      font-size: 13px;
      font-weight: 500;
    }
    .status-pill.is-warn { color: var(--s-warn); border-color: var(--s-warn-border); background: var(--s-warn-bg); }
    .status-pill.is-good { color: var(--s-good); border-color: var(--s-good-border); background: var(--s-good-bg); }
    .status-dot { width: 6px; height: 6px; border-radius: 999px; background: currentColor; flex: none; }

    .card-tray {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: flex-end;
      gap: 8px;
      padding: 10px 14px;
      border-top: 1px solid var(--s-border);
      background: color-mix(in srgb, var(--s-track) 55%, var(--s-card));
    }
    .card-tray[hidden] { display: none; }

    .grid-2 { display: grid; gap: 16px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .grid-3 { display: grid; gap: 16px; grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .grid-4 { display: grid; gap: 12px; grid-template-columns: repeat(4, minmax(0, 1fr)); }
    @media (max-width: 900px) { .grid-4 { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    @media (max-width: 780px) { .grid-2, .grid-3, .grid-4 { grid-template-columns: 1fr; } }

    .swatch-grid { display: grid; gap: 10px; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); }
    .swatch {
      text-align: left;
      padding: 0;
      border: 1px solid var(--s-border);
      border-radius: 12px;
      background: var(--s-card);
      overflow: hidden;
      cursor: pointer;
      color: inherit;
      font: inherit;
    }
    .swatch:hover { border-color: var(--s-border-strong); }
    .swatch__chip { height: 62px; width: 100%; border-bottom: 1px solid var(--s-border); }
    .swatch__meta { padding: 10px 12px; }
    .swatch__name { display: block; font-size: 14px; font-weight: 500; }
    .swatch__val { display: block; margin-top: 2px; font-size: 12px; color: var(--s-muted); }

    .tile {
      position: relative;
      min-height: 180px;
      border-radius: 12px;
      padding: 28px;
      display: grid;
      place-items: center;
    }
    .tile--paper { background: #f3f1ed; border: 1px solid rgb(74 43 24 / 0.14); color: #1f1a17; }
    .tile--night { background: #151413; border: 1px solid rgb(226 215 195 / 0.12); color: #f7f5f2; }
    .tile__label { position: absolute; left: 14px; bottom: 10px; font-size: 12px; opacity: 0.72; }

    details.disclosure-card {
      border: 1px solid var(--s-border);
      border-radius: 12px;
      background: var(--s-card);
      overflow: hidden;
    }
    details.disclosure-card summary {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      min-height: 52px;
      padding: 12px 16px;
      cursor: pointer;
      list-style: none;
      font-size: 14px;
      font-weight: 500;
    }
    details.disclosure-card summary::-webkit-details-marker { display: none; }
    details.disclosure-card[open] .chev { transform: rotate(180deg); }
    .chev { transition: transform 160ms ease; color: var(--s-muted); }
    .disclosure-body { padding: 0 16px 14px; font-size: 14px; line-height: 1.55; color: var(--s-muted); }

    .table-wrap { width: 100%; overflow-x: auto; }
    .spec-table { width: 100%; border-collapse: collapse; font-size: 14px; }
    .spec-table th, .spec-table td { text-align: left; padding: 11px 14px; border-bottom: 1px solid var(--s-border); vertical-align: top; }
    .spec-table th { font-size: 13px; color: var(--s-muted); font-weight: 500; }
    .spec-table tbody tr:last-child td { border-bottom: 0; }

    .rules-list { display: grid; gap: 16px; }
    .rule-item {
      border: 1px solid var(--s-border);
      border-radius: 12px;
      background: var(--s-card);
      padding: 18px 20px;
    }
    .rule-item__head { display: flex; align-items: baseline; gap: 10px; margin-bottom: 4px; }
    .rule-item__num { font-size: 12px; color: var(--s-muted); font-variant-numeric: tabular-nums; flex: none; }
    .rule-item__title { margin: 0; font-size: 16px; font-weight: 600; line-height: 1.3; }
    .rule-item__desc { margin: 0 0 14px; max-width: 68ch; font-size: 14px; line-height: 1.5; color: var(--s-muted); }
    .rule-compare { display: grid; gap: 12px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
    @media (max-width: 720px) { .rule-compare { grid-template-columns: 1fr; } }
    .rule-pane {
      border: 1px solid var(--s-border);
      border-radius: 9px;
      background: var(--s-canvas);
      padding: 12px 14px;
      min-width: 0;
    }
    .rule-pane__tag {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      margin-bottom: 10px;
      font-size: 12px;
      font-weight: 500;
    }
    .rule-pane__tag--good { color: var(--s-good); }
    .rule-pane__tag--bad { color: var(--s-bad); }
    .rule-demo-hover-fast {
      min-height: 34px;
      padding: 0 12px;
      border: 1px solid var(--s-border);
      border-radius: 8px;
      background: var(--s-card);
      color: var(--s-fg);
      font: 500 14px/1 "Inter", system-ui, -apple-system, sans-serif;
      cursor: pointer;
    }
    .rule-demo-hover-fast:hover { background: var(--s-fg); color: var(--s-canvas); border-color: var(--s-fg); }
    .rule-demo-hover-slow {
      min-height: 34px;
      padding: 0 12px;
      border: 1px solid var(--s-border);
      border-radius: 8px;
      background: var(--s-card);
      color: var(--s-fg);
      font: 500 14px/1 "Inter", system-ui, -apple-system, sans-serif;
      cursor: pointer;
      transition: background 380ms ease, color 380ms ease, border-color 380ms ease;
    }
    .rule-demo-hover-slow:hover { background: var(--s-fg); color: var(--s-canvas); border-color: var(--s-fg); }
    .rule-concentric-outer {
      display: inline-flex;
      padding: 4px;
      border: 1px solid var(--s-border-strong);
      background: var(--s-track);
    }
    .rule-concentric-inner {
      padding: 6px 12px;
      background: var(--s-card);
      border: 1px solid var(--s-border);
      font-size: 13px;
      font-weight: 500;
    }
    .rule-icon-row { display: flex; gap: 8px; font-size: 14px; line-height: 1.45; }
    .rule-icon-slot { display: inline-flex; align-items: center; height: 1lh; flex: none; color: var(--s-brand-ink); }

    .priority-card {
      border: 1px solid var(--s-border);
      border-radius: 12px;
      background: var(--s-card);
      padding: 14px 16px;
    }
    .priority-card__num { display: block; font-size: 12px; color: var(--s-muted); font-variant-numeric: tabular-nums; margin-bottom: 4px; }
    .priority-card__title { display: block; font-size: 14px; font-weight: 600; margin-bottom: 4px; }
    .priority-card__desc { display: block; font-size: 13px; line-height: 1.45; color: var(--s-muted); }

    pre.code-block {
      margin: 0;
      padding: 16px 18px;
      border-radius: 12px;
      border: 1px solid var(--s-border);
      background: var(--s-sidebar);
      color: var(--s-fg);
      font-size: 12.5px;
      line-height: 1.6;
      overflow-x: auto;
      max-height: 540px;
    }

    .copy-toast {
      position: fixed;
      right: 20px;
      bottom: 20px;
      padding: 8px 13px;
      border-radius: 999px;
      background: var(--s-fg);
      color: var(--s-canvas);
      font-size: 13px;
      font-weight: 500;
      opacity: 0;
      transform: translateY(6px);
      pointer-events: none;
      transition: opacity 140ms ease, transform 140ms ease;
    }
    .copy-toast.is-shown { opacity: 1; transform: translateY(0); }

    @media (pointer: coarse) {
      .settings-segmented__btn,
      .settings-btn-primary,
      .job-action-button,
      .settings-nav-item { min-height: 44px; }
    }
    @media (prefers-reduced-motion: reduce) {
      .chev, .copy-toast, .rule-demo-hover-slow { transition: none; }
    }
  </style>
</head>
<body>
  <a class="skip-link" href="#main-content">Skip to content</a>
  <header class="brand-topbar">
    <div class="brand-topbar__inner">
      <a class="brand-lockup" href="/">
        <img class="logo-for-light" src="/static/brand/wordmark.svg" alt="My AX" />
        <img class="logo-for-dark" src="/static/brand/wordmark-dark.svg" alt="My AX" />
      </a>
      <nav class="brand-nav" aria-label="Brand sections">
        <a href="#surface">Surface</a>
        <a href="#color">Color</a>
        <a href="#controls">Controls</a>
        <a href="#rules">Rules</a>
        <a href="#anatomy">Anatomy</a>
        <a href="#type">Type</a>
        <a href="#marks">Marks</a>
        <a href="#tokens">Tokens</a>
        <a href="#skill">Skill</a>
      </nav>
      <div class="settings-segmented" role="group" aria-label="Preview theme (press D to toggle)" title="Press D to toggle theme">
        <button type="button" class="settings-segmented__btn ${initialTheme === "light" ? "is-active" : ""}" data-brand-theme="light" aria-pressed="${initialTheme === "light"}">Light</button>
        <button type="button" class="settings-segmented__btn ${initialTheme === "dark" ? "is-active" : ""}" data-brand-theme="dark" aria-pressed="${initialTheme === "dark"}">Dark</button>
      </div>
    </div>
  </header>

  <main class="page" id="main-content">
    <section class="hero" id="surface">
      <h1>Warm stone, quiet hairlines, one orange accent.</h1>
      <p class="lede">
        The My AX interface centers on the Settings command surface: tactile Warm Linen light mode, low-glare Obsidian dark mode,
        concentric pill tracks, and clear row hierarchy. Every panel, card, and Canvas app inherits this grammar.
      </p>

      <div class="settings-shell" aria-label="Interactive Settings command surface specimen">
        <div class="settings-header">
          <h2 class="settings-title">Settings</h2>
          <label class="settings-search">
            <span aria-hidden="true">⌕</span>
            <input type="search" placeholder="Search settings…" aria-label="Search settings specimen" />
            <kbd>⌘K</kbd>
          </label>
        </div>
        <div class="settings-layout">
          <aside class="settings-sidebar">
            <div>
              <p class="settings-group-label">Preferences</p>
              <button type="button" class="settings-nav-item is-active" data-demo-nav="general">
                <span class="nav-dot"></span><span>General</span>
              </button>
              <button type="button" class="settings-nav-item" data-demo-nav="computers">
                <span class="nav-dot"></span><span>Computers</span><span class="settings-nav-badge">2</span>
              </button>
              <button type="button" class="settings-nav-item" data-demo-nav="connections">
                <span class="nav-dot"></span><span>Connections</span>
              </button>
            </div>
          </aside>
          <div class="settings-content">
            <div class="settings-pane" data-demo-pane="general">
              <h3 class="settings-pane-title">General</h3>
              <p class="settings-pane-subtitle">Appearance, default model, and operational controls.</p>
              <div class="settings-card">
                <div class="settings-row">
                  <div>
                    <span class="row-title">Theme</span>
                    <span class="row-desc">Match your OS or lock Warm Linen or Obsidian. Press <code>D</code> here to flip.</span>
                  </div>
                  <div class="settings-segmented" data-seg-group>
                    <button type="button" class="settings-segmented__btn" aria-pressed="false">System</button>
                    <button type="button" class="settings-segmented__btn is-active" aria-pressed="true">Light</button>
                    <button type="button" class="settings-segmented__btn" aria-pressed="false">Dark</button>
                  </div>
                </div>
                <div class="settings-row">
                  <div>
                    <span class="row-title">Tab reply timing</span>
                    <span class="row-desc">Pre-generate while streaming so replies arrive immediately.</span>
                  </div>
                  <span class="status-pill is-good"><span class="status-dot"></span>While streaming</span>
                </div>
              </div>
            </div>

            <div class="settings-pane" data-demo-pane="computers" hidden>
              <h3 class="settings-pane-title">Computers</h3>
              <p class="settings-pane-subtitle">Pinned primary action and overflow-safe secondary action tray.</p>
              <div class="settings-card">
                <div class="settings-row" style="flex-wrap: nowrap;">
                  <div style="min-width:0;flex:1;">
                    <span class="row-title">persist-probe</span>
                    <span class="row-desc">Saved snapshot · Updated <span class="mono" style="font-size:0.9em;font-variant-numeric:tabular-nums;">2026-11-16 20:53:19</span></span>
                  </div>
                  <div style="display:flex;gap:8px;flex:none;">
                    <button type="button" class="job-action-button">Open</button>
                    <button type="button" id="demo-more-btn" class="job-action-button" aria-expanded="true">•••</button>
                  </div>
                </div>
                <div id="demo-action-tray" class="card-tray">
                  <button type="button" class="job-action-button">Save files</button>
                  <button type="button" class="job-action-button">Rename</button>
                  <button type="button" class="job-action-button is-danger">Delete</button>
                </div>
              </div>
            </div>

            <div class="settings-pane" data-demo-pane="connections" hidden>
              <h3 class="settings-pane-title">Connections</h3>
              <p class="settings-pane-subtitle">Paired machines, Cloudflare OIDC identity, and MCP servers.</p>
              <div class="settings-card">
                <div class="settings-row">
                  <div>
                    <span class="row-title">macbook-pro</span>
                    <span class="row-desc">default · 32 tools connected over Access</span>
                  </div>
                  <span class="status-pill is-good"><span class="status-dot"></span>Online</span>
                </div>
                <div class="settings-row">
                  <div>
                    <span class="row-title">Cloudflare OIDC</span>
                    <span class="row-desc">Non-extractable short-lived Worker identity</span>
                  </div>
                  <span class="status-pill is-warn"><span class="status-dot"></span>Ready to bind</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section class="section" id="color">
      <h2>Color and elevation</h2>
      <p class="section__lede">
        Five neutral steps carry every surface without heavy shadows. Click any swatch to copy its hex value.
      </p>
      <div class="grid-2" style="margin-bottom: 18px;">
        <div class="settings-card" style="padding: 16px;">
          <p class="settings-group-label" style="padding-left:0;">Warm Linen · Light</p>
          <div class="swatch-grid">
            <button type="button" class="swatch" data-copy="#eae8e3"><div class="swatch__chip" style="background:#eae8e3"></div><div class="swatch__meta"><span class="swatch__name">Sidebar</span><span class="swatch__val mono">#eae8e3</span></div></button>
            <button type="button" class="swatch" data-copy="#f3f1ed"><div class="swatch__chip" style="background:#f3f1ed"></div><div class="swatch__meta"><span class="swatch__name">Canvas</span><span class="swatch__val mono">#f3f1ed</span></div></button>
            <button type="button" class="swatch" data-copy="#fefefd"><div class="swatch__chip" style="background:#fefefd"></div><div class="swatch__meta"><span class="swatch__name">Card / Selected</span><span class="swatch__val mono">#fefefd</span></div></button>
            <button type="button" class="swatch" data-copy="#e6e4df"><div class="swatch__chip" style="background:#e6e4df"></div><div class="swatch__meta"><span class="swatch__name">Track</span><span class="swatch__val mono">#e6e4df</span></div></button>
            <button type="button" class="swatch" data-copy="#4d463f"><div class="swatch__chip" style="background:#4d463f"></div><div class="swatch__meta"><span class="swatch__name">Muted ink</span><span class="swatch__val mono">#4d463f</span></div></button>
          </div>
        </div>
        <div class="settings-card" style="padding: 16px;">
          <p class="settings-group-label" style="padding-left:0;">Obsidian · Dark</p>
          <div class="swatch-grid">
            <button type="button" class="swatch" data-copy="#0e0e0d"><div class="swatch__chip" style="background:#0e0e0d"></div><div class="swatch__meta"><span class="swatch__name">Sidebar</span><span class="swatch__val mono">#0e0e0d</span></div></button>
            <button type="button" class="swatch" data-copy="#151413"><div class="swatch__chip" style="background:#151413"></div><div class="swatch__meta"><span class="swatch__name">Canvas</span><span class="swatch__val mono">#151413</span></div></button>
            <button type="button" class="swatch" data-copy="#1d1c1a"><div class="swatch__chip" style="background:#1d1c1a"></div><div class="swatch__meta"><span class="swatch__name">Card</span><span class="swatch__val mono">#1d1c1a</span></div></button>
            <button type="button" class="swatch" data-copy="#2d2a26"><div class="swatch__chip" style="background:#2d2a26"></div><div class="swatch__meta"><span class="swatch__name">Selected</span><span class="swatch__val mono">#2d2a26</span></div></button>
            <button type="button" class="swatch" data-copy="#b7b1a9"><div class="swatch__chip" style="background:#b7b1a9"></div><div class="swatch__meta"><span class="swatch__name">Muted ink</span><span class="swatch__val mono">#b7b1a9</span></div></button>
          </div>
        </div>
      </div>

      <div class="swatch-grid">
        <button type="button" class="swatch" data-copy="#f6821f"><div class="swatch__chip" style="background:#f6821f"></div><div class="swatch__meta"><span class="swatch__name">Brand orange</span><span class="swatch__val mono">#f6821f · focus &amp; active</span></div></button>
        <button type="button" class="swatch" data-copy="#4ade80"><div class="swatch__chip" style="background:#4ade80"></div><div class="swatch__meta"><span class="swatch__name">Good / Online</span><span class="swatch__val mono">#4ade80</span></div></button>
        <button type="button" class="swatch" data-copy="#d49a29"><div class="swatch__chip" style="background:#d49a29"></div><div class="swatch__meta"><span class="swatch__name">Warn / Pending</span><span class="swatch__val mono">#d49a29</span></div></button>
        <button type="button" class="swatch" data-copy="#f87171"><div class="swatch__chip" style="background:#f87171"></div><div class="swatch__meta"><span class="swatch__name">Danger / Delete</span><span class="swatch__val mono">#f87171</span></div></button>
      </div>
      <p class="section__lede" style="margin:24px 0 14px;">
        Archive pigments for branch lines, pending states, and activity bars. In light mode, keep the brighter ones off text.
      </p>
      <div class="swatch-grid">
        <button type="button" class="swatch" data-copy="#C85A17"><div class="swatch__chip" style="background:#C85A17"></div><div class="swatch__meta"><span class="swatch__name">Burnt Amber</span><span class="swatch__val mono">#C85A17</span></div></button>
        <button type="button" class="swatch" data-copy="#D49A29"><div class="swatch__chip" style="background:#D49A29"></div><div class="swatch__meta"><span class="swatch__name">Ochre Mustard</span><span class="swatch__val mono">#D49A29</span></div></button>
        <button type="button" class="swatch" data-copy="#8A847C"><div class="swatch__chip" style="background:#8A847C"></div><div class="swatch__meta"><span class="swatch__name">Concrete Grey</span><span class="swatch__val mono">#8A847C</span></div></button>
        <button type="button" class="swatch" data-copy="#4A2B18"><div class="swatch__chip" style="background:#4A2B18"></div><div class="swatch__meta"><span class="swatch__name">Walnut Wood</span><span class="swatch__val mono">#4A2B18</span></div></button>
        <button type="button" class="swatch" data-copy="#555A3A"><div class="swatch__chip" style="background:#555A3A"></div><div class="swatch__meta"><span class="swatch__name">Avocado Olive</span><span class="swatch__val mono">#555A3A</span></div></button>
        <button type="button" class="swatch" data-copy="#E2D7C3"><div class="swatch__chip" style="background:#E2D7C3"></div><div class="swatch__meta"><span class="swatch__name">Aged Parchment</span><span class="swatch__val mono">#E2D7C3</span></div></button>
        <button type="button" class="swatch" data-copy="#E65100"><div class="swatch__chip" style="background:#E65100"></div><div class="swatch__meta"><span class="swatch__name">Safety Orange</span><span class="swatch__val mono">#E65100</span></div></button>
      </div>
    </section>

    <section class="section" id="controls">
      <h2>Controls and patterns</h2>
      <p class="section__lede">
        Every control uses quiet hairlines, instant hover feedback, focus rings tinted 14% with brand orange, and zero inline overflow.
      </p>
      <div class="grid-2">
        <div class="settings-card">
          <div class="settings-row">
            <div><span class="row-title">Primary and secondary buttons</span><span class="row-desc">Inverted ink for primary; bordered card for secondary.</span></div>
            <div style="display:flex;flex-wrap:wrap;gap:8px;">
              <button type="button" class="settings-btn-primary">Save</button>
              <button type="button" class="job-action-button">Open</button>
              <button type="button" class="job-action-button is-danger">Delete</button>
              <button type="button" class="settings-link-btn">Reset</button>
            </div>
          </div>
          <div class="settings-row">
            <div><span class="row-title">Segmented track</span><span class="row-desc">Concentric radii: <code>9px</code> outer = <code>6px</code> inner + <code>3px</code> padding.</span></div>
            <div class="settings-segmented" data-seg-group>
              <button type="button" class="settings-segmented__btn" aria-pressed="false">Low</button>
              <button type="button" class="settings-segmented__btn is-active" aria-pressed="true">Medium</button>
              <button type="button" class="settings-segmented__btn" aria-pressed="false">High</button>
            </div>
          </div>
          <div class="settings-row">
            <div><span class="row-title">Status pills</span><span class="row-desc">Always honest. Never show all-clear when a check failed.</span></div>
            <div style="display:flex;flex-wrap:wrap;gap:8px;">
              <span class="status-pill"><span class="status-dot"></span>Default</span>
              <span class="status-pill is-good"><span class="status-dot"></span>Connected</span>
              <span class="status-pill is-warn"><span class="status-dot"></span>Needs review</span>
            </div>
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:14px;">
          <div class="settings-card" style="padding:14px 16px;display:flex;flex-direction:column;gap:10px;">
            <span class="row-title">Input and select fields</span>
            <input type="text" class="settings-field" value="gemini-4-hydrogen" aria-label="Sample text field" />
            <select class="settings-field" aria-label="Sample select field">
              <option>Follow-up question · Standard</option>
              <option>Next practical step</option>
              <option>While streaming (fastest)</option>
            </select>
          </div>

          <details class="disclosure-card" open>
            <summary>
              <span>Disclosure card · Secondary actions rule</span>
              <span class="chev" aria-hidden="true">⌄</span>
            </summary>
            <div class="disclosure-body">
              Keep the primary button and <code>•••</code> trigger pinned on row 1 with <code>flex-shrink: 0</code>.
              Expand secondary actions into a full-width wrapped tray below the row divider so buttons never crowd or overflow on narrow screens.
            </div>
          </details>
        </div>
      </div>
    </section>

    <section class="section" id="rules">
      <h2>Design rules</h2>
      <p class="section__lede">
        Concrete visual constraints for My AX interfaces, combining Cloudflare Kumo precision with evidence-first restraint. Every rule below has a live recommended and avoid specimen.
      </p>
      <div class="rules-list">
        <article class="rule-item">
          <div class="rule-item__head"><span class="rule-item__num mono">01</span><h3 class="rule-item__title">Use 14px content text and scale inline mono to 0.9em</h3></div>
          <p class="rule-item__desc">Body copy, buttons, and data sit at <code>14px</code>. Inline monospace text scales to <code>0.9em</code> so wider glyphs align optically with Inter.</p>
          <div class="rule-compare">
            <div class="rule-pane">
              <span class="rule-pane__tag rule-pane__tag--good">Recommended</span>
              <div style="font-size:14px;">Edit <code>wrangler.jsonc</code> before running deploy.</div>
            </div>
            <div class="rule-pane">
              <span class="rule-pane__tag rule-pane__tag--bad">Avoid</span>
              <div style="font-size:14px;">Edit <span class="mono" style="font-size:1em;padding:1px 5px;border-radius:5px;background:var(--s-surface-2);">wrangler.jsonc</span> before running deploy.</div>
            </div>
          </div>
        </article>

        <article class="rule-item">
          <div class="rule-item__head"><span class="rule-item__num mono">02</span><h3 class="rule-item__title">Always sentence-case headings and keep natural tracking</h3></div>
          <p class="rule-item__desc">Never Title Case or uppercase headings, and never add wide tracking to eyebrows or labels. Keep product names like My AX and Cloudflare properly cased.</p>
          <div class="rule-compare">
            <div class="rule-pane">
              <span class="rule-pane__tag rule-pane__tag--good">Recommended</span>
              <div style="font-size:16px;font-weight:600;">Recent runs</div>
              <div style="font-size:13px;color:var(--s-muted);margin-top:2px;">Worker receipts from the last 24 hours.</div>
            </div>
            <div class="rule-pane">
              <span class="rule-pane__tag rule-pane__tag--bad">Avoid</span>
              <div style="font-size:11px;font-weight:600;letter-spacing:0.1em;text-transform:uppercase;color:var(--s-brand-ink);">OBSERVABILITY</div>
              <div style="font-size:16px;font-weight:600;">Recent Runs</div>
            </div>
          </div>
        </article>

        <article class="rule-item">
          <div class="rule-item__head"><span class="rule-item__num mono">03</span><h3 class="rule-item__title">Never use font-bold (700)</h3></div>
          <p class="rule-item__desc">Use <code>600</code> for headings and <code>500</code> for controls and inline emphasis. Heavy 700 weights crowd Inter in dense operational UI.</p>
          <div class="rule-compare">
            <div class="rule-pane">
              <span class="rule-pane__tag rule-pane__tag--good">Recommended</span>
              <div style="font-size:16px;font-weight:600;">Account settings</div>
              <div style="font-size:14px;color:var(--s-muted);margin-top:2px;">Access verification is <span style="font-weight:500;color:var(--s-fg);">required</span>.</div>
            </div>
            <div class="rule-pane">
              <span class="rule-pane__tag rule-pane__tag--bad">Avoid</span>
              <div style="font-size:16px;font-weight:700;">Account settings</div>
              <div style="font-size:14px;color:var(--s-muted);margin-top:2px;">Access verification is <span style="font-weight:700;color:var(--s-fg);">required</span>.</div>
            </div>
          </div>
        </article>

        <article class="rule-item">
          <div class="rule-item__head"><span class="rule-item__num mono">04</span><h3 class="rule-item__title">Use concentric border radii</h3></div>
          <p class="rule-item__desc">When nested borders sit <code>8px</code> or less apart, match corner geometry mathematically: <code>outer radius = inner radius + padding</code>.</p>
          <div class="rule-compare">
            <div class="rule-pane">
              <span class="rule-pane__tag rule-pane__tag--good">Recommended · 10px = 6px + 4px</span>
              <div>
                <div class="rule-concentric-outer" style="border-radius:10px;">
                  <div class="rule-concentric-inner" style="border-radius:6px;">Active item</div>
                </div>
              </div>
            </div>
            <div class="rule-pane">
              <span class="rule-pane__tag rule-pane__tag--bad">Avoid · pinched corners (10px inside 10px)</span>
              <div>
                <div class="rule-concentric-outer" style="border-radius:10px;">
                  <div class="rule-concentric-inner" style="border-radius:10px;">Active item</div>
                </div>
              </div>
            </div>
          </div>
        </article>

        <article class="rule-item">
          <div class="rule-item__head"><span class="rule-item__num mono">05</span><h3 class="rule-item__title">Never transition colors on hover</h3></div>
          <p class="rule-item__desc">Color and background changes on hover must snap immediately (<code>0ms</code>). Eased hover fades make buttons and rows feel slow. Hover both buttons below.</p>
          <div class="rule-compare">
            <div class="rule-pane">
              <span class="rule-pane__tag rule-pane__tag--good">Recommended · 0ms instant</span>
              <div><button type="button" class="rule-demo-hover-fast">Hover me</button></div>
            </div>
            <div class="rule-pane">
              <span class="rule-pane__tag rule-pane__tag--bad">Avoid · 380ms fade</span>
              <div><button type="button" class="rule-demo-hover-slow">Hover me</button></div>
            </div>
          </div>
        </article>

        <article class="rule-item">
          <div class="rule-item__head"><span class="rule-item__num mono">06</span><h3 class="rule-item__title">Put related text closer together</h3></div>
          <p class="rule-item__desc">Distance is the first signal of hierarchy. Keep title and description tight, separate actions clearly, and keep every heading closer to its own content than to what precedes it.</p>
          <div class="rule-compare">
            <div class="rule-pane">
              <span class="rule-pane__tag rule-pane__tag--good">Recommended</span>
              <div>
                <div style="font-size:14px;font-weight:500;">Deploy wrapper</div>
                <div style="font-size:13px;color:var(--s-muted);margin-top:2px;">Applies employee config and verifies Access JWTs.</div>
                <div style="margin-top:12px;"><button type="button" class="job-action-button">Run check</button></div>
              </div>
            </div>
            <div class="rule-pane">
              <span class="rule-pane__tag rule-pane__tag--bad">Avoid · equal gaps</span>
              <div style="display:flex;flex-direction:column;gap:12px;">
                <div style="font-size:14px;font-weight:500;">Deploy wrapper</div>
                <div style="font-size:13px;color:var(--s-muted);">Applies employee config and verifies Access JWTs.</div>
                <div><button type="button" class="job-action-button">Run check</button></div>
              </div>
            </div>
          </div>
        </article>

        <article class="rule-item">
          <div class="rule-item__head"><span class="rule-item__num mono">07</span><h3 class="rule-item__title">Align inline icons with the first line of text</h3></div>
          <p class="rule-item__desc">Wrap inline icons in an <code>height: 1lh</code> flex slot so multi-line helper copy never drags the icon to the vertical center.</p>
          <div class="rule-compare">
            <div class="rule-pane">
              <span class="rule-pane__tag rule-pane__tag--good">Recommended · first-line aligned</span>
              <div class="rule-icon-row">
                <span class="rule-icon-slot" aria-hidden="true">●</span>
                <span>Access policies cannot be bypassed from a deployed Worker route.</span>
              </div>
            </div>
            <div class="rule-pane">
              <span class="rule-pane__tag rule-pane__tag--bad">Avoid · vertically centered across lines</span>
              <div class="rule-icon-row" style="align-items:center;">
                <span style="color:var(--s-brand-ink);flex:none;" aria-hidden="true">●</span>
                <span>Access policies cannot be bypassed from a deployed Worker route.</span>
              </div>
            </div>
          </div>
        </article>

        <article class="rule-item">
          <div class="rule-item__head"><span class="rule-item__num mono">08</span><h3 class="rule-item__title">No borders with drop shadows and no nested cards</h3></div>
          <p class="rule-item__desc">On elevated surfaces use a <code>1px</code> ring shadow instead of <code>border</code> + shadow. Never stack a card inside another card to fix weak layout hierarchy.</p>
          <div class="rule-compare">
            <div class="rule-pane">
              <span class="rule-pane__tag rule-pane__tag--good">Recommended · crisp 1px ring + shadow</span>
              <div style="border-radius:10px;padding:12px 14px;background:var(--s-card);box-shadow:0 0 0 1px var(--s-border), 0 8px 20px rgb(0 0 0 / 0.08);">
                <div class="row-title">Workers API</div>
                <div class="row-desc">Last deployed 4 minutes ago.</div>
              </div>
            </div>
            <div class="rule-pane">
              <span class="rule-pane__tag rule-pane__tag--bad">Avoid · nested card + border on shadow</span>
              <div style="border:1px solid var(--s-border-strong);border-radius:10px;padding:10px;background:var(--s-card);box-shadow:0 8px 20px rgb(0 0 0 / 0.12);">
                <div style="border:1px solid var(--s-border);border-radius:8px;padding:10px;background:var(--s-canvas);">
                  <div class="row-title">Workers API</div>
                  <div class="row-desc">Last deployed 4 minutes ago.</div>
                </div>
              </div>
            </div>
          </div>
        </article>
      </div>
    </section>

    <section class="section" id="anatomy">
      <h2>Settings modal anatomy</h2>
      <p class="section__lede">Exact geometry and motion specifications from <code>src/ui/Settings.svelte</code>.</p>
      <div class="settings-card">
        <div class="table-wrap">
          <table class="spec-table">
            <thead>
              <tr><th>Slot</th><th>Spec</th><th>Rule</th></tr>
            </thead>
            <tbody>
              <tr><td>Outer shell</td><td class="mono">min(940px, 100vw - 48px) × min(760px, 100dvh - 48px)</td><td>20px radius, 1px ring shadow, 160ms ease-out enter</td></tr>
              <tr><td>Header bar</td><td class="mono">60px height · 16px/20px padding</td><td>Title left, 320px search + ⌘K right, 1px hairline divider</td></tr>
              <tr><td>Sidebar rail</td><td class="mono">224px fixed · #eae8e3 / #0e0e0d</td><td>Sentence-case group labels, active item lifts to card surface</td></tr>
              <tr><td>Content column</td><td class="mono">max-width 640px · 24px 28px 28px</td><td>20px pane title, 12px card radius, 14px 16px row padding</td></tr>
              <tr><td>Touch targets</td><td class="mono">min 44px × 44px (pointer: coarse)</td><td>Enforced automatically on phones and tablets</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <section class="section" id="type">
      <h2>Typography</h2>
      <p class="section__lede">Two self-hosted variable faces in <code>/static/fonts/</code> with <code>font-display: swap</code> and zero external font requests. One sans face carries every headline and control; mono handles tabular data and code.</p>
      <div class="settings-card">
        <div class="settings-row">
          <div>
            <span style="font-size:28px;font-weight:500;letter-spacing:-0.02em;line-height:1.15;display:block;font-optical-sizing:auto;">Inter</span>
            <span style="font-size:16px;font-weight:500;display:block;margin-top:4px;">Headline 32–48px · Pane title 20px · Content 14px · Secondary 13px</span>
            <span class="row-desc">The single sans face across hero titles, chat, sidebar, settings, and decisions.</span>
          </div>
          <span class="mono" style="font-size:12px;color:var(--s-muted);">100–900 · inter-latin-wght.woff2</span>
        </div>
        <div class="settings-row">
          <div>
            <span class="mono" style="font-size:14px;display:block;font-variant-numeric:tabular-nums;">Obel Mono · 0123456789 · ⌘K · 4adc943b</span>
            <span class="row-desc">Tabular numerals, keycaps, commits, model IDs, code, and logs (<code>0.9em</code> inline).</span>
          </div>
          <span class="mono" style="font-size:12px;color:var(--s-muted);">100–900 · obel-mono-vf.woff2</span>
        </div>
      </div>
    </section>

    <section class="section" id="marks">
      <h2>Marks and assets</h2>
      <p class="section__lede">
        Generated once by <code>npm run build:brand</code> into <code>/static/brand/</code>. Keep clear space around the wordmark and never attach improvised badge lockups.
      </p>
      <div class="grid-2" style="margin-bottom: 16px;">
        <div class="tile tile--paper">
          <img src="/static/brand/wordmark.svg" alt="My AX light wordmark" style="max-width:240px;height:auto;" />
          <span class="tile__label mono">/static/brand/wordmark.svg</span>
        </div>
        <div class="tile tile--night">
          <img src="/static/brand/wordmark-dark.svg" alt="My AX dark wordmark" style="max-width:240px;height:auto;" />
          <span class="tile__label mono">/static/brand/wordmark-dark.svg</span>
        </div>
      </div>
      <div class="grid-2">
        <div class="tile tile--paper">
          <div style="display:flex;align-items:flex-end;gap:24px;flex-wrap:wrap;justify-content:center;">
            <img src="/static/brand/icon-mark.svg" width="96" height="96" alt="Icon 96px" />
            <img src="/static/brand/icon-mark.svg" width="48" height="48" alt="Icon 48px" />
            <img src="/static/brand/icon-32.png" width="32" height="32" alt="Icon 32px" />
            <img src="/static/brand/favicon-16.png" width="16" height="16" alt="Icon 16px" />
          </div>
          <span class="tile__label mono">icon-mark.svg · 96 / 48 / 32 / 16</span>
        </div>
        <div class="tile tile--night">
          <img src="/static/brand/cloudflare-ax-dark.svg" alt="Cloudflare AX mark" style="max-width:220px;height:auto;" />
          <span class="tile__label mono">/static/brand/cloudflare-ax-dark.svg</span>
        </div>
      </div>
    </section>

    <section class="section" id="tokens">
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin-bottom:16px;">
        <div>
          <h2 style="margin:0;">CSS tokens</h2>
          <p class="section__lede" style="margin:4px 0 0;">Drop into any companion page, Canvas card, or panel to match the Settings modal.</p>
        </div>
        <button type="button" id="copy-tokens-btn" class="settings-btn-primary">Copy CSS tokens</button>
      </div>
      <pre class="code-block" id="tokens-css-code">${escapeHtml(BRAND_CSS_TOKENS)}</pre>
    </section>

    <section class="section" id="skill">
      <div style="display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:18px;">
        <div>
          <h2 style="margin:0;">My AX design skill</h2>
          <p class="section__lede" style="margin:4px 0 0;">
            Portable agent instructions for building and reviewing My AX surfaces. Copy verbatim into a skill folder or fetch raw markdown from <code>/brand/skill.md</code>.
          </p>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;">
          <button type="button" id="copy-skill-btn" class="settings-btn-primary">Copy SKILL.md</button>
          <a href="/brand/skill.md" download="SKILL.md" class="job-action-button">Download</a>
          <a href="/brand/skill.md" class="job-action-button">Raw markdown</a>
        </div>
      </div>

      <div class="grid-4" style="margin-bottom: 16px;">
        <div class="priority-card">
          <span class="priority-card__num mono">Priority 01</span>
          <span class="priority-card__title">Facts and Access safety</span>
          <span class="priority-card__desc">Protect owner scoping, CSP, real receipts, and honest failure states first.</span>
        </div>
        <div class="priority-card">
          <span class="priority-card__num mono">Priority 02</span>
          <span class="priority-card__title">Host conventions</span>
          <span class="priority-card__desc">Keep self-hosted fonts, existing routes, and Svelte or Hono structure intact.</span>
        </div>
        <div class="priority-card">
          <span class="priority-card__num mono">Priority 03</span>
          <span class="priority-card__title">Task clarity</span>
          <span class="priority-card__desc">Put the operator's state and primary action in the first viewport.</span>
        </div>
        <div class="priority-card">
          <span class="priority-card__num mono">Priority 04</span>
          <span class="priority-card__title">My AX restraint</span>
          <span class="priority-card__desc">Inter, Obel Mono, warm stone, concentric radii, zero fluff.</span>
        </div>
      </div>

      <pre class="code-block" id="skill-md-code">${escapeHtml(MY_AX_DESIGN_SKILL_MD)}</pre>
    </section>
  </main>

  <div id="copy-toast" class="copy-toast" role="status" aria-live="polite"></div>
  <script nonce="${escapeHtml(nonce)}">${script}</script>
</body>
</html>`;
}

export function registerBrandRoutes(app: Hono<AppEnv>) {
  app.get("/brand", (c) => {
    const cookieHeader = c.req.header("cookie") ?? "";
    const themeMatch = cookieHeader.match(/(?:^|;\s*)myax-theme=(light|dark|system)/);
    const theme = themeMatch?.[1] === "dark" ? "dark" : "light";
    const nonce = crypto.randomUUID().replace(/-/g, "");
    return c.html(renderBrandPageHtml(nonce, theme), 200, {
      "Content-Security-Policy": brandCsp(nonce),
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-cache, must-revalidate",
    });
  });

  app.get("/brand/skill.md", (c) => {
    return c.text(MY_AX_DESIGN_SKILL_MD, 200, {
      "Content-Type": "text/markdown; charset=utf-8",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    });
  });
}
