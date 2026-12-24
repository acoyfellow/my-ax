import { ROOM_AURA_MOODS, type RoomAuraMood, type RoomAuraSettings } from "./aura-room-settings";
import { COSMIC_PROGRAM_PRESETS, validateCosmicProgram } from "./ui/cosmic-program-runner";

/** Which chat a page call names. Open tabs and the server must agree on this. */
export function sessionArgument(args: Record<string, unknown>): string {
  const candidate = args.id ?? args.sessionId;
  return typeof candidate === "string" || typeof candidate === "number" ? String(candidate).trim() : "";
}

export type AuraPatchResult = { ok: true; patch: Partial<RoomAuraSettings> } | { ok: false; error: string };

/** Turn setAura arguments into a settings change. Used by an open tab and, when none is open, by the server. */
export function auraPatchFromArgs(args: Record<string, unknown>): AuraPatchResult {
  const patch: Partial<RoomAuraSettings> = {};
  if (args.mode === "auto" || args.mode === "pin" || args.mode === "weird" || args.mode === "off") {
    patch.mode = args.mode;
  }
  if (typeof args.mood === "string" && (ROOM_AURA_MOODS as readonly string[]).includes(args.mood.trim().toLowerCase())) {
    patch.pinnedMood = args.mood.trim().toLowerCase() as RoomAuraMood;
    if (!patch.mode) patch.mode = "pin";
  }
  if (typeof args.clefEnabled === "boolean") patch.clefEnabled = args.clefEnabled;
  if (typeof args.wrapHitl === "boolean") patch.wrapHitl = args.wrapHitl;
  if (typeof args.intensity === "number" && Number.isFinite(args.intensity)) patch.intensity = args.intensity;
  if (typeof args.bleed === "number" && Number.isFinite(args.bleed)) patch.bleed = args.bleed;
  if (typeof args.cornerK === "number" && Number.isFinite(args.cornerK)) patch.cornerK = args.cornerK;
  if (args.worldSlug === null || args.worldSlug === "") {
    patch.worldSlug = null;
  } else if (typeof args.worldSlug === "string") {
    const ws = args.worldSlug.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(ws)) return { ok: false, error: "invalid worldSlug" };
    patch.worldSlug = ws;
  }
  const isPageSurface = args.surface === "page";
  if (typeof args.preset === "string") {
    const key = args.preset.trim().toLowerCase();
    if (key === "clear" || key === "none") {
      if (isPageSurface) {
        patch.pageProgram = null;
        patch.pageProgramLabel = null;
      } else {
        patch.program = null;
        patch.programLabel = null;
      }
    } else if (COSMIC_PROGRAM_PRESETS[key]) {
      if (isPageSurface) {
        patch.pageProgram = COSMIC_PROGRAM_PRESETS[key];
        patch.pageProgramLabel = key;
      } else {
        patch.program = COSMIC_PROGRAM_PRESETS[key];
        patch.programLabel = key;
      }
      if (!patch.mode) patch.mode = "auto";
    }
  }
  if (args.program === null || args.program === "") {
    if (isPageSurface) {
      patch.pageProgram = null;
      patch.pageProgramLabel = null;
    } else {
      patch.program = null;
      patch.programLabel = null;
    }
  } else if (typeof args.program === "string") {
    const check = validateCosmicProgram(args.program);
    if (!check.ok) return { ok: false, error: check.error ?? "invalid program" };
    const lbl = typeof args.programLabel === "string" && args.programLabel.trim() ? args.programLabel.trim().slice(0, 48) : "custom";
    if (isPageSurface) {
      patch.pageProgram = args.program;
      patch.pageProgramLabel = lbl;
    } else {
      patch.program = args.program;
      patch.programLabel = lbl;
    }
  }
  if (args.pageProgram === null || args.pageProgram === "") {
    patch.pageProgram = null;
    patch.pageProgramLabel = null;
  } else if (typeof args.pageProgram === "string") {
    const check = validateCosmicProgram(args.pageProgram);
    if (!check.ok) return { ok: false, error: check.error ?? "invalid program" };
    patch.pageProgram = args.pageProgram;
    patch.pageProgramLabel = typeof args.pageProgramLabel === "string" && args.pageProgramLabel.trim() ? args.pageProgramLabel.trim().slice(0, 48) : "custom-page";
  }
  return { ok: true, patch };
}

/** What setAura and getAura report about saved settings. Program source is left out. */
export function auraSummary(sessionId: string, aura: RoomAuraSettings) {
  return {
    sessionId,
    mode: aura.mode,
    pinnedMood: aura.pinnedMood,
    clefEnabled: aura.clefEnabled,
    wrapHitl: aura.wrapHitl,
    intensity: aura.intensity,
    bleed: aura.bleed,
    cornerK: aura.cornerK ?? 1,
    worldSlug: aura.worldSlug ?? null,
    hasProgram: Boolean(aura.program),
    programLabel: aura.programLabel ?? null,
    hasPageProgram: Boolean(aura.pageProgram),
    pageProgramLabel: aura.pageProgramLabel ?? null,
  };
}

export type AuraStore = {
  getAuraSettings(): Promise<RoomAuraSettings>;
  setAuraSettings(patch: unknown): Promise<RoomAuraSettings>;
};

/** Run getAura or setAura against saved settings when no tab can answer. */
export async function auraWithoutTab(verb: "getAura" | "setAura", args: Record<string, unknown>, sessionId: string, store: AuraStore) {
  if (verb === "getAura") {
    return { ...auraSummary(sessionId, await store.getAuraSettings()), liveTab: false, drawing: null, note: "No open tab answered. These are the saved settings, not what is on screen." };
  }
  const parsed = auraPatchFromArgs(args);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const saved = await store.setAuraSettings(parsed.patch);
  return { ok: true, persisted: true, ...auraSummary(sessionId, saved), liveTab: false, note: "Saved. No open tab answered, so it shows the next time this chat is opened." };
}
