// accent.ts: the one per-user brand colour. Pure, shared by Worker and browser.
//
// The default ("orange") emits no CSS, so app.css stays the source of truth for
// it. Any other accent overrides only brand tokens. --await ("waiting for you")
// is deliberately absent here: it must look the same whatever accent is chosen.

export const ACCENT_PREFERENCE_KEY = "accent";
export const DEFAULT_ACCENT = "orange";

/** Fixed "waiting for you" colour, mirrored by --color-await in app.css. */
export const AWAIT_COLOR = { dark: "#facc15", light: "#eab308" } as const;

const CANVAS = { dark: "#151413", light: "#f3f1ed" } as const;
const MIN_TEXT_CONTRAST = 4.5;

export type AccentShades = { dark: string; light: string };

/** Shades are per theme because the accent is used as text, not only as fill. */
export const ACCENT_PRESETS: Record<string, AccentShades & { label: string }> = {
  orange: { label: "Orange", dark: "#f6821f", light: "#9a4310" },
  blue: { label: "Blue", dark: "#4c9aff", light: "#1d4ed8" },
  blood: { label: "Blood", dark: "#e5483d", light: "#8f1d18" },
  olive: { label: "Olive", dark: "#a3b566", light: "#555a3a" },
  ochre: { label: "Ochre", dark: "#d49a29", light: "#7a5206" },
};

/** Returns a preset name or a lowercase #rrggbb, or null when invalid. */
export function normalizeAccent(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  if (Object.hasOwn(ACCENT_PRESETS, v)) return v;
  const short = /^#?([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(v);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  const full = /^#?([0-9a-f]{6})$/.exec(v);
  return full ? `#${full[1]}` : null;
}

function rgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mix(hex: string, target: number, amount: number): string {
  return `#${rgb(hex).map((c) => Math.round(c + (target - c) * amount).toString(16).padStart(2, "0")).join("")}`;
}

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Shift a colour toward white or black until it is readable on the canvas. */
function readable(hex: string, theme: "dark" | "light"): string {
  for (let amount = 0; amount <= 1; amount += 0.04) {
    const shade = mix(hex, theme === "dark" ? 255 : 0, amount);
    if (contrastRatio(shade, CANVAS[theme]) >= MIN_TEXT_CONTRAST) return shade;
  }
  return theme === "dark" ? "#ffffff" : "#000000";
}

export function accentShades(value: unknown): AccentShades {
  const accent = normalizeAccent(value) ?? DEFAULT_ACCENT;
  const preset = ACCENT_PRESETS[accent];
  if (preset) return { dark: preset.dark, light: preset.light };
  return { dark: readable(accent, "dark"), light: readable(accent, "light") };
}

/** Text colour for a solid accent fill. */
export function onAccent(fill: string): string {
  return contrastRatio("#ffffff", fill) >= 3 ? "#ffffff" : "#151413";
}

/** Same hue as the waiting colour: allowed, but the two become hard to tell apart. */
export function looksLikeAwait(value: unknown): boolean {
  const [r, g, b] = rgb(accentShades(value).dark).map((c) => c / 255);
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  if (delta < 0.15 || Math.min(r, g, b) !== b) return false;
  const hue = max === r ? (60 * (g - b)) / delta : 60 * ((b - r) / delta + 2);
  return hue >= 38 && hue <= 66;
}

function tokens(shade: string): string {
  return [
    `--color-brand:${shade}`,
    `--s-brand:${shade}`,
    `--s-brand-ink:${shade}`,
    `--seismo-mac:${shade}`,
    `--brand-deep:${mix(shade, 0, 0.18)}`,
    `--on-brand:${onAccent(shade)}`,
  ].join(";");
}

/** Override stylesheet for <style id="myax-accent">. Empty for the default. The
 *  html prefix outranks the .dark/.light blocks in app.css in any load order. */
export function accentCss(value: unknown): string {
  const accent = normalizeAccent(value);
  if (!accent || accent === DEFAULT_ACCENT) return "";
  const { dark, light } = accentShades(accent);
  return `html,html.dark{${tokens(dark)}}html.light{${tokens(light)}}`
    + `@media (prefers-color-scheme:light){html:root:not(.dark):not(.light){${tokens(light)}}}`;
}

/** Same override for standalone pages that have their own variable names and
 *  follow the system theme instead of the app's. */
export function accentVarsCss(value: unknown, names: readonly string[]): string {
  const accent = normalizeAccent(value);
  if (!accent || accent === DEFAULT_ACCENT) return "";
  const { dark, light } = accentShades(accent);
  const vars = (shade: string) => names.map((name) => `${name}:${shade}`).join(";");
  return `:root{${vars(dark)}}@media (prefers-color-scheme:light){:root{${vars(light)}}}`;
}
