/**
 * Generative Cosmic Layer Program Runner.
 * Runs pure Canvas2D draw functions (ctx, g, t, dt, state) locked to the exact
 * b/2-inset, concentric-radius, optional superellipse perimeter geometry.
 */

import { MAX_COSMIC_PROGRAM_CHARS } from "../aura-room-settings";
import type { CosmicFeelings } from "../cosmic-feelings";
import type { CosmReflexAlert } from "./cosm-live-feed";
import type { CosmicHook } from "./cosmic-hooks";

export interface CosmicPerimPoint {
  x: number;
  y: number;
  nx: number;
  ny: number;
  tx: number;
  ty: number;
}

export interface CosmicGeometry {
  rx: number;
  ry: number;
  rw: number;
  rh: number;
  r: number;
  cornerK: number;
  dpr: number;
  viewport?: { width: number; height: number };
  sample(u: number): CosmicPerimPoint;
}

export interface CosmicSignals {
  mood: string;
  clefMood: string | null;
  /** Latest 0..1 feeling scores for this chat, or null before the first read. */
  feelings?: CosmicFeelings | null;
  safetyLevel: "ok" | "warn" | "critical";
  safetyAlerts: number;
  contextPct: number;
  activeTools: number;
  running: boolean;
  streaming: boolean;
  pendingHitl: boolean;
  voiceActive: boolean;
  voiceLevel: number;
  wsStatus: string;
  messageCount: number;
  errorCount: number;
  /** Characters a second the reply is arriving at. */
  replySpeed: number;
}

export const DEFAULT_COSMIC_SIGNALS: CosmicSignals = {
  mood: "idle",
  clefMood: null,
  feelings: null,
  safetyLevel: "ok",
  safetyAlerts: 0,
  contextPct: 0,
  activeTools: 0,
  running: false,
  streaming: false,
  pendingHitl: false,
  voiceActive: false,
  voiceLevel: 0,
  wsStatus: "live",
  messageCount: 0,
  errorCount: 0,
  replySpeed: 0,
};

export interface CosmicRect {
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
}

export interface CosmicStage {
  viewport: { width: number; height: number };
  composer: CosmicRect | null;
  activeMessage: CosmicRect | null;
  drawer: CosmicRect | null;
  scrollY: number;
  scrollVelocity: number;
}

export interface CosmicClassifiers {
  phase: string;
  risk: "low" | "multi" | "warden";
  momentum: "streak" | "neutral" | "retry";
  wardenAction: string;
  wardenEnergy: number;
  clefMood: string | null;
  activeTools: number;
  errorCount: number;
}

export interface CosmicHitZone {
  id: string;
  x: number;
  y: number;
  r: number;
}

export interface CosmicPointerEvent {
  type: "tap" | "drag" | "flick";
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export function deriveCosmicClassifiers(
  signals: CosmicSignals,
  warden?: { action?: string; energy?: number } | null,
): CosmicClassifiers {
  const wardenAction = String(warden?.action ?? "ALLOW");
  const wardenFlagged = Boolean(wardenAction && wardenAction !== "ALLOW" && wardenAction !== "OK" && wardenAction !== "PASS");
  const risk: "low" | "multi" | "warden" =
    wardenFlagged || signals.safetyLevel === "critical" || signals.safetyAlerts > 0
      ? "warden"
      : signals.safetyLevel === "warn" || signals.activeTools >= 2
        ? "multi"
        : "low";
  const momentum: "streak" | "neutral" | "retry" =
    signals.errorCount > 0
      ? "retry"
      : signals.running || signals.streaming || signals.messageCount >= 4
        ? "streak"
        : "neutral";
  const phase =
    signals.mood === "error" || (signals.errorCount > 0 && signals.running)
      ? "error"
      : signals.streaming
        ? "streaming"
        : signals.activeTools > 0 || signals.mood === "tool"
          ? "tool"
          : signals.running || signals.mood === "thinking"
            ? "thinking"
            : "idle";
  return {
    phase,
    risk,
    momentum,
    wardenAction,
    wardenEnergy: Number.isFinite(warden?.energy) ? Number(warden?.energy) : 0,
    clefMood: signals.clefMood ?? null,
    activeTools: signals.activeTools || 0,
    errorCount: signals.errorCount || 0,
  };
}

export function sanitizeCosmicHitZones(raw: unknown, vw: number, vh: number): CosmicHitZone[] {
  if (!Array.isArray(raw)) return [];
  const out: CosmicHitZone[] = [];
  for (let i = 0; i < raw.length && out.length < 32; i++) {
    const z = raw[i] as Record<string, unknown> | null;
    if (!z || typeof z !== "object") continue;
    const id = typeof z.id === "string" ? z.id.trim().slice(0, 48) : "";
    const x = Number(z.x);
    const y = Number(z.y);
    const r = Number(z.r);
    if (!id || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(r)) continue;
    const cr = Math.max(8, Math.min(88, r));
    if (x < -cr || x > vw + cr || y < -cr || y > vh + cr) continue;
    out.push({ id, x, y, r: cr });
  }
  return out;
}

export type CosmicDrawFn = (
  ctx: CanvasRenderingContext2D,
  g: CosmicGeometry,
  t: number,
  dt: number,
  state: { intensity: number; bleed: number; cornerK: number; theme: "dark" | "light"; fps: number; targetFps: number; frameMs: number; signals: CosmicSignals; anchors?: Record<string, { x: number; y: number; w: number; h: number; r: number }>; kernel?: { warden: { action: string; guardLabel: string; routeLabel: string; generation: number; latencyUs: number; vec: number[]; energy: number; steps: number }; step: number; scratch: Record<string, unknown> }; world?: Record<string, unknown> | null; cosm?: { rev: number; values: Record<string, string | number | boolean>; lastPatch?: string } | null; reflex?: CosmReflexAlert | null; stage?: CosmicStage; classifiers?: CosmicClassifiers; events?: CosmicPointerEvent[]; hooks?: CosmicHook[]; setHitZones?: (zones: CosmicHitZone[]) => void; shared?: Record<string, unknown> },
) => void;

const BLOCKED_PROGRAM_TOKENS: readonly RegExp[] = [
  /\bfetch\s*\(/i,
  /\bXMLHttpRequest\b/i,
  /\bWebSocket\b/i,
  /\blocalStorage\b/i,
  /\bsessionStorage\b/i,
  /\bindexedDB\b/i,
  /\bdocument\s*\./i,
  /\bwindow\s*\./i,
  /\bglobalThis\b/i,
  /\bself\s*\./i,
  /\bimport\s*\(/i,
  /\beval\s*\(/i,
  /\bnew\s+Function\b/i,
  /\bconstructor\b/i,
  /\b__proto__\b/i,
];

export function validateCosmicProgram(source: string): { ok: true } | { ok: false; error: string } {
  const src = String(source ?? "").trim();
  if (!src) return { ok: false, error: "empty program" };
  if (src.length > MAX_COSMIC_PROGRAM_CHARS) return { ok: false, error: `program exceeds ${MAX_COSMIC_PROGRAM_CHARS} character limit` };
  for (const re of BLOCKED_PROGRAM_TOKENS) {
    if (re.test(src)) return { ok: false, error: `disallowed token matching ${re.source}` };
  }
  return { ok: true };
}

export function hashCosmicProgram(source: string): string {
  let h = 2166136261;
  for (let i = 0; i < source.length; i++) {
    h ^= source.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export function compileCosmicProgram(source: string): { ok: true; fn: CosmicDrawFn } | { ok: false; error: string } {
  const check = validateCosmicProgram(source);
  if (!check.ok) return check;
  try {
    const fn = new Function(
      "ctx", "g", "t", "dt", "state",
      "window", "document", "fetch", "localStorage", "sessionStorage", "globalThis",
      source,
    ) as (
      ctx: CanvasRenderingContext2D,
      g: CosmicGeometry,
      t: number,
      dt: number,
      state: { intensity: number; bleed: number; cornerK: number; theme: "dark" | "light"; fps: number; targetFps: number; frameMs: number; signals: CosmicSignals },
    ) => void;
    return { ok: true, fn: (ctx, g, t, dt, state) => fn(ctx, g, t, dt, state) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function createCosmicPerimeterSampler(
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  r: number,
  cornerK: number,
): (u: number) => CosmicPerimPoint {
  const rr = Math.max(0, Math.min(r, rw * 0.5, rh * 0.5));
  const sw = Math.max(0, rw - 2 * rr);
  const sh = Math.max(0, rh - 2 * rr);
  const k = Math.max(1, Math.min(3, Number.isFinite(cornerK) ? cornerK : 1));
  const isRound = k === 1;
  const pCorner = isRound ? 0.5 * Math.PI * rr : 1.75 * rr;
  const P = 2 * sw + 2 * sh + 4 * pCorner;
  if (P <= 0) {
    return () => ({ x: rx, y: ry, nx: 0, ny: -1, tx: 1, ty: 0 });
  }
  const rxR = rx + rr;
  const ryR = ry + rr;
  const rxWR = rx + rw - rr;
  const ryHR = ry + rh - rr;
  const rxW = rx + rw;
  const ryH = ry + rh;
  const s1 = sw;
  const s2 = s1 + pCorner;
  const s3 = s2 + sh;
  const s4 = s3 + pCorner;
  const s5 = s4 + sw;
  const s6 = s5 + pCorner;
  const s7 = s6 + sh;
  const invCornerHalfPi = pCorner > 0 ? (Math.PI * 0.5) / pCorner : 0;

  if (isRound) {
    return (u: number): CosmicPerimPoint => {
      let uu = u % 1;
      if (uu < 0) uu += 1;
      const d = uu * P;
      if (d <= s1) return { x: rxR + d, y: ry, nx: 0, ny: -1, tx: 1, ty: 0 };
      if (d <= s2 && rr > 0) {
        const a = (pCorner - (d - s1)) * invCornerHalfPi;
        const c = Math.cos(a), s = Math.sin(a);
        return { x: rxWR + rr * c, y: ryR - rr * s, nx: c, ny: -s, tx: s, ty: c };
      }
      if (d <= s3) return { x: rxW, y: ryR + (d - s2), nx: 1, ny: 0, tx: 0, ty: 1 };
      if (d <= s4 && rr > 0) {
        const a = (d - s3) * invCornerHalfPi;
        const c = Math.cos(a), s = Math.sin(a);
        return { x: rxWR + rr * c, y: ryHR + rr * s, nx: c, ny: s, tx: -s, ty: c };
      }
      if (d <= s5) return { x: rxWR - (d - s4), y: ryH, nx: 0, ny: 1, tx: -1, ty: 0 };
      if (d <= s6 && rr > 0) {
        const a = (pCorner - (d - s5)) * invCornerHalfPi;
        const c = Math.cos(a), s = Math.sin(a);
        return { x: rxR - rr * c, y: ryHR + rr * s, nx: -c, ny: s, tx: -s, ty: -c };
      }
      if (d <= s7) return { x: rx, y: ryHR - (d - s6), nx: -1, ny: 0, tx: 0, ty: -1 };
      const a = Math.min(1, (d - s7) / Math.max(pCorner, 1e-6)) * (Math.PI * 0.5);
      const c = Math.cos(a), s = Math.sin(a);
      return { x: rxR - rr * c, y: ryR - rr * s, nx: -c, ny: -s, tx: s, ty: -c };
    };
  }

  const exp = Math.pow(2, k);
  const pow = 2 / exp;
  const gExp = exp - 1;
  const cornerPt = (cx: number, cy: number, sx: number, sy: number, theta: number): CosmicPerimPoint => {
    const c = Math.max(0, Math.cos(theta));
    const s = Math.max(0, Math.sin(theta));
    const dx = Math.pow(c, pow);
    const dy = Math.pow(s, pow);
    let gx = sx * Math.pow(Math.max(1e-6, dx), gExp);
    let gy = sy * Math.pow(Math.max(1e-6, dy), gExp);
    const glen = Math.hypot(gx, gy) || 1;
    gx /= glen;
    gy /= glen;
    return { x: cx + sx * rr * dx, y: cy + sy * rr * dy, nx: gx, ny: gy, tx: -gy, ty: gx };
  };
  return (u: number): CosmicPerimPoint => {
    let uu = u % 1;
    if (uu < 0) uu += 1;
    const d = uu * P;
    if (d <= s1) return { x: rxR + d, y: ry, nx: 0, ny: -1, tx: 1, ty: 0 };
    if (d <= s2 && rr > 0) return cornerPt(rxWR, ryR, 1, -1, (pCorner - (d - s1)) * invCornerHalfPi);
    if (d <= s3) return { x: rxW, y: ryR + (d - s2), nx: 1, ny: 0, tx: 0, ty: 1 };
    if (d <= s4 && rr > 0) return cornerPt(rxWR, ryHR, 1, 1, (d - s3) * invCornerHalfPi);
    if (d <= s5) return { x: rxWR - (d - s4), y: ryH, nx: 0, ny: 1, tx: -1, ty: 0 };
    if (d <= s6 && rr > 0) return cornerPt(rxR, ryHR, -1, 1, (pCorner - (d - s5)) * invCornerHalfPi);
    if (d <= s7) return { x: rx, y: ryHR - (d - s6), nx: -1, ny: 0, tx: 0, ty: -1 };
    return cornerPt(rxR, ryR, -1, -1, Math.min(1, (d - s7) / Math.max(pCorner, 1e-6)) * (Math.PI * 0.5));
  };
}

export function sampleCosmicPerimeter(
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  r: number,
  cornerK: number,
  u: number,
): CosmicPerimPoint {
  const rr = Math.max(0, Math.min(r, rw / 2, rh / 2));
  const sw = Math.max(0, rw - 2 * rr);
  const sh = Math.max(0, rh - 2 * rr);
  const k = Math.max(1, Math.min(3, Number.isFinite(cornerK) ? cornerK : 1));
  const exp = Math.pow(2, k);
  const pCorner = k === 1 ? 0.5 * Math.PI * rr : 1.75 * rr;
  const P = 2 * sw + 2 * sh + 4 * pCorner;
  if (P <= 0) return { x: rx, y: ry, nx: 0, ny: -1, tx: 1, ty: 0 };

  const cornerPt = (cx: number, cy: number, sx: number, sy: number, theta: number): CosmicPerimPoint => {
    const c = Math.max(0, Math.cos(theta));
    const s = Math.max(0, Math.sin(theta));
    const pow = 2 / exp;
    const dx = Math.pow(c, pow);
    const dy = Math.pow(s, pow);
    const x = cx + sx * rr * dx;
    const y = cy + sy * rr * dy;
    let gx = sx * Math.pow(Math.max(1e-6, dx), exp - 1);
    let gy = sy * Math.pow(Math.max(1e-6, dy), exp - 1);
    const glen = Math.hypot(gx, gy) || 1;
    gx /= glen;
    gy /= glen;
    return { x, y, nx: gx, ny: gy, tx: -gy, ty: gx };
  };

  let d = (((u % 1) + 1) % 1) * P;
  if (d <= sw) return { x: rx + rr + d, y: ry, nx: 0, ny: -1, tx: 1, ty: 0 };
  d -= sw;
  if (d <= pCorner && rr > 0) return cornerPt(rx + rw - rr, ry + rr, 1, -1, (1 - d / pCorner) * (Math.PI / 2));
  d -= pCorner;
  if (d <= sh) return { x: rx + rw, y: ry + rr + d, nx: 1, ny: 0, tx: 0, ty: 1 };
  d -= sh;
  if (d <= pCorner && rr > 0) return cornerPt(rx + rw - rr, ry + rh - rr, 1, 1, (d / pCorner) * (Math.PI / 2));
  d -= pCorner;
  if (d <= sw) return { x: rx + rw - rr - d, y: ry + rh, nx: 0, ny: 1, tx: -1, ty: 0 };
  d -= sw;
  if (d <= pCorner && rr > 0) return cornerPt(rx + rr, ry + rh - rr, -1, 1, (1 - d / pCorner) * (Math.PI / 2));
  d -= pCorner;
  if (d <= sh) return { x: rx, y: ry + rh - rr - d, nx: -1, ny: 0, tx: 0, ty: -1 };
  d -= sh;
  return cornerPt(rx + rr, ry + rr, -1, -1, Math.min(1, d / Math.max(pCorner, 1e-6)) * (Math.PI / 2));
}

export const COSMIC_PROGRAM_PRESETS: Record<string, string> = {
  swarm: `// Rival microscopic sand monsters (amber vs olive/crimson)
const N = 22;
const wave = (u, t) => Math.sin(u * 26 - t * 3.1) * 3.2 + Math.sin(u * 41 + t * 2.2) * 1.5;
ctx.save();
ctx.beginPath();
for (let i = 0; i <= 180; i++) {
  const u = i / 180;
  const p = g.sample(u);
  const w = wave(u, t) * state.intensity;
  const x = p.x + p.nx * (w + 1.5), y = p.y + p.ny * (w + 1.5);
  if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
}
ctx.closePath();
ctx.strokeStyle = "rgba(212,154,41,0.32)";
ctx.lineWidth = 1.2;
ctx.stroke();

const monsters = [];
for (let i = 0; i < N; i++) {
  const faction = i % 2;
  const dir = faction === 0 ? 1 : -1;
  const baseSpeed = 0.032 + (i % 5) * 0.008;
  const jitter = Math.sin(t * 2.3 + i * 1.9) * 0.012;
  const u = ((i / N) + t * baseSpeed * dir + jitter + 10) % 1;
  monsters.push({ i, faction, dir, u, p: g.sample(u) });
}
for (let a = 0; a < monsters.length; a++) {
  for (let b = a + 1; b < monsters.length; b++) {
    if (monsters[a].faction === monsters[b].faction) continue;
    let du = Math.abs(monsters[a].u - monsters[b].u);
    if (du > 0.5) du = 1 - du;
    if (du < 0.025) {
      const mx = (monsters[a].p.x + monsters[b].p.x) * 0.5;
      const my = (monsters[a].p.y + monsters[b].p.y) * 0.5;
      const flash = (1 - du / 0.025) * state.intensity;
      ctx.fillStyle = "rgba(246,130,31," + (flash * 0.95).toFixed(2) + ")";
      ctx.beginPath(); ctx.arc(mx, my, 2 + flash * 4.2, 0, Math.PI * 2); ctx.fill();
      for (let s = 0; s < 4; s++) {
        const ang = t * 14 + s * 1.57 + a;
        const rad = (1 - du / 0.025) * (5 + s * 2);
        ctx.fillStyle = "rgba(226,215,195,0.85)";
        ctx.fillRect(mx + Math.cos(ang) * rad - 0.7, my + Math.sin(ang) * rad - 0.7, 1.4, 1.4);
      }
    }
  }
}
for (const m of monsters) {
  const col = m.faction === 0 ? "#D49A29" : (m.i % 4 === 1 ? "#6E7F47" : "#B3261E");
  const headCol = m.faction === 0 ? "#F6821F" : (m.i % 4 === 1 ? "#9EB468" : "#F06A5E");
  for (let s = 5; s >= 0; s--) {
    const su = (m.u - m.dir * s * 0.005 + 10) % 1;
    const sp = g.sample(su);
    const wiggle = (wave(su, t) + Math.sin(t * 14 + m.i * 2.1 - s * 1.1) * 2.4) * state.intensity;
    const ox = sp.x + sp.nx * (wiggle + (m.faction === 0 ? 1.5 : -0.5));
    const oy = sp.y + sp.ny * (wiggle + (m.faction === 0 ? 1.5 : -0.5));
    const r = (s === 0 ? 3.2 : 2.7 - s * 0.34) * (0.7 + state.intensity * 0.4);
    if (s > 0 && s < 5) {
      const leg = Math.sin(t * 20 + m.i + s * 1.7) * 3;
      ctx.strokeStyle = col; ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.moveTo(ox - sp.nx * r, oy - sp.ny * r);
      ctx.lineTo(ox - sp.nx * (r + 2.2) + sp.tx * leg, oy - sp.ny * (r + 2.2) + sp.ty * leg);
      ctx.moveTo(ox + sp.nx * r, oy + sp.ny * r);
      ctx.lineTo(ox + sp.nx * (r + 2.2) - sp.tx * leg, oy + sp.ny * (r + 2.2) - sp.ty * leg);
      ctx.stroke();
    }
    ctx.fillStyle = s === 0 ? headCol : col;
    ctx.beginPath(); ctx.arc(ox, oy, Math.max(0.8, r), 0, Math.PI * 2); ctx.fill();
    if (s === 0) {
      ctx.fillStyle = "#151413";
      ctx.beginPath(); ctx.arc(ox + sp.tx * m.dir * 1.1 + sp.nx * 0.8, oy + sp.ty * m.dir * 1.1 + sp.ny * 0.8, 0.9, 0, Math.PI * 2); ctx.fill();
    }
  }
}
ctx.restore();`,

  robot: `// Articulated pseudo-3D border-runner robot
const u = (t * 0.14) % 1;
const stride = t * 13.5;
const p = g.sample(u);
const ang = Math.atan2(p.ty, p.tx);
const scale = 0.8 + state.intensity * 0.35;
ctx.save();
for (let i = 1; i <= 16; i++) {
  const tp = g.sample((u - i * 0.0045 + 1) % 1);
  ctx.fillStyle = "rgba(246,130,31," + ((1 - i / 16) * 0.55 * state.intensity).toFixed(3) + ")";
  ctx.beginPath(); ctx.arc(tp.x + tp.nx * 1.5, tp.y + tp.ny * 1.5, (1 - i / 16) * 3, 0, Math.PI * 2); ctx.fill();
}
for (let d = 0; d < 4; d++) {
  const age = (t * 2.2 + d * 0.25) % 1;
  const dp = g.sample((u - age * 0.06 + 1) % 1);
  ctx.fillStyle = "rgba(226,215,195," + ((1 - age) * 0.45 * state.intensity).toFixed(2) + ")";
  ctx.beginPath(); ctx.arc(dp.x + dp.nx * (3 + age * 8), dp.y + dp.ny * (3 + age * 8), 1.4 + age * 3.4, 0, Math.PI * 2); ctx.fill();
}
ctx.translate(p.x, p.y);
ctx.rotate(ang);
ctx.scale(scale, scale);
const bob = Math.abs(Math.sin(stride)) * 2.5;
const drawLeg = (phase, shade) => {
  const th = Math.sin(phase) * 0.72;
  const kn = Math.max(0.15, Math.cos(phase) * 0.8 + 0.45);
  const kx = Math.sin(th) * 6, ky = -10 - bob + Math.cos(th) * 6;
  const fx = kx + Math.sin(th - kn) * 6, fy = Math.min(-1, ky + Math.cos(th - kn) * 6);
  ctx.strokeStyle = shade; ctx.lineWidth = 3; ctx.lineCap = "round"; ctx.lineJoin = "round";
  ctx.beginPath(); ctx.moveTo(0, -10 - bob); ctx.lineTo(kx, ky); ctx.lineTo(fx, fy); ctx.stroke();
  ctx.fillStyle = "#C85A17"; ctx.fillRect(fx - 2, fy - 1.5, 5, 2.5);
};
drawLeg(stride + Math.PI, "#6E685F");
ctx.save(); ctx.translate(0, -14 - bob); ctx.rotate(0.22);
ctx.fillStyle = "#3E3A35"; ctx.fillRect(-5.5, -6, 11, 12);
ctx.fillStyle = "#E2D7C3"; ctx.fillRect(-4.5, -5, 9, 10);
ctx.fillStyle = "#C85A17"; ctx.fillRect(-1.5, -2.5, 4.5, 4.5);
ctx.fillStyle = "#4A453F"; ctx.fillRect(-4.5, -15, 10, 8.5);
ctx.fillStyle = "#F6821F"; ctx.fillRect(0.5, -12.5, 5.2, 3.4);
ctx.strokeStyle = "#8A847C"; ctx.lineWidth = 1.2;
ctx.beginPath(); ctx.moveTo(-1, -15); ctx.lineTo(-3, -21); ctx.stroke();
ctx.fillStyle = Math.sin(t * 16) > 0 ? "#F6821F" : "#D49A29";
ctx.beginPath(); ctx.arc(-3, -21.5, 1.8, 0, Math.PI * 2); ctx.fill();
ctx.restore();
drawLeg(stride, "#C6BEB2");
ctx.restore();`,

  disco: `// Faceted disco strobes + bouncing EQ bars + mirror ball
const palette = ["#F6821F", "#D49A29", "#C85A17", "#6E7F47", "#B3261E", "#E2D7C3", "#00E5FF", "#FF1E8A"];
ctx.save();
const cx = g.rx + g.rw * 0.5, cy = g.ry - 4;
const bars = 46;
for (let i = 0; i < bars; i++) {
  const p = g.sample(i / bars);
  const beat = Math.pow(0.5 + 0.5 * Math.sin(t * 8.4 + i * 0.55), 3);
  const h = (2.5 + beat * 12) * state.intensity;
  const col = palette[(i + Math.floor(t * 5)) % palette.length];
  ctx.strokeStyle = col; ctx.lineWidth = 3; ctx.lineCap = "round";
  ctx.beginPath(); ctx.moveTo(p.x + p.nx * 0.5, p.y + p.ny * 0.5); ctx.lineTo(p.x + p.nx * h, p.y + p.ny * h); ctx.stroke();
}
ctx.translate(cx, cy);
ctx.fillStyle = "#2A2724"; ctx.beginPath(); ctx.arc(0, 0, 7.5, 0, Math.PI * 2); ctx.fill();
for (let y = -5; y <= 5; y += 3) {
  for (let x = -5; x <= 5; x += 3) {
    if (x * x + y * y > 30) continue;
    ctx.fillStyle = Math.sin(t * 7 + x + y) > 0.2 ? palette[Math.abs(x + y + Math.floor(t * 6)) % palette.length] : "#5B554E";
    ctx.fillRect(x - 1, y - 1, 2.1, 2.1);
  }
}
ctx.restore();`,

  weird: `// Irrational 1.618 interference + normal-offset chromatic ghosts
const stutter = (Math.floor(t * 7) % 13 === 0) ? Math.floor(t * 7) / 7 : t;
const ghosts = [
  { d: 0, col: "rgba(200,90,23,0.92)", lw: 2.2, sp: 0.21, len: 0.19 },
  { d: 3.5 * state.intensity, col: "rgba(212,154,41,0.72)", lw: 1.7, sp: -0.21 * 1.618, len: 0.15 },
  { d: -2.2 * state.intensity, col: "rgba(110,127,71,0.78)", lw: 1.6, sp: 0.34, len: 0.12 },
];
ctx.save();
for (const gh of ghosts) {
  const start = ((stutter * gh.sp) % 1 + 1) % 1;
  ctx.beginPath();
  for (let i = 0; i <= 46; i++) {
    const u = (start + (i / 46) * gh.len) % 1;
    const p = g.sample(u);
    const wave = Math.sin(u * 38 + stutter * 5.2) * 2.2 * state.intensity;
    const x = p.x + p.nx * (gh.d + wave), y = p.y + p.ny * (gh.d + wave);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = gh.col; ctx.lineWidth = gh.lw; ctx.lineCap = "round"; ctx.stroke();
}
ctx.restore();`,
};

export const COSMIC_PROGRAM_PRESET_NAMES = Object.keys(COSMIC_PROGRAM_PRESETS) as Array<keyof typeof COSMIC_PROGRAM_PRESETS>;
