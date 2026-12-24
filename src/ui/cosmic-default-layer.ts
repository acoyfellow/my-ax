import { accentShades, DEFAULT_ACCENT } from "../accent";
import { FEELINGS, INKS, makeCosmic, makePainter, USUAL, type CosmicLayer, type CosmicPainter } from "./cosmic-layer-engine.js";
import type { CosmicDrawFn, CosmicSignals } from "./cosmic-program-runner";

/** Marks the built-in look where a custom program's source would be. */
export const DEFAULT_LAYER_SOURCE = "builtin:layers";
/** Slow colour and water gain nothing above 60, and every plain chat pays for it. */
export const DEFAULT_LAYER_FPS = 60;
/** Frames to let the GPU compile in the background before the first paint. */
const WARM_UP_FRAMES = 12;

/** Each chat has its own taste, so the same moment looks different in another chat. */
export function layerSeed(sessionId: string | null | undefined): number {
  let h = 2166136261;
  for (const ch of sessionId ?? "") h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return 1 + ((h >>> 0) % 9973);
}

/** Clef's scores for the chat, leaned on by what My AX is doing right now. */
export function layerFeelings(signals: CosmicSignals): number[] {
  const read = signals.feelings as Record<string, number> | null | undefined;
  const feel = FEELINGS.map((name, i) => (typeof read?.[name] === "number" ? read[name] : USUAL[i]));
  const lean = (name: string, by: number) => {
    const i = FEELINGS.indexOf(name);
    feel[i] = Math.max(0, Math.min(1, feel[i] + by));
  };
  if (signals.voiceActive) { lean("warmth", 0.3); lean("energy", 0.25); }
  else if (signals.activeTools > 0) { lean("focus", 0.35); lean("energy", 0.2); }
  else if (signals.streaming) { lean("energy", 0.35); lean("wonder", 0.15); }
  else if (signals.running) { lean("focus", 0.2); lean("wonder", 0.25); }
  return feel;
}

export function layerSignal(signals: CosmicSignals): "error" | "needs" | null {
  if (signals.mood === "error") return "error";
  return signals.pendingHitl ? "needs" : null;
}

/** The palette's two oranges follow the owner's accent. The other four inks stay. */
export function layerInks(accent: string): number[][] {
  if (accent === DEFAULT_ACCENT) return INKS;
  const shades = accentShades(accent);
  const rgb = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  return [rgb(shades.light), rgb(shades.dark), ...INKS.slice(2)];
}

export interface DefaultLayer {
  draw: CosmicDrawFn;
  dispose(): void;
}

/** Throws from draw when WebGL is missing or keeps failing; the host then shows the plain border. */
export function createDefaultLayer(env: { sessionId(): string | null; accent(): string; reducedMotion(): boolean }): DefaultLayer {
  let canvas: OffscreenCanvas | HTMLCanvasElement | null = null;
  let gl: WebGLRenderingContext | null = null;
  let paint: CosmicPainter | null = null;
  let warm = 0;
  let losses = 0;
  let layer: CosmicLayer | null = null;
  let owner: string | null | undefined;
  let seen = 0;
  let accent = "";

  const start = () => {
    canvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(8, 8) : document.createElement("canvas");
    gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true }) as WebGLRenderingContext | null;
    if (!gl) throw new Error("no WebGL");
    paint = makePainter(gl);
    warm = 0;
  };

  return {
    draw(ctx, g, _t, dt, state) {
      // Phones drop the GPU context when the app sits in the background, so start again a few times before giving up.
      if (gl?.isContextLost()) {
        if (++losses > 3) throw new Error("WebGL keeps getting lost");
        paint = null;
      }
      if (!paint) start();
      if (!canvas || !gl || !paint) return;
      const id = env.sessionId();
      if (!layer || id !== owner) {
        owner = id;
        layer = makeCosmic(layerSeed(id));
        seen = state.signals.messageCount;
        accent = "";
      }
      const now = env.accent();
      if (now !== accent) { accent = now; layer.inks = layerInks(now); }
      layer.feel = layerFeelings(state.signals);
      layer.signal = layerSignal(state.signals);
      layer.still = env.reducedMotion();
      layer.strength = Math.max(0, Math.min(1, 0.55 + (state.intensity - 0.65) * 1.25));
      // A new message drops one ripple. Loading a whole conversation does not.
      const count = state.signals.messageCount;
      if (count > seen && count - seen <= 2 && seen > 0) layer.splash(g.rw * 0.5, g.rh * 0.5);
      seen = count;
      layer.step(dt);
      if (warm < WARM_UP_FRAMES) { warm++; return; }
      if (warm === WARM_UP_FRAMES) { warm++; paint.ready(); }
      const W = ctx.canvas.width;
      const H = ctx.canvas.height;
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
      paint(W, H, g.dpr, [g.rx, g.ry, g.rw, g.rh], Math.min(g.r, g.rw / 2, g.rh / 2), state.theme === "light", layer.uniforms());
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = Math.min(1, 0.4 + state.intensity);
      ctx.drawImage(canvas, 0, 0);
      ctx.restore();
    },
    dispose() {
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
      canvas = null; gl = null; paint = null; layer = null; owner = undefined;
    },
  };
}
