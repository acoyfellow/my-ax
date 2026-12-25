export interface ReflexReading {
  kind: string;
  reason: string;
  /** True when the bridge refused to apply the card. */
  quarantined: boolean;
  /** True for a risky but ordinary button, which is shown with an amber glow. */
  caution: boolean;
  /** `set #aura hue=.. intensity=.. tempo=.. bleed=..`, or null for an ordinary card. */
  patch: string | null;
}

export const REFLEX_PATCH: Record<string, string | null>;
export function classifyReflex(frame: unknown, opts?: { repeats?: number; signatureVerified?: boolean }): ReflexReading;
