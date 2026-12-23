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
function normalizeRadii(r, w, h) {
  const raw = Array.isArray(r) ? [Number(r[0]) || 0, Number(r[1]) || 0, Number(r[2]) || 0, Number(r[3]) || 0] : [Number(r) || 0, Number(r) || 0, Number(r) || 0, Number(r) || 0];
  const pos = raw.map((v) => Number.isFinite(v) && v > 0 ? v : 0);
  const f = Math.min(
    1,
    pos[0] + pos[1] > 0 ? w / (pos[0] + pos[1]) : 1,
    pos[1] + pos[2] > 0 ? h / (pos[1] + pos[2]) : 1,
    pos[2] + pos[3] > 0 ? w / (pos[2] + pos[3]) : 1,
    pos[3] + pos[0] > 0 ? h / (pos[3] + pos[0]) : 1
  );
  return [pos[0] * f, pos[1] * f, pos[2] * f, pos[3] * f];
}
function offsetRectRadii(x, y, w, h, radii, delta) {
  const rr = normalizeRadii(radii, w, h);
  const nw = Math.max(2, w + 2 * delta);
  const nh = Math.max(2, h + 2 * delta);
  const nr = normalizeRadii(rr.map((r) => Math.max(0, r + delta)), nw, nh);
  return { x: x - delta, y: y - delta, w: nw, h: nh, radii: nr };
}
function superellipsePoint(theta, cornerK = 1) {
  const k = Number.isFinite(cornerK) ? Math.max(0.25, Math.min(4, cornerK)) : 1;
  const n = Math.pow(2, k);
  const c = Math.max(0, Math.cos(theta));
  const s = Math.max(0, Math.sin(theta));
  if (Math.abs(n - 2) < 1e-6) {
    return { u: c, v: s, nu: c, nv: s };
  }
  const p = 2 / n;
  const u = Math.pow(c, p);
  const v = Math.pow(s, p);
  const gu = c <= 1e-9 ? 0 : Math.pow(c, 2 - p);
  const gv = s <= 1e-9 ? 0 : Math.pow(s, 2 - p);
  const len = Math.hypot(gu, gv) || 1;
  return { u, v, nu: gu / len, nv: gv / len };
}
function roundedRectPath(ctx, x, y, w, h, r, cornerK = 1) {
  const [tl, tr, br, bl] = normalizeRadii(r, w, h);
  const k = Number.isFinite(cornerK) ? cornerK : 1;
  if (Math.abs(k - 1) < 1e-6) {
    ctx.beginPath();
    ctx.moveTo(x + tl, y);
    ctx.lineTo(x + w - tr, y);
    if (tr > 0) ctx.arc(x + w - tr, y + tr, tr, -Math.PI / 2, 0, false);
    ctx.lineTo(x + w, y + h - br);
    if (br > 0) ctx.arc(x + w - br, y + h - br, br, 0, Math.PI / 2, false);
    ctx.lineTo(x + bl, y + h);
    if (bl > 0) ctx.arc(x + bl, y + h - bl, bl, Math.PI / 2, Math.PI, false);
    ctx.lineTo(x, y + tl);
    if (tl > 0) ctx.arc(x + tl, y + tl, tl, Math.PI, Math.PI * 1.5, false);
    ctx.closePath();
    return;
  }
  const steps = 14;
  ctx.beginPath();
  ctx.moveTo(x + tl, y);
  ctx.lineTo(x + w - tr, y);
  if (tr > 0) {
    for (let i = 1; i <= steps; i++) {
      const sp = superellipsePoint(Math.PI / 2 * (1 - i / steps), k);
      ctx.lineTo(x + w - tr + sp.u * tr, y + tr - sp.v * tr);
    }
  }
  ctx.lineTo(x + w, y + h - br);
  if (br > 0) {
    for (let i = 1; i <= steps; i++) {
      const sp = superellipsePoint(Math.PI / 2 * (i / steps), k);
      ctx.lineTo(x + w - br + sp.u * br, y + h - br + sp.v * br);
    }
  }
  ctx.lineTo(x + bl, y + h);
  if (bl > 0) {
    for (let i = 1; i <= steps; i++) {
      const sp = superellipsePoint(Math.PI / 2 * (1 - i / steps), k);
      ctx.lineTo(x + bl - sp.u * bl, y + h - bl + sp.v * bl);
    }
  }
  ctx.lineTo(x, y + tl);
  if (tl > 0) {
    for (let i = 1; i <= steps; i++) {
      const sp = superellipsePoint(Math.PI / 2 * (i / steps), k);
      ctx.lineTo(x + tl - sp.u * tl, y + tl - sp.v * tl);
    }
  }
  ctx.closePath();
}
function perimSample(x, y, w, h, r, t, cornerK = 1) {
  const [tl, tr, br, bl] = normalizeRadii(r, w, h);
  const k = Number.isFinite(cornerK) ? cornerK : 1;
  const arcK = Math.abs(k - 1) < 1e-6 ? 0.5 * Math.PI : 0.5 * Math.PI + (2 - 0.5 * Math.PI) * Math.min(1, Math.max(0, (k - 1) * 0.34));
  const eTop = Math.max(0, w - tl - tr);
  const aTr = tr * arcK;
  const eRight = Math.max(0, h - tr - br);
  const aBr = br * arcK;
  const eBot = Math.max(0, w - br - bl);
  const aBl = bl * arcK;
  const eLeft = Math.max(0, h - bl - tl);
  const aTl = tl * arcK;
  const P = eTop + aTr + eRight + aBr + eBot + aBl + eLeft + aTl;
  if (P <= 0) return { x, y, nx: 0, ny: -1 };
  let d = (t % 1 + 1) % 1 * P;
  if (d <= eTop) return { x: x + tl + d, y, nx: 0, ny: -1 };
  d -= eTop;
  if (d <= aTr && tr > 0) {
    const sp = superellipsePoint(Math.PI / 2 * (1 - d / aTr), k);
    return { x: x + w - tr + sp.u * tr, y: y + tr - sp.v * tr, nx: sp.nu, ny: -sp.nv };
  }
  d -= aTr;
  if (d <= eRight) return { x: x + w, y: y + tr + d, nx: 1, ny: 0 };
  d -= eRight;
  if (d <= aBr && br > 0) {
    const sp = superellipsePoint(Math.PI / 2 * (d / aBr), k);
    return { x: x + w - br + sp.u * br, y: y + h - br + sp.v * br, nx: sp.nu, ny: sp.nv };
  }
  d -= aBr;
  if (d <= eBot) return { x: x + w - br - d, y: y + h, nx: 0, ny: 1 };
  d -= eBot;
  if (d <= aBl && bl > 0) {
    const sp = superellipsePoint(Math.PI / 2 * (1 - d / aBl), k);
    return { x: x + bl - sp.u * bl, y: y + h - bl + sp.v * bl, nx: -sp.nu, ny: sp.nv };
  }
  d -= aBl;
  if (d <= eLeft) return { x, y: y + h - bl - d, nx: -1, ny: 0 };
  d -= eLeft;
  if (tl > 0) {
    const sp = superellipsePoint(Math.PI / 2 * Math.min(1, d / Math.max(aTl, 1e-6)), k);
    return { x: x + tl - sp.u * tl, y: y + tl - sp.v * tl, nx: -sp.nu, ny: -sp.nv };
  }
  return { x, y, nx: 0, ny: -1 };
}
function strokePerimArc(ctx, x, y, w, h, r, startT, lenT, color, lw, cornerK = 1) {
  const steps = Math.max(18, Math.round(Math.abs(lenT) * 144));
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const pt = perimSample(x, y, w, h, r, startT + lenT * i / steps, cornerK);
    if (i === 0) ctx.moveTo(pt.x, pt.y);
    else ctx.lineTo(pt.x, pt.y);
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = lw;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke();
}
export { normalizeRadii, offsetRectRadii, superellipsePoint, perimSample };
export function normalizeLockAuraState(input = {}) {
  const mood = LOCK_AURA_MOODS.includes(input.mood) ? input.mood : "idle";
  let radius;
  if (Array.isArray(input.radius) && input.radius.length === 4) {
    radius = input.radius.map((v) => Number.isFinite(v) ? Math.max(0, v) : 0);
  } else if (Number.isFinite(input.radius)) {
    radius = Math.max(0, input.radius);
  }
  const cornerK = input.cornerShape === "squircle" ? 2 : Number.isFinite(input.cornerK) ? Math.max(0.25, Math.min(4, input.cornerK)) : 1;
  return {
    mood,
    intensity: input.intensity == null ? 0.5 : clamp01(input.intensity),
    accent: typeof input.accent === "string" && /^#[0-9a-fA-F]{6}$/.test(input.accent) ? input.accent : void 0,
    theme: input.theme === "light" ? "light" : "dark",
    reducedMotion: Boolean(input.reducedMotion),
    radius,
    cornerK,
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
  let measuredRadii = [16, 16, 16, 16];
  let measuredBorders = [0, 0, 0, 0];
  let cachedGeom = null;
  let lastStyleKey = "";
  let scrollingUntil = 0;
  let minFrameMs = 1e3 / 30;
  let lastPaintAt = 0;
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
    const dpr = Math.min(2, typeof devicePixelRatio === "number" && devicePixelRatio || 1);
    const snap = (v) => Math.round(v * dpr) / dpr;
    if (target && typeof target.getBoundingClientRect === "function") {
      const rect = target.getBoundingClientRect();
      measuredW = Math.max(1, rect.width);
      measuredH = Math.max(1, rect.height);
      let bt = 0, br = 0, bb = 0, bl = 0;
      let rawR = Array.isArray(state.radius) ? state.radius : state.radius != null ? [state.radius, state.radius, state.radius, state.radius] : null;
      if (typeof getComputedStyle === "function") {
        try {
          const cs = getComputedStyle(target);
          bt = parseFloat(cs.borderTopWidth || "0") || 0;
          br = parseFloat(cs.borderRightWidth || "0") || 0;
          bb = parseFloat(cs.borderBottomWidth || "0") || 0;
          bl = parseFloat(cs.borderLeftWidth || "0") || 0;
          if (!rawR) {
            rawR = [
              parseFloat(cs.borderTopLeftRadius || cs.borderRadius || "16") || 0,
              parseFloat(cs.borderTopRightRadius || cs.borderRadius || "16") || 0,
              parseFloat(cs.borderBottomRightRadius || cs.borderRadius || "16") || 0,
              parseFloat(cs.borderBottomLeftRadius || cs.borderRadius || "16") || 0
            ];
          }
        } catch {
        }
      }
      if (!rawR) rawR = [16, 16, 16, 16];
      measuredBorders = [bt, br, bb, bl];
      const rx2 = snap(bleed + bl / 2);
      const ry2 = snap(bleed + bt / 2);
      const rw2 = Math.max(2, snap(measuredW - (bl + br) / 2));
      const rh2 = Math.max(2, snap(measuredH - (bt + bb) / 2));
      measuredRadii = normalizeRadii([
        Math.max(0, rawR[0] - (bt + bl) / 4),
        Math.max(0, rawR[1] - (bt + br) / 4),
        Math.max(0, rawR[2] - (bb + br) / 4),
        Math.max(0, rawR[3] - (bb + bl) / 4)
      ], rw2, rh2);
      const totalW = measuredW + bleed * 2;
      const totalH = measuredH + bleed * 2;
      const styleKey = totalW + "x" + totalH;
      if (canvas.style && styleKey !== lastStyleKey) {
        lastStyleKey = styleKey;
        canvas.style.width = totalW + "px";
        canvas.style.height = totalH + "px";
      }
      cachedGeom = { w: totalW, h: totalH, rx: rx2, ry: ry2, rw: rw2, rh: rh2, radii: measuredRadii, borders: measuredBorders, dpr };
      return cachedGeom;
    }
    const cw = Math.max(1, Math.round(canvas.clientWidth || canvas.width || 300));
    const ch = Math.max(1, Math.round(canvas.clientHeight || canvas.height || 64));
    const pad = Math.min(bleed, Math.floor(Math.min(cw, ch) / 6));
    const rx = snap(pad + 0.5);
    const ry = snap(pad + 0.5);
    const rw = Math.max(4, snap(cw - pad * 2 - 1));
    const rh = Math.max(4, snap(ch - pad * 2 - 1));
    const radii = normalizeRadii(state.radius ?? measuredRadii, rw, rh);
    cachedGeom = { w: cw, h: ch, rx, ry, rw, rh, radii, borders: measuredBorders, dpr };
    return cachedGeom;
  }
  function resize(force = false) {
    const g = !force && cachedGeom ? cachedGeom : syncTarget();
    const pw = Math.round(g.w * g.dpr);
    const ph = Math.round(g.h * g.dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    ctx.setTransform(g.dpr, 0, 0, g.dpr, 0, 0);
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
    roundedRectPath(ctx, g.rx, g.ry, g.rw, g.rh, g.radii, state.cornerK);
    ctx.strokeStyle = rgba(primaryColor(), state.theme === "light" ? 0.55 : 0.42);
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  function paint(dt) {
    const g = resize();
    ctx.clearRect(0, 0, g.w, g.h);
    if (isReduced()) {
      paintStaticHairline(g);
      return;
    }
    const { rx, ry, rw, rh, radii } = g;
    const ck = state.cornerK;
    const baseHair = state.theme === "light" ? LOCK_AURA_PALETTE.concrete : LOCK_AURA_PALETTE.walnut;
    const pri = primaryColor();
    const k = state.intensity;
    roundedRectPath(ctx, rx, ry, rw, rh, radii, ck);
    ctx.strokeStyle = rgba(baseHair, state.theme === "light" ? 0.35 : 0.45);
    ctx.lineWidth = 1;
    ctx.stroke();
    switch (state.mood) {
      case "idle": {
        const b = 0.5 - 0.5 * Math.cos(elapsed / 5.5 * Math.PI * 2);
        roundedRectPath(ctx, rx, ry, rw, rh, radii, ck);
        ctx.strokeStyle = rgba(pri, 0.14 + 0.22 * b);
        ctx.lineWidth = 1.15 + 0.5 * b;
        ctx.stroke();
        break;
      }
      case "thinking": {
        const t1 = elapsed * 0.16 % 1;
        const t2 = (1 - elapsed * 0.11 % 1) % 1;
        strokePerimArc(ctx, rx, ry, rw, rh, radii, t1, 0.14, rgba(LOCK_AURA_PALETTE.amber, 0.78), 2, ck);
        const o2 = offsetRectRadii(rx, ry, rw, rh, radii, 1.25);
        strokePerimArc(ctx, o2.x, o2.y, o2.w, o2.h, o2.radii, t2, 0.1, rgba(LOCK_AURA_PALETTE.ochre, 0.65), 1.5, ck);
        break;
      }
      case "streaming": {
        const speed = 0.28 + 0.22 * k;
        const t0 = elapsed * speed % 1;
        strokePerimArc(ctx, rx, ry, rw, rh, radii, t0, 0.22, rgba(pri, 0.85), 2.2, ck);
        const o2 = offsetRectRadii(rx, ry, rw, rh, radii, 1);
        strokePerimArc(ctx, o2.x, o2.y, o2.w, o2.h, o2.radii, (t0 + 0.5) % 1, 0.1, rgba(LOCK_AURA_PALETTE.ochre, 0.48), 1.4, ck);
        break;
      }
      case "tool": {
        const ticks = 8;
        const active = Math.floor(elapsed * 4.5) % ticks;
        for (let i = 0; i < ticks; i++) {
          const dist = (active - i + ticks) % ticks;
          const a = dist === 0 ? 0.9 : dist === 1 ? 0.48 : dist === 2 ? 0.22 : 0.08;
          const col3 = i % 2 === 0 ? LOCK_AURA_PALETTE.olive : LOCK_AURA_PALETTE.ochre;
          strokePerimArc(ctx, rx, ry, rw, rh, radii, i / ticks, 0.035, rgba(col3, a), 2.2, ck);
        }
        break;
      }
      case "voice": {
        const amp = 0.8 + Math.min(state.bleed - 1.5, 3.8 * k);
        const segs = 128;
        ctx.beginPath();
        for (let i = 0; i <= segs; i++) {
          const u = i / segs;
          const pt = perimSample(rx, ry, rw, rh, radii, u, ck);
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
        const [tl, tr, br, bl] = radii;
        const arcK = 0.5 * Math.PI;
        const eTop = Math.max(0, rw - tl - tr), aTr = tr * arcK, eRight = Math.max(0, rh - tr - br), aBr = br * arcK;
        const eBot = Math.max(0, rw - br - bl), aBl = bl * arcK, eLeft = Math.max(0, rh - bl - tl), aTl = tl * arcK;
        const P = eTop + aTr + eRight + aBr + eBot + aBl + eLeft + aTl || 1;
        const spanBr = Math.min(0.14, (aBr + 20) / P);
        const spanTl = Math.min(0.14, (aTl + 20) / P);
        const brCenter = (eTop + aTr + eRight + aBr * 0.5) / P;
        const tlCenter = (eTop + aTr + eRight + aBr + eBot + aBl + eLeft + aTl * 0.5) / P;
        strokePerimArc(ctx, rx, ry, rw, rh, radii, tlCenter - spanTl / 2, spanTl, rgba(LOCK_AURA_PALETTE.ochre, pulse), 2.2, ck);
        strokePerimArc(ctx, rx, ry, rw, rh, radii, brCenter - spanBr / 2, spanBr, rgba(LOCK_AURA_PALETTE.ochre, pulse), 2.2, ck);
        break;
      }
      case "error": {
        const cyc = elapsed % 1.8;
        const p1 = Math.exp(-Math.pow((cyc - 0.25) / 0.11, 2));
        const p2 = Math.exp(-Math.pow((cyc - 0.58) / 0.13, 2)) * 0.72;
        const a = 0.22 + 0.62 * Math.max(p1, p2);
        roundedRectPath(ctx, rx, ry, rw, rh, radii, ck);
        ctx.strokeStyle = rgba(LOCK_AURA_PALETTE.crimson, a);
        ctx.lineWidth = 1.8 + 0.9 * Math.max(p1, p2);
        ctx.stroke();
        break;
      }
      case "synced": {
        const p = Math.min(1, moodAge / 1.4);
        const fade = Math.sin(p * Math.PI);
        if (fade > 0.01) {
          strokePerimArc(ctx, rx, ry, rw, rh, radii, p * 0.85, 0.24, rgba(LOCK_AURA_PALETTE.deployed, 0.82 * fade), 2.2, ck);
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
          const fl = offsetRectRadii(rx, ry, rw, rh, radii, 1.5);
          roundedRectPath(ctx, fl.x, fl.y, fl.w, fl.h, fl.radii, ck);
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
        const delta = Math.sin(Math.min(1, moodAge / 1.2) * Math.PI) * Math.min(state.bleed - 1, 3);
        const outer = offsetRectRadii(rx, ry, rw, rh, radii, delta);
        const inner = offsetRectRadii(rx, ry, rw, rh, radii, -delta * 0.5);
        roundedRectPath(ctx, outer.x, outer.y, outer.w, outer.h, outer.radii, ck);
        ctx.strokeStyle = rgba(LOCK_AURA_PALETTE.ochre, 0.68);
        ctx.lineWidth = 1.5;
        ctx.stroke();
        roundedRectPath(ctx, inner.x, inner.y, inner.w, inner.h, inner.radii, ck);
        ctx.strokeStyle = rgba(LOCK_AURA_PALETTE.amber, 0.52);
        ctx.lineWidth = 1.5;
        ctx.stroke();
        break;
      }
      case "weird": {
        const stutter = Math.sin(elapsed * 0.73) > 0.92 ? Math.floor(elapsed * 4) / 4 : elapsed;
        const drift = stutter * (0.19 + 0.08 * Math.sin(stutter * 0.618));
        const amp = 1 + Math.min(state.bleed - 1.5, 3 * (0.4 + 0.6 * k));
        const ghostColors = [
          [LOCK_AURA_PALETTE.amber, 0.72, 1, 0, 0],
          [LOCK_AURA_PALETTE.ochre, 0.54, -0.7, 1.618, 1.2],
          [LOCK_AURA_PALETTE.deployed, 0.36, 0.45, 3.1415, 2.2]
        ];
        const segs = 112;
        for (const [col3, alpha, nScale, phase, dOff] of ghostColors) {
          const og = offsetRectRadii(rx, ry, rw, rh, radii, Math.min(state.bleed - 2, dOff));
          ctx.beginPath();
          for (let i = 0; i <= segs; i++) {
            const u = i / segs;
            const pt = perimSample(og.x, og.y, og.w, og.h, og.radii, u, ck);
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
        strokePerimArc(ctx, rx, ry, rw, rh, radii, drift % 1, 0.16, rgba(pri, 0.86), 2.1, ck);
        const oRib = offsetRectRadii(rx, ry, rw, rh, radii, 1.4);
        strokePerimArc(ctx, oRib.x, oRib.y, oRib.w, oRib.h, oRib.radii, (1 - drift * 1.618 % 1) % 1, 0.11, rgba(LOCK_AURA_PALETTE.parchment, 0.48), 1.4, ck);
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
    if (now >= scrollingUntil && (!lastPaintAt || now - lastPaintAt >= minFrameMs)) {
      const dt = lastT ? Math.min(0.05, Math.max(0, (now - lastT) / 1e3)) : 0.033;
      lastT = now;
      lastPaintAt = now;
      elapsed += dt;
      moodAge += dt;
      const t0 = typeof performance !== "undefined" ? performance.now() : 0;
      paint(dt);
      if (t0) {
        const dur = performance.now() - t0;
        if (dur > 7) minFrameMs = 1e3 / 12;
        else if (dur > 3.5) minFrameMs = 1e3 / 20;
      }
    }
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
        syncTarget();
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
  const onScroll = () => {
    scrollingUntil = (typeof performance !== "undefined" ? performance.now() : Date.now()) + 140;
  };
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", onVis);
    document.addEventListener("scroll", onScroll, { passive: true, capture: true });
  }
  schedule();
  return {
    setState(patch = {}) {
      const prevMood = state.mood;
      state = normalizeLockAuraState({ ...state, ...patch });
      cachedGeom = null;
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
      return { ...state, radii: [...measuredRadii], cornerHits: dvd.hits };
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
        document.removeEventListener("scroll", onScroll, true);
      }
    }
  };
}
