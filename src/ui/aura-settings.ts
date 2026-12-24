import { normalizeWorldSlug, sanitizeRoomAuraSettings, type RoomAuraSettings, MAX_COSMIC_PROGRAM_CHARS } from "../aura-room-settings";
import { normalizeCosmicFeelings, type CosmicFeelings } from "../cosmic-feelings";
import { LOCK_AURA_MOODS, type LockAuraMood } from "./vendor/lock-aura.js";

export type AuraMode = "auto" | "pin" | "weird" | "off";

export interface AuraLastRead {
  mood: LockAuraMood;
  /** 0..1 score per feeling, when the classifier returned them. */
  feelings?: CosmicFeelings | null;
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
  program?: string | null;
  programLabel?: string | null;
  pageProgram?: string | null;
  pageProgramLabel?: string | null;
  cornerK?: number;
  worldSlug?: string | null;
  lastRead: AuraLastRead | null;
  lastReadBySession: Record<string, AuraLastRead>;
  bySession?: Record<string, RoomAuraSettings>;
}

export const AURA_STORAGE_KEY = "my-ax-lock-aura-v1";
const MAX_STORED_SESSIONS = 50;
const MAX_SNIPPET_CHARS = 1_600;
const MAX_MSG_CHARS = 360;
const MAX_RECENT_TURNS = 6;
const AURA_PERSIST_DEBOUNCE_MS = 400;

let pendingPersist: string | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let persistLifecycleBound = false;

function ensurePersistLifecycle(): void {
  if (persistLifecycleBound || typeof window === "undefined") return;
  persistLifecycleBound = true;
  window.addEventListener("pagehide", flushAuraSettings);
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flushAuraSettings();
    });
  }
}

export function flushAuraSettings(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (pendingPersist === null || typeof localStorage === "undefined") return;
  const ser = pendingPersist;
  pendingPersist = null;
  if (ser === lastSerialized) return;
  lastSerialized = ser;
  try {
    localStorage.setItem(AURA_STORAGE_KEY, ser);
  } catch {
    // ignore quota/private-mode errors
  }
}

export const DEFAULT_AURA_SETTINGS: AuraSettings = {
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
  lastRead: null,
  lastReadBySession: {},
};

function isMood(v: unknown): v is LockAuraMood {
  return typeof v === "string" && (LOCK_AURA_MOODS as readonly string[]).includes(v);
}

function clamp(n: unknown, min: number, max: number, fallback: number): number {
  if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function normalizeLastRead(raw: unknown): AuraLastRead | null {
  if (!raw || typeof raw !== "object") return null;
  const lr = raw as Record<string, unknown>;
  if (!isMood(lr.mood)) return null;
  const feelings = normalizeCosmicFeelings(lr.feelings);
  return {
    mood: lr.mood,
    ...(feelings ? { feelings } : {}),
    label: typeof lr.label === "string" ? lr.label : lr.mood,
    confidence: clamp(lr.confidence, 0, 1, 0.5),
    model: typeof lr.model === "string" ? lr.model : "clef-2",
    ms: clamp(lr.ms, 0, 60_000, 0),
    at: clamp(lr.at, 0, Number.MAX_SAFE_INTEGER, Date.now()),
  };
}

function pruneSessionReads(map: Record<string, AuraLastRead>): Record<string, AuraLastRead> {
  const entries = Object.entries(map);
  if (entries.length <= MAX_STORED_SESSIONS) return map;
  entries.sort((a, b) => b[1].at - a[1].at);
  return Object.fromEntries(entries.slice(0, MAX_STORED_SESSIONS));
}

export function normalizeAuraSettings(raw: unknown): AuraSettings {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_AURA_SETTINGS, lastReadBySession: {} };
  const r = raw as Record<string, unknown>;
  const mode: AuraMode = r.mode === "pin" || r.mode === "weird" || r.mode === "off" ? r.mode : "auto";
  const lastReadBySession: Record<string, AuraLastRead> = {};
  if (r.lastReadBySession && typeof r.lastReadBySession === "object") {
    for (const [k, v] of Object.entries(r.lastReadBySession as Record<string, unknown>)) {
      if (!k) continue;
      const norm = normalizeLastRead(v);
      if (norm) lastReadBySession[k] = norm;
    }
  }
  return {
    mode,
    pinnedMood: isMood(r.pinnedMood) ? r.pinnedMood : DEFAULT_AURA_SETTINGS.pinnedMood,
    clefEnabled: typeof r.clefEnabled === "boolean" ? r.clefEnabled : DEFAULT_AURA_SETTINGS.clefEnabled,
    wrapHitl: typeof r.wrapHitl === "boolean" ? r.wrapHitl : DEFAULT_AURA_SETTINGS.wrapHitl,
    intensity: clamp(r.intensity, 0.15, 1, DEFAULT_AURA_SETTINGS.intensity),
    bleed: Math.round(clamp(r.bleed, 2, 24, DEFAULT_AURA_SETTINGS.bleed)),
    program: r.program === null ? null : (typeof r.program === "string" && r.program.trim() ? r.program.slice(0, MAX_COSMIC_PROGRAM_CHARS) : null),
    programLabel: r.programLabel === null ? null : (typeof r.programLabel === "string" && r.programLabel.trim() ? r.programLabel.trim().slice(0, 48) : null),
    pageProgram: r.pageProgram === null ? null : (typeof r.pageProgram === "string" && r.pageProgram.trim() ? r.pageProgram.slice(0, MAX_COSMIC_PROGRAM_CHARS) : null),
    pageProgramLabel: r.pageProgramLabel === null ? null : (typeof r.pageProgramLabel === "string" && r.pageProgramLabel.trim() ? r.pageProgramLabel.trim().slice(0, 48) : null),
    cornerK: clamp(r.cornerK, 1, 3, 1),
    worldSlug: r.worldSlug === undefined ? null : normalizeWorldSlug(r.worldSlug),
    lastRead: normalizeLastRead(r.lastRead),
    lastReadBySession: pruneSessionReads(lastReadBySession),
    bySession: (() => {
      const out: Record<string, RoomAuraSettings> = {};
      if (r.bySession && typeof r.bySession === "object") {
        for (const [k, v] of Object.entries(r.bySession as Record<string, unknown>)) {
          if (!k) continue;
          out[k] = sanitizeRoomAuraSettings(v);
        }
      }
      return out;
    })(),
  };
}

let cached: AuraSettings | null = null;
let lastSerialized = "";
const listeners = new Set<(next: AuraSettings) => void>();

export function readAuraSettings(sessionId?: string | null): AuraSettings {
  const base = cached ?? loadBaseAuraSettings();
  if (sessionId && base.bySession?.[sessionId]) {
    return { ...base, ...base.bySession[sessionId] };
  }
  return base;
}

function loadBaseAuraSettings(): AuraSettings {
  if (cached) return cached;
  if (typeof localStorage === "undefined") {
    cached = { ...DEFAULT_AURA_SETTINGS, lastReadBySession: {} };
    return cached;
  }
  try {
    const raw = localStorage.getItem(AURA_STORAGE_KEY);
    if (raw) {
      lastSerialized = raw;
      cached = normalizeAuraSettings(JSON.parse(raw));
      return cached;
    }
  } catch {
    // ignore corrupt localStorage
  }
  cached = { ...DEFAULT_AURA_SETTINGS, lastReadBySession: {} };
  return cached;
}

export function writeAuraSettings(patch: Partial<AuraSettings>, sessionId?: string | null, opts?: { skipRemote?: boolean }): AuraSettings {
  const prev = loadBaseAuraSettings();
  const mergedSessions = patch.lastReadBySession
    ? pruneSessionReads({ ...prev.lastReadBySession, ...patch.lastReadBySession })
    : prev.lastReadBySession;
  const nextBySession = { ...(prev.bySession ?? {}) };
  let roomAura: RoomAuraSettings | null = null;
  if (sessionId) {
    const prevRoom = nextBySession[sessionId] ?? sanitizeRoomAuraSettings(prev);
    const roomPatch: Partial<RoomAuraSettings> = {};
    if (patch.mode !== undefined) roomPatch.mode = patch.mode;
    if (patch.pinnedMood !== undefined) roomPatch.pinnedMood = patch.pinnedMood;
    if (patch.clefEnabled !== undefined) roomPatch.clefEnabled = patch.clefEnabled;
    if (patch.wrapHitl !== undefined) roomPatch.wrapHitl = patch.wrapHitl;
    if (patch.intensity !== undefined) roomPatch.intensity = patch.intensity;
    if (patch.bleed !== undefined) roomPatch.bleed = patch.bleed;
    if (patch.program !== undefined) roomPatch.program = patch.program;
    if (patch.programLabel !== undefined) roomPatch.programLabel = patch.programLabel;
    if (patch.pageProgram !== undefined) roomPatch.pageProgram = patch.pageProgram;
    if (patch.pageProgramLabel !== undefined) roomPatch.pageProgramLabel = patch.pageProgramLabel;
    if (patch.cornerK !== undefined) roomPatch.cornerK = patch.cornerK;
    if (patch.worldSlug !== undefined) roomPatch.worldSlug = patch.worldSlug;
    if (Object.keys(roomPatch).length > 0) {
      roomAura = sanitizeRoomAuraSettings({ ...prevRoom, ...roomPatch }, prevRoom);
      nextBySession[sessionId] = roomAura;
    }
  }
  const next = normalizeAuraSettings({
    ...prev,
    ...(sessionId && roomAura ? {} : patch),
    lastReadBySession: mergedSessions,
    bySession: nextBySession,
  });
  cached = next;
  if (typeof localStorage !== "undefined") {
    try {
      const ser = JSON.stringify(next);
      if (ser === lastSerialized) {
        pendingPersist = null;
        if (persistTimer !== null) {
          clearTimeout(persistTimer);
          persistTimer = null;
        }
      } else if (ser !== pendingPersist) {
        pendingPersist = ser;
        ensurePersistLifecycle();
        if (persistTimer !== null) clearTimeout(persistTimer);
        persistTimer = setTimeout(flushAuraSettings, AURA_PERSIST_DEBOUNCE_MS);
      }
    } catch {
      // ignore quota/private-mode errors
    }
  }
  const effective = sessionId && next.bySession?.[sessionId] ? { ...next, ...next.bySession[sessionId] } : next;
  for (const fn of listeners) fn(effective);
  if (sessionId && roomAura && !opts?.skipRemote && typeof fetch !== "undefined") {
    void fetch(`/api/sessions/${encodeURIComponent(sessionId)}/aura`, {
      method: "PUT",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(roomAura),
    }).catch(() => undefined);
  }
  return effective;
}

export function subscribeAuraSettings(fn: (next: AuraSettings) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Reset module cache (unit tests only). */
export function _resetAuraSettingsCache(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  pendingPersist = null;
  cached = null;
  lastSerialized = "";
}

/** Build a compact multi-turn snippet covering BOTH user & assistant + thread title for Clef-2. */
export function buildAuraMoodSnippet(
  messages: ReadonlyArray<{ role?: string; content?: string; streaming?: boolean; id?: string }>,
  opts?: { title?: string | null; maxChars?: number },
): string {
  const cap = Math.max(200, Math.min(MAX_SNIPPET_CHARS, opts?.maxChars ?? MAX_SNIPPET_CHARS));
  const lines: string[] = [];
  const title = (opts?.title ?? "").trim().replace(/\s+/g, " ");
  if (title) lines.push(`Topic: ${title.slice(0, 120)}`);

  const usable = messages.filter(
    (m) =>
      (m.role === "user" || m.role === "assistant") &&
      !m.streaming &&
      m.id !== "pi-partial" &&
      typeof m.content === "string" &&
      m.content.trim().length > 0,
  );
  const tail = usable.slice(-MAX_RECENT_TURNS);
  for (const m of tail) {
    const who = m.role === "user" ? "User" : "Assistant";
    const body = (m.content ?? "").trim().replace(/\s+/g, " ");
    const clipped = body.length > MAX_MSG_CHARS ? `${body.slice(0, MAX_MSG_CHARS - 1)}…` : body;
    lines.push(`${who}: ${clipped}`);
  }

  // Keep the most recent turns if total exceeds cap, preserving the Topic line when present.
  let out = lines.join("\n");
  if (out.length <= cap) return out;
  const hasTopic = lines[0]?.startsWith("Topic: ") ?? false;
  const header = hasTopic ? lines[0] + "\n" : "";
  const bodyLines = hasTopic ? lines.slice(1) : lines.slice();
  while (bodyLines.length > 1 && (header + bodyLines.join("\n")).length > cap) {
    bodyLines.shift();
  }
  out = (header + bodyLines.join("\n")).slice(0, cap);
  return out;
}

/** Clamp aura bleed cleanly on narrow mobile viewports so there is never horizontal overflow. */
export function effectiveAuraBleed(bleed: number, viewportWidth: number): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return bleed;
  if (viewportWidth < 420) return Math.min(bleed, 6);
  if (viewportWidth < 640) return Math.min(bleed, 8);
  return bleed;
}

/** Resolve final mood for a specific conversation (per-session Clef-2 vibe when idle). */
export function resolveAuraState(
  cfg: AuraSettings,
  deterministicMood: LockAuraMood,
  sessionId?: string | null,
): { mood: LockAuraMood; reducedMotion: boolean; intensity: number; source: "off" | "pin" | "live" | "clef" | "default" } {
  if (cfg.mode === "off") {
    return { mood: "idle", reducedMotion: true, intensity: 0, source: "off" };
  }
  if (cfg.mode === "pin") {
    return { mood: cfg.pinnedMood, reducedMotion: false, intensity: cfg.intensity, source: "pin" };
  }
  // Auto mode: hard live states always win immediately; at rest, use this conversation's Clef-2 mood reading.
  if (deterministicMood !== "idle") {
    return { mood: deterministicMood, reducedMotion: false, intensity: Math.max(0.45, cfg.intensity), source: "live" };
  }
  const sessionRead = sessionId ? cfg.lastReadBySession[sessionId] ?? null : null;
  if (cfg.clefEnabled && sessionRead) {
    return { mood: sessionRead.mood, reducedMotion: false, intensity: cfg.intensity, source: "clef" };
  }
  if (cfg.clefEnabled && !sessionId && cfg.lastRead) {
    return { mood: cfg.lastRead.mood, reducedMotion: false, intensity: cfg.intensity, source: "clef" };
  }
  return { mood: "idle", reducedMotion: false, intensity: Math.min(cfg.intensity, 0.45), source: "default" };
}

let inFlightAbort: AbortController | null = null;
let lastSampleAt = 0;

/** Clef reads the chat for the built-in aura in auto mode, and for any custom program that is showing. */
export function wantsClefRead(cfg: AuraSettings): boolean {
  if (!cfg.clefEnabled || cfg.mode === "off") return false;
  return cfg.mode === "auto" || Boolean(cfg.program || cfg.pageProgram);
}

/** Call /api/aura-mood (backed by @cf/cloudflare/clef-2) and persist per-session vibe. */
export async function sampleClefAuraMood(
  snippet: string,
  hints?: { hasPendingHitl?: boolean; hasError?: boolean; force?: boolean; sessionId?: string | null },
): Promise<AuraLastRead | null> {
  if (typeof fetch === "undefined") return null;
  const text = snippet.trim();
  if (!text) return null;
  const now = Date.now();
  if (!hints?.force && now - lastSampleAt < 4_000) return null;
  lastSampleAt = now;

  if (inFlightAbort) inFlightAbort.abort();
  const ac = new AbortController();
  inFlightAbort = ac;

  try {
    const res = await fetch("/api/aura-mood", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      signal: ac.signal,
      body: JSON.stringify({
        text: text.slice(0, MAX_SNIPPET_CHARS),
        hasPendingHitl: Boolean(hints?.hasPendingHitl),
        hasError: Boolean(hints?.hasError),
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
      feelings?: unknown;
    };
    if (!data?.ok || !isMood(data.mood)) return null;
    const sid = (hints?.sessionId ?? "").trim();
    // Reads that skip Clef (a pending question, an error) carry no scores, so keep the last ones.
    const base = readAuraSettings();
    const feelings = normalizeCosmicFeelings(data.feelings) ?? (sid ? base.lastReadBySession[sid] : base.lastRead)?.feelings;
    const read: AuraLastRead = {
      mood: data.mood,
      ...(feelings ? { feelings } : {}),
      label: typeof data.label === "string" ? data.label : data.mood,
      confidence: clamp(data.confidence, 0, 1, 0.5),
      model: typeof data.model === "string" ? data.model : "clef-2",
      ms: clamp(data.ms, 0, 60_000, 0),
      at: Date.now(),
    };
    if (sid) {
      writeAuraSettings({ lastRead: read, lastReadBySession: { [sid]: read } });
    } else {
      writeAuraSettings({ lastRead: read });
    }
    return read;
  } catch {
    return null;
  } finally {
    if (inFlightAbort === ac) inFlightAbort = null;
  }
}

export const WEIRD_AURA_MOODS: readonly LockAuraMood[] = [
  "weird",
  "warp",
  "fireworks",
  "dvd",
  "coffee",
  "sleep",
  "streaming",
  "tool",
  "voice",
  "approval",
  "error",
  "synced",
];

export const WEIRD_AURA_ACCENTS: readonly string[] = [
  "#B7FF2A",
  "#00E5FF",
  "#FF1E8A",
  "#9B4DFF",
  "#2CE6B5",
  "#FF6A00",
  "#E8C52E",
  "#FF2A3C",
  "#C8D6FF",
  "#7BFF6B",
  "#14B8A6",
  "#C85A17",
];

export interface WeirdAuraFrame {
  mood: LockAuraMood;
  accent?: string;
  intensity: number;
  bleed: number;
  delayMs: number;
}

/** Generate an erratic, non-repeating random aura mutation for mode: "weird". */
export function nextWeirdAuraFrame(
  prevMood?: LockAuraMood,
  rng: () => number = Math.random,
): WeirdAuraFrame {
  const pool = prevMood ? WEIRD_AURA_MOODS.filter((m) => m !== prevMood) : WEIRD_AURA_MOODS;
  const mood = prevMood !== "weird" && rng() < 0.45 ? "weird" : pool[Math.floor(rng() * pool.length) % pool.length];
  const accent = rng() < 0.2 ? undefined : WEIRD_AURA_ACCENTS[Math.floor(rng() * WEIRD_AURA_ACCENTS.length) % WEIRD_AURA_ACCENTS.length];
  const intensity = Number((0.55 + rng() * 0.45).toFixed(2));
  const bleed = Math.round(5 + rng() * 9);
  const delayMs = Math.round(1400 + rng() * 2800);
  return { mood, accent, intensity, bleed, delayMs };
}

const fetchedAuraRooms = new Map<string, number>();

/** Pull durable per-room aura settings from the server (cross-device sync). */
export async function loadAuraSettingsFromServer(sessionId: string | null | undefined, opts?: { force?: boolean }): Promise<RoomAuraSettings | null> {
  if (!sessionId || typeof fetch === "undefined") return null;
  const now = Date.now();
  const prevAt = fetchedAuraRooms.get(sessionId) ?? 0;
  if (!opts?.force && now - prevAt < 5_000) return null;
  fetchedAuraRooms.set(sessionId, now);
  try {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/aura`, {
      credentials: "include",
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; result?: { aura?: unknown } };
    if (!data?.ok || !data.result?.aura) return null;
    const aura = sanitizeRoomAuraSettings(data.result.aura);
    writeAuraSettings(aura, sessionId, { skipRemote: true });
    return aura;
  } catch {
    return null;
  }
}

export async function saveAuraSettingsToServer(sessionId: string, patch: Partial<RoomAuraSettings>): Promise<RoomAuraSettings | null> {
  if (!sessionId || typeof fetch === "undefined") return null;
  try {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/aura`, {
      method: "PUT",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; result?: { aura?: unknown } };
    if (!data?.ok || !data.result?.aura) return null;
    const aura = sanitizeRoomAuraSettings(data.result.aura);
    writeAuraSettings(aura, sessionId, { skipRemote: true });
    return aura;
  } catch {
    return null;
  }
}
