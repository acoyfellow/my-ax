// my-ax · cosmic OS 0.1 client shell, shipped as plain source text inside GET /cosmic.
// Kept as a raw string (not bundled) so the browser receives exactly this code. No backticks or
// template placeholders may appear below; src/routes/cosmic.test.ts parses it with node:vm.
export const COSMIC_APP_SOURCE = String.raw`// my-ax · cosmic OS 0.1 — client shell. Everything below is drawn on one <canvas> by cosmic's
// row()/col()/solveLayout(); the only DOM control is the composer <textarea>, promoted on focus.
var VERSION = '0.1';
var BOOT = (function () {
  try { return JSON.parse(document.getElementById('cosmic-boot').textContent || '{}'); } catch (e) { return {}; }
})();
var PALETTES = {
  dark: { bg: '#141312', panel: '#1c1a18', panel2: '#24211e', line: '#2f2b27', fg: '#faf9f7', mut: '#a39e97', dim: '#6f6a63', sig: '#f38020', sigSoft: 'rgba(243,128,32,0.14)', good: '#3fb950', bad: '#f85149', field: '#1c1a18' },
  light: { bg: '#faf9f7', panel: '#ffffff', panel2: '#f3f0ec', line: '#e6e1da', fg: '#141312', mut: '#6b655e', dim: '#a19a91', sig: '#f38020', sigSoft: 'rgba(243,128,32,0.12)', good: '#1a7f37', bad: '#cf222e', field: '#ffffff' }
};
var VIEWS = ['CHAT', 'FLEET', 'DESK', 'BOARD'];
var SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
var MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

function readTheme() {
  try { var t = localStorage.getItem('cosmic.theme'); if (t === 'light' || t === 'dark') return t; } catch (e) {}
  return BOOT.theme === 'light' ? 'light' : 'dark';
}
function initialView() {
  var v = (new URLSearchParams(location.search).get('view') || '').toUpperCase();
  return VIEWS.indexOf(v) >= 0 ? v : 'CHAT';
}

var S = {
  version: VERSION, view: initialView(), theme: readTheme(),
  sessions: [], sel: new URLSearchParams(location.search).get('session') || null,
  entries: [], entriesFor: null, desk: null, jobs: [], engine: {}, live: {},
  draft: '', sending: false, lastSend: null, deskFocus: null,
  chatScroll: 0, listScroll: 0, deskScroll: 0,
  errors: {}, fetches: 0, failures: 0, lastSync: 0, dirty: true,
  hover: null, dragged: false, kb: 0, layoutIds: [], regionCount: 0, fillText: 0
};
var P = PALETTES[S.theme];
var measureCache = new Map();
var scrollAreas = [];

// ── data ──────────────────────────────────────────────────────────────────────
function api(path, init) {
  S.fetches++;
  var opts = init || {};
  opts.credentials = 'same-origin';
  opts.headers = Object.assign({ accept: 'application/json' }, opts.headers || {});
  return fetch(path, opts).then(function (res) {
    return res.json().catch(function () { return null; }).then(function (body) {
      if (res.status === 401) { S.errors.auth = 'Cloudflare Access session expired. Reload to sign in again.'; }
      if (!res.ok || !body || body.ok === false) {
        var msg = (body && body.error && (body.error.message || body.error.tag || body.error.code)) || ('HTTP ' + res.status);
        throw new Error(msg);
      }
      return body.result;
    });
  }).catch(function (err) { S.failures++; throw err; });
}
function touch() { S.dirty = true; if (app) app.wake('data'); syncAria(); }
function fail(key) { return function (err) { S.errors[key] = String(err && err.message || err); touch(); }; }

function loadSessions() {
  return api('/api/sessions?limit=60').then(function (r) {
    S.sessions = (r && r.sessions) || [];
    delete S.errors.sessions;
    S.lastSync = Date.now();
    if (!S.sel || !S.sessions.some(function (s) { return s.id === S.sel; })) {
      if (!S.sel && S.sessions[0]) S.sel = S.sessions[0].id;
    }
    rebuildFleet();
    touch();
    if (S.sel && S.entriesFor !== S.sel) loadEntries(S.sel);
  }, fail('sessions'));
}
function loadEntries(id) {
  if (!id) return Promise.resolve();
  return api('/api/sessions/' + encodeURIComponent(id) + '/entries?order=desc&limit=80').then(function (r) {
    if (S.sel !== id) return;
    var pending = S.entries.filter(function (e) { return e.pending; });
    var next = (r && r.entries) || [];
    if (pending.length) {
      var have = next.some(function (e) { return e.role === 'user' && pending.some(function (p) { return p.content === e.content; }); });
      if (!have) next = next.concat(pending);
    }
    if (S.entriesFor !== id) S.chatScroll = 0;
    S.entries = next; S.entriesFor = id;
    delete S.errors.entries;
    touch();
  }, fail('entries'));
}
function loadDesk() {
  return api('/api/desk').then(function (r) { S.desk = r || { cards: [] }; delete S.errors.desk; touch(); }, fail('desk'));
}
function loadJobs() {
  return api('/api/jobs').then(function (r) { S.jobs = (r && r.jobs) || []; delete S.errors.jobs; rebuildFleet(); touch(); }, fail('jobs'));
}
function loadBoard(id) {
  if (!id) return Promise.resolve();
  return api('/api/sessions/' + encodeURIComponent(id) + '/engine').then(function (r) {
    S.engine[id] = (r && r.engine) || 'think';
    touch();
    if (S.engine[id] !== 'pi') return;
    return api('/api/pi/chats/' + encodeURIComponent(id)).then(function (live) {
      S.live[id] = { busy: !!(live && live.busy), sandboxId: (live && live.sandboxId) || null, entries: Array.isArray(live && live.entries) ? live.entries.length : null, at: Date.now() };
      delete S.errors.board;
      touch();
    });
  }).catch(fail('board'));
}
function selectSession(id, view) {
  if (promoter.active) promoter.demote('select');
  S.sel = id; S.entries = []; S.entriesFor = null; S.chatScroll = 0;
  if (view) S.view = view;
  try { var u = new URL(location.href); u.searchParams.set('session', id); u.searchParams.set('view', S.view.toLowerCase()); history.replaceState(null, '', u); } catch (e) {}
  loadEntries(id);
  if (S.view === 'BOARD') loadBoard(id);
  touch();
}
function navigate(view) {
  view = String(view || '').toUpperCase();
  if (VIEWS.indexOf(view) < 0) return false;
  if (promoter.active) promoter.demote('view');
  S.view = view; S.deskFocus = null;
  try { var u = new URL(location.href); u.searchParams.set('view', view.toLowerCase()); history.replaceState(null, '', u); } catch (e) {}
  if (view === 'DESK') loadDesk();
  if (view === 'FLEET') loadJobs();
  if (view === 'BOARD') loadBoard(S.sel);
  touch();
  return true;
}
function setTheme(t) {
  S.theme = t === 'light' ? 'light' : 'dark';
  P = PALETTES[S.theme];
  document.documentElement.setAttribute('data-theme', S.theme);
  try { localStorage.setItem('cosmic.theme', S.theme); } catch (e) {}
  touch();
  return S.theme;
}
function send(text) {
  var content = String(text == null ? S.draft : text).trim();
  var id = S.sel;
  if (!content || !id || S.sending) return Promise.resolve(false);
  S.sending = true;
  var clientMsgId = 'cosmic:' + (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()));
  S.entries = S.entries.concat([{ id: clientMsgId, role: 'user', content: content, createdAt: new Date().toISOString(), pending: true }]);
  S.chatScroll = 0; S.draft = '';
  composerEl.value = '';
  touch();
  return api('/api/sessions/' + encodeURIComponent(id) + '/inject', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content: content, clientMsgId: clientMsgId })
  }).then(function () {
    S.lastSend = { sessionId: id, clientMsgId: clientMsgId, ok: true, at: new Date().toISOString() };
    delete S.errors.send;
    pollAfterSend(id, 0);
    return true;
  }, function (err) {
    S.lastSend = { sessionId: id, clientMsgId: clientMsgId, ok: false, error: String(err && err.message || err), at: new Date().toISOString() };
    S.errors.send = 'send failed: ' + S.lastSend.error;
    S.entries = S.entries.filter(function (e) { return e.id !== clientMsgId; });
    S.draft = content;
    return false;
  }).then(function (ok) { S.sending = false; touch(); return ok; });
}
function pollAfterSend(id, n) {
  if (n > 30 || S.sel !== id) return;
  setTimeout(function () { loadEntries(id).then(function () { pollAfterSend(id, n + 1); }); }, n < 5 ? 1500 : 3000);
}

// ── fleet constellation: flat Float32Array SoA ───────────────────────────────
var FLEET_MAX = 128;
var F = {
  n: 0,
  ang: new Float32Array(FLEET_MAX), rad: new Float32Array(FLEET_MAX), spd: new Float32Array(FLEET_MAX),
  size: new Float32Array(FLEET_MAX), heat: new Float32Array(FLEET_MAX), kind: new Float32Array(FLEET_MAX),
  x: new Float32Array(FLEET_MAX), y: new Float32Array(FLEET_MAX), meta: []
};
function parseTs(v) {
  if (!v) return 0;
  var s = String(v);
  if (/^\d{4}-\d\d-\d\d \d/.test(s)) s = s.replace(' ', 'T');
  if (!/[zZ]|[+-]\d\d:?\d\d$/.test(s)) s += 'Z';
  var t = Date.parse(s);
  return isFinite(t) ? t : 0;
}
function rel(v) {
  var t = typeof v === 'number' ? v : parseTs(v);
  if (!t) return '';
  var s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return Math.round(s) + 's ago';
  if (s < 3600) return Math.round(s / 60) + 'm ago';
  if (s < 86400) return Math.round(s / 3600) + 'h ago';
  return Math.round(s / 86400) + 'd ago';
}
function hash(str) { var h = 2166136261; for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967295; }
function rebuildFleet() {
  var now = Date.now(), n = 0, meta = [];
  S.sessions.slice(0, 96).forEach(function (s) {
    var age = (now - parseTs(s.updated_at)) / 3600000;
    var ring = age < 1 ? 0.34 : age < 24 ? 0.56 : age < 24 * 7 ? 0.76 : 0.92;
    var h = hash(String(s.id));
    F.ang[n] = h * Math.PI * 2;
    F.rad[n] = ring + (h - 0.5) * 0.06;
    F.spd[n] = (0.05 + (1 - ring) * 0.22) * (h > 0.5 ? 1 : 0.8);
    F.size[n] = s.pinned ? 7 : age < 1 ? 6 : 4;
    F.heat[n] = Math.max(0, 1 - age / 24);
    F.kind[n] = 0;
    meta[n] = { type: 'session', id: s.id, name: s.name || 'untitled', sub: (s.engine || 'think') + ' · ' + rel(s.updated_at), sessionId: s.id };
    n++;
  });
  (S.jobs || []).slice(0, FLEET_MAX - n).forEach(function (j) {
    var id = String(j.id || j.name || n);
    var h = hash('job:' + id);
    var active = String(j.status || '').toLowerCase() === 'active';
    F.ang[n] = h * Math.PI * 2;
    F.rad[n] = 1.06 + (h - 0.5) * 0.04;
    F.spd[n] = active ? -0.07 : -0.02;
    F.size[n] = active ? 6 : 4;
    F.heat[n] = active ? 1 : 0.15;
    F.kind[n] = 1;
    meta[n] = { type: 'job', id: id, name: j.name || 'job', sub: (j.status || '') + (j.cadence_secs || j.cadenceSecs ? ' · every ' + (j.cadence_secs || j.cadenceSecs) + 's' : ''), sessionId: j.session_id || j.sessionId || null };
    n++;
  });
  F.n = n; F.meta = meta;
}
function stepFleet(dt) {
  for (var i = 0; i < F.n; i++) F.ang[i] += F.spd[i] * dt;
}

// ── composer: instant native DOM promotion ────────────────────────────────────
var composerEl = document.getElementById('composer');
var promoter = createPromoter({
  elements: { composer: composerEl },
  read: function () { return S.draft; },
  write: function (k, v) { S.draft = v; },
  onDemote: function () { touch(); }
});
composerEl.addEventListener('input', function () { S.draft = composerEl.value; S.dirty = true; });
composerEl.addEventListener('blur', function () { setTimeout(function () { if (document.activeElement !== composerEl) promoter.demote('blur'); }, 0); });
composerEl.addEventListener('keydown', function (e) {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); promoter.sync(); send(); }
  else if (e.key === 'Escape') { promoter.demote('escape'); }
});

// ── drawing helpers ──────────────────────────────────────────────────────────
function font(px, weight, mono) { return (weight || 400) + ' ' + px + 'px ' + (mono ? MONO : SANS); }
function rr(ctx, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function panel(ctx, r, fill, stroke) {
  rr(ctx, r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1, 12);
  ctx.fillStyle = fill || P.panel; ctx.fill();
  ctx.strokeStyle = stroke || P.line; ctx.lineWidth = 1; ctx.stroke();
}
function text(ctx, s, x, y, opts) {
  var o = opts || {};
  ctx.font = font(o.size || 13, o.weight, o.mono);
  ctx.fillStyle = o.color || P.fg;
  ctx.textAlign = o.align || 'left';
  ctx.textBaseline = o.base || 'alphabetic';
  var str = String(s == null ? '' : s);
  if (o.maxW) str = ellipsize(ctx, str, o.maxW);
  ctx.fillText(str, x, y);
  S.fillText++;
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
}
function ellipsize(ctx, s, maxW) {
  if (maxW <= 0) return '';
  if (ctx.measureText(s).width <= maxW) return s;
  var lo = 0, hi = s.length;
  while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (ctx.measureText(s.slice(0, mid) + '…').width <= maxW) lo = mid; else hi = mid - 1; }
  return s.slice(0, lo) + '…';
}
function button(ctx, apiRef, r, label, onTap, opts) {
  var o = opts || {};
  var hot = S.hover && hit(S.hover, r);
  rr(ctx, r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1, o.radius == null ? 8 : o.radius);
  ctx.fillStyle = o.active ? P.sig : hot ? P.sigSoft : (o.fill || P.panel2); ctx.fill();
  ctx.strokeStyle = o.active ? P.sig : hot ? P.sig : P.line; ctx.stroke();
  text(ctx, label, r.x + r.w / 2, r.y + r.h / 2 + 1, { size: o.size || 11, weight: 600, mono: o.mono !== false, align: 'center', base: 'middle', color: o.active ? '#141312' : P.fg, maxW: r.w - 10 });
  apiRef.region({ x: r.x, y: r.y, w: r.w, h: r.h, onTap: function () { if (!S.dragged) onTap(); } });
}
function hit(p, r) { return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h; }
function clip(ctx, r, fn) { ctx.save(); ctx.beginPath(); ctx.rect(r.x, r.y, r.w, r.h); ctx.clip(); fn(); ctx.restore(); }
function safeHref(h) {
  if (typeof h !== 'string' || !h) return null;
  if (h.charAt(0) === '/' && h.charAt(1) !== '/') return h;
  try { var u = new URL(h); return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null; } catch (e) { return null; }
}
function go(h) {
  var safe = safeHref(h);
  if (!safe) return;
  if (safe.charAt(0) === '/') location.href = safe; else window.open(safe, '_blank', 'noopener,noreferrer');
}
function selected() { for (var i = 0; i < S.sessions.length; i++) if (S.sessions[i].id === S.sel) return S.sessions[i]; return null; }

// ── layout (cosmic row/col/solveLayout) ─────────────────────────────────────
function shellTree(w, h) {
  var narrow = w < 760;
  return col({ pad: [12, 14, 10, 14], gap: 10, h: h },
    row({ h: 40, gap: 8 }, { id: 'brand', grow: 1 }, { id: 'tabs', w: Math.min(narrow ? w - 28 - 48 - 90 : 380, 380) }, { id: 'theme', w: 40 }),
    viewTree(narrow),
    { id: 'status', h: 20 }
  );
}
function viewTree(narrow) {
  if (S.view === 'CHAT') {
    var thread = col({ id: 'thread', grow: 1, gap: 8 }, { id: 'header', h: 40 }, { id: 'messages', grow: 1 },
      row({ id: 'composerRow', h: 54, gap: 8 }, { id: 'composerField', grow: 1 }, { id: 'composerSend', w: 72 }));
    if (narrow) return col({ id: 'body', grow: 1, gap: 8 }, { id: 'list', h: 64 }, thread);
    return row({ id: 'body', grow: 1, gap: 12 }, { id: 'list', w: 300 }, thread);
  }
  if (S.view === 'FLEET') {
    if (narrow) return col({ id: 'body', grow: 1, gap: 8 }, { id: 'orbit', grow: 1 }, { id: 'fleetSide', h: 120 });
    return row({ id: 'body', grow: 1, gap: 12 }, { id: 'orbit', grow: 1 }, { id: 'fleetSide', w: 300 });
  }
  if (S.view === 'DESK') return col({ id: 'body', grow: 1, gap: 8 }, { id: 'deskHead', h: 40 }, { id: 'desk', grow: 1 });
  if (narrow) return col({ id: 'body', grow: 1, gap: 10 }, { id: 'boardMain', grow: 1 }, { id: 'boardSide', h: 220 });
  return row({ id: 'body', grow: 1, gap: 12 }, { id: 'boardMain', grow: 2 }, { id: 'boardSide', grow: 1 });
}

// ── views ────────────────────────────────────────────────────────────────────
function drawChrome(ctx, L, a, st) {
  var b = L.byId.brand;
  ctx.fillStyle = P.sig; ctx.beginPath(); ctx.arc(b.x + 10, b.y + 20, 6 + Math.sin(st.t * 2) * 0.6, 0, Math.PI * 2); ctx.fill();
  text(ctx, 'my-ax · cosmic OS ' + VERSION, b.x + 24, b.y + 18, { size: 14, weight: 700, maxW: b.w - 28 });
  text(ctx, BOOT.email || '', b.x + 24, b.y + 34, { size: 10, mono: true, color: P.mut, maxW: b.w - 28 });
  var t = L.byId.tabs;
  var tl = solveLayout(row({ gap: 4 }, VIEWS.map(function (v) { return { id: v }; })), { x: t.x, y: t.y + 4, w: t.w, h: 32 });
  VIEWS.forEach(function (v) { button(ctx, a, tl.byId[v], v, function () { navigate(v); }, { active: S.view === v }); });
  var th = L.byId.theme;
  button(ctx, a, { x: th.x, y: th.y + 4, w: 40, h: 32 }, S.theme === 'dark' ? '☾' : '☀', function () { setTheme(S.theme === 'dark' ? 'light' : 'dark'); }, { size: 15, mono: false });
  var s = L.byId.status;
  var err = S.errors.auth || S.errors.send || S.errors.sessions || S.errors.entries || S.errors.desk || S.errors.board;
  var fps = st.dt ? Math.round(1 / st.dt) : 0;
  var line = (S.sleepingNote ? 'IDLE' : 'ACTIVE · ' + fps + ' FPS') + ' · ' + L.rects.length + ' nodes · ' + S.sessions.length + ' chats · sync ' + (S.lastSync ? rel(S.lastSync) : '…');
  text(ctx, err ? '⚠ ' + err : line, s.x, s.y + 14, { size: 10, mono: true, color: err ? P.bad : P.dim, maxW: s.w - 70 });
  a.region({ x: s.x + s.w - 64, y: s.y, w: 64, h: s.h, onTap: function () { location.href = '/'; } });
  text(ctx, '← my-ax /', s.x + s.w, s.y + 14, { size: 10, mono: true, color: P.sig, align: 'right' });
}

function drawList(ctx, r, a, narrow) {
  panel(ctx, r);
  if (narrow) {
    var x = r.x + 8 - S.listScroll;
    clip(ctx, r, function () {
      S.sessions.forEach(function (s) {
        ctx.font = font(12, 600);
        var w = Math.min(200, ctx.measureText(s.name || 'untitled').width + 26);
        var cr = { x: x, y: r.y + 14, w: w, h: 36 };
        if (cr.x + cr.w > r.x && cr.x < r.x + r.w) button(ctx, a, cr, s.name || 'untitled', function () { selectSession(s.id); }, { active: s.id === S.sel, mono: false, size: 12 });
        x += w + 6;
      });
    });
    scrollAreas.push({ r: r, key: 'listScroll', axis: 'x', max: Math.max(0, x + S.listScroll - r.x - r.w + 8) });
    return;
  }
  text(ctx, 'CONVERSATIONS', r.x + 14, r.y + 22, { size: 10, mono: true, weight: 600, color: P.mut });
  text(ctx, String(S.sessions.length), r.x + r.w - 14, r.y + 22, { size: 10, mono: true, color: P.dim, align: 'right' });
  var area = { x: r.x + 6, y: r.y + 32, w: r.w - 12, h: r.h - 38 };
  var rowH = 50, total = S.sessions.length * rowH;
  S.listScroll = Math.max(0, Math.min(S.listScroll, Math.max(0, total - area.h)));
  clip(ctx, area, function () {
    S.sessions.forEach(function (s, i) {
      var y = area.y + i * rowH - S.listScroll;
      if (y + rowH < area.y || y > area.y + area.h) return;
      var cr = { x: area.x, y: y, w: area.w, h: rowH - 4 };
      var on = s.id === S.sel, hot = S.hover && hit(S.hover, cr) && hit(S.hover, area);
      if (on || hot) { rr(ctx, cr.x, cr.y, cr.w, cr.h, 8); ctx.fillStyle = on ? P.sigSoft : P.panel2; ctx.fill(); }
      if (on) { ctx.fillStyle = P.sig; ctx.fillRect(cr.x, cr.y + 8, 3, cr.h - 16); }
      text(ctx, (s.pinned ? '◆ ' : '') + (s.name || 'untitled'), cr.x + 12, cr.y + 19, { size: 13, weight: on ? 600 : 500, maxW: cr.w - 24 });
      text(ctx, (s.engine || 'think') + ' · ' + (s.status || '') + ' · ' + rel(s.updated_at), cr.x + 12, cr.y + 36, { size: 10, mono: true, color: P.mut, maxW: cr.w - 24 });
      a.region({ x: cr.x, y: Math.max(cr.y, area.y), w: cr.w, h: Math.min(cr.h, area.y + area.h - cr.y), onTap: function () { if (!S.dragged) selectSession(s.id); } });
    });
    if (!S.sessions.length) text(ctx, S.errors.sessions ? 'could not load conversations' : 'loading conversations…', area.x + 8, area.y + 20, { size: 12, color: P.mut });
  });
  scrollAreas.push({ r: area, key: 'listScroll', axis: 'y', max: Math.max(0, total - area.h) });
}

function entryStyle(e) {
  var role = String(e.role || '');
  if (role === 'user') return { who: 'you', color: P.fg, fill: P.sigSoft, right: true, mono: false, size: 14, maxLines: 40 };
  if (role === 'assistant') return { who: 'agent', color: P.fg, fill: P.panel2, right: false, mono: false, size: 14, maxLines: 60 };
  return { who: role + (e.tool ? ' · ' + e.tool : ''), color: e.isError ? P.bad : P.mut, fill: null, right: false, mono: true, size: 11, maxLines: 3 };
}
function measureEntry(ctx, e, maxW) {
  var st = entryStyle(e);
  var key = e.id + '|' + Math.round(maxW) + '|' + (e.content || '').length + '|' + S.theme;
  var m = measureCache.get(key);
  if (m) return m;
  ctx.font = font(st.size, 400, st.mono);
  var body = String(e.content || '').replace(/\r/g, '');
  if (!st.fill) body = body.replace(/\s+/g, ' ').slice(0, 400);
  var lay = drawTextWrap(ctx, body || (st.fill ? '…' : '(no output)'), 0, 0, maxW, st.size * 1.45, { draw: false, maxLines: st.maxLines });
  m = { st: st, lines: lay.lines, w: lay.width, h: lay.height + (st.fill ? 34 : 22) };
  if (measureCache.size > 2000) measureCache.clear();
  measureCache.set(key, m);
  return m;
}
function drawThread(ctx, L, a) {
  var s = selected();
  var hd = L.byId.header;
  text(ctx, s ? s.name || 'untitled' : 'no conversation selected', hd.x + 2, hd.y + 18, { size: 16, weight: 700, maxW: hd.w - 120 });
  text(ctx, s ? (s.engine || 'think') + ' · ' + s.id.slice(0, 8) + ' · ' + S.entries.length + ' entries · updated ' + rel(s.updated_at) : '', hd.x + 2, hd.y + 35, { size: 10, mono: true, color: P.mut, maxW: hd.w - 120 });
  if (s) button(ctx, a, { x: hd.x + hd.w - 108, y: hd.y + 6, w: 108, h: 28 }, 'OPEN IN / ↗', function () { location.href = '/?session=' + encodeURIComponent(s.id); });

  var m = L.byId.messages;
  panel(ctx, m, P.bg);
  var inner = { x: m.x + 12, y: m.y + 8, w: m.w - 24, h: m.h - 16 };
  var maxW = Math.min(720, inner.w * 0.82);
  var items = S.entries.map(function (e) { return { e: e, m: measureEntry(ctx, e, maxW - 24) }; });
  var total = items.reduce(function (acc, it) { return acc + it.m.h + 8; }, 0);
  S.chatScroll = Math.max(0, Math.min(S.chatScroll, Math.max(0, total - inner.h)));
  clip(ctx, inner, function () {
    var y = inner.y + inner.h + S.chatScroll;
    for (var i = items.length - 1; i >= 0; i--) {
      var it = items[i], mm = it.m, st = mm.st;
      y -= mm.h + 8;
      if (y > inner.y + inner.h) continue;
      if (y + mm.h < inner.y) break;
      var bw = st.fill ? Math.max(120, mm.w + 24) : inner.w;
      var bx = st.right ? inner.x + inner.w - bw : inner.x;
      if (st.fill) { rr(ctx, bx, y, bw, mm.h, 12); ctx.fillStyle = st.fill; ctx.fill(); if (st.right) { ctx.strokeStyle = 'rgba(243,128,32,0.35)'; ctx.stroke(); } }
      text(ctx, st.who + (it.e.pending ? ' · sending…' : it.e.createdAt ? ' · ' + rel(it.e.createdAt) : ''), bx + (st.fill ? 12 : 0), y + (st.fill ? 17 : 12), { size: 9, mono: true, weight: 600, color: st.right ? P.sig : P.dim, maxW: bw - 24 });
      ctx.font = font(st.size, 400, st.mono); ctx.fillStyle = st.color;
      var lh = st.size * 1.45, ty = y + (st.fill ? 34 : 24) + st.size * 0.1;
      for (var k = 0; k < mm.lines.length; k++) {
        var ly = ty + k * lh;
        if (ly < inner.y - lh || ly > inner.y + inner.h + lh) continue;
        ctx.fillText(mm.lines[k], bx + (st.fill ? 12 : 0), ly); S.fillText++;
      }
    }
    if (!items.length) text(ctx, S.errors.entries ? 'could not load messages: ' + S.errors.entries : s ? 'loading messages…' : 'pick a conversation', inner.x + 4, inner.y + 22, { size: 13, color: P.mut, maxW: inner.w - 8 });
  });
  scrollAreas.push({ r: inner, key: 'chatScroll', axis: 'y', invert: true, max: Math.max(0, total - inner.h) });

  var f = L.byId.composerField;
  var promoted = promoter.active === 'composer';
  rr(ctx, f.x + 0.5, f.y + 0.5, f.w - 1, f.h - 1, 10);
  ctx.fillStyle = P.field; ctx.fill(); ctx.strokeStyle = promoted ? P.sig : P.line; ctx.stroke();
  if (promoted) promoter.place({ x: f.x, y: f.y, w: f.w, h: f.h }, 0);
  else {
    var label = S.draft ? S.draft.replace(/\s+/g, ' ') : s ? 'Message ' + (s.name || 'this chat') + '…' : 'Select a conversation to send';
    text(ctx, label, f.x + 13, f.y + f.h / 2 + 5, { size: 15, color: S.draft ? P.fg : P.dim, maxW: f.w - 26 });
    a.region({ x: f.x, y: f.y, w: f.w, h: f.h, onTap: function () { if (S.sel) promoter.promote('composer', { x: f.x, y: f.y, w: f.w, h: f.h }, 0); } });
  }
  button(ctx, a, L.byId.composerSend, S.sending ? '…' : 'SEND ↵', function () { if (promoter.active) promoter.sync(); send(); }, { active: !!(S.draft && S.draft.trim()) && !S.sending });
}

function drawFleet(ctx, L, a, st) {
  var r = L.byId.orbit;
  panel(ctx, r, P.bg);
  stepFleet(st.dt);
  var cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  var R = Math.min(r.w / 2 - 30, (r.h / 2 - 24) / 0.62);
  clip(ctx, r, function () {
    ctx.setLineDash([3, 6]); ctx.lineDashOffset = -st.t * 12;
    [0.34, 0.56, 0.76, 0.92, 1.06].forEach(function (k, i) {
      ctx.beginPath(); ctx.ellipse(cx, cy, R * k, R * k * 0.62, 0, 0, Math.PI * 2);
      ctx.strokeStyle = i === 4 ? 'rgba(243,128,32,0.35)' : P.line; ctx.lineWidth = 1; ctx.stroke();
    });
    ctx.setLineDash([]);
    ctx.fillStyle = P.sig; ctx.beginPath(); ctx.arc(cx, cy, 10 + Math.sin(st.t * 1.7) * 1.5, 0, Math.PI * 2); ctx.fill();
    text(ctx, 'my-ax', cx, cy + 28, { size: 11, mono: true, weight: 700, align: 'center', color: P.fg });
    var near = -1, nd = 196;
    for (var i = 0; i < F.n; i++) {
      F.x[i] = cx + Math.cos(F.ang[i]) * R * F.rad[i];
      F.y[i] = cy + Math.sin(F.ang[i]) * R * F.rad[i] * 0.62;
      if (S.hover) { var dx = S.hover.x - F.x[i], dy = S.hover.y - F.y[i], d = dx * dx + dy * dy; if (d < nd) { nd = d; near = i; } }
    }
    for (var j = 0; j < F.n; j++) {
      var on = F.meta[j] && F.meta[j].sessionId && F.meta[j].sessionId === S.sel;
      var sz = F.size[j] * (j === near ? 1.5 : 1);
      if (F.heat[j] > 0.3 || on) {
        ctx.strokeStyle = on ? P.sig : 'rgba(243,128,32,' + (0.15 + F.heat[j] * 0.25).toFixed(3) + ')';
        ctx.setLineDash([2, 5]); ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(F.x[j], F.y[j]); ctx.stroke(); ctx.setLineDash([]);
      }
      ctx.fillStyle = on || F.heat[j] > 0.5 ? P.sig : F.kind[j] === 1 ? P.mut : P.fg;
      if (F.kind[j] === 1) ctx.fillRect(F.x[j] - sz, F.y[j] - sz, sz * 2, sz * 2);
      else { ctx.beginPath(); ctx.arc(F.x[j], F.y[j], sz, 0, Math.PI * 2); ctx.fill(); }
      (function (idx) {
        a.region({ x: F.x[idx] - 12, y: F.y[idx] - 12, w: 24, h: 24, onTap: function () { var mt = F.meta[idx]; if (mt && mt.sessionId) selectSession(mt.sessionId, 'CHAT'); } });
      })(j);
    }
    if (near >= 0 && F.meta[near]) {
      var mt = F.meta[near];
      ctx.font = font(12, 600);
      var tw = Math.max(ctx.measureText(mt.name).width, 120) + 20;
      var bx = Math.min(F.x[near] + 14, r.x + r.w - tw - 6), by = Math.max(F.y[near] - 46, r.y + 6);
      rr(ctx, bx, by, tw, 40, 8); ctx.fillStyle = P.panel; ctx.fill(); ctx.strokeStyle = P.sig; ctx.stroke();
      text(ctx, mt.name, bx + 10, by + 17, { size: 12, weight: 600, maxW: tw - 20 });
      text(ctx, mt.type + ' · ' + mt.sub + (mt.sessionId ? ' · tap to open' : ''), bx + 10, by + 32, { size: 9, mono: true, color: P.mut, maxW: tw - 20 });
    }
    if (!F.n) text(ctx, 'loading constellation…', cx, cy + 60, { size: 12, color: P.mut, align: 'center' });
  });
  var side = L.byId.fleetSide;
  panel(ctx, side);
  var sessions = F.meta.filter(function (m) { return m && m.type === 'session'; }).length;
  var jobs = F.meta.filter(function (m) { return m && m.type === 'job'; }).length;
  var hot = S.sessions.filter(function (s) { return Date.now() - parseTs(s.updated_at) < 3600000; }).length;
  text(ctx, 'FLEET', side.x + 14, side.y + 22, { size: 10, mono: true, weight: 600, color: P.mut });
  text(ctx, sessions + ' chats · ' + hot + ' active <1h · ' + jobs + ' jobs', side.x + 14, side.y + 42, { size: 12, maxW: side.w - 28 });
  var legend = ['● inner ring  < 1h', '● mid ring  < 24h', '● outer ring  < 7d', '■ job ring (orange = active)'];
  legend.forEach(function (l, i) { if (side.y + 64 + i * 18 < side.y + side.h - 8) text(ctx, l, side.x + 14, side.y + 64 + i * 18, { size: 10, mono: true, color: P.dim, maxW: side.w - 28 }); });
  var ly = side.y + 150;
  S.sessions.slice(0, 12).forEach(function (s) {
    if (ly + 30 > side.y + side.h) return;
    var cr = { x: side.x + 8, y: ly, w: side.w - 16, h: 28 };
    button(ctx, a, cr, (s.id === S.sel ? '▸ ' : '') + (s.name || 'untitled'), function () { selectSession(s.id, 'CHAT'); }, { mono: false, size: 12, active: s.id === S.sel });
    ly += 32;
  });
}

function statusColor(s) { return s === 'approved' ? P.good : s === 'rejected' ? P.bad : P.sig; }
function drawDesk(ctx, L, a) {
  var hd = L.byId.deskHead;
  var cards = (S.desk && S.desk.cards) || [];
  text(ctx, 'DESK', hd.x + 2, hd.y + 18, { size: 16, weight: 700 });
  text(ctx, cards.length + ' cards · ' + cards.filter(function (c) { return c.status === 'pending'; }).length + ' pending' + (S.desk && S.desk.updatedAt ? ' · updated ' + rel(S.desk.updatedAt) : ''), hd.x + 2, hd.y + 35, { size: 10, mono: true, color: P.mut, maxW: hd.w - 230 });
  button(ctx, a, { x: hd.x + hd.w - 214, y: hd.y + 6, w: 90, h: 28 }, 'REFRESH', function () { loadDesk(); });
  button(ctx, a, { x: hd.x + hd.w - 118, y: hd.y + 6, w: 118, h: 28 }, 'DESK IN / ↗', function () { location.href = '/?action=desk'; });
  var r = L.byId.desk;
  panel(ctx, r, P.bg);
  var inner = { x: r.x + 10, y: r.y + 10, w: r.w - 20, h: r.h - 20 };
  var cols = Math.max(1, Math.floor((inner.w + 12) / 272));
  var rows = [];
  for (var i = 0; i < cards.length; i += cols) {
    var kids = [];
    for (var k = 0; k < cols; k++) kids.push(cards[i + k] ? { id: 'card:' + cards[i + k].id, grow: 1 } : { grow: 1 });
    rows.push(row({ h: 132, gap: 12 }, kids));
  }
  var grid = solveLayout(col({ gap: 12 }, rows), { x: inner.x, y: inner.y - S.deskScroll, w: inner.w });
  S.deskScroll = Math.max(0, Math.min(S.deskScroll, Math.max(0, grid.height - inner.y + S.deskScroll - inner.h)));
  clip(ctx, inner, function () {
    cards.forEach(function (c) {
      var cr = grid.byId['card:' + c.id];
      if (!cr || cr.y > inner.y + inner.h || cr.y + cr.h < inner.y) return;
      var hot = S.hover && hit(S.hover, cr);
      panel(ctx, cr, hot ? P.panel2 : P.panel, hot ? P.sig : P.line);
      ctx.fillStyle = statusColor(c.status); ctx.fillRect(cr.x + 1, cr.y + 14, 3, 22);
      text(ctx, c.title, cr.x + 14, cr.y + 30, { size: 14, weight: 600, maxW: cr.w - 110 });
      text(ctx, String(c.status || '').toUpperCase(), cr.x + cr.w - 14, cr.y + 30, { size: 9, mono: true, weight: 700, color: statusColor(c.status), align: 'right' });
      ctx.font = font(12); ctx.fillStyle = P.mut;
      var lay = drawTextWrap(ctx, c.body || '', cr.x + 14, cr.y + 52, cr.w - 28, 17, { maxLines: 3 });
      S.fillText += lay.lines.length;
      text(ctx, (c.href ? '↗ link · ' : '') + (c.decisionHref ? '◆ decision · ' : '') + rel(c.updatedAt), cr.x + 14, cr.y + cr.h - 12, { size: 9, mono: true, color: P.dim, maxW: cr.w - 28 });
      a.region({ x: cr.x, y: Math.max(cr.y, inner.y), w: cr.w, h: Math.min(cr.h, inner.y + inner.h - cr.y), onTap: function () { if (!S.dragged) { S.deskFocus = c.id; touch(); } } });
    });
    if (!cards.length) text(ctx, S.errors.desk ? 'could not load desk: ' + S.errors.desk : S.desk ? 'desk is clear' : 'loading desk…', inner.x + 6, inner.y + 22, { size: 13, color: P.mut });
  });
  scrollAreas.push({ r: inner, key: 'deskScroll', axis: 'y', max: Math.max(0, grid.height - (inner.y - S.deskScroll) - inner.h) });
  var focus = cards.filter(function (c) { return c.id === S.deskFocus; })[0];
  if (focus) drawDeskFocus(ctx, r, a, focus);
}
function drawDeskFocus(ctx, r, a, c) {
  ctx.fillStyle = S.theme === 'dark' ? 'rgba(20,19,18,0.72)' : 'rgba(250,249,247,0.72)';
  ctx.fillRect(r.x, r.y, r.w, r.h);
  a.region({ x: r.x, y: r.y, w: r.w, h: r.h, onTap: function () { S.deskFocus = null; touch(); } });
  var w = Math.min(560, r.w - 24);
  ctx.font = font(13);
  var body = drawTextWrap(ctx, c.body || '(no body)', 0, 0, w - 36, 19, { draw: false, maxLines: 18 });
  var h = Math.min(r.h - 24, 120 + body.height);
  var cr = { x: r.x + (r.w - w) / 2, y: r.y + (r.h - h) / 2, w: w, h: h };
  panel(ctx, cr, P.panel, P.sig);
  a.region({ x: cr.x, y: cr.y, w: cr.w, h: cr.h, onTap: function () {} });
  text(ctx, String(c.status || '').toUpperCase() + ' · ' + c.id, cr.x + 18, cr.y + 24, { size: 9, mono: true, weight: 700, color: statusColor(c.status), maxW: cr.w - 36 });
  text(ctx, c.title, cr.x + 18, cr.y + 48, { size: 17, weight: 700, maxW: cr.w - 36 });
  ctx.font = font(13); ctx.fillStyle = P.fg;
  body.lines.forEach(function (ln, i) { ctx.fillText(ln, cr.x + 18, cr.y + 74 + i * 19); S.fillText++; });
  var bl = solveLayout(row({ gap: 8 }, { id: 'open', grow: 1 }, { id: 'decide', grow: 1 }, { id: 'close', w: 80 }), { x: cr.x + 18, y: cr.y + cr.h - 44, w: cr.w - 36, h: 30 });
  if (safeHref(c.href)) button(ctx, a, bl.byId.open, 'OPEN LINK ↗', function () { go(c.href); });
  if (safeHref(c.decisionHref)) button(ctx, a, bl.byId.decide, 'DECIDE ◆', function () { go(c.decisionHref); }, { active: c.status === 'pending' });
  button(ctx, a, bl.byId.close, 'CLOSE', function () { S.deskFocus = null; touch(); });
}

function drawBoard(ctx, L, a) {
  var s = selected();
  var m = L.byId.boardMain;
  panel(ctx, m);
  text(ctx, 'BOARD · ACTIVE CONVERSATION', m.x + 16, m.y + 24, { size: 10, mono: true, weight: 600, color: P.mut });
  if (!s) { text(ctx, 'no conversation selected — pick one in CHAT or FLEET', m.x + 16, m.y + 54, { size: 13, color: P.mut, maxW: m.w - 32 }); }
  else {
    text(ctx, s.name || 'untitled', m.x + 16, m.y + 54, { size: 20, weight: 700, maxW: m.w - 32 });
    var live = S.live[s.id];
    var engine = S.engine[s.id] || s.engine || 'think';
    var rowsKv = [
      ['id', s.id], ['engine', engine], ['status', s.status || ''],
      ['live turn', live ? (live.busy ? 'RUNNING' : 'idle') : engine === 'pi' ? 'checking…' : 'n/a (think engine)'],
      ['workspace', live && live.sandboxId ? live.sandboxId : '—'],
      ['transcript', (live && live.entries != null ? live.entries + ' live entries · ' : '') + S.entries.length + ' loaded here'],
      ['pinned', s.pinned ? 'yes (' + (s.pin_size || 'default') + ')' : 'no'],
      ['created', rel(s.created_at)], ['updated', rel(s.updated_at)]
    ];
    var kv = solveLayout(col({ gap: 4 }, rowsKv.map(function (_, i) { return { id: 'kv' + i, h: 24 }; })), { x: m.x + 16, y: m.y + 72, w: m.w - 32 });
    rowsKv.forEach(function (p, i) {
      var rr2 = kv.byId['kv' + i];
      if (rr2.y + rr2.h > m.y + m.h - 54) return;
      text(ctx, p[0], rr2.x, rr2.y + 16, { size: 10, mono: true, color: P.dim });
      text(ctx, p[1], rr2.x + 110, rr2.y + 16, { size: 12, mono: p[0] === 'id' || p[0] === 'workspace', color: p[1] === 'RUNNING' ? P.sig : P.fg, maxW: rr2.w - 110 });
    });
    var bl = solveLayout(row({ gap: 8 }, { id: 'open', grow: 1 }, { id: 'chat', grow: 1 }, { id: 'export', grow: 1 }), { x: m.x + 16, y: m.y + m.h - 46, w: m.w - 32, h: 32 });
    button(ctx, a, bl.byId.open, 'OPEN IN / ↗', function () { location.href = '/?session=' + encodeURIComponent(s.id); }, { active: true });
    button(ctx, a, bl.byId.chat, 'COSMIC CHAT', function () { navigate('CHAT'); });
    button(ctx, a, bl.byId['export'], 'EXPORT .MD', function () { location.href = '/api/sessions/' + encodeURIComponent(s.id) + '/export?format=markdown'; });
  }
  var side = L.byId.boardSide;
  panel(ctx, side);
  text(ctx, 'JUMP', side.x + 16, side.y + 24, { size: 10, mono: true, weight: 600, color: P.mut });
  var links = [['standard UI /', '/'], ['desk', '/?action=desk'], ['attention', '/attention'], ['jobs', '/jobs'], ['runs', '/runs'], ['capabilities', '/capabilities']];
  var jl = solveLayout(col({ gap: 6 }, links.map(function (_, i) { return { id: 'j' + i, h: 28 }; })), { x: side.x + 12, y: side.y + 36, w: side.w - 24 });
  links.forEach(function (lnk, i) {
    var r2 = jl.byId['j' + i];
    if (r2.y + r2.h > side.y + side.h - 8) return;
    button(ctx, a, r2, lnk[0] + ' ↗', function () { location.href = lnk[1]; }, { mono: false, size: 12 });
  });
}

// ── frame ────────────────────────────────────────────────────────────────────
var app = null;
var lastLayout = null;
function render(ctx, st, a) {
  S.fillText = 0;
  scrollAreas = [];
  var narrow = st.w < 760;
  ctx.fillStyle = P.bg; ctx.fillRect(0, 0, st.w, st.h);
  var h = Math.max(320, st.h - S.kb);
  var L = solveLayout(shellTree(st.w, h), { x: 0, y: 0, w: st.w, h: h });
  lastLayout = L;
  S.layoutIds = Object.keys(L.byId);
  drawChrome(ctx, L, a, st);
  if (S.view === 'CHAT') { drawList(ctx, L.byId.list, a, narrow); drawThread(ctx, L, a); }
  else if (S.view === 'FLEET') drawFleet(ctx, L, a, st);
  else if (S.view === 'DESK') drawDesk(ctx, L, a);
  else drawBoard(ctx, L, a);
  if (promoter.active && S.view !== 'CHAT') promoter.demote('view');
  S.regionCount = st.regions.length;
  S.dirty = false;
}
var canvas = document.getElementById('stage');
app = createCosmic(canvas, {
  render: render,
  idle: function () { var idle = S.view !== 'FLEET' && !S.dirty && !S.hover && !promoter.active; S.sleepingNote = idle; return idle; }
});

// pointer: hover, drag-to-scroll, wheel
var drag = null;
canvas.addEventListener('pointermove', function (e) {
  var r = canvas.getBoundingClientRect();
  var p = { x: e.clientX - r.left, y: e.clientY - r.top };
  S.hover = e.pointerType === 'mouse' ? p : null;
  if (drag) {
    var dx = p.x - drag.x, dy = p.y - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 6) S.dragged = true;
    if (S.dragged && drag.area) scrollBy(drag.area, drag.area.axis === 'x' ? -dx : (drag.area.invert ? dy : -dy));
    drag.x = p.x; drag.y = p.y;
  }
  S.dirty = true;
});
canvas.addEventListener('pointerleave', function () { S.hover = null; S.dirty = true; app.wake('leave'); });
canvas.addEventListener('pointerdown', function (e) {
  var r = canvas.getBoundingClientRect();
  var p = { x: e.clientX - r.left, y: e.clientY - r.top };
  S.dragged = false;
  drag = { x: p.x, y: p.y, area: areaAt(p) };
});
addEventListener('pointerup', function () { drag = null; });
canvas.addEventListener('wheel', function (e) {
  var r = canvas.getBoundingClientRect();
  var area = areaAt({ x: e.clientX - r.left, y: e.clientY - r.top });
  if (!area) return;
  e.preventDefault();
  var d = area.axis === 'x' ? (e.deltaX || e.deltaY) : e.deltaY;
  scrollBy(area, area.invert ? -d : d);
}, { passive: false });
function areaAt(p) { for (var i = scrollAreas.length - 1; i >= 0; i--) if (hit(p, scrollAreas[i].r)) return scrollAreas[i]; return null; }
function scrollBy(area, d) { S[area.key] = Math.max(0, Math.min(area.max, (S[area.key] || 0) + d)); S.dirty = true; app.wake('scroll'); }

// keyboard: 1–4 views, t theme, / focus composer
addEventListener('keydown', function (e) {
  if (e.target === composerEl || e.metaKey || e.ctrlKey || e.altKey) return;
  var idx = e.key.length === 1 ? '1234'.indexOf(e.key) : -1;
  if (idx >= 0) { navigate(VIEWS[idx]); return; }
  if (e.key === 't') { setTheme(S.theme === 'dark' ? 'light' : 'dark'); return; }
  if (e.key === '/' && S.view === 'CHAT' && lastLayout && lastLayout.byId.composerField && S.sel) {
    e.preventDefault();
    var f = lastLayout.byId.composerField;
    promoter.promote('composer', { x: f.x, y: f.y, w: f.w, h: f.h }, 0);
  }
});
// soft keyboard: keep the promoted composer above it
if (window.visualViewport) {
  var vvSync = function () { var vv = window.visualViewport; S.kb = Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop)); S.dirty = true; app.wake('viewport'); };
  window.visualViewport.addEventListener('resize', vvSync);
  window.visualViewport.addEventListener('scroll', vvSync);
}

// ── sr-only ARIA mirror + agent surface ─────────────────────────────────────
var ariaEl = document.getElementById('cosmic-aria');
function syncAria() {
  if (!ariaEl) return;
  var s = selected();
  var summary = 'cosmic OS ' + VERSION + ' · view ' + S.view + ' · ' + S.sessions.length + ' conversations';
  if (s) summary += ' · selected: ' + (s.name || 'untitled') + ' (' + S.entries.length + ' messages)';
  if (S.view === 'DESK' && S.desk) summary += ' · desk: ' + (S.desk.cards || []).length + ' cards';
  if (ariaEl.textContent !== summary) ariaEl.textContent = summary;
}
Array.prototype.forEach.call(document.querySelectorAll('[data-cosmic-view]'), function (b) {
  b.addEventListener('click', function () { navigate(b.getAttribute('data-cosmic-view')); });
});

window.__cosmicDiag = function () {
  var st = app.state;
  return {
    version: VERSION, lib: 'cosmic ' + (BOOT.lib || '0.1.0'), view: S.view, theme: S.theme,
    viewport: { w: st.w, h: st.h, dpr: st.dpr, kb: S.kb },
    overflowX: document.documentElement.scrollWidth > innerWidth + 1 ? 'OVERFLOW' : 'clip-ok',
    frames: st.frames, sleeping: st.sleeping, wakes: st.wakes, wakeReason: st.wakeReason,
    nodes: lastLayout ? lastLayout.rects.length : 0, layoutIds: S.layoutIds.slice(), regions: S.regionCount, fillText: S.fillText,
    sessions: S.sessions.length, selected: S.sel, entries: S.entries.length, entriesFor: S.entriesFor,
    desk: S.desk ? (S.desk.cards || []).length : null, jobs: S.jobs.length, fleet: F.n,
    promoter: { active: promoter.active, promotions: promoter.state.promotions, demotions: promoter.state.demotions, last: promoter.state.last },
    composerHidden: composerEl.style.visibility !== 'visible',
    sending: S.sending, lastSend: S.lastSend, fetches: S.fetches, failures: S.failures,
    errors: Object.assign({}, S.errors), lastSync: S.lastSync ? new Date(S.lastSync).toISOString() : null,
    apis: BOOT.apis || []
  };
};
window.__cosmic = { state: S, navigate: navigate, select: function (id) { selectSession(id); }, setTheme: setTheme, send: send, layout: function () { return lastLayout; } };

// ── boot + polling ───────────────────────────────────────────────────────────
setTheme(S.theme);
loadSessions();
if (S.view === 'DESK') loadDesk();
if (S.view === 'FLEET') loadJobs();
setInterval(function () { if (!document.hidden) loadSessions(); }, 20000);
setInterval(function () { if (!document.hidden && S.view === 'CHAT' && S.sel && !S.sending) loadEntries(S.sel); }, 5000);
setInterval(function () { if (!document.hidden && S.view === 'DESK') loadDesk(); }, 30000);
`;
