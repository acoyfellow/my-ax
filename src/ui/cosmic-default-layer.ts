import { accentShades, DEFAULT_ACCENT } from "../accent";
import type { CosmReflexAlert } from "./cosm-live-feed";
import { LOCK_AURA_PALETTE, tintPalette } from "./vendor/lock-aura.js";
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

const rgbOf = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));

/** Every ink leans toward the alarm's hue. `mix` 0 keeps the chat's own colours, 1 is all alarm. */
export function reflexInks(inks: number[][], hue: number, mix: number): number[][] {
  const p = tintPalette(LOCK_AURA_PALETTE, hue);
  const to = [p.orange, p.amber, p.ochre, p.safety, p.deployed, p.crimson].map(rgbOf);
  return inks.map((ink, i) => ink.map((v, k) => v + (to[i % to.length][k] - v) * mix));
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
  let accent = "";
  let ownInks: number[][] = INKS;
  let alarm: CosmReflexAlert | null = null;
  let mix = 0;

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
        accent = "";
        mix = 0;
      }
      const now = env.accent();
      if (now !== accent) { accent = now; ownInks = layerInks(now); layer.inks = ownInks; }
      // Alarms fade in and out over about half a second, so the colour never jumps.
      if (state.reflex) alarm = state.reflex;
      const was = mix;
      mix = Math.max(0, Math.min(1, mix + (state.reflex ? dt : -dt) * 2.2));
      if (mix !== was) layer.inks = mix > 0 && alarm?.hue !== undefined ? reflexInks(ownInks, alarm.hue, mix) : ownInks;
      layer.feel = layerFeelings(state.signals);
      layer.signal = layerSignal(state.signals);
      layer.still = env.reducedMotion();
      layer.strength = Math.max(0, Math.min(1, 0.55 + (state.intensity - 0.65) * 1.25));
      layer.strength += (Math.max(layer.strength, alarm?.intensity ?? 0) - layer.strength) * mix;
      // Your message drops a ripple where it left the box, a finished reply where replies come in.
      for (const hook of state.hooks ?? []) {
        if (hook.name === "send") layer.splash(g.rw - 24, g.rh * 0.5);
        else if (hook.name === "reply-end" || hook.name === "question") layer.splash(g.rw * 0.3, g.rh * 0.5);
      }
      layer.step(dt * (1 + ((alarm?.tempo ?? 1) - 1) * mix));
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
