export const FEELINGS: string[];
export const FILL_NAMES: string[];
export const INKS: number[][];
/** Average feeling scores of an ordinary message, in FEELINGS order. */
export const USUAL: number[];
export interface CosmicLayer {
  feel: number[];
  signal: "error" | "needs" | null;
  mode: "auto" | "fill" | "both" | "border";
  strength: number;
  inks: number[][];
  still: boolean;
  fill: number | null;
  lead: Record<string, number> | null;
  plan?: [number, number];
  splash(x: number, y: number): void;
  step(dt: number): void;
  uniforms(): unknown;
}
export function makeCosmic(seed?: number): CosmicLayer;
export interface CosmicPainter {
  ready(): void;
  (W: number, H: number, dpr: number, box: number[], rad: number, light: boolean, values: unknown): void;
}
export function makePainter(gl: WebGLRenderingContext): CosmicPainter;
