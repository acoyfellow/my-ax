export const ARTIFACT_THEME_CSS = `
:root {
  color-scheme: dark;
  --bg: #151413;
  --bg-alt: #1d1c1a;
  --line: rgb(226 215 195 / 0.11);
  --fg: #f7f5f2;
  --fg-mut: #b7b1a9;
  --brand: #f6821f;
  --await: #facc15;
  --good: #4ade80;
  --warn: #d49a29;
  --bad: #f87171;
  --surface-1: rgb(226 215 195 / 0.04);
  --surface-2: rgb(226 215 195 / 0.07);
  --surface-3: rgb(226 215 195 / 0.12);
  --radius: 12px;
  --font-sans: "Inter", system-ui, -apple-system, sans-serif;
  --font-mono: "Obel Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
}
:root[data-theme="light"] {
  color-scheme: light;
  --bg: #f3f1ed;
  --bg-alt: #fefefd;
  --line: rgb(74 43 24 / 0.14);
  --fg: #1f1a17;
  --fg-mut: #4d463f;
  --brand: #9a4310;
  --await: #eab308;
  --good: #136a34;
  --warn: #7a5206;
  --bad: #b3261e;
  --surface-1: rgb(74 43 24 / 0.04);
  --surface-2: rgb(74 43 24 / 0.07);
  --surface-3: rgb(74 43 24 / 0.12);
}
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; background: var(--bg); color: var(--fg); font-family: var(--font-sans); font-size: 14px; line-height: 1.5; font-optical-sizing: auto; -webkit-font-smoothing: antialiased; }
html { padding: 0; }
body { padding: 0.875rem; }
h1 { font-size: 1.25rem; font-weight: 600; margin: 0 0 0.75rem; letter-spacing: -0.015em; }
h2 { font-size: 1rem; font-weight: 600; margin: 0 0 0.5rem; }
h3 { font-size: 0.875rem; font-weight: 600; margin: 0 0 0.375rem; color: var(--fg-mut); }
p { margin: 0 0 0.75rem; }
a { color: var(--brand); text-decoration: none; }
a:hover { text-decoration: underline; }
ul, ol { margin: 0; padding: 0; list-style: none; }
code, pre { font-family: var(--font-mono); }
code:not(pre code) { font-size: 0.9em; padding: 1px 5px; border-radius: 5px; background: var(--surface-2); }
pre { font-size: 0.8125rem; background: var(--surface-1); border: 1px solid var(--line); border-radius: var(--radius); padding: 0.75rem; overflow: auto; }
button, .btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 0.375rem;
  min-height: 34px; padding: 0 0.75rem;
  border: 1px solid var(--line); border-radius: 8px;
  background: var(--bg-alt); color: var(--fg);
  font-family: inherit; font-size: 14px; font-weight: 500;
  cursor: pointer;
}
button:hover, .btn:hover { background: var(--surface-2); }
button:active, .btn:active { background: var(--surface-3); }
button:disabled, .btn:disabled { opacity: 0.5; cursor: not-allowed; }
button.primary, .btn-primary { background: var(--fg); border-color: transparent; color: var(--bg); }
button.primary:hover, .btn-primary:hover { opacity: 0.88; background: var(--fg); }
button.ghost, .btn-ghost { background: transparent; border-color: transparent; color: var(--fg-mut); }
button.ghost:hover, .btn-ghost:hover { background: var(--surface-1); color: var(--fg); }
input, textarea, select {
  width: 100%; min-height: 36px; padding: 0.45rem 0.65rem;
  border: 1px solid var(--line); border-radius: 9px;
  background: var(--bg-alt); color: var(--fg);
  font-family: inherit; font-size: 14px;
}
input:focus, textarea:focus, select:focus { outline: none; border-color: var(--brand); box-shadow: 0 0 0 3px color-mix(in srgb, var(--brand) 14%, transparent); }
input::placeholder, textarea::placeholder { color: var(--fg-mut); }
label { display: block; font-size: 13px; font-weight: 500; color: var(--fg-mut); margin-bottom: 0.25rem; }
textarea { min-height: 68px; resize: vertical; }
table { width: 100%; border-collapse: collapse; font-size: 14px; font-variant-numeric: tabular-nums; }
th, td { text-align: left; padding: 0.5rem 0.625rem; border-bottom: 1px solid var(--line); }
th { color: var(--fg-mut); font-weight: 500; font-size: 13px; }
.card { background: var(--bg-alt); border: 1px solid var(--line); border-radius: var(--radius); padding: 0.875rem; }
.pill { display: inline-flex; align-items: center; padding: 0.125rem 0.55rem; border: 1px solid var(--line); border-radius: 999px; font-size: 12px; font-weight: 500; color: var(--fg-mut); }
.pill-good { color: var(--good); border-color: color-mix(in srgb, var(--good) 45%, var(--line)); background: color-mix(in srgb, var(--good) 12%, transparent); }
.pill-warn { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 45%, var(--line)); background: color-mix(in srgb, var(--warn) 12%, transparent); }
.pill-bad { color: var(--bad); border-color: color-mix(in srgb, var(--bad) 45%, var(--line)); background: color-mix(in srgb, var(--bad) 12%, transparent); }
.pill-brand { color: var(--brand); border-color: color-mix(in srgb, var(--brand) 50%, var(--line)); background: color-mix(in srgb, var(--brand) 12%, transparent); }
.row { display: flex; align-items: center; gap: 0.5rem; }
.col { display: flex; flex-direction: column; gap: 0.5rem; }
.between { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
.wrap { display: flex; flex-wrap: wrap; gap: 0.5rem; }
.grow { flex: 1; min-width: 0; }
.stack > * + * { margin-top: 0.5rem; }
.pad { padding: 0.875rem; }
.muted { color: var(--fg-mut); }
.small { font-size: 13px; }
.mono { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
.truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.scroll { overflow: auto; min-height: 0; }
.divide > * + * { border-top: 1px solid var(--line); }
.hidden { display: none; }
`;
