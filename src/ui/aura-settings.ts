import { LOCK_AURA_MOODS, type LockAuraMood } from "./vendor/lock-aura.js";

export type AuraMode = "auto" | "pin" | "off";

export interface AuraLastRead {
  mood: LockAuraMood;
  label: string;
  confidence: number;
  model: string;
  ms: number;
  at: number;
}

export interface AuraSettings {
  mode: AuraMode;
  pinnedMood: LockAuraMood;
  clefEnabled: boolean;
  wrapHitl: boolean;
  intensity: number;
  bleed: number;
  lastRead: AuraLastRead | null;
}

export const AURA_STORAGE_KEY = "my-ax-lock-aura-v1";

export const DEFAULT_AURA_SETTINGS: AuraSettings = {
  mode: "auto",
  pinnedMood: "thinking",
  clefEnabled: true,
  wrapHitl: true,
  intensity: 0.65,
  bleed: 6,
  lastRead: null,
};

function isMood(v: unknown): v is LockAuraMood {
  return typeof v === "string" && (LOCK_AURA_MOODS as readonly string[]).includes(v);
}

function clamp(n: unknown, min: number, max: number, fallback: number): number {
  if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function normalizeAuraSettings(raw: unknown): AuraSettings {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_AURA_SETTINGS };
  const r = raw as Partial<AuraSettings>;
  const mode: AuraMode = r.mode === "pin" || r.mode === "off" || r.mode === "auto" ? r.mode : "auto";
  const lastRaw = r.lastRead;
  const lastRead: AuraLastRead | null =
    lastRaw && typeof lastRaw === "object" && isMood(lastRaw.mood)
      ? {
          mood: lastRaw.mood,
          label: typeof lastRaw.label === "string" ? lastRaw.label.slice(0, 32) : lastRaw.mood,
          confidence: clamp(lastRaw.confidence, 0, 1, 0),
          model: typeof lastRaw.model === "string" ? lastRaw.model.slice(0, 64) : "clef-2",
          ms: Math.max(0, Math.round(typeof lastRaw.ms === "number" ? lastRaw.ms : 0)),
          at: typeof lastRaw.at === "number" ? lastRaw.at : 0,
        }
      : null;
  return {
    mode,
    pinnedMood: isMood(r.pinnedMood) ? r.pinnedMood : DEFAULT_AURA_SETTINGS.pinnedMood,
    clefEnabled: typeof r.clefEnabled === "boolean" ? r.clefEnabled : true,
    wrapHitl: typeof r.wrapHitl === "boolean" ? r.wrapHitl : true,
    intensity: clamp(r.intensity, 0, 1, DEFAULT_AURA_SETTINGS.intensity),
    bleed: Math.round(clamp(r.bleed, 2, 12, DEFAULT_AURA_SETTINGS.bleed)),
    lastRead,
  };
}

let cached: AuraSettings | null = null;
let lastSerialized = "";
const listeners = new Set<(s: AuraSettings) => void>();

export function readAuraSettings(): AuraSettings {
  if (cached) return cached;
  if (typeof localStorage === "undefined") {
    cached = { ...DEFAULT_AURA_SETTINGS };
    return cached;
  }
  try {
    const raw = localStorage.getItem(AURA_STORAGE_KEY);
    if (raw) {
      lastSerialized = raw;
      cached = normalizeAuraSettings(JSON.parse(raw));
      return cached;
    }
  } catch {}
  cached = { ...DEFAULT_AURA_SETTINGS };
  return cached;
}

export function writeAuraSettings(patch: Partial<AuraSettings>): AuraSettings {
  const next = normalizeAuraSettings({ ...readAuraSettings(), ...patch });
  cached = next;
  if (typeof localStorage !== "undefined") {
    try {
      const ser = JSON.stringify(next);
      if (ser !== lastSerialized) {
        lastSerialized = ser;
        localStorage.setItem(AURA_STORAGE_KEY, ser);
      }
    } catch {}
  }
  for (const fn of listeners) fn(next);
  return next;
}

export function subscribeAuraSettings(fn: (s: AuraSettings) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Clamps outer border bleed on narrow viewports so mobile never overflows horizontally. */
export function effectiveAuraBleed(bleed: number, viewportWidth = 1024): number {
  const safe = Math.max(2, Math.min(12, Math.round(bleed)));
  if (viewportWidth < 430) return Math.min(safe, 6);
  if (viewportWidth < 768) return Math.min(safe, 8);
  return safe;
}

/** Computes final mood & motion state given owner settings + deterministic live chat mood. */
export function resolveAuraState(
  cfg: AuraSettings,
  deterministicMood: LockAuraMood,
): { mood: LockAuraMood; reducedMotion: boolean; intensity: number } {
  if (cfg.mode === "off") {
    return { mood: "idle", reducedMotion: true, intensity: 0 };
  }
  if (cfg.mode === "pin") {
    return { mood: cfg.pinnedMood, reducedMotion: false, intensity: cfg.intensity };
  }
  // Auto mode: hard live states always win immediately; at rest, use Clef-2 mood ring reading if enabled.
  if (deterministicMood !== "idle") {
    return { mood: deterministicMood, reducedMotion: false, intensity: Math.max(0.45, cfg.intensity) };
  }
  if (cfg.clefEnabled && cfg.lastRead) {
    return { mood: cfg.lastRead.mood, reducedMotion: false, intensity: cfg.intensity };
  }
  return { mood: "idle", reducedMotion: false, intensity: Math.min(cfg.intensity, 0.45) };
}

export async function sampleClefAuraMood(
  text: string,
  opts?: { hasPendingHitl?: boolean; hasError?: boolean; fetchImpl?: typeof fetch },
): Promise<AuraLastRead | null> {
  const f = opts?.fetchImpl ?? (typeof fetch === "function" ? fetch : null);
  if (!f) return null;
  try {
    const res = await f("/api/aura-mood", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: text.slice(0, 800),
        hasPendingHitl: Boolean(opts?.hasPendingHitl),
        hasError: Boolean(opts?.hasError),
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      ok?: boolean;
      mood?: string;
      label?: string;
      confidence?: number;
      model?: string;
      ms?: number;
    };
    if (!data?.ok || !isMood(data.mood)) return null;
    const read: AuraLastRead = {
      mood: data.mood,
      label: typeof data.label === "string" ? data.label : data.mood,
      confidence: clamp(data.confidence, 0, 1, 0),
      model: typeof data.model === "string" ? data.model : "@cf/cloudflare/clef-2",
      ms: Math.max(0, Math.round(typeof data.ms === "number" ? data.ms : 0)),
      at: Date.now(),
    };
    writeAuraSettings({ lastRead: read });
    return read;
  } catch {
    return null;
  }
}
