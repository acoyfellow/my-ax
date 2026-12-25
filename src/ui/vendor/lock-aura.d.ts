export type LockAuraMood =
  | "idle"
  | "thinking"
  | "streaming"
  | "tool"
  | "voice"
  | "approval"
  | "error"
  | "synced"
  | "dvd"
  | "sleep"
  | "fireworks"
  | "warp"
  | "coffee" | "weird";

export interface LockAuraState {
  mood?: LockAuraMood;
  intensity?: number;
  accent?: string;
  theme?: "dark" | "light";
  reducedMotion?: boolean;
  radius?: number | [number, number, number, number];
  cornerK?: number;
  cornerShape?: "round" | "squircle";
  offscreen?: boolean;
  bleed?: number;
  hue?: number;
  tempo?: number;
  cosm?: { rev: number; wire: string; ast: unknown; values: Record<string, string | number | boolean>; lastPatch?: string } | null;
}

export interface LockAuraHandle {
  setState(next: Partial<LockAuraState>): void;
  getState(): Required<Pick<LockAuraState, "mood" | "intensity" | "theme" | "reducedMotion" | "bleed">> & {
    accent?: string;
    radius?: number;
    cornerHits: number;
  };
  destroy(): void;
}

export const LOCK_AURA_MOODS: readonly LockAuraMood[];
export const LOCK_AURA_PALETTE: Record<string, string>;
export function tintPalette(palette: Record<string, string>, hue: number): Record<string, string>;
export function normalizeLockAuraState(input?: LockAuraState): Required<Pick<LockAuraState, "mood" | "intensity" | "theme" | "reducedMotion" | "bleed">> & {
  accent?: string;
  radius?: number;
  hue?: number;
  tempo?: number;
  cosm?: LockAuraState["cosm"];
};
export function perimSample(
  x: number,
  y: number,
  w: number,
  h: number,
  r: number | number[],
  t: number,
  cornerK?: number,
): { x: number; y: number; nx: number; ny: number };
export function mountLockAura(
  canvas: HTMLCanvasElement,
  initialState?: LockAuraState,
  opts?: { target?: Element | null; onCornerHit?: (hits: number) => void; offscreen?: boolean },
): LockAuraHandle;
