import { artifactShortName } from "./artifact-pwa";

export const IOS_CUSTOM_WIDGET_PREF_KEY = "ios_custom_widget";
export const IOS_WIDGET_TOKEN_VERSION_PREF_KEY = "ios_widget_token_version";

export interface IosCustomWidgetMetric {
  label: string;
  value: string;
}

export interface IosCustomWidgetRow {
  title: string;
  detail?: string;
  href?: string;
}

export interface IosCustomWidgetSpec {
  title: string;
  subtitle?: string;
  accent?: string;
  metrics?: IosCustomWidgetMetric[];
  rows?: IosCustomWidgetRow[];
  deepLink?: string;
  updatedAt: string;
}

export interface IosWidgetSpec {
  schema: "my-ax.ios-widget.v1";
  generatedAt: string;
  origin: string;
  headline: string;
  summary: {
    activeMissions: number;
    pendingDecisions: number;
    pinnedSessions: number;
    weekTokens: number;
  };
  missions: Array<{ id: string; title: string; status: string; ticks: number; href: string }>;
  decisions: Array<{ id: string; question: string; sessionId: string | null; href: string }>;
  sessions: Array<{ id: string; name: string; pinned: boolean; updatedAt: string; href: string }>;
  custom: IosCustomWidgetSpec | null;
}

export interface IosShortcutTemplate {
  id: string;
  name: string;
  surface: string;
  description: string;
  urlTemplate: string;
  steps: string[];
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(value: string): Uint8Array | null {
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function hmacSha256(secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return new Uint8Array(sig);
}

export async function signIosWidgetToken(
  secret: string,
  ownerEmail: string,
  version: number,
): Promise<string> {
  const payload = JSON.stringify({
    e: ownerEmail.trim().toLowerCase(),
    s: "ios-widget",
    v: Math.max(1, Math.floor(version)),
  });
  const encoded = toBase64Url(new TextEncoder().encode(payload));
  const sig = await hmacSha256(secret, encoded);
  return `${encoded}.${toBase64Url(sig)}`;
}

export async function verifyIosWidgetToken(
  secret: string,
  token: string,
): Promise<{ email: string; version: number } | null> {
  if (!secret || !token) return null;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot !== token.lastIndexOf(".")) return null;
  const encoded = token.slice(0, dot);
  const sigBytes = fromBase64Url(token.slice(dot + 1));
  if (!sigBytes) return null;
  const expected = await hmacSha256(secret, encoded);
  if (!constantTimeEqual(sigBytes, expected)) return null;
  const payloadBytes = fromBase64Url(encoded);
  if (!payloadBytes) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(payloadBytes)) as { e?: unknown; s?: unknown; v?: unknown };
    if (parsed.s !== "ios-widget" || typeof parsed.e !== "string" || !parsed.e.includes("@")) return null;
    const version = typeof parsed.v === "number" && Number.isInteger(parsed.v) && parsed.v >= 1 ? parsed.v : 1;
    return { email: parsed.e.trim().toLowerCase(), version };
  } catch {
    return null;
  }
}

function safeDeepLink(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return undefined;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:") return parsed.toString();
  } catch {}
  return undefined;
}

function safeAccent(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return /^#[0-9a-f]{6}$/i.test(trimmed) ? trimmed : undefined;
}

export function sanitizeCustomIosWidget(input: unknown, nowIso = new Date().toISOString()): IosCustomWidgetSpec | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const rec = input as Record<string, unknown>;
  const title = typeof rec.title === "string" ? rec.title.trim().slice(0, 64) : "";
  if (!title) return null;
  const subtitle = typeof rec.subtitle === "string" ? rec.subtitle.trim().slice(0, 96) : undefined;
  const accent = safeAccent(rec.accent);
  const deepLink = safeDeepLink(rec.deepLink);
  const metrics = Array.isArray(rec.metrics)
    ? rec.metrics
        .slice(0, 4)
        .map((item) => {
          if (!item || typeof item !== "object") return null;
          const m = item as Record<string, unknown>;
          const label = typeof m.label === "string" ? m.label.trim().slice(0, 24) : "";
          const value = typeof m.value === "string" ? m.value.trim().slice(0, 24) : "";
          return label && value ? { label, value } : null;
        })
        .filter((item): item is IosCustomWidgetMetric => item !== null)
    : undefined;
  const rows = Array.isArray(rec.rows)
    ? rec.rows
        .slice(0, 6)
        .map((item) => {
          if (!item || typeof item !== "object") return null;
          const r = item as Record<string, unknown>;
          const rowTitle = typeof r.title === "string" ? r.title.trim().slice(0, 64) : "";
          if (!rowTitle) return null;
          const detail = typeof r.detail === "string" ? r.detail.trim().slice(0, 64) : undefined;
          const href = safeDeepLink(r.href);
          return { title: rowTitle, ...(detail ? { detail } : {}), ...(href ? { href } : {}) };
        })
        .filter((item): item is IosCustomWidgetRow => item !== null)
    : undefined;

  return {
    title,
    ...(subtitle ? { subtitle } : {}),
    ...(accent ? { accent } : {}),
    ...(metrics && metrics.length ? { metrics } : {}),
    ...(rows && rows.length ? { rows } : {}),
    ...(deepLink ? { deepLink } : {}),
    updatedAt: typeof rec.updatedAt === "string" && rec.updatedAt.trim() ? rec.updatedAt.trim() : nowIso,
  };
}

export function buildScriptableWidgetSource(origin: string, token: string): string {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const endpoint = `${cleanOrigin}/ios/widget-spec?token=${encodeURIComponent(token)}`;
  return [
    `const ENDPOINT = ${JSON.stringify(endpoint)};`,
    `const ORIGIN = ${JSON.stringify(cleanOrigin)};`,
    `const CF_ACCESS_CLIENT_ID = "";`,
    `const CF_ACCESS_CLIENT_SECRET = "";`,
    ``,
    `async function fetchSpec() {`,
    `  const req = new Request(ENDPOINT);`,
    `  req.headers = { Accept: "application/json" };`,
    `  if (CF_ACCESS_CLIENT_ID && CF_ACCESS_CLIENT_SECRET) {`,
    `    req.headers["CF-Access-Client-Id"] = CF_ACCESS_CLIENT_ID;`,
    `    req.headers["CF-Access-Client-Secret"] = CF_ACCESS_CLIENT_SECRET;`,
    `  }`,
    `  const res = await req.loadJSON();`,
    `  return res && res.result ? res.result : res;`,
    `}`,
    ``,
    `function fmtTokens(n) {`,
    `  if (!n) return "0";`,
    `  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";`,
    `  if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";`,
    `  return String(n);`,
    `}`,
    ``,
    `function absUrl(href) {`,
    `  if (!href) return ORIGIN + "/";`,
    `  return href.startsWith("http") ? href : ORIGIN + href;`,
    `}`,
    ``,
    `function renderWidget(spec) {`,
    `  const family = config.widgetFamily || "medium";`,
    `  const w = new ListWidget();`,
    `  const dark = Device.isUsingDarkAppearance();`,
    `  const bg = dark ? new Color("#0b1118") : new Color("#ffffff");`,
    `  const fg = dark ? new Color("#f7f9fb") : new Color("#111827");`,
    `  const mut = dark ? new Color("#94a3b8") : new Color("#64748b");`,
    `  const brand = new Color(spec.custom && spec.custom.accent ? spec.custom.accent : "#f6821f");`,
    `  w.backgroundColor = bg;`,
    `  w.setPadding(12, 14, 12, 14);`,
    `  w.refreshAfterDate = new Date(Date.now() + 15 * 60 * 1000);`,
    ``,
    `  const topDecision = (spec.decisions || [])[0];`,
    `  const topMission = (spec.missions || [])[0];`,
    `  const topSession = (spec.sessions || [])[0];`,
    `  w.url = absUrl((spec.custom && spec.custom.deepLink) || (topDecision && topDecision.href) || (topMission && topMission.href) || (topSession && topSession.href) || "/");`,
    ``,
    `  if (family === "accessoryCircular") {`,
    `    const count = (spec.summary && spec.summary.pendingDecisions) || (spec.summary && spec.summary.activeMissions) || 0;`,
    `    const t = w.addText(String(count));`,
    `    t.font = Font.boldSystemFont(22);`,
    `    t.centerAlignText();`,
    `    const sub = w.addText(spec.summary && spec.summary.pendingDecisions ? "ask" : "ax");`,
    `    sub.font = Font.systemFont(10);`,
    `    sub.centerAlignText();`,
    `    return w;`,
    `  }`,
    ``,
    `  if (family === "accessoryRectangular") {`,
    `    const h = w.addText(spec.custom ? spec.custom.title : "my · ax");`,
    `    h.font = Font.boldSystemFont(12);`,
    `    const line = topDecision ? ("Decision: " + topDecision.question) : topMission ? ("Mission: " + topMission.title) : ((spec.summary.activeMissions || 0) + " missions · " + fmtTokens(spec.summary.weekTokens) + " tok");`,
    `    const b = w.addText(line);`,
    `    b.font = Font.systemFont(11);`,
    `    b.lineLimit = 2;`,
    `    return w;`,
    `  }`,
    ``,
    `  const header = w.addStack();`,
    `  header.centerAlignContent();`,
    `  const title = header.addText(spec.custom ? spec.custom.title : (spec.headline || "my · ax"));`,
    `  title.font = Font.boldSystemFont(13);`,
    `  title.textColor = fg;`,
    `  header.addSpacer();`,
    `  const badge = header.addText(spec.summary.pendingDecisions > 0 ? (spec.summary.pendingDecisions + " ask") : (spec.summary.activeMissions + " live"));`,
    `  badge.font = Font.semiboldSystemFont(11);`,
    `  badge.textColor = brand;`,
    `  w.addSpacer(6);`,
    ``,
    `  if (spec.custom && Array.isArray(spec.custom.metrics) && spec.custom.metrics.length) {`,
    `    const row = w.addStack();`,
    `    for (const m of spec.custom.metrics.slice(0, family === "small" ? 2 : 3)) {`,
    `      const col = row.addStack();`,
    `      col.layoutVertically();`,
    `      const v = col.addText(m.value);`,
    `      v.font = Font.boldSystemFont(16);`,
    `      v.textColor = fg;`,
    `      const l = col.addText(m.label);`,
    `      l.font = Font.systemFont(10);`,
    `      l.textColor = mut;`,
    `      row.addSpacer();`,
    `    }`,
    `    w.addSpacer(6);`,
    `  } else {`,
    `    const stats = w.addText(spec.summary.activeMissions + " missions · " + spec.summary.pendingDecisions + " decisions · " + fmtTokens(spec.summary.weekTokens) + " 7d");`,
    `    stats.font = Font.mediumSystemFont(11);`,
    `    stats.textColor = mut;`,
    `    w.addSpacer(6);`,
    `  }`,
    ``,
    `  const rows = spec.custom && Array.isArray(spec.custom.rows) && spec.custom.rows.length`,
    `    ? spec.custom.rows`,
    `    : [`,
    `        ...(spec.decisions || []).slice(0, 2).map((d) => ({ title: "Decision: " + d.question, detail: "Tap to answer", href: d.href })),`,
    `        ...(spec.missions || []).slice(0, 2).map((m) => ({ title: m.title, detail: m.status + " · tick " + m.ticks, href: m.href })),`,
    `        ...(spec.sessions || []).slice(0, 3).map((s) => ({ title: s.name, detail: s.pinned ? "Pinned" : "Recent", href: s.href })),`,
    `      ];`,
    `  const limit = family === "small" ? 2 : family === "large" ? 6 : 3;`,
    `  for (const item of rows.slice(0, limit)) {`,
    `    const r = w.addStack();`,
    `    r.url = absUrl(item.href);`,
    `    r.layoutVertically();`,
    `    const rt = r.addText(item.title);`,
    `    rt.font = Font.mediumSystemFont(12);`,
    `    rt.textColor = fg;`,
    `    rt.lineLimit = 1;`,
    `    if (item.detail && family !== "small") {`,
    `      const rd = r.addText(item.detail);`,
    `      rd.font = Font.systemFont(10);`,
    `      rd.textColor = mut;`,
    `      rd.lineLimit = 1;`,
    `    }`,
    `    w.addSpacer(4);`,
    `  }`,
    `  return w;`,
    `}`,
    ``,
    `let widget;`,
    `try {`,
    `  const spec = await fetchSpec();`,
    `  widget = renderWidget(spec);`,
    `} catch (err) {`,
    `  widget = new ListWidget();`,
    `  widget.backgroundColor = new Color("#0b1118");`,
    `  const t = widget.addText("my · ax offline");`,
    `  t.font = Font.boldSystemFont(13);`,
    `  t.textColor = Color.white();`,
    `  const d = widget.addText(String(err));`,
    `  d.font = Font.systemFont(10);`,
    `  d.textColor = Color.gray();`,
    `  widget.url = ORIGIN + "/";`,
    `}`,
    `if (config.runsInWidget) {`,
    `  Script.setWidget(widget);`,
    `} else {`,
    `  await widget.presentMedium();`,
    `}`,
    `Script.complete();`,
  ].join("\n");
}

export function buildIosShortcutTemplates(origin: string): IosShortcutTemplate[] {
  const cleanOrigin = origin.replace(/\/+$/, "");
  return [
    {
      id: "share-sheet",
      name: "Share to my · ax",
      surface: "iOS Share Sheet",
      description: "Send any Safari page, link, or highlighted text from any iOS app straight into a new my · ax prompt.",
      urlTemplate: `${cleanOrigin}/new?prompt={URL_ENCODED_INPUT}`,
      steps: [
        "Open Apple Shortcuts -> + -> enable 'Show in Share Sheet' (URLs, Text, Safari web pages).",
        "Add action 'URL Encode' on Shortcut Input.",
        `Add action 'Open URLs' with ${cleanOrigin}/new?prompt=[URL Encoded Text].`,
      ],
    },
    {
      id: "action-button-voice",
      name: "Ask AX (Action Button / Siri)",
      surface: "Action Button, Lock Screen & Siri",
      description: "Hold the Action Button or say 'Hey Siri, Ask AX' to dictate a prompt directly into my · ax.",
      urlTemplate: `${cleanOrigin}/new?prompt={URL_ENCODED_DICTATION}`,
      steps: [
        "Open Apple Shortcuts -> + -> name it 'Ask AX'.",
        "Add action 'Dictate Text' -> 'URL Encode' on Dictated Text.",
        `Add action 'Open URLs' with ${cleanOrigin}/new?prompt=[URL Encoded Text].`,
        "Assign to iPhone Settings -> Action Button -> Shortcut -> Ask AX.",
      ],
    },
    {
      id: "attention-check",
      name: "Open my · ax Decisions",
      surface: "Control Center & Lock Screen Widget",
      description: "Jump straight to pending approvals and attention items in one tap.",
      urlTemplate: `${cleanOrigin}/?action=attention`,
      steps: [
        "Open Apple Shortcuts -> + -> add 'Open URLs'.",
        `Set URL to ${cleanOrigin}/?action=attention.`,
        "Add as a Control Center or Lock Screen Shortcut button.",
      ],
    },
    {
      id: "nfc-desk-trigger",
      name: "Desk NFC Tag Launcher",
      surface: "NFC Sticker (NDEF URL)",
      description: "Write this URL to any NTAG215 sticker; tap your iPhone to launch a fresh briefing prompt.",
      urlTemplate: `${cleanOrigin}/new?prompt=Give%20me%20my%20current%20status%20across%20active%20missions%20and%20pending%20decisions.`,
      steps: [
        "Open NFC Tools on iPhone -> Write -> Add a record -> URL.",
        "Paste the URL above and tap the sticker.",
      ],
    },
  ];
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);
}

export function sessionPwaManifest(input: { id: string; name: string; origin: string }) {
  const origin = input.origin.replace(/\/+$/, "");
  const encodedId = encodeURIComponent(input.id);
  const title = input.name.trim() || "Session";
  return {
    id: `/s/${encodedId}/app`,
    name: title,
    short_name: artifactShortName(title),
    description: `${title} — pinned from my · ax`,
    start_url: `${origin}/?session=${encodedId}`,
    scope: `${origin}/`,
    display: "standalone",
    orientation: "any",
    background_color: "#0b1118",
    theme_color: "#0b1118",
    icons: [
      { src: `${origin}/s/${encodedId}/icon.png`, sizes: "180x180", type: "image/png", purpose: "any" },
      { src: `${origin}/static/brand/icon-192.png`, sizes: "192x192", type: "image/png", purpose: "any" },
      { src: `${origin}/static/brand/icon-512.png`, sizes: "512x512", type: "image/png", purpose: "any" },
    ],
  };
}

export function sessionPwaLauncherHtml(input: { id: string; name: string; origin: string }): string {
  const encodedId = encodeURIComponent(input.id);
  const title = escapeHtml(input.name.trim() || "Session");
  const shortTitle = escapeHtml(artifactShortName(input.name.trim() || "Session"));
  const targetUrl = `/?session=${encodedId}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${title}</title>
<meta name="theme-color" content="#0b1118">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black">
<meta name="apple-mobile-web-app-title" content="${shortTitle}">
<link rel="manifest" href="/s/${encodedId}/manifest.webmanifest" crossorigin="use-credentials">
<link rel="apple-touch-icon" sizes="180x180" href="/s/${encodedId}/icon.png">
<link rel="icon" type="image/png" href="/s/${encodedId}/icon.png">
<style>
*{box-sizing:border-box}
html,body{margin:0;padding:0;min-height:100dvh;background:#0b1118;color:#f7f9fb;font-family:system-ui,-apple-system,sans-serif;display:flex;align-items:center;justify-content:center}
main{width:min(380px,calc(100vw - 2rem));padding:24px;border-radius:16px;border:1px solid rgba(255,255,255,.12);background:#111822;text-align:center}
img{width:76px;height:76px;border-radius:18px;display:block;margin:0 auto 14px;box-shadow:0 8px 24px rgba(0,0,0,.4)}
h1{margin:0 0 8px;font-size:18px;font-weight:600}
p{margin:0 0 18px;font-size:13px;line-height:1.5;color:#94a3b8}
a{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 18px;border-radius:10px;background:#f6821f;color:#fff;font-size:14px;font-weight:600;text-decoration:none}
</style>
<script>(function(){var standalone=(window.matchMedia&&window.matchMedia('(display-mode: standalone)').matches)||window.navigator.standalone===true;if(standalone)location.replace(${JSON.stringify(targetUrl)});})();</script>
</head>
<body>
<main>
  <img src="/s/${encodedId}/icon.png" alt="${title}">
  <h1>${title}</h1>
  <p>In Safari on iPhone, tap Share then "Add to Home Screen" to pin this thread with its own icon.</p>
  <a href="${targetUrl}">Open thread now</a>
</main>
</body>
</html>`;
}
