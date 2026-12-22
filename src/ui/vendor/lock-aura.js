// cosmic lock-aura v0.1.0
export const LOCK_AURA_MOODS = ["idle","thinking","streaming","tool","voice","approval","error","synced","dvd","sleep","fireworks","warp","coffee","weird"];
export const LOCK_AURA_PALETTE = {"darkBg":"#151413","lightBg":"#f3f1ed","amber":"#C85A17","ochre":"#D49A29","orange":"#F6821F","safety":"#E65100","olive":"#555A3A","deployed":"#6E7F47","crimson":"#B3261E","walnut":"#4A2B18","concrete":"#8A847C","parchment":"#E2D7C3"};
function clamp01(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n < 0 ? 0 : n > 1 ? 1 : n : 0;
}
function hexToRgb(hex) {
  const h = String(hex || "").replace("#", "");
  if (h.length !== 6) return [200, 90, 23];
  const n = parseInt(h, 16);
  if (Number.isNaN(n)) return [200, 90, 23];
  return [n >> 16 & 255, n >> 8 & 255, n & 255];
}
function rgba(hex, a) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${clamp01(a).toFixed(3)})`;
}
function roundedRectPath(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arc(x + w - rr, y + rr, rr, -Math.PI / 2, 0, false);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arc(x + w - rr, y + h - rr, rr, 0, Math.PI / 2, false);
  ctx.lineTo(x + rr, y + h);
  ctx.arc(x + rr, y + h - rr, rr, Math.PI / 2, Math.PI, false);
  ctx.lineTo(x, y + rr);
  ctx.arc(x + rr, y + rr, rr, Math.PI, Math.PI * 1.5, false);
  ctx.closePath();
}
function perimSample(x, y, w, h, r, t) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  const sw = Math.max(0, w - 2 * rr);
  const sh = Math.max(0, h - 2 * rr);
  const arc = 0.5 * Math.PI * rr;
  const P = 2 * sw + 2 * sh + 4 * arc;
  if (P <= 0) return { x, y, nx: 0, ny: -1 };
  let d = (t % 1 + 1) % 1 * P;
  if (d <= sw) return { x: x + rr + d, y, nx: 0, ny: -1 };
  d -= sw;
  if (d <= arc && rr > 0) {
    const a = -Math.PI / 2 + d / arc * (Math.PI / 2);
    const ca = Math.cos(a), sa = Math.sin(a);
    return { x: x + w - rr + ca * rr, y: y + rr + sa * rr, nx: ca, ny: sa };
  }
  d -= arc;
  if (d <= sh) return { x: x + w, y: y + rr + d, nx: 1, ny: 0 };
  d -= sh;
  if (d <= arc && rr > 0) {
    const a = d / arc * (Math.PI / 2);
    const ca = Math.cos(a), sa = Math.sin(a);
    return { x: x + w - rr + ca * rr, y: y + h - rr + sa * rr, nx: ca, ny: sa };
  }
  d -= arc;
  if (d <= sw) return { x: x + w - rr - d, y: y + h, nx: 0, ny: 1 };
  d -= sw;
  if (d <= arc && rr > 0) {
    const a = Math.PI / 2 + d / arc * (Math.PI / 2);
    const ca = Math.cos(a), sa = Math.sin(a);
    return { x: x + rr + ca * rr, y: y + h - rr + sa * rr, nx: ca, ny: sa };
  }
  d -= arc;
  if (d <= sh) return { x, y: y + h - rr - d, nx: -1, ny: 0 };
  d -= sh;
  if (rr > 0) {
    const a = Math.PI + Math.min(1, d / Math.max(arc, 1e-6)) * (Math.PI / 2);
    const ca = Math.cos(a), sa = Math.sin(a);
    return { x: x + rr + ca * rr, y: y + rr + sa * rr, nx: ca, ny: sa };
  }
  return { x, y, nx: 0, ny: -1 };
}
function strokePerimArc(ctx, x, y, w, h, r, startT, lenT, color, lw) {
  const steps = Math.max(18, Math.round(Math.abs(lenT) * 140));
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const pt = perimSample(x, y, w, h, r, startT + lenT * i / steps);
    if (i === 0) ctx.moveTo(pt.x, pt.y);
    else ctx.lineTo(pt.x, pt.y);
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = lw;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke();
}
export { perimSample };
export function normalizeLockAuraState(input = {}) {
  const mood = LOCK_AURA_MOODS.includes(input.mood) ? input.mood : "idle";
  return {
    mood,
    intensity: input.intensity == null ? 0.5 : clamp01(input.intensity),
    accent: typeof input.accent === "string" && /^#[0-9a-fA-F]{6}$/.test(input.accent) ? input.accent : void 0,
    theme: input.theme === "light" ? "light" : "dark",
    reducedMotion: Boolean(input.reducedMotion),
    radius: Number.isFinite(input.radius) ? Math.max(0, input.radius) : void 0,
    bleed: Number.isFinite(input.bleed) ? Math.max(2, Math.min(24, input.bleed)) : 6
  };
}
export function mountLockAura(canvas, initialState = {}, opts = {}) {
  if (!canvas || typeof canvas.getContext !== "function") {
    throw new Error("mountLockAura requires a <canvas> element");
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable");
  if (canvas.style) {
    canvas.style.pointerEvents = "none";
  }
  let state = normalizeLockAuraState(initialState);
  let destroyed = false;
  let rafId = 0;
  let lastT = 0;
  let elapsed = 0;
  let moodAge = 0;
  let measuredW = 0;
  let measuredH = 0;
  let measuredRadius = state.radius ?? 16;
  const target = opts.target || null;
  const dvd = { x: 0.32, y: 0.44, vx: 0.23, vy: 0.19, hits: 0, flare: 0 };
  const embers = Array.from({ length: 14 }, (_, i) => ({
    x: i * 0.6180339 % 1,
    y: i * 0.381966 % 1,
    vy: 0.015 + i % 5 * 6e-3,
    ph: i * 1.1
  }));
  const sparks = Array.from({ length: 18 }, (_, i) => ({
    x: 0.15 + i * 0.37 % 0.7,
    vx: (i % 7 - 3) * 0.04,
    vy: 0.12 + i % 5 * 0.045,
    ph: i % 6 * 0.14
  }));
  const isReduced = () => {
    if (state.reducedMotion) return true;
    if (typeof matchMedia === "function") {
      try {
        return matchMedia("(prefers-reduced-motion: reduce)").matches;
      } catch {
      }
    }
    return false;
  };
  const isHidden = () => typeof document !== "undefined" && document.hidden === true;
  function syncTarget() {
    const bleed = state.bleed;
    if (target && typeof target.getBoundingClientRect === "function") {
      const rect = target.getBoundingClientRect();
      measuredW = Math.max(1, rect.width);
      measuredH = Math.max(1, rect.height);
      if (state.radius == null && typeof getComputedStyle === "function") {
        try {
          const cs = getComputedStyle(target);
          const parsedR = parseFloat(cs.borderTopLeftRadius || cs.borderRadius || "16");
          measuredRadius = Number.isFinite(parsedR) ? Math.max(0, parsedR) : 16;
        } catch {
        }
      } else if (state.radius != null) {
        measuredRadius = state.radius;
      }
      if (canvas.style) {
        canvas.style.width = measuredW + bleed * 2 + "px";
        canvas.style.height = measuredH + bleed * 2 + "px";
      }
      return { w: measuredW + bleed * 2, h: measuredH + bleed * 2, rx: bleed, ry: bleed, rw: measuredW, rh: measuredH, r: Math.min(measuredRadius, measuredW / 2, measuredH / 2) };
    }
    const cw = Math.max(1, Math.round(canvas.clientWidth || canvas.width || 300));
    const ch = Math.max(1, Math.round(canvas.clientHeight || canvas.height || 64));
    const pad = Math.min(bleed, Math.floor(Math.min(cw, ch) / 6));
    const rw = Math.max(4, cw - pad * 2);
    const rh = Math.max(4, ch - pad * 2);
    const r = Math.min(state.radius ?? measuredRadius, rw / 2, rh / 2);
    return { w: cw, h: ch, rx: pad, ry: pad, rw, rh, r };
  }
  function resize() {
    const g = syncTarget();
    const dpr = Math.min(2, typeof devicePixelRatio === "number" && devicePixelRatio || 1);
    const pw = Math.round(g.w * dpr);
    const ph = Math.round(g.h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return g;
  }
  function primaryColor() {
    if (state.accent) return state.accent;
    switch (state.mood) {
      case "thinking":
        return LOCK_AURA_PALETTE.amber;
      case "streaming":
        return LOCK_AURA_PALETTE.orange;
      case "tool":
        return LOCK_AURA_PALETTE.olive;
      case "voice":
        return LOCK_AURA_PALETTE.orange;
      case "approval":
        return LOCK_AURA_PALETTE.ochre;
      case "error":
        return LOCK_AURA_PALETTE.crimson;
      case "synced":
        return LOCK_AURA_PALETTE.deployed;
      case "warp":
        return LOCK_AURA_PALETTE.ochre;
      default:
        return LOCK_AURA_PALETTE.amber;
    }
  }
  function paintStaticHairline(g) {
    roundedRectPath(ctx, g.rx, g.ry, g.rw, g.rh, g.r);
    ctx.strokeStyle = rgba(primaryColor(), state.theme === "light" ? 0.55 : 0.42);
    ctx.lineWidth = 1.25;
    ctx.stroke();
  }
  function paint(dt) {
    const g = resize();
    ctx.clearRect(0, 0, g.w, g.h);
    if (isReduced()) {
      paintStaticHairline(g);
      return;
    }
    const { rx, ry, rw, rh, r } = g;
    const baseHair = state.theme === "light" ? LOCK_AURA_PALETTE.concrete : LOCK_AURA_PALETTE.walnut;
    const pri = primaryColor();
    const k = state.intensity;
    roundedRectPath(ctx, rx, ry, rw, rh, r);
    ctx.strokeStyle = rgba(baseHair, state.theme === "light" ? 0.35 : 0.45);
    ctx.lineWidth = 1;
    ctx.stroke();
    switch (state.mood) {
      case "idle": {
        const b = 0.5 - 0.5 * Math.cos(elapsed / 5.5 * Math.PI * 2);
        roundedRectPath(ctx, rx, ry, rw, rh, r);
        ctx.strokeStyle = rgba(pri, 0.14 + 0.22 * b);
        ctx.lineWidth = 1.25 + 0.5 * b;
        ctx.stroke();
        break;
      }
      case "thinking": {
        const t1 = elapsed * 0.16 % 1;
        const t2 = (1 - elapsed * 0.11 % 1) % 1;
        strokePerimArc(ctx, rx, ry, rw, rh, r, t1, 0.14, rgba(LOCK_AURA_PALETTE.amber, 0.78), 2);
        strokePerimArc(ctx, rx, ry, rw, rh, r, t2, 0.1, rgba(LOCK_AURA_PALETTE.ochre, 0.65), 1.6);
        break;
      }
      case "streaming": {
        const speed = 0.28 + 0.22 * k;
        const t0 = elapsed * speed % 1;
        strokePerimArc(ctx, rx, ry, rw, rh, r, t0, 0.22, rgba(pri, 0.85), 2.2);
        strokePerimArc(ctx, rx, ry, rw, rh, r, (t0 + 0.5) % 1, 0.1, rgba(LOCK_AURA_PALETTE.ochre, 0.48), 1.4);
        break;
      }
      case "tool": {
        const ticks = 8;
        const active = Math.floor(elapsed * 4.5) % ticks;
        for (let i = 0; i < ticks; i++) {
          const dist = (active - i + ticks) % ticks;
          const a = dist === 0 ? 0.9 : dist === 1 ? 0.48 : dist === 2 ? 0.22 : 0.08;
          const col3 = i % 2 === 0 ? LOCK_AURA_PALETTE.olive : LOCK_AURA_PALETTE.ochre;
          strokePerimArc(ctx, rx, ry, rw, rh, r, i / ticks, 0.035, rgba(col3, a), 2.2);
        }
        break;
      }
      case "voice": {
        const amp = 0.8 + Math.min(state.bleed - 1.5, 3.8 * k);
        const segs = 128;
        ctx.beginPath();
        for (let i = 0; i <= segs; i++) {
          const u = i / segs;
          const pt = perimSample(rx, ry, rw, rh, r, u);
          const wave2 = Math.sin(u * Math.PI * 10 + elapsed * 5.2) * amp * 0.55 + Math.sin(u * Math.PI * 18 - elapsed * 3.1) * amp * 0.25;
          const px = pt.x + pt.nx * wave2;
          const py = pt.y + pt.ny * wave2;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.strokeStyle = rgba(pri, 0.45 + 0.45 * k);
        ctx.lineWidth = 1.6 + 1.2 * k;
        ctx.stroke();
        break;
      }
      case "approval": {
        const pulse = 0.45 + 0.45 * Math.sin(elapsed * 2.1);
        const sw = Math.max(0, rw - 2 * r);
        const sh = Math.max(0, rh - 2 * r);
        const arc = 0.5 * Math.PI * r;
        const P = 2 * sw + 2 * sh + 4 * arc || 1;
        const spanT = Math.min(0.14, (arc + 20) / P);
        const brCenter = (sw + arc + sh + arc * 0.5) / P;
        const tlCenter = (2 * sw + 2 * sh + 3.5 * arc) / P;
        strokePerimArc(ctx, rx, ry, rw, rh, r, tlCenter - spanT / 2, spanT, rgba(LOCK_AURA_PALETTE.ochre, pulse), 2.2);
        strokePerimArc(ctx, rx, ry, rw, rh, r, brCenter - spanT / 2, spanT, rgba(LOCK_AURA_PALETTE.ochre, pulse), 2.2);
        break;
      }
      case "error": {
        const cyc = elapsed % 1.8;
        const p1 = Math.exp(-Math.pow((cyc - 0.25) / 0.11, 2));
        const p2 = Math.exp(-Math.pow((cyc - 0.58) / 0.13, 2)) * 0.72;
        const a = 0.22 + 0.62 * Math.max(p1, p2);
        roundedRectPath(ctx, rx, ry, rw, rh, r);
        ctx.strokeStyle = rgba(LOCK_AURA_PALETTE.crimson, a);
        ctx.lineWidth = 1.8 + 0.9 * Math.max(p1, p2);
        ctx.stroke();
        break;
      }
      case "synced": {
        const p = Math.min(1, moodAge / 1.4);
        const fade = Math.sin(p * Math.PI);
        if (fade > 0.01) {
          strokePerimArc(ctx, rx, ry, rw, rh, r, p * 0.85, 0.24, rgba(LOCK_AURA_PALETTE.deployed, 0.82 * fade), 2.2);
        }
        break;
      }
      case "dvd": {
        dvd.x += dvd.vx * dt;
        dvd.y += dvd.vy * dt;
        let hitX = false, hitY = false;
        if (dvd.x <= 0.03 || dvd.x >= 0.97) {
          dvd.vx *= -1;
          dvd.x = Math.max(0.03, Math.min(0.97, dvd.x));
          hitX = true;
        }
        if (dvd.y <= 0.08 || dvd.y >= 0.92) {
          dvd.vy *= -1;
          dvd.y = Math.max(0.08, Math.min(0.92, dvd.y));
          hitY = true;
        }
        if (hitX && hitY) {
          dvd.hits++;
          dvd.flare = 1;
          if (typeof opts.onCornerHit === "function") opts.onCornerHit(dvd.hits);
        }
        dvd.flare = Math.max(0, dvd.flare - dt * 1.4);
        const sx = rx + dvd.x * rw, sy = ry + dvd.y * rh;
        ctx.fillStyle = rgba(LOCK_AURA_PALETTE.orange, 0.92);
        ctx.beginPath();
        ctx.arc(sx, sy, 3 + dvd.flare * 4.5, 0, Math.PI * 2);
        ctx.fill();
        if (dvd.flare > 0.02) {
          roundedRectPath(ctx, rx, ry, rw, rh, r);
          ctx.strokeStyle = rgba(LOCK_AURA_PALETTE.ochre, 0.65 * dvd.flare);
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        break;
      }
      case "sleep": {
        for (const e of embers) {
          const y = 1 - (e.y + elapsed * e.vy) % 1;
          const x = e.x + Math.sin(elapsed * 0.6 + e.ph) * 0.02;
          const a = Math.sin(y * Math.PI) * 0.42;
          ctx.fillStyle = rgba(LOCK_AURA_PALETTE.amber, a);
          ctx.beginPath();
          ctx.arc(rx + x * rw, ry + y * rh, 1.8, 0, Math.PI * 2);
          ctx.fill();
        }
        break;
      }
      case "fireworks": {
        for (const sp of sparks) {
          const age = (elapsed * 0.55 + sp.ph) % 1;
          const sx = rx + (sp.x + sp.vx * age) * rw;
          const sy = ry + (0.04 + sp.vy * age + 0.14 * age * age) * rh;
          const a = (1 - age) * 0.78;
          ctx.fillStyle = rgba(age < 0.4 ? LOCK_AURA_PALETTE.ochre : LOCK_AURA_PALETTE.amber, a);
          ctx.beginPath();
          ctx.arc(sx, sy, 2.2 * (1 - age * 0.5), 0, Math.PI * 2);
          ctx.fill();
        }
        break;
      }
      case "warp": {
        const split = Math.sin(Math.min(1, moodAge / 1.2) * Math.PI) * 3;
        roundedRectPath(ctx, rx + split, ry, Math.max(2, rw - split * 2), rh, Math.max(0, r - split * 0.5));
        ctx.strokeStyle = rgba(LOCK_AURA_PALETTE.ochre, 0.68);
        ctx.lineWidth = 1.5;
        ctx.stroke();
        roundedRectPath(ctx, rx, ry + split * 0.6, rw, Math.max(2, rh - split * 1.2), Math.max(0, r - split * 0.3));
        ctx.strokeStyle = rgba(LOCK_AURA_PALETTE.amber, 0.52);
        ctx.lineWidth = 1.5;
        ctx.stroke();
        break;
      }
      case "weird": {
        const stutter = Math.sin(elapsed * 0.73) > 0.92 ? Math.floor(elapsed * 4) / 4 : elapsed;
        const drift = stutter * (0.19 + 0.08 * Math.sin(stutter * 0.618));
        const amp = 1 + Math.min(state.bleed - 1.5, 3.2 * (0.4 + 0.6 * k));
        const ghostColors = [
          [LOCK_AURA_PALETTE.amber, 0.72, 1, 0],
          [LOCK_AURA_PALETTE.ochre, 0.54, -0.7, 1.618],
          [LOCK_AURA_PALETTE.deployed, 0.36, 0.45, 3.1415]
        ];
        const segs = 112;
        for (const [col3, alpha, nScale, phase] of ghostColors) {
          ctx.beginPath();
          for (let i = 0; i <= segs; i++) {
            const u = i / segs;
            const pt = perimSample(rx, ry, rw, rh, r, u);
            const w1 = Math.sin(u * Math.PI * 12 + stutter * 3.1 + phase);
            const w2 = Math.cos(u * Math.PI * 19 - stutter * 2.13 + phase * 1.414);
            const disp = (w1 * 0.6 + w2 * 0.4) * amp * nScale;
            const px = pt.x + pt.nx * disp;
            const py = pt.y + pt.ny * disp;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
          ctx.strokeStyle = rgba(col3, alpha);
          ctx.lineWidth = 1.35;
          ctx.stroke();
        }
        strokePerimArc(ctx, rx, ry, rw, rh, r, drift % 1, 0.16, rgba(pri, 0.86), 2.1);
        strokePerimArc(ctx, rx, ry, rw, rh, r, (1 - drift * 1.618 % 1) % 1, 0.11, rgba(LOCK_AURA_PALETTE.parchment, 0.48), 1.4);
        break;
      }
      case "coffee": {
        ctx.strokeStyle = rgba(LOCK_AURA_PALETTE.parchment, 0.24);
        ctx.lineWidth = 1.2;
        for (let i = 0; i < 3; i++) {
          const bx = rx + rw * (0.28 + i * 0.22);
          ctx.beginPath();
          for (let s = 0; s <= 12; s++) {
            const u = s / 12;
            const wx = bx + Math.sin(u * 4.5 + elapsed * 1.3 + i * 1.7) * 5;
            const wy = ry + rh - u * (rh * 0.75);
            if (s === 0) ctx.moveTo(wx, wy);
            else ctx.lineTo(wx, wy);
          }
          ctx.stroke();
        }
        break;
      }
    }
  }
  function tick(now) {
    if (destroyed) return;
    if (isHidden()) {
      rafId = 0;
      return;
    }
    const dt = lastT ? Math.min(0.05, Math.max(0, (now - lastT) / 1e3)) : 0.016;
    lastT = now;
    elapsed += dt;
    moodAge += dt;
    paint(dt);
    if (!isReduced() && typeof requestAnimationFrame === "function") {
      rafId = requestAnimationFrame(tick);
    } else {
      rafId = 0;
    }
  }
  function schedule() {
    if (destroyed || isHidden()) return;
    if (isReduced()) {
      paint(0);
      return;
    }
    if (!rafId && typeof requestAnimationFrame === "function") {
      lastT = 0;
      rafId = requestAnimationFrame(tick);
    }
  }
  let ro = null;
  const observeEl = target || canvas.parentElement || canvas;
  if (typeof ResizeObserver === "function" && observeEl) {
    try {
      ro = new ResizeObserver(() => {
        if (destroyed) return;
        paint(0);
      });
      ro.observe(observeEl);
    } catch {
    }
  }
  const onVis = () => {
    if (isHidden()) {
      if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
      rafId = 0;
    } else {
      schedule();
    }
  };
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", onVis);
  }
  schedule();
  return {
    setState(patch = {}) {
      const prevMood = state.mood;
      state = normalizeLockAuraState({ ...state, ...patch });
      if (state.mood !== prevMood) moodAge = 0;
      if (isReduced()) {
        if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
        rafId = 0;
        paint(0);
      } else {
        schedule();
      }
    },
    syncTarget() {
      const g = syncTarget();
      paint(0);
      return g;
    },
    getState() {
      return { ...state, radius: state.radius ?? measuredRadius, cornerHits: dvd.hits };
    },
    destroy() {
      destroyed = true;
      if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
      rafId = 0;
      if (ro) {
        try {
          ro.disconnect();
        } catch {
        }
        ro = null;
      }
      if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
        document.removeEventListener("visibilitychange", onVis);
      }
    }
  };
}
