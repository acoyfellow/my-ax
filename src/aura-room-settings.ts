/**
 * Pure per-room Cosmic Lock Layer settings schema & validator.
 * Shared between PiChatAgent Durable Object storage, HTTP routes, and browser cache.
 */

export const ROOM_AURA_MOODS = [
  "idle",
  "thinking",
  "streaming",
  "tool",
  "voice",
  "approval",
  "error",
  "synced",
  "dvd",
  "sleep",
  "fireworks",
  "warp",
  "coffee",
  "weird",
] as const;

export type RoomAuraMood = (typeof ROOM_AURA_MOODS)[number];
export type RoomAuraMode = "auto" | "pin" | "weird" | "off";

/** Longest composer or page program a room can store and run. */
export const MAX_COSMIC_PROGRAM_CHARS = 32_000;

export interface RoomAuraSettings {
  mode: RoomAuraMode;
  pinnedMood: RoomAuraMood;
  clefEnabled: boolean;
  wrapHitl: boolean;
  intensity: number;
  bleed: number;
  program?: string | null;
  programLabel?: string | null;
  pageProgram?: string | null;
  pageProgramLabel?: string | null;
  cornerK?: number;
  worldSlug?: string | null;
}

export const DEFAULT_ROOM_AURA_SETTINGS: RoomAuraSettings = {
  mode: "auto",
  pinnedMood: "thinking",
  clefEnabled: true,
  wrapHitl: true,
  intensity: 0.65,
  bleed: 6,
  program: null,
  programLabel: null,
  pageProgram: null,
  pageProgramLabel: null,
  cornerK: 1,
  worldSlug: null,
};

function clamp(n: unknown, min: number, max: number, fallback: number): number {
  if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

const WORLD_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
export function normalizeWorldSlug(v: unknown): string | null {
  if (v === null) return null;
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  return WORLD_SLUG_RE.test(s) ? s : null;
}

function isMood(v: unknown): v is RoomAuraMood {
  return typeof v === "string" && (ROOM_AURA_MOODS as readonly string[]).includes(v);
}

export function sanitizeRoomAuraSettings(
  raw: unknown,
  fallback: RoomAuraSettings = DEFAULT_ROOM_AURA_SETTINGS,
): RoomAuraSettings {
  if (!raw || typeof raw !== "object") return { ...fallback };
  const r = raw as Record<string, unknown>;
  const mode: RoomAuraMode =
    r.mode === "pin" || r.mode === "weird" || r.mode === "off" || r.mode === "auto"
      ? r.mode
      : fallback.mode;
  return {
    mode,
    pinnedMood: isMood(r.pinnedMood) ? r.pinnedMood : fallback.pinnedMood,
    clefEnabled: typeof r.clefEnabled === "boolean" ? r.clefEnabled : fallback.clefEnabled,
    wrapHitl: typeof r.wrapHitl === "boolean" ? r.wrapHitl : fallback.wrapHitl,
    intensity: clamp(r.intensity, 0.15, 1, fallback.intensity),
    bleed: Math.round(clamp(r.bleed, 2, 24, fallback.bleed)),
    program: r.program === null ? null : (typeof r.program === "string" ? (r.program.trim().length > 0 ? r.program.slice(0, MAX_COSMIC_PROGRAM_CHARS) : null) : fallback.program ?? null),
    programLabel: r.programLabel === null ? null : (typeof r.programLabel === "string" ? (r.programLabel.trim().slice(0, 48) || null) : fallback.programLabel ?? null),
    pageProgram: r.pageProgram === null ? null : (typeof r.pageProgram === "string" ? (r.pageProgram.trim().length > 0 ? r.pageProgram.slice(0, MAX_COSMIC_PROGRAM_CHARS) : null) : fallback.pageProgram ?? null),
    pageProgramLabel: r.pageProgramLabel === null ? null : (typeof r.pageProgramLabel === "string" ? (r.pageProgramLabel.trim().slice(0, 48) || null) : fallback.pageProgramLabel ?? null),
    cornerK: clamp(r.cornerK, 1, 3, fallback.cornerK ?? 1),
    worldSlug: r.worldSlug === undefined ? (fallback.worldSlug ?? null) : normalizeWorldSlug(r.worldSlug),
  };
}
