import type { Hono } from "hono";
import type { AppEnv } from "../app-env";

const BRAND_CSS_TOKENS = `:root {
  --s-canvas: #f3f1ec;
  --s-sidebar: #e9e6df;
  --s-card: #ffffff;
  --s-track: #e6e3dc;
  --s-selected: #ffffff;
  --s-fg: #1c1917;
  --s-muted: #4a4640;
  --s-border: rgb(28 25 23 / 0.14);
  --s-border-strong: rgb(28 25 23 / 0.28);
  --s-brand: #f6821f;
  --s-good: #16a34a;
  --s-warn: #b45309;
  --s-bad: #dc2626;
  --s-shadow: 0 28px 80px rgb(28 25 23 / 0.16), 0 2px 10px rgb(28 25 23 / 0.08);
  --s-radius-shell: 20px;
  --s-radius-card: 12px;
  --s-radius-control: 9px;
  --s-radius-pill: 999px;
}

.dark {
  --s-canvas: #151514;
  --s-sidebar: #0e0e0d;
  --s-card: #1e1e1c;
  --s-track: #111110;
  --s-selected: #2f2f2b;
  --s-fg: #f7f9fb;
  --s-muted: #b5b2ab;
  --s-border: rgb(255 255 255 / 0.11);
  --s-border-strong: rgb(255 255 255 / 0.24);
  --s-brand: #f6821f;
  --s-good: #4ade80;
  --s-warn: #fbbf24;
  --s-bad: #ef4444;
  --s-shadow: 0 36px 110px rgb(0 0 0 / 0.56), 0 6px 20px rgb(0 0 0 / 0.26);
}`;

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

    const copyCssBtn = document.getElementById("copy-tokens-btn");
    const cssPre = document.getElementById("tokens-css-code");
    if (copyCssBtn && cssPre) {
      copyCssBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(cssPre.textContent || "");
          notify("Copied CSS tokens");
        } catch {
          notify("Select and copy the CSS block");
        }
      });
    }
  })();`;

  return `<!doctype html>
<html lang="en" class="${htmlClass}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>My AX · Brand &amp; UI System</title>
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
      font-family: "JetBrains Mono";
      font-style: normal;
      font-weight: 100 800;
      font-display: swap;
      src: url("/static/fonts/jetbrains-mono-latin-wght.woff2") format("woff2");
    }
    @font-face {
      font-family: "Mozilla Headline";
      font-style: normal;
      font-weight: 400;
      font-display: swap;
      src: url("/static/fonts/mozilla-headline.woff2") format("woff2");
    }

    :root, html.light {
      color-scheme: light;
      --s-canvas: #f3f1ec;
      --s-sidebar: #e9e6df;
      --s-card: #ffffff;
      --s-track: #e6e3dc;
      --s-selected: #ffffff;
      --s-fg: #1c1917;
      --s-muted: #4a4640;
      --s-border: rgb(28 25 23 / 0.14);
      --s-border-strong: rgb(28 25 23 / 0.28);
      --s-surface-2: rgb(28 25 23 / 0.06);
      --s-brand: #f6821f;
      --s-good: #15803d;
      --s-warn: #92400e;
      --s-warn-bg: rgb(245 158 11 / 0.12);
      --s-warn-border: rgb(146 64 14 / 0.28);
      --s-bad: #dc2626;
      --s-shadow: 0 28px 80px rgb(28 25 23 / 0.14), 0 2px 10px rgb(28 25 23 / 0.08);
    }

    html.dark {
      color-scheme: dark;
      --s-canvas: #151514;
      --s-sidebar: #0e0e0d;
      --s-card: #1e1e1c;
      --s-track: #111110;
      --s-selected: #2f2f2b;
      --s-fg: #f7f9fb;
      --s-muted: #b5b2ab;
      --s-border: rgb(255 255 255 / 0.11);
      --s-border-strong: rgb(255 255 255 / 0.24);
      --s-surface-2: rgb(255 255 255 / 0.07);
      --s-brand: #f6821f;
      --s-good: #4ade80;
      --s-warn: #e9b96e;
      --s-warn-bg: color-mix(in srgb, #e9b96e 10%, #111110);
      --s-warn-border: color-mix(in srgb, #e9b96e 35%, transparent);
      --s-bad: #ef4444;
      --s-shadow: 0 36px 110px rgb(0 0 0 / 0.56), 0 6px 20px rgb(0 0 0 / 0.26);
    }

    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: var(--s-canvas); color: var(--s-fg); font-family: "Inter", system-ui, -apple-system, sans-serif; -webkit-font-smoothing: antialiased; }
    a { color: inherit; }
    code, pre, kbd, .mono { font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace; }

    .brand-topbar {
      position: sticky;
      top: 0;
      z-index: 20;
      border-bottom: 1px solid var(--s-border);
      background: color-mix(in srgb, var(--s-canvas) 88%, transparent);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
    }
    .brand-topbar__inner {
      max-width: 1080px;
      margin: 0 auto;
      padding: 12px 24px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .brand-lockup { display: inline-flex; align-items: center; gap: 10px; text-decoration: none; }
    .brand-lockup img { height: 22px; width: auto; display: block; }
    html.dark .logo-for-light { display: none; }
    html.light .logo-for-dark { display: none; }
    .brand-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 3px 9px;
      border-radius: 999px;
      border: 1px solid var(--s-border);
      background: var(--s-card);
      color: var(--s-muted);
      font-size: 11px;
      font-weight: 500;
    }
    .brand-nav { display: flex; flex-wrap: wrap; align-items: center; gap: 14px; font-size: 13px; color: var(--s-muted); }
    .brand-nav a { text-decoration: none; font-weight: 500; }
    .brand-nav a:hover { color: var(--s-fg); }

    .page { max-width: 1080px; margin: 0 auto; padding: 36px 24px 88px; }
    .hero { padding: 12px 0 44px; border-bottom: 1px solid var(--s-border); }
    .eyebrow { margin: 0 0 10px; font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--s-brand); }
    .hero h1 {
      margin: 0 0 12px;
      font-family: "Mozilla Headline", "Inter", system-ui, sans-serif;
      font-size: clamp(32px, 5vw, 48px);
      line-height: 1.08;
      letter-spacing: -0.025em;
      font-weight: 400;
    }
    .lede { margin: 0 0 28px; max-width: 62ch; font-size: 15px; line-height: 1.6; color: var(--s-muted); }

    .section { padding: 48px 0; border-bottom: 1px solid var(--s-border); }
    .section:last-of-type { border-bottom: 0; }
    .section h2 { margin: 0 0 6px; font-size: 20px; font-weight: 600; letter-spacing: -0.02em; }
    .section__lede { margin: 0 0 24px; max-width: 64ch; font-size: 13.5px; line-height: 1.55; color: var(--s-muted); }

    .settings-shell {
      border: 1px solid var(--s-border);
      border-radius: 20px;
      background: var(--s-canvas);
      box-shadow: var(--s-shadow);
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
    .settings-title { margin: 0; font-size: 15.5px; font-weight: 600; letter-spacing: -0.015em; }
    .settings-search {
      display: flex;
      align-items: center;
      gap: 8px;
      height: 36px;
      width: min(320px, 100%);
      margin-left: auto;
      padding: 0 8px 0 11px;
      border: 1px solid var(--s-border);
      border-radius: 10px;
      background: var(--s-card);
      color: var(--s-muted);
      transition: border-color 120ms, box-shadow 120ms;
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
      font-size: 13.5px;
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
      font-size: 10px;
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
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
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
      font: 500 13.5px/1 inherit;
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
      font-size: 10.5px;
      font-variant-numeric: tabular-nums;
    }
    .settings-content { padding: 24px 28px 28px; background: var(--s-canvas); }
    .settings-pane[hidden] { display: none; }
    .settings-pane-title { margin: 0; font-size: 20px; font-weight: 600; letter-spacing: -0.02em; }
    .settings-pane-subtitle { margin: 4px 0 18px; font-size: 13px; color: var(--s-muted); }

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
    .row-title { display: block; font-size: 13.5px; font-weight: 500; }
    .row-desc { display: block; margin-top: 2px; font-size: 12.5px; line-height: 1.45; color: var(--s-muted); }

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
      border: 1px solid transparent;
      border-radius: 6px;
      background: transparent;
      color: var(--s-muted);
      font: 500 12.5px/1 inherit;
      cursor: pointer;
      transition: color 120ms, background 120ms, box-shadow 120ms, border-color 120ms;
    }
    .settings-segmented__btn:hover { color: var(--s-fg); }
    .settings-segmented__btn.is-active {
      color: var(--s-fg);
      font-weight: 600;
      background: var(--s-selected);
      border-color: var(--s-border-strong);
      box-shadow: 0 1px 3px rgb(0 0 0 / 0.16);
    }

    .settings-field {
      width: 100%;
      min-height: 40px;
      padding: 0 12px;
      border: 1px solid var(--s-border-strong);
      border-radius: 9px;
      background: var(--s-track);
      color: var(--s-fg);
      font: 400 13.5px/1.2 inherit;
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
      min-height: 34px;
      padding: 0 14px;
      border: 0;
      border-radius: 8px;
      background: var(--s-fg);
      color: var(--s-canvas);
      font: 500 12.5px/1 inherit;
      cursor: pointer;
    }
    .settings-btn-primary:hover { opacity: 0.88; }
    .job-action-button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 32px;
      padding: 0 11px;
      border: 1px solid var(--s-border);
      border-radius: 8px;
      background: var(--s-card);
      color: var(--s-fg);
      font: 500 12.5px/1 inherit;
      cursor: pointer;
    }
    .job-action-button:hover { border-color: var(--s-border-strong); }
    .job-action-button.is-danger { color: var(--s-bad); }
    .settings-link-btn {
      padding: 5px 8px;
      border: 0;
      border-radius: 6px;
      background: transparent;
      color: var(--s-brand);
      font: 500 12.5px/1 inherit;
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
      font-size: 12px;
      font-weight: 500;
    }
    .status-pill.is-warn { color: var(--s-warn); border-color: var(--s-warn-border); background: var(--s-warn-bg); }
    .status-pill.is-good { color: var(--s-good); border-color: color-mix(in srgb, var(--s-good) 35%, transparent); }
    .status-dot { width: 6px; height: 6px; border-radius: 999px; background: currentColor; }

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
    @media (max-width: 780px) { .grid-2, .grid-3 { grid-template-columns: 1fr; } }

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
    .swatch__name { display: block; font-size: 12.5px; font-weight: 600; }
    .swatch__val { display: block; margin-top: 2px; font-size: 11px; color: var(--s-muted); }

    .tile {
      position: relative;
      min-height: 180px;
      border-radius: 14px;
      padding: 28px;
      display: grid;
      place-items: center;
    }
    .tile--paper { background: #f3f1ec; border: 1px solid rgb(28 25 23 / 0.14); color: #1c1917; }
    .tile--night { background: #151514; border: 1px solid rgb(255 255 255 / 0.12); color: #f7f9fb; }
    .tile__label { position: absolute; left: 14px; bottom: 10px; font-size: 11px; opacity: 0.72; }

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
      font-size: 13.5px;
      font-weight: 500;
    }
    details.disclosure-card summary::-webkit-details-marker { display: none; }
    details.disclosure-card[open] .chev { transform: rotate(180deg); }
    .chev { transition: transform 160ms ease; color: var(--s-muted); }
    .disclosure-body { padding: 0 16px 14px; font-size: 13px; line-height: 1.55; color: var(--s-muted); }

    .spec-table { width: 100%; border-collapse: collapse; font-size: 13px; }
    .spec-table th, .spec-table td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--s-border); }
    .spec-table th { font-size: 11px; text-transform: uppercase; letter-spacing: 0.055em; color: var(--s-muted); font-weight: 600; }

    pre.code-block {
      margin: 0;
      padding: 16px 18px;
      border-radius: 12px;
      border: 1px solid var(--s-border);
      background: var(--s-sidebar);
      color: var(--s-fg);
      font-size: 12px;
      line-height: 1.6;
      overflow-x: auto;
    }

    .copy-toast {
      position: fixed;
      right: 20px;
      bottom: 20px;
      padding: 8px 13px;
      border-radius: 999px;
      background: var(--s-fg);
      color: var(--s-canvas);
      font-size: 12px;
      font-weight: 500;
      opacity: 0;
      transform: translateY(6px);
      pointer-events: none;
      transition: opacity 140ms ease, transform 140ms ease;
    }
    .copy-toast.is-shown { opacity: 1; transform: translateY(0); }
  </style>
</head>
<body>
  <header class="brand-topbar">
    <div class="brand-topbar__inner">
      <a class="brand-lockup" href="/">
        <img class="logo-for-light" src="/static/brand/wordmark.svg" alt="My AX" />
        <img class="logo-for-dark" src="/static/brand/wordmark-dark.svg" alt="My AX" />
        <span class="brand-pill">Brand &amp; UI</span>
      </a>
      <nav class="brand-nav" aria-label="Brand sections">
        <a href="#surface">Surface</a>
        <a href="#color">Color</a>
        <a href="#controls">Controls</a>
        <a href="#anatomy">Anatomy</a>
        <a href="#type">Type</a>
        <a href="#marks">Marks</a>
        <a href="#tokens">Tokens</a>
      </nav>
      <div class="settings-segmented" role="group" aria-label="Preview theme">
        <button type="button" class="settings-segmented__btn ${initialTheme === "light" ? "is-active" : ""}" data-brand-theme="light" aria-pressed="${initialTheme === "light"}">Light</button>
        <button type="button" class="settings-segmented__btn ${initialTheme === "dark" ? "is-active" : ""}" data-brand-theme="dark" aria-pressed="${initialTheme === "dark"}">Dark</button>
      </div>
    </div>
  </header>

  <main class="page">
    <section class="hero" id="surface">
      <p class="eyebrow">My AX Design System</p>
      <h1>Warm stone, quiet hairlines, one orange accent.</h1>
      <p class="lede">
        The My AX interface centers on the Settings command surface: tactile warm-linen light mode, low-glare obsidian dark mode,
        nested pill tracks, and clear row hierarchy. Every panel, card, and Canvas app inherits this grammar.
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
              <p class="settings-pane-subtitle">Appearance, default model, and calm operational controls.</p>
              <div class="settings-card">
                <div class="settings-row">
                  <div>
                    <span class="row-title">Theme</span>
                    <span class="row-desc">Match your OS or lock Warm Linen or Obsidian.</span>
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
                    <span class="row-desc">Pre-generate while streaming so replies arrive with zero lag.</span>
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
                    <span class="row-desc">Saved snapshot · Updated 2026-11-16 20:53:19</span>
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
                    <span class="row-title">jcoeyman-macbook</span>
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
      <h2>Color &amp; Elevation</h2>
      <p class="section__lede">
        Five neutral steps carry every surface without heavy shadows. Click any swatch to copy its hex or CSS variable.
      </p>
      <div class="grid-2" style="margin-bottom: 18px;">
        <div class="settings-card" style="padding: 16px;">
          <p class="settings-group-label" style="padding-left:0;">Warm Linen · Light</p>
          <div class="swatch-grid">
            <button type="button" class="swatch" data-copy="#e9e6df"><div class="swatch__chip" style="background:#e9e6df"></div><div class="swatch__meta"><span class="swatch__name">Sidebar</span><span class="swatch__val mono">#e9e6df</span></div></button>
            <button type="button" class="swatch" data-copy="#f3f1ec"><div class="swatch__chip" style="background:#f3f1ec"></div><div class="swatch__meta"><span class="swatch__name">Canvas</span><span class="swatch__val mono">#f3f1ec</span></div></button>
            <button type="button" class="swatch" data-copy="#ffffff"><div class="swatch__chip" style="background:#ffffff"></div><div class="swatch__meta"><span class="swatch__name">Card / Selected</span><span class="swatch__val mono">#ffffff</span></div></button>
            <button type="button" class="swatch" data-copy="#e6e3dc"><div class="swatch__chip" style="background:#e6e3dc"></div><div class="swatch__meta"><span class="swatch__name">Track</span><span class="swatch__val mono">#e6e3dc</span></div></button>
            <button type="button" class="swatch" data-copy="#4a4640"><div class="swatch__chip" style="background:#4a4640"></div><div class="swatch__meta"><span class="swatch__name">Muted Ink</span><span class="swatch__val mono">#4a4640</span></div></button>
          </div>
        </div>
        <div class="settings-card" style="padding: 16px;">
          <p class="settings-group-label" style="padding-left:0;">Obsidian · Dark</p>
          <div class="swatch-grid">
            <button type="button" class="swatch" data-copy="#0e0e0d"><div class="swatch__chip" style="background:#0e0e0d"></div><div class="swatch__meta"><span class="swatch__name">Sidebar</span><span class="swatch__val mono">#0e0e0d</span></div></button>
            <button type="button" class="swatch" data-copy="#151514"><div class="swatch__chip" style="background:#151514"></div><div class="swatch__meta"><span class="swatch__name">Canvas</span><span class="swatch__val mono">#151514</span></div></button>
            <button type="button" class="swatch" data-copy="#1e1e1c"><div class="swatch__chip" style="background:#1e1e1c"></div><div class="swatch__meta"><span class="swatch__name">Card</span><span class="swatch__val mono">#1e1e1c</span></div></button>
            <button type="button" class="swatch" data-copy="#2f2f2b"><div class="swatch__chip" style="background:#2f2f2b"></div><div class="swatch__meta"><span class="swatch__name">Selected</span><span class="swatch__val mono">#2f2f2b</span></div></button>
            <button type="button" class="swatch" data-copy="#b5b2ab"><div class="swatch__chip" style="background:#b5b2ab"></div><div class="swatch__meta"><span class="swatch__name">Muted Ink</span><span class="swatch__val mono">#b5b2ab</span></div></button>
          </div>
        </div>
      </div>

      <div class="swatch-grid">
        <button type="button" class="swatch" data-copy="#f6821f"><div class="swatch__chip" style="background:#f6821f"></div><div class="swatch__meta"><span class="swatch__name">Brand Orange</span><span class="swatch__val mono">#f6821f · focus &amp; active</span></div></button>
        <button type="button" class="swatch" data-copy="#4ade80"><div class="swatch__chip" style="background:#4ade80"></div><div class="swatch__meta"><span class="swatch__name">Good / Online</span><span class="swatch__val mono">#4ade80</span></div></button>
        <button type="button" class="swatch" data-copy="#fbbf24"><div class="swatch__chip" style="background:#fbbf24"></div><div class="swatch__meta"><span class="swatch__name">Warn / Pending</span><span class="swatch__val mono">#fbbf24</span></div></button>
        <button type="button" class="swatch" data-copy="#ef4444"><div class="swatch__chip" style="background:#ef4444"></div><div class="swatch__meta"><span class="swatch__name">Danger / Delete</span><span class="swatch__val mono">#ef4444</span></div></button>
      </div>
    </section>

    <section class="section" id="controls">
      <h2>Controls &amp; Patterns</h2>
      <p class="section__lede">
        Every control uses quiet borders, crisp focus rings tinted 14% with brand orange, and zero inline overflow.
      </p>
      <div class="grid-2">
        <div class="settings-card">
          <div class="settings-row">
            <div><span class="row-title">Primary &amp; secondary buttons</span><span class="row-desc">Inverted ink for primary; bordered card for secondary.</span></div>
            <div style="display:flex;flex-wrap:wrap;gap:8px;">
              <button type="button" class="settings-btn-primary">Save</button>
              <button type="button" class="job-action-button">Open</button>
              <button type="button" class="job-action-button is-danger">Delete</button>
              <button type="button" class="settings-link-btn">Reset</button>
            </div>
          </div>
          <div class="settings-row">
            <div><span class="row-title">Segmented track</span><span class="row-desc">3px track padding, 6px inner active pill.</span></div>
            <div class="settings-segmented" data-seg-group>
              <button type="button" class="settings-segmented__btn" aria-pressed="false">Low</button>
              <button type="button" class="settings-segmented__btn is-active" aria-pressed="true">Medium</button>
              <button type="button" class="settings-segmented__btn" aria-pressed="false">High</button>
            </div>
          </div>
          <div class="settings-row">
            <div><span class="row-title">Status pills</span><span class="row-desc">Always honest — never show all-clear on failure.</span></div>
            <div style="display:flex;flex-wrap:wrap;gap:8px;">
              <span class="status-pill"><span class="status-dot"></span>Default</span>
              <span class="status-pill is-good"><span class="status-dot"></span>Connected</span>
              <span class="status-pill is-warn"><span class="status-dot"></span>Needs review</span>
            </div>
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:14px;">
          <div class="settings-card" style="padding:14px 16px;display:flex;flex-direction:column;gap:10px;">
            <span class="row-title">Input &amp; select fields</span>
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

    <section class="section" id="anatomy">
      <h2>Settings Modal Anatomy</h2>
      <p class="section__lede">Exact geometry and motion specifications from <code>src/ui/Settings.svelte</code>.</p>
      <div class="settings-card">
        <table class="spec-table">
          <thead>
            <tr><th>Slot</th><th>Spec</th><th>Rule</th></tr>
          </thead>
          <tbody>
            <tr><td>Outer shell</td><td class="mono">min(940px, 100vw - 48px) × min(760px, 100dvh - 48px)</td><td>20px radius, 6px backdrop blur, 160ms ease-out enter</td></tr>
            <tr><td>Header bar</td><td class="mono">62px height · 16px/20px padding</td><td>Title left, 340px search + ⌘K right, 36px close button</td></tr>
            <tr><td>Sidebar rail</td><td class="mono">224px fixed · #e9e6df / #0e0e0d</td><td>11px uppercase group labels, active item lifts to card surface</td></tr>
            <tr><td>Content column</td><td class="mono">max-width 640px · 24px 28px 36px</td><td>20px pane gap, 12px card radius, 14px 16px row padding</td></tr>
            <tr><td>Touch targets</td><td class="mono">min 44px × 44px (pointer: coarse)</td><td>Enforced automatically on phones and tablets</td></tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="section" id="type">
      <h2>Typography</h2>
      <p class="section__lede">Self-hosted in <code>/static/fonts/</code> with <code>font-display: swap</code> and zero external font requests.</p>
      <div class="settings-card">
        <div class="settings-row">
          <div>
            <span style="font-family:'Mozilla Headline',serif;font-size:28px;letter-spacing:-0.02em;display:block;">Mozilla Headline</span>
            <span class="row-desc">Brand &amp; editorial hero titles only.</span>
          </div>
          <span class="mono" style="font-size:12px;color:var(--s-muted);">400 · /static/fonts/mozilla-headline.woff2</span>
        </div>
        <div class="settings-row">
          <div>
            <span style="font-size:20px;font-weight:600;letter-spacing:-0.02em;display:block;">Inter · Pane Title 20px / Control 13.5px / Caption 12px</span>
            <span class="row-desc">Primary UI sans across chat, sidebar, settings, and decisions.</span>
          </div>
          <span class="mono" style="font-size:12px;color:var(--s-muted);">100–900 · inter-latin-wght.woff2</span>
        </div>
        <div class="settings-row">
          <div>
            <span class="mono" style="font-size:14px;display:block;font-variant-numeric:tabular-nums;">JetBrains Mono · 0123456789 · ⌘K · 4adc943b</span>
            <span class="row-desc">Tabular numerals, keycaps, commits, model IDs, and logs.</span>
          </div>
          <span class="mono" style="font-size:12px;color:var(--s-muted);">100–800 · jetbrains-mono-latin-wght.woff2</span>
        </div>
      </div>
    </section>

    <section class="section" id="marks">
      <h2>Marks &amp; Assets</h2>
      <p class="section__lede">
        Generated once by <code>npm run build:brand</code> into <code>/static/brand/</code>. Keep clear space equal to one-quarter of the icon width.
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
          <img src="/static/brand/cloudflare-ax.svg" alt="Cloudflare AX mark" style="max-width:220px;height:auto;" />
          <span class="tile__label mono">/static/brand/cloudflare-ax.svg</span>
        </div>
      </div>
    </section>

    <section class="section" id="tokens">
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin-bottom:16px;">
        <div>
          <h2 style="margin:0;">CSS Tokens</h2>
          <p class="section__lede" style="margin:4px 0 0;">Drop into any companion page, Canvas card, or panel to match the Settings modal exactly.</p>
        </div>
        <button type="button" id="copy-tokens-btn" class="settings-btn-primary">Copy CSS tokens</button>
      </div>
      <pre class="code-block" id="tokens-css-code">${escapeHtml(BRAND_CSS_TOKENS)}</pre>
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
      "Cache-Control": "private, no-store",
    });
  });
}
