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
  const rr = Array.isArray(radii) && radii.length === 4 ? radii : normalizeRadii(radii, w, h);
  if (delta === 0) return { x, y, w, h, radii: rr };
  const nw = Math.max(2, w + 2 * delta);
  const nh = Math.max(2, h + 2 * delta);
  const nr = normalizeRadii([Math.max(0, rr[0] + delta), Math.max(0, rr[1] + delta), Math.max(0, rr[2] + delta), Math.max(0, rr[3] + delta)], nw, nh);
  return { x: x - delta, y: y - delta, w: nw, h: nh, radii: nr };
}
function superellipsePoint(theta, cornerK = 1) {
  const k = Number.isFinite(cornerK) ? Math.max(0.25, Math.min(4, cornerK)) : 1;
  const n = Math.pow(2, k);
  const c = Math.max(0, Math.cos(theta));
  const s = Math.max(0, Math.sin(theta));
  if (Math.abs(n - 2) < 1e-6) return { u: c, v: s, nu: c, nv: s };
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
function createPerimSampler(x, y, w, h, r, cornerK = 1, preNormalized = false) {
  const [tl, tr, br, bl] = preNormalized && Array.isArray(r) && r.length === 4 ? r : normalizeRadii(r, w, h);
  const k = Number.isFinite(cornerK) ? cornerK : 1;
  const isCircle = Math.abs(k - 1) < 1e-6;
  const HP = 0.5 * Math.PI;
  const arcK = isCircle ? HP : HP + (2 - HP) * Math.min(1, Math.max(0, (k - 1) * 0.34));
  const eTop = Math.max(0, w - tl - tr), aTr = tr * arcK;
  const eRight = Math.max(0, h - tr - br), aBr = br * arcK;
  const eBot = Math.max(0, w - br - bl), aBl = bl * arcK;
  const eLeft = Math.max(0, h - bl - tl), aTl = tl * arcK;
  const P = eTop + aTr + eRight + aBr + eBot + aBl + eLeft + aTl;
  if (P <= 0) return () => ({ x, y, nx: 0, ny: -1 });
  const x1 = x + tl, x2 = x + w - tr, x3 = x + w - br, x4 = x + bl;
  const y1 = y + tr, y2 = y + h - br, y3 = y + h - bl, y4 = y + tl;
  const xR = x + w, yB = y + h;
  const invTr = aTr > 0 ? HP / aTr : 0, invBr = aBr > 0 ? HP / aBr : 0;
  const invBl = aBl > 0 ? HP / aBl : 0, invTl = aTl > 0 ? HP / aTl : 0;
  if (isCircle) {
    return (t) => {
      let d = (t % 1 + 1) % 1 * P;
      if (d <= eTop) return { x: x1 + d, y, nx: 0, ny: -1 };
      d -= eTop;
      if (d <= aTr && tr > 0) {
        const th = HP - d * invTr, c = Math.cos(th), s = Math.sin(th);
        return { x: x2 + c * tr, y: y1 - s * tr, nx: c, ny: -s };
      }
      d -= aTr;
      if (d <= eRight) return { x: xR, y: y1 + d, nx: 1, ny: 0 };
      d -= eRight;
      if (d <= aBr && br > 0) {
        const th = d * invBr, c = Math.cos(th), s = Math.sin(th);
        return { x: x3 + c * br, y: y2 + s * br, nx: c, ny: s };
      }
      d -= aBr;
      if (d <= eBot) return { x: x3 - d, y: yB, nx: 0, ny: 1 };
      d -= eBot;
      if (d <= aBl && bl > 0) {
        const th = HP - d * invBl, c = Math.cos(th), s = Math.sin(th);
        return { x: x4 - c * bl, y: y3 + s * bl, nx: -c, ny: s };
      }
      d -= aBl;
      if (d <= eLeft) return { x, y: y3 - d, nx: -1, ny: 0 };
      d -= eLeft;
      if (tl > 0) {
        const th = Math.min(HP, d * invTl), c = Math.cos(th), s = Math.sin(th);
        return { x: x1 - c * tl, y: y4 - s * tl, nx: -c, ny: -s };
      }
      return { x, y, nx: 0, ny: -1 };
    };
  }
  return (t) => {
    let d = (t % 1 + 1) % 1 * P;
    if (d <= eTop) return { x: x1 + d, y, nx: 0, ny: -1 };
    d -= eTop;
    if (d <= aTr && tr > 0) {
      const sp = superellipsePoint(HP - d * invTr, k);
      return { x: x2 + sp.u * tr, y: y1 - sp.v * tr, nx: sp.nu, ny: -sp.nv };
    }
    d -= aTr;
    if (d <= eRight) return { x: xR, y: y1 + d, nx: 1, ny: 0 };
    d -= eRight;
    if (d <= aBr && br > 0) {
      const sp = superellipsePoint(d * invBr, k);
      return { x: x3 + sp.u * br, y: y2 + sp.v * br, nx: sp.nu, ny: sp.nv };
    }
    d -= aBr;
    if (d <= eBot) return { x: x3 - d, y: yB, nx: 0, ny: 1 };
    d -= eBot;
    if (d <= aBl && bl > 0) {
      const sp = superellipsePoint(HP - d * invBl, k);
      return { x: x4 - sp.u * bl, y: y3 + sp.v * bl, nx: -sp.nu, ny: sp.nv };
    }
    d -= aBl;
    if (d <= eLeft) return { x, y: y3 - d, nx: -1, ny: 0 };
    d -= eLeft;
    if (tl > 0) {
      const sp = superellipsePoint(Math.min(HP, d * invTl), k);
      return { x: x1 - sp.u * tl, y: y4 - sp.v * tl, nx: -sp.nu, ny: -sp.nv };
    }
    return { x, y, nx: 0, ny: -1 };
  };
}
function perimSample(x, y, w, h, r, t, cornerK = 1) {
  const isArr = Array.isArray(r);
  const r0 = isArr ? r[0] : r, r1 = isArr ? r[1] : r, r2 = isArr ? r[2] : r, r3 = isArr ? r[3] : r;
  let c = perimSample._c;
  if (!c || c.x !== x || c.y !== y || c.w !== w || c.h !== h || c.r0 !== r0 || c.r1 !== r1 || c.r2 !== r2 || c.r3 !== r3 || c.k !== cornerK) {
    c = { x, y, w, h, r0, r1, r2, r3, k: cornerK, fn: createPerimSampler(x, y, w, h, r, cornerK) };
    perimSample._c = c;
  }
  return c.fn(t);
}
function strokePerimArc(ctx, x, y, w, h, r, startT, lenT, color, lw, cornerK = 1, preNormalized = false) {
  const steps = Math.max(16, Math.round(Math.abs(lenT) * 120));
  const sample = createPerimSampler(x, y, w, h, r, cornerK, preNormalized);
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const pt = sample(startT + lenT * i / steps);
    if (i === 0) ctx.moveTo(pt.x, pt.y);
    else ctx.lineTo(pt.x, pt.y);
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = lw;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke();
}
function tintPalette(PAL, hue) {
  const hex = (dh, s, l) => {
    const h = ((hue + dh) % 360 + 360) % 360, a = s * Math.min(l, 1 - l);
    const ch = (n) => {
      const k = (n + h / 30) % 12;
      return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, "0");
    };
    return "#" + ch(0) + ch(8) + ch(4);
  };
  return { ...PAL, amber: hex(0, 0.8, 0.46), ochre: hex(12, 0.75, 0.54), orange: hex(0, 0.9, 0.54), safety: hex(-6, 0.9, 0.46), olive: hex(6, 0.6, 0.42), deployed: hex(0, 0.6, 0.46), crimson: hex(-4, 0.8, 0.46) };
}
function paintLockAuraFrame(ctx, g, state, sim, dt, PAL) {
  if (Number.isFinite(state.hue)) {
    if (!sim.tint || sim.tint.hue !== state.hue) sim.tint = { hue: state.hue, pal: tintPalette(PAL, state.hue) };
    PAL = sim.tint.pal;
  }
  const { w, h, rx, ry, rw, rh, radii, dpr } = g;
  const pw = Math.max(1, Math.round(w * dpr));
  const ph = Math.max(1, Math.round(h * dpr));
  if (ctx.canvas && (ctx.canvas.width !== pw || ctx.canvas.height !== ph)) {
    ctx.canvas.width = pw;
    ctx.canvas.height = ph;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const ck = state.cornerK || 1;
  const pri = state.accent || (state.mood === "streaming" || state.mood === "voice" ? PAL.orange : state.mood === "tool" ? PAL.olive : state.mood === "approval" || state.mood === "warp" ? PAL.ochre : state.mood === "error" ? PAL.crimson : state.mood === "synced" ? PAL.deployed : PAL.amber);
  if (state.reducedMotion) {
    roundedRectPath(ctx, rx, ry, rw, rh, radii, ck);
    ctx.strokeStyle = rgba(pri, state.theme === "light" ? 0.55 : 0.42);
    ctx.lineWidth = 1;
    ctx.stroke();
    return;
  }
  const baseHair = state.theme === "light" ? PAL.concrete : PAL.walnut;
  const k = state.intensity;
  const elapsed = sim.elapsed;
  const moodAge = sim.moodAge;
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
      strokePerimArc(ctx, rx, ry, rw, rh, radii, t1, 0.14, rgba(PAL.amber, 0.78), 2, ck);
      const o2 = offsetRectRadii(rx, ry, rw, rh, radii, 1.25);
      strokePerimArc(ctx, o2.x, o2.y, o2.w, o2.h, o2.radii, t2, 0.1, rgba(PAL.ochre, 0.65), 1.5, ck);
      break;
    }
    case "streaming": {
      const t0 = elapsed * (0.28 + 0.22 * k) % 1;
      strokePerimArc(ctx, rx, ry, rw, rh, radii, t0, 0.22, rgba(pri, 0.85), 2.2, ck);
      const o2 = offsetRectRadii(rx, ry, rw, rh, radii, 1);
      strokePerimArc(ctx, o2.x, o2.y, o2.w, o2.h, o2.radii, (t0 + 0.5) % 1, 0.1, rgba(PAL.ochre, 0.48), 1.4, ck);
      break;
    }
    case "tool": {
      const ticks = 8, active = Math.floor(elapsed * 4.5) % ticks;
      for (let i = 0; i < ticks; i++) {
        const dist = (active - i + ticks) % ticks;
        const a = dist === 0 ? 0.9 : dist === 1 ? 0.48 : dist === 2 ? 0.22 : 0.08;
        strokePerimArc(ctx, rx, ry, rw, rh, radii, i / ticks, 0.035, rgba(i % 2 === 0 ? PAL.olive : PAL.ochre, a), 2.2, ck);
      }
      break;
    }
    case "voice": {
      const amp = 0.8 + Math.min(state.bleed - 1.5, 3.8 * k);
      const segs = 96;
      const sampleVoice = createPerimSampler(rx, ry, rw, rh, radii, ck, true);
      ctx.beginPath();
      for (let i = 0; i <= segs; i++) {
        const u = i / segs;
        const pt = sampleVoice(u);
        const wave2 = Math.sin(u * Math.PI * 10 + elapsed * 5.2) * amp * 0.55 + Math.sin(u * Math.PI * 18 - elapsed * 3.1) * amp * 0.25;
        if (i === 0) ctx.moveTo(pt.x + pt.nx * wave2, pt.y + pt.ny * wave2);
        else ctx.lineTo(pt.x + pt.nx * wave2, pt.y + pt.ny * wave2);
      }
      ctx.closePath();
      ctx.strokeStyle = rgba(pri, 0.45 + 0.45 * k);
      ctx.lineWidth = 1.6 + 1.2 * k;
      ctx.stroke();
      break;
    }
    case "approval": {
      const pulse = 0.45 + 0.45 * Math.sin(elapsed * 2.1);
      const [tl, tr, br, bl] = radii, arcK = 0.5 * Math.PI;
      const eTop = Math.max(0, rw - tl - tr), aTr = tr * arcK, eRight = Math.max(0, rh - tr - br), aBr = br * arcK;
      const eBot = Math.max(0, rw - br - bl), aBl = bl * arcK, eLeft = Math.max(0, rh - bl - tl), aTl = tl * arcK;
      const P = eTop + aTr + eRight + aBr + eBot + aBl + eLeft + aTl || 1;
      const spanBr = Math.min(0.14, (aBr + 20) / P), spanTl = Math.min(0.14, (aTl + 20) / P);
      const brC = (eTop + aTr + eRight + aBr * 0.5) / P, tlC = (eTop + aTr + eRight + aBr + eBot + aBl + eLeft + aTl * 0.5) / P;
      strokePerimArc(ctx, rx, ry, rw, rh, radii, tlC - spanTl / 2, spanTl, rgba(PAL.ochre, pulse), 2.2, ck);
      strokePerimArc(ctx, rx, ry, rw, rh, radii, brC - spanBr / 2, spanBr, rgba(PAL.ochre, pulse), 2.2, ck);
      break;
    }
    case "error": {
      const cyc = elapsed % 1.8;
      const p1 = Math.exp(-Math.pow((cyc - 0.25) / 0.11, 2));
      const p2 = Math.exp(-Math.pow((cyc - 0.58) / 0.13, 2)) * 0.72;
      roundedRectPath(ctx, rx, ry, rw, rh, radii, ck);
      ctx.strokeStyle = rgba(PAL.crimson, 0.22 + 0.62 * Math.max(p1, p2));
      ctx.lineWidth = 1.8 + 0.9 * Math.max(p1, p2);
      ctx.stroke();
      break;
    }
    case "synced": {
      const p = Math.min(1, moodAge / 1.4), fade = Math.sin(p * Math.PI);
      if (fade > 0.01) strokePerimArc(ctx, rx, ry, rw, rh, radii, p * 0.85, 0.24, rgba(PAL.deployed, 0.82 * fade), 2.2, ck);
      break;
    }
    case "dvd": {
      const dvd = sim.dvd;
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
      }
      dvd.flare = Math.max(0, dvd.flare - dt * 1.4);
      ctx.fillStyle = rgba(PAL.orange, 0.92);
      ctx.beginPath();
      ctx.arc(rx + dvd.x * rw, ry + dvd.y * rh, 3 + dvd.flare * 4.5, 0, Math.PI * 2);
      ctx.fill();
      if (dvd.flare > 0.02) {
        const fl = offsetRectRadii(rx, ry, rw, rh, radii, 1.5);
        roundedRectPath(ctx, fl.x, fl.y, fl.w, fl.h, fl.radii, ck);
        ctx.strokeStyle = rgba(PAL.ochre, 0.65 * dvd.flare);
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      break;
    }
    case "sleep": {
      for (const e of sim.embers) {
        const y = 1 - (e.y + elapsed * e.vy) % 1, x = e.x + Math.sin(elapsed * 0.6 + e.ph) * 0.02;
        ctx.fillStyle = rgba(PAL.amber, Math.sin(y * Math.PI) * 0.42);
        ctx.beginPath();
        ctx.arc(rx + x * rw, ry + y * rh, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
    case "fireworks": {
      for (const sp of sim.sparks) {
        const age = (elapsed * 0.55 + sp.ph) % 1;
        ctx.fillStyle = rgba(age < 0.4 ? PAL.ochre : PAL.amber, (1 - age) * 0.78);
        ctx.beginPath();
        ctx.arc(rx + (sp.x + sp.vx * age) * rw, ry + (0.04 + sp.vy * age + 0.14 * age * age) * rh, 2.2 * (1 - age * 0.5), 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
    case "warp": {
      const delta = Math.sin(Math.min(1, moodAge / 1.2) * Math.PI) * Math.min(state.bleed - 1, 3);
      const outer = offsetRectRadii(rx, ry, rw, rh, radii, delta);
      const inner = offsetRectRadii(rx, ry, rw, rh, radii, -delta * 0.5);
      roundedRectPath(ctx, outer.x, outer.y, outer.w, outer.h, outer.radii, ck);
      ctx.strokeStyle = rgba(PAL.ochre, 0.68);
      ctx.lineWidth = 1.5;
      ctx.stroke();
      roundedRectPath(ctx, inner.x, inner.y, inner.w, inner.h, inner.radii, ck);
      ctx.strokeStyle = rgba(PAL.amber, 0.52);
      ctx.lineWidth = 1.5;
      ctx.stroke();
      break;
    }
    case "weird": {
      const stutter = Math.sin(elapsed * 0.73) > 0.92 ? Math.floor(elapsed * 4) / 4 : elapsed;
      const drift = stutter * (0.19 + 0.08 * Math.sin(stutter * 0.618));
      const amp = 1 + Math.min(state.bleed - 1.5, 3 * (0.4 + 0.6 * k));
      const ghosts = [[PAL.amber, 0.72, 1, 0, 0], [PAL.ochre, 0.54, -0.7, 1.618, 1.2], [PAL.deployed, 0.36, 0.45, 3.1415, 2.2]];
      const segs = 88;
      for (const [col3, alpha, nScale, phase, dOff] of ghosts) {
        const og = offsetRectRadii(rx, ry, rw, rh, radii, Math.min(state.bleed - 2, dOff));
        const sampleG = createPerimSampler(og.x, og.y, og.w, og.h, og.radii, ck, true);
        ctx.beginPath();
        for (let i = 0; i <= segs; i++) {
          const u = i / segs, pt = sampleG(u);
          const disp = (Math.sin(u * Math.PI * 12 + stutter * 3.1 + phase) * 0.6 + Math.cos(u * Math.PI * 19 - stutter * 2.13 + phase * 1.414) * 0.4) * amp * nScale;
          if (i === 0) ctx.moveTo(pt.x + pt.nx * disp, pt.y + pt.ny * disp);
          else ctx.lineTo(pt.x + pt.nx * disp, pt.y + pt.ny * disp);
        }
        ctx.closePath();
        ctx.strokeStyle = rgba(col3, alpha);
        ctx.lineWidth = 1.35;
        ctx.stroke();
      }
      strokePerimArc(ctx, rx, ry, rw, rh, radii, drift % 1, 0.16, rgba(pri, 0.86), 2.1, ck, true);
      const oRib = offsetRectRadii(rx, ry, rw, rh, radii, 1.4);
      strokePerimArc(ctx, oRib.x, oRib.y, oRib.w, oRib.h, oRib.radii, (1 - drift * 1.618 % 1) % 1, 0.11, rgba(PAL.parchment, 0.48), 1.4, ck, true);
      break;
    }
    case "coffee": {
      ctx.strokeStyle = rgba(PAL.parchment, 0.24);
      ctx.lineWidth = 1.2;
      for (let i = 0; i < 3; i++) {
        const bx = rx + rw * (0.28 + i * 0.22);
        ctx.beginPath();
        for (let s = 0; s <= 12; s++) {
          const u = s / 12;
          const wx = bx + Math.sin(u * 4.5 + elapsed * 1.3 + i * 1.7) * 5, wy = ry + rh - u * (rh * 0.75);
          if (s === 0) ctx.moveTo(wx, wy);
          else ctx.lineTo(wx, wy);
        }
        ctx.stroke();
      }
      break;
    }
  }
}
function buildWorkerSource() {
  const helpers = [clamp01, hexToRgb, rgba, normalizeRadii, offsetRectRadii, superellipsePoint, roundedRectPath, createPerimSampler, perimSample, strokePerimArc, tintPalette, paintLockAuraFrame].map((f) => f.toString()).join("\n");
  return `const PAL = ${JSON.stringify(LOCK_AURA_PALETTE)};
${helpers}

let ctx = null, geom = null, state = null, hidden = false, rafId = 0, lastT = 0, lastPaint = 0, minFrameMs = 1000 / 60, goodSince = 0;
const sim = {
  elapsed: 0, moodAge: 0, lastToolActive: -1, settled: false, forcePaint: true,
  dvd: { x: 0.32, y: 0.44, vx: 0.23, vy: 0.19, hits: 0, flare: 0 },
  embers: Array.from({ length: 14 }, (_, i) => ({ x: (i * 0.6180339) % 1, y: (i * 0.381966) % 1, vy: 0.015 + (i % 5) * 0.006, ph: i * 1.1 })),
  sparks: Array.from({ length: 18 }, (_, i) => ({ x: 0.15 + ((i * 0.37) % 0.7), vx: ((i % 7) - 3) * 0.04, vy: 0.12 + (i % 5) * 0.045, ph: (i % 6) * 0.14 })),
};
function loop(now) {
  if (hidden || !ctx || !geom || !state) { rafId = 0; return; }
  if (!lastPaint || now - lastPaint >= minFrameMs - 2) {
    const dt = (lastT ? Math.min(0.05, Math.max(0, (now - lastT) / 1000)) : 1 / 60) * (state.tempo || 1);
    lastT = now; lastPaint = now; sim.elapsed += dt; sim.moodAge += dt;
    let shouldPaint = true;
    if (!sim.forcePaint) {
      if (state.mood === 'tool') {
        const act = Math.floor(sim.elapsed * 4.5) % 8;
        if (act === sim.lastToolActive) shouldPaint = false;
      } else if (sim.settled) {
        shouldPaint = false;
      }
    }
    if (shouldPaint) {
      sim.forcePaint = false;
      if (state.mood === 'tool') sim.lastToolActive = Math.floor(sim.elapsed * 4.5) % 8;
      else sim.lastToolActive = -1;
      const t0 = performance.now();
      paintLockAuraFrame(ctx, geom, state, sim, dt, PAL);
      const dur = performance.now() - t0;
      if (dur > 7) { minFrameMs = 1000 / 12; goodSince = 0; }
      else if (dur > 3.5) { minFrameMs = Math.max(minFrameMs, 1000 / 20); goodSince = 0; }
      else if (dur < 2.2 && minFrameMs > 1000 / 60) {
        if (!goodSince) goodSince = now;
        else if (now - goodSince >= 7500) {
          minFrameMs = minFrameMs > 1000 / 20 ? 1000 / 20 : minFrameMs > 1000 / 30 ? 1000 / 30 : 1000 / 60;
          goodSince = now;
        }
      }
      if ((state.mood === 'synced' && sim.moodAge >= 1.4) || (state.mood === 'warp' && sim.moodAge >= 1.2)) {
        sim.settled = true;
      }
    }
  }
  if (!state.reducedMotion && !sim.settled) rafId = requestAnimationFrame(loop);
  else rafId = 0;
}
function kick() {
  if (!ctx || !geom || !state || hidden) return;
  if (state.reducedMotion) {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    paintLockAuraFrame(ctx, geom, state, sim, 0, PAL);
    return;
  }
  if (!rafId) { lastT = 0; rafId = requestAnimationFrame(loop); }
}
self.onmessage = (e) => {
  const m = e.data;
  if (m.t === 'init') {
    ctx = m.canvas.getContext('2d');
    geom = m.geom; state = m.state; hidden = !!m.hidden;
    if (ctx && geom && state) paintLockAuraFrame(ctx, geom, state, sim, 0, PAL);
    kick();
  } else if (m.t === 'geom') {
    geom = m.geom; sim.forcePaint = true;
    if (ctx && geom && state) paintLockAuraFrame(ctx, geom, state, sim, 0, PAL);
  } else if (m.t === 'state') {
    if (state && m.state.mood !== state.mood) sim.moodAge = 0;
    state = m.state; sim.settled = false; sim.forcePaint = true; sim.lastToolActive = -1;
    kick();
  } else if (m.t === 'vis') {
    hidden = !!m.hidden;
    if (hidden && rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    else kick();
  } else if (m.t === 'stop') {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    self.close();
  }
};`;
}
export { tintPalette, normalizeRadii, offsetRectRadii, superellipsePoint, createPerimSampler, perimSample };
export function normalizeLockAuraState(input = {}) {
  const mood = LOCK_AURA_MOODS.includes(input.mood) ? input.mood : "idle";
  let radius;
  if (Array.isArray(input.radius) && input.radius.length === 4) {
    radius = input.radius.map((v) => Number.isFinite(v) ? Math.max(0, v) : 0);
  } else if (Number.isFinite(input.radius)) {
    radius = Math.max(0, input.radius);
  }
  const cornerK = input.cornerShape === "squircle" ? 2 : Number.isFinite(input.cornerK) ? Math.max(0.25, Math.min(4, input.cornerK)) : 1;
  const cv = input.cosm && input.cosm.values && typeof input.cosm.values === "object" ? input.cosm.values : null;
  const rawInt = input.intensity != null ? input.intensity : cv && cv.intensity != null ? cv.intensity : 0.5;
  const rawBleed = Number.isFinite(input.bleed) ? input.bleed : cv && Number.isFinite(Number(cv.bleed)) ? Number(cv.bleed) : 6;
  const out = {
    mood,
    intensity: clamp01(rawInt),
    accent: typeof input.accent === "string" && /^#[0-9a-fA-F]{6}$/.test(input.accent) ? input.accent : void 0,
    theme: input.theme === "light" ? "light" : "dark",
    reducedMotion: Boolean(input.reducedMotion),
    radius,
    cornerK,
    bleed: Math.max(2, Math.min(24, rawBleed))
  };
  const hue = input.hue ?? cv?.hue, tempo = input.tempo ?? cv?.tempo;
  if (hue != null && Number.isFinite(Number(hue))) out.hue = (Number(hue) % 360 + 360) % 360;
  if (tempo != null && Number.isFinite(Number(tempo))) out.tempo = Math.max(0.25, Math.min(4, Number(tempo)));
  if (cv) out.cosm = input.cosm;
  return out;
}
export function mountLockAura(canvas, initialState = {}, opts = {}) {
  if (!canvas) throw new Error("mountLockAura requires a <canvas> element");
  if (canvas.style) {
    canvas.style.pointerEvents = "none";
  }
  let raw = { ...initialState };
  let state = normalizeLockAuraState(raw);
  let destroyed = false;
  let measuredW = 0, measuredH = 0;
  let measuredRadii = [16, 16, 16, 16];
  let measuredBorders = [0, 0, 0, 0];
  let lastStyleKey = "";
  let cachedGeom = null;
  const target = opts.target || null;
  let mql = null, sysReduced = false;
  if (typeof matchMedia === "function") {
    try {
      mql = matchMedia("(prefers-reduced-motion: reduce)");
      sysReduced = !!(mql && mql.matches);
    } catch {
    }
  }
  const isReduced = () => !!(state.reducedMotion || sysReduced);
  const isHidden = () => typeof document !== "undefined" && document.hidden === true;
  function syncTarget() {
    const bleed = state.bleed;
    const isMobile = typeof innerWidth === "number" && innerWidth <= 768;
    const dpr = Math.min(isMobile ? 1.5 : 2, typeof devicePixelRatio === "number" && devicePixelRatio || 1);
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
      const rx2 = snap(bleed + bl / 2), ry2 = snap(bleed + bt / 2);
      const rw2 = Math.max(2, snap(measuredW - (bl + br) / 2));
      const rh2 = Math.max(2, snap(measuredH - (bt + bb) / 2));
      measuredRadii = normalizeRadii([
        Math.max(0, rawR[0] - (bt + bl) / 4),
        Math.max(0, rawR[1] - (bt + br) / 4),
        Math.max(0, rawR[2] - (bb + br) / 4),
        Math.max(0, rawR[3] - (bb + bl) / 4)
      ], rw2, rh2);
      const totalW = measuredW + bleed * 2, totalH = measuredH + bleed * 2;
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
    const rx = snap(pad + 0.5), ry = snap(pad + 0.5);
    const rw = Math.max(4, snap(cw - pad * 2 - 1)), rh = Math.max(4, snap(ch - pad * 2 - 1));
    const radii = normalizeRadii(state.radius ?? measuredRadii, rw, rh);
    cachedGeom = { w: cw, h: ch, rx, ry, rw, rh, radii, borders: measuredBorders, dpr };
    return cachedGeom;
  }
  let worker = null, workerUrl = null;
  let offscreenMode = false;
  if (opts.offscreen !== false && typeof canvas.transferControlToOffscreen === "function" && typeof Worker === "function" && typeof Blob === "function" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    try {
      const g0 = syncTarget();
      workerUrl = URL.createObjectURL(new Blob([buildWorkerSource()], { type: "application/javascript" }));
      const offscreen = canvas.transferControlToOffscreen();
      worker = new Worker(workerUrl);
      worker.postMessage({ t: "init", canvas: offscreen, geom: g0, state: { ...state, reducedMotion: isReduced() }, hidden: isHidden() }, [offscreen]);
      offscreenMode = true;
    } catch {
      if (worker) {
        try {
          worker.terminate();
        } catch {
        }
        worker = null;
      }
      if (workerUrl) {
        try {
          URL.revokeObjectURL(workerUrl);
        } catch {
        }
        workerUrl = null;
      }
      offscreenMode = false;
    }
  }
  let ctx = null, rafId = 0, lastT = 0, lastPaintAt = 0, minFrameMs = 1e3 / 60, goodSince = 0;
  const sim = {
    elapsed: 0,
    moodAge: 0,
    lastToolActive: -1,
    settled: false,
    forcePaint: true,
    dvd: { x: 0.32, y: 0.44, vx: 0.23, vy: 0.19, hits: 0, flare: 0 },
    embers: Array.from({ length: 14 }, (_, i) => ({ x: i * 0.6180339 % 1, y: i * 0.381966 % 1, vy: 0.015 + i % 5 * 6e-3, ph: i * 1.1 })),
    sparks: Array.from({ length: 18 }, (_, i) => ({ x: 0.15 + i * 0.37 % 0.7, vx: (i % 7 - 3) * 0.04, vy: 0.12 + i % 5 * 0.045, ph: i % 6 * 0.14 }))
  };
  function paintMain(dt) {
    if (!ctx) return;
    const g = cachedGeom || syncTarget();
    paintLockAuraFrame(ctx, g, { ...state, reducedMotion: isReduced() }, sim, dt, LOCK_AURA_PALETTE);
  }
  function tickMain(now) {
    if (destroyed || isHidden()) {
      rafId = 0;
      return;
    }
    if (!lastPaintAt || now - lastPaintAt >= minFrameMs - 2) {
      const dt = (lastT ? Math.min(0.05, Math.max(0, (now - lastT) / 1e3)) : 1 / 60) * (state.tempo || 1);
      lastT = now;
      lastPaintAt = now;
      sim.elapsed += dt;
      sim.moodAge += dt;
      let shouldPaint = true;
      if (!sim.forcePaint) {
        if (state.mood === "tool") {
          const act = Math.floor(sim.elapsed * 4.5) % 8;
          if (act === sim.lastToolActive) shouldPaint = false;
        } else if (sim.settled) {
          shouldPaint = false;
        }
      }
      if (shouldPaint) {
        sim.forcePaint = false;
        if (state.mood === "tool") sim.lastToolActive = Math.floor(sim.elapsed * 4.5) % 8;
        else sim.lastToolActive = -1;
        const t0 = typeof performance !== "undefined" ? performance.now() : 0;
        paintMain(dt);
        if (t0) {
          const dur = performance.now() - t0;
          if (dur > 7) {
            minFrameMs = 1e3 / 12;
            goodSince = 0;
          } else if (dur > 3.5) {
            minFrameMs = Math.max(minFrameMs, 1e3 / 20);
            goodSince = 0;
          } else if (dur < 2.2 && minFrameMs > 1e3 / 60) {
            if (!goodSince) goodSince = now;
            else if (now - goodSince >= 7500) {
              minFrameMs = minFrameMs > 1e3 / 20 ? 1e3 / 20 : minFrameMs > 1e3 / 30 ? 1e3 / 30 : 1e3 / 60;
              goodSince = now;
            }
          }
        }
        if (state.mood === "synced" && sim.moodAge >= 1.4 || state.mood === "warp" && sim.moodAge >= 1.2) {
          sim.settled = true;
        }
      }
    }
    if (!isReduced() && !sim.settled && typeof requestAnimationFrame === "function") rafId = requestAnimationFrame(tickMain);
    else rafId = 0;
  }
  function scheduleMain() {
    if (destroyed || isHidden() || offscreenMode) return;
    if (isReduced()) {
      paintMain(0);
      return;
    }
    if (!rafId && typeof requestAnimationFrame === "function") {
      lastT = 0;
      rafId = requestAnimationFrame(tickMain);
    }
  }
  if (!offscreenMode) {
    ctx = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
    if (!ctx) throw new Error("2D canvas context unavailable");
    scheduleMain();
  }
  let ro = null;
  const observeEl = target || canvas.parentElement || canvas;
  if (typeof ResizeObserver === "function" && observeEl) {
    try {
      ro = new ResizeObserver(() => {
        if (destroyed) return;
        const g = syncTarget();
        sim.forcePaint = true;
        if (worker) worker.postMessage({ t: "geom", geom: g });
        else paintMain(0);
      });
      ro.observe(observeEl);
    } catch {
    }
  }
  const onVis = () => {
    if (worker) {
      worker.postMessage({ t: "vis", hidden: isHidden() });
    } else if (isHidden()) {
      if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
      rafId = 0;
    } else {
      scheduleMain();
    }
  };
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", onVis);
  }
  const onMqlChange = (e) => {
    if (destroyed) return;
    sysReduced = !!(e ? e.matches : mql && mql.matches);
    sim.forcePaint = true;
    if (worker) {
      worker.postMessage({ t: "state", state: { ...state, reducedMotion: isReduced() } });
    } else if (isReduced()) {
      if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
      rafId = 0;
      paintMain(0);
    } else {
      sim.settled = false;
      scheduleMain();
    }
  };
  if (mql) {
    if (typeof mql.addEventListener === "function") mql.addEventListener("change", onMqlChange);
    else if (typeof mql.addListener === "function") mql.addListener(onMqlChange);
  }
  return {
    setState(patch = {}) {
      const prevMood = state.mood;
      if (patch.cornerK != null && patch.cornerShape == null) delete raw.cornerShape;
      raw = { ...raw, ...patch };
      state = normalizeLockAuraState(raw);
      if (state.mood !== prevMood) sim.moodAge = 0;
      sim.settled = false;
      sim.forcePaint = true;
      sim.lastToolActive = -1;
      cachedGeom = null;
      const g = syncTarget();
      if (worker) {
        worker.postMessage({ t: "geom", geom: g });
        worker.postMessage({ t: "state", state: { ...state, reducedMotion: isReduced() } });
      } else if (isReduced()) {
        if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
        rafId = 0;
        paintMain(0);
      } else {
        scheduleMain();
      }
    },
    syncTarget() {
      const g = syncTarget();
      if (worker) worker.postMessage({ t: "geom", geom: g });
      else paintMain(0);
      return g;
    },
    getState() {
      return { ...state, radii: [...measuredRadii], cornerHits: sim.dvd.hits, offscreen: offscreenMode };
    },
    destroy() {
      destroyed = true;
      if (worker) {
        try {
          worker.postMessage({ t: "stop" });
        } catch {
        }
        try {
          worker.terminate();
        } catch {
        }
        worker = null;
      }
      if (workerUrl) {
        try {
          URL.revokeObjectURL(workerUrl);
        } catch {
        }
        workerUrl = null;
      }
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
      if (mql) {
        if (typeof mql.removeEventListener === "function") mql.removeEventListener("change", onMqlChange);
        else if (typeof mql.removeListener === "function") mql.removeListener(onMqlChange);
      }
    }
  };
}
