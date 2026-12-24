/** [question, yes means, no means]. Generic 0..1 scores a Cosmic program can react to. Shared by the classifier route and the browser. */
export const COSMIC_FEELINGS = {
  urgency: ["Does this need attention or action right now?", "Time pressure, breakage, or someone is waiting.", "No rush at all; can wait."],
  focus: ["Is this deep, concentrated, technical work?", "Careful analysis, debugging, or detailed building.", "Light chat, small talk, or nothing technical."],
  play: ["Is this playful or fun?", "Jokes, games, toys, silliness, creative messing about.", "Serious or purely businesslike."],
  confidence: ["Does the writer sound certain and in control?", "Verified, proven, clear, decided.", "Unsure, guessing, confused, or untested."],
  warmth: ["Is this warm and personal?", "Kind, grateful, encouraging, about people or family.", "Cold, mechanical, or impersonal."],
  energy: ["Is this high energy?", "Excited, fast moving, big momentum.", "Quiet, slow, sleepy, or winding down."],
  tension: ["Is there stress, frustration, or conflict here?", "Something is wrong, annoying, risky, or blocked.", "Relaxed, everything is fine."],
  wonder: ["Is this curious, imaginative, or exploring the unknown?", "Big ideas, what-if questions, discovery.", "Routine, known, or administrative."],
} as const;

export type CosmicFeeling = keyof typeof COSMIC_FEELINGS;
export type CosmicFeelings = Partial<Record<CosmicFeeling, number>>;

/** Keeps known feelings with finite scores, clamped to 0..1. Null when none survive. */
export function normalizeCosmicFeelings(raw: unknown): CosmicFeelings | null {
  if (!raw || typeof raw !== "object") return null;
  const out: CosmicFeelings = {};
  for (const key of Object.keys(COSMIC_FEELINGS) as CosmicFeeling[]) {
    const v = (raw as Record<string, unknown>)[key];
    if (typeof v === "number" && Number.isFinite(v)) out[key] = Math.round(Math.max(0, Math.min(1, v)) * 1000) / 1000;
  }
  return Object.keys(out).length ? out : null;
}
