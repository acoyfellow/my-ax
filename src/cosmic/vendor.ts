// Vendored verbatim from @acoyfellow/cosmic 0.1.0 (src/cosmic.js @ 24722a4, MIT, Jordan Coeyman):
// row(), col(), solveLayout(), drawTextWrap(), createCosmic(), createPromoter().
// Shipped to the browser as plain source text (never imported/bundled) so wrangler's esbuild
// keepNames/minify passes cannot rewrite it (no __name() injection in the browser).
// Regenerate: node scripts/vendor-cosmic.mjs (copies the six functions, strips `export`).
export const COSMIC_LIB_VERSION = "0.1.0";

export const COSMIC_LIB_FUNCTIONS = ["row","col","solveLayout","drawTextWrap","createCosmic","createPromoter"] as const;

export const COSMIC_LIB_SOURCE = String.raw`function row(props, ...children) {
  if (props && (props.type === 'row' || props.type === 'col' || props.type === 'box' || Array.isArray(props))) {
    children.unshift(props);
    props = {};
  }
  return { type: 'row', props: props || {}, children: children.flat().filter(Boolean) };
}

function col(props, ...children) {
  if (props && (props.type === 'row' || props.type === 'col' || props.type === 'box' || Array.isArray(props))) {
    children.unshift(props);
    props = {};
  }
  return { type: 'col', props: props || {}, children: children.flat().filter(Boolean) };
}

function solveLayout(root, box) {
  const rects = [];
  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
  function pad(p) {
    const v = p.pad;
    if (Array.isArray(v)) return { t: num(v[0], 0), r: num(v[1], 0), b: num(v[2], v[0] || 0), l: num(v[3], v[1] || 0) };
    const n = num(v, 0);
    return { t: n, r: n, b: n, l: n };
  }
  function measureH(node, w) {
    const p = node.props || node;
    if (typeof p.h === 'function') return num(p.h(w), 0);
    if (node.type === 'row' || node.type === 'col') {
      const dir = resolveDir(node, w);
      const pd = pad(p);
      const iw = Math.max(0, w - pd.l - pd.r);
      const gap = num(p.gap, 0);
      const kids = node.children || [];
      if (typeof p.h === 'number') return p.h;
      if (dir === 'col') {
        let s = 0;
        kids.forEach((k, i) => { s += measureH(k, crossW(k, iw)) + (i ? gap : 0); });
        return s + pd.t + pd.b;
      }
      const widths = mainSizes(kids, iw, gap, 'w');
      let m = 0;
      kids.forEach((k, i) => { m = Math.max(m, measureH(k, widths[i])); });
      return m + pd.t + pd.b;
    }
    return num(p.h, num(p.minH, 0));
  }
  function crossW(k, iw) {
    const p = k.props || k;
    return typeof p.w === 'number' ? Math.min(p.w, iw) : iw;
  }
  function resolveDir(node, w) {
    const p = node.props || {};
    if (node.type === 'row' && typeof p.stackBelow === 'number' && w < p.stackBelow) return 'col';
    return node.type === 'row' ? 'row' : 'col';
  }
  function mainSizes(kids, avail, gap, key) {
    const sizes = new Array(kids.length).fill(0);
    let fixed = 0;
    let grow = 0;
    kids.forEach((k, i) => {
      const p = k.props || k;
      if (typeof p[key] === 'number') { sizes[i] = p[key]; fixed += p[key]; }
      else grow += num(p.grow, 1);
    });
    const rest = Math.max(0, avail - fixed - gap * Math.max(0, kids.length - 1));
    kids.forEach((k, i) => {
      const p = k.props || k;
      if (typeof p[key] !== 'number') sizes[i] = grow ? (rest * num(p.grow, 1)) / grow : 0;
    });
    return sizes;
  }
  function place(node, x, y, w, h) {
    const p = node.props || node;
    const isBox = node.type !== 'row' && node.type !== 'col';
    const dir = isBox ? 'box' : resolveDir(node, w);
    rects.push({ id: p.id || null, x, y, w, h, node, dir });
    if (isBox) return;
    const pd = pad(p);
    const ix = x + pd.l;
    const iy = y + pd.t;
    const iw = Math.max(0, w - pd.l - pd.r);
    const ih = Math.max(0, h - pd.t - pd.b);
    const gap = num(p.gap, 0);
    const kids = node.children || [];
    if (dir === 'row') {
      const ws = mainSizes(kids, iw, gap, 'w');
      let cx = ix;
      kids.forEach((k, i) => {
        const kp = k.props || k;
        const kh = typeof kp.h === 'number' ? kp.h : (p.align === 'start' ? measureH(k, ws[i]) : ih);
        place(k, cx, iy, ws[i], kh);
        cx += ws[i] + gap;
      });
    } else {
      const hs = kids.map((k) => measureH(k, crossW(k, iw)));
      const g = kids.reduce((a, k) => a + num((k.props || k).grow, 0), 0);
      const extra = ih - hs.reduce((a, b) => a + b, 0) - gap * Math.max(0, kids.length - 1);
      if (g > 0 && extra > 0 && isFinite(extra)) {
        kids.forEach((k, i) => { const kp = k.props || k; if (typeof kp.h !== 'number') hs[i] += (extra * num(kp.grow, 0)) / g; });
      }
      let cy = iy;
      kids.forEach((k, i) => {
        const kw = crossW(k, iw);
        const off = p.align === 'center' ? (iw - kw) / 2 : 0;
        place(k, ix + off, cy, kw, hs[i]);
        cy += hs[i] + gap;
      });
    }
  }
  const w = num(box && box.w, 0);
  const h = box && typeof box.h === 'number' ? box.h : measureH(root, w);
  place(root, num(box && box.x, 0), num(box && box.y, 0), w, h);
  const height = rects.reduce((m, r) => Math.max(m, r.y + r.h), 0);
  return { rects, width: w, height, byId: Object.fromEntries(rects.filter((r) => r.id).map((r) => [r.id, r])) };
}

function drawTextWrap(ctx, text, x, y, maxW, lineH, opts) {
  const o = opts || {};
  const out = [];
  const paras = String(text == null ? '' : text).split('\n');
  for (const para of paras) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) { out.push(''); continue; }
    let line = '';
    for (const word of words) {
      const test = line ? line + ' ' + word : word;
      if (line && ctx.measureText(test).width > maxW) { out.push(line); line = word; }
      else line = test;
    }
    if (line) out.push(line);
  }
  const lines = o.maxLines && out.length > o.maxLines ? out.slice(0, o.maxLines) : out;
  let width = 0;
  lines.forEach((ln, i) => {
    width = Math.max(width, ctx.measureText(ln).width);
    if (o.draw !== false && ctx.fillText) ctx.fillText(ln, x, y + i * lineH);
  });
  return { lines, height: lines.length * lineH, width };
}

function createCosmic(canvas, options) {
  const o = options || {};
  const ctx = canvas.getContext('2d');
  const state = {
    w: 0, h: 0, dpr: 1, t: 0, dt: 0, pointer: { x: -1, y: -1, down: false }, regions: [], running: true,
    sleeping: false, autoSleep: typeof o.idle === 'function' && o.autoSleep !== false, idleFrames: 0, frames: 0, wakes: 0, sleeps: 0, wakeReason: 'boot',
  };
  const settle = Math.max(1, o.settleFrames || 3);
  let last = 0, raf = 0;
  const schedule = () => { if (!raf && state.running) raf = requestAnimationFrame(frame); };
  function wake(reason) {
    state.idleFrames = 0;
    if (state.sleeping) { state.sleeping = false; state.wakes++; state.wakeReason = String(reason || 'wake'); last = 0; }
    schedule();
    return true;
  }
  function resize() {
    const dpr = Math.min(3, (typeof devicePixelRatio === 'number' && devicePixelRatio) || 1);
    const r = canvas.getBoundingClientRect();
    state.w = r.width; state.h = r.height; state.dpr = dpr;
    canvas.width = Math.round(r.width * dpr);
    canvas.height = Math.round(r.height * dpr);
    if (o.onResize) o.onResize(state);
    wake('resize');
  }
  function hit(x, y) {
    for (let i = state.regions.length - 1; i >= 0; i--) {
      const g = state.regions[i];
      if (x >= g.x && x <= g.x + g.w && y >= g.y && y <= g.y + g.h) return g;
    }
    return null;
  }
  function frame(ts) {
    raf = 0;
    if (!state.running) return;
    state.dt = last ? Math.min(0.1, (ts - last) / 1000) : 0;
    last = ts; state.t = ts / 1000;
    if (state.autoSleep && !state.pointer.down && o.idle(state)) state.idleFrames++; else state.idleFrames = 0;
    if (state.idleFrames >= settle) { state.sleeping = true; state.sleeps++; }
    state.regions.length = 0;
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    o.render(ctx, state, api);
    state.frames++;
    canvas.style.cursor = hit(state.pointer.x, state.pointer.y) ? 'pointer' : 'default';
    if (!state.sleeping) schedule();
  }
  const pos = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  canvas.addEventListener('pointermove', (e) => { Object.assign(state.pointer, pos(e)); });
  canvas.addEventListener('pointerdown', (e) => { Object.assign(state.pointer, pos(e), { down: true }); wake('pointer'); });
  canvas.addEventListener('pointerup', (e) => {
    const p = pos(e); state.pointer.down = false;
    const g = hit(p.x, p.y);
    if (g && g.onTap) g.onTap(p, e);
    wake('tap');
  });
  canvas.addEventListener('pointercancel', () => { state.pointer.down = false; });
  const wakers = ['pointerdown', 'pointermove', 'wheel', 'keydown', 'touchstart', 'touchmove', 'scroll', 'focusin', 'input'];
  wakers.forEach((ev) => addEventListener(ev, () => wake(ev), { passive: true, capture: true }));
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (!document.hidden) wake('visible'); });
  const api = {
    ctx, state, resize, hit, wake,
    region(r) { state.regions.push(r); return r; },
    setAutoSleep(on) { state.autoSleep = !!on && typeof o.idle === 'function'; wake('mode'); return state.autoSleep; },
    stop() { state.running = false; },
  };
  addEventListener('resize', resize);
  resize();
  schedule();
  return api;
}

function createPromoter(opts) {
  const o = opts || {};
  const st = { active: null, transform: '', size: '', promotions: 0, demotions: 0, last: null };
  const el = (k) => (o.elements || {})[k] || null;
  function place(r, scrollY) {
    const e = el(st.active);
    if (!e || !r) return false;
    // same math as projectRect(); inlined so the function serializes standalone (bundlers may rename siblings)
    const tf = 'translate3d(' + (+r.x).toFixed(2) + 'px,' + (r.y - (scrollY || 0)).toFixed(2) + 'px,0)';
    if (tf !== st.transform) { e.style.transform = tf; st.transform = tf; }
    const size = Math.round(r.w) + 'x' + Math.round(r.h);
    if (size !== st.size) { e.style.width = Math.round(r.w) + 'px'; e.style.height = Math.round(r.h) + 'px'; st.size = size; }
    return true;
  }
  function promote(key, r, scrollY) {
    const e = el(key);
    if (!e || !r) return null;
    if (st.active === key) { place(r, scrollY); return e; }
    if (st.active) demote('switch');
    const v = o.read ? o.read(key) : '';
    e.value = v == null ? '' : String(v);
    st.active = key; st.transform = ''; st.size = ''; st.promotions++;
    place(r, scrollY);
    if (e.classList) e.classList.add('on');
    e.style.visibility = 'visible';
    if (o.onPromote) o.onPromote(key, e);
    if (e.focus) { try { e.focus({ preventScroll: true }); } catch (err) { e.focus(); } }
    return e;
  }
  function sync() {
    const e = el(st.active);
    if (!e) return null;
    if (o.write) o.write(st.active, e.value);
    return e.value;
  }
  function demote(reason) {
    if (!st.active) return null;
    const key = st.active, e = el(key);
    sync();
    st.active = null; st.demotions++; st.transform = ''; st.size = '';
    st.last = { key, value: e ? e.value : '', reason: String(reason || 'demote') };
    if (e) {
      if (e.classList) e.classList.remove('on');
      e.style.visibility = 'hidden';
      e.style.transform = 'translate3d(-9999px,0,0)';
      if (typeof document !== 'undefined' && document.activeElement === e && e.blur) e.blur();
    }
    if (o.onDemote) o.onDemote(key, st.last.reason);
    return st.last;
  }
  return { state: st, promote, demote, place, sync, get active() { return st.active; } };
}
`;
