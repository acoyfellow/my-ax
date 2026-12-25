import { parseCOSM } from './cosm2-parser.js';
import { createReflexBridge } from './cosm-reflex.js';

export const MAX_WIRE_BYTES = 2048;
export const MAX_PATCH_BYTES = 512;
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const enc = new TextEncoder();
const bytes = (s) => (typeof s === 'string' ? enc.encode(s).length : Infinity);
const safeKey = (k) => typeof k === 'string' && k.length > 0 && !BAD_KEYS.has(k);
const parseScalar = (v) => (v === 'true' ? true : v === 'false' ? false : /^[+-]?\d+(?:\.\d+)?$/.test(v) ? Number(v) : v);

function extractValues(root) {
  const vals = Object.create(null);
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.type === 'm') {
      const v = parseScalar(String(n.value ?? ''));
      if (safeKey(n.id)) vals[n.id] = v;
      const lk = String(n.label || '').toLowerCase();
      if (safeKey(lk) && !(lk in vals)) vals[lk] = v;
    } else if (n.type === 'tgl' && safeKey(n.id)) {
      vals[n.id] = Boolean(n.on);
    } else if ((n.type === 'h' || n.type === 't') && safeKey(n.id)) {
      vals[n.id] = n.text;
    }
    if (Array.isArray(n.children)) for (const c of n.children) walk(c);
  };
  walk(root);
  return vals;
}

function findNode(n, id) {
  if (!n || typeof n !== 'object') return null;
  if (n.id === id) return n;
  if (Array.isArray(n.children)) for (const c of n.children) { const f = findNode(c, id); if (f) return f; }
  return null;
}

function parseAssignments(rhs) {
  const out = [];
  const re = /\s*([A-Za-z_][A-Za-z0-9_-]*)=(?:"((?:\\.|[^"\\])*)"|([^\s]+))/y;
  let pos = 0;
  while (pos < rhs.length) {
    re.lastIndex = pos;
    const m = re.exec(rhs);
    if (!m) return null;
    if (!safeKey(m[1])) return 'forbidden_key';
    const raw = m[2] !== undefined ? m[2].replace(/\\(["\\])/g, '$1') : m[3];
    out.push([m[1], parseScalar(raw)]);
    pos = re.lastIndex;
    while (pos < rhs.length && (rhs[pos] === ' ' || rhs[pos] === '\t')) pos++;
  }
  return out.length ? out : null;
}

export function createCosmAuraBridge(opts = {}) {
  let lastRev = -1, rejected = 0, state = { cosm: null };
  // `base` is what the wire says; `aura` is the reflex overlay, merged on publish so an alert never overwrites the wire's own values
  let base = null, aura = null;
  const publish = (cosm) => {
    state = { ...state, cosm: cosm && { ...cosm, values: aura ? Object.assign(Object.create(null), base, aura) : base } };
    if (opts.onUpdate) opts.onUpdate(state);
  };
  const reject = (reason) => { rejected++; return { ok: false, reason, state }; };

  function applySync({ rev, wire, state: extra } = {}) {
    if (!Number.isInteger(rev) || rev <= lastRev) return reject('stale_rev');
    if (typeof wire !== 'string' || bytes(wire) > MAX_WIRE_BYTES) return reject('oversize_wire');
    let ast;
    try { ast = parseCOSM(wire); } catch { return reject('parse_error'); }
    const values = extractValues(ast.root);
    if (extra && typeof extra === 'object') {
      for (const k of Object.keys(extra)) {
        if (!safeKey(k)) return reject('forbidden_key');
        const v = extra[k];
        if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') values[k] = v;
      }
    }
    lastRev = rev;
    base = values;
    publish({ rev, wire, ast });
    return { ok: true, rev, state };
  }

  function applyPatch({ rev, patch } = {}) {
    if (!Number.isInteger(rev) || rev <= lastRev) return reject('stale_rev');
    if (!state.cosm || !state.cosm.ast) return reject('no_base');
    if (typeof patch !== 'string' || !patch.trim() || bytes(patch) > MAX_PATCH_BYTES) return reject('oversize_patch');
    const lines = patch.split(/[\r\n;]+/).map((s) => s.trim()).filter(Boolean);
    if (!lines.length) return reject('empty_patch');
    const ast = JSON.parse(JSON.stringify(state.cosm.ast));
    const values = Object.assign(Object.create(null), base);
    for (const line of lines) {
      const m = /^set\s+#([A-Za-z_][A-Za-z0-9_-]*)\s+(.+)$/.exec(line);
      if (!m) return reject('bad_patch');
      const id = m[1];
      if (!safeKey(id)) return reject('forbidden_key');
      const pairs = parseAssignments(m[2].trim());
      if (pairs === 'forbidden_key') return reject('forbidden_key');
      if (!pairs) return reject('bad_patch');
      const target = findNode(ast.root, id);
      for (const [k, v] of pairs) {
        if (target) target[k] = v;
        if (k === 'value' || k === 'text' || k === 'on') values[id] = v;
        else values[k] = v;
      }
    }
    lastRev = rev;
    base = values;
    publish({ ...state.cosm, rev, ast, lastPatch: patch });
    return { ok: true, rev, state };
  }

  // Local overlay from cosm-reflex: outside the rev stream, limited to the four aura keys. null clears it.
  let auraPatch = null;
  function setAura(patch) {
    if (patch === auraPatch) return;
    const m = patch && /^set #aura (.+)$/.exec(patch);
    const pairs = m && parseAssignments(m[1]);
    if (patch && !Array.isArray(pairs)) return;
    auraPatch = patch;
    aura = pairs ? Object.fromEntries(pairs.filter(([k, v]) => /^(hue|intensity|tempo|bleed)$/.test(k) && typeof v === 'number')) : null;
    if (aura || state.cosm) publish(state.cosm && state.cosm.ast ? state.cosm : aura && { rev: lastRev, wire: '', ast: null });
  }

  function connectTransfusionRoom(wsUrl, stateUrl) {
    const WS = opts.WebSocket || globalThis.WebSocket;
    const fx = opts.fetch || globalThis.fetch;
    if (stateUrl && typeof fx === 'function') {
      Promise.resolve(fx(stateUrl)).then((r) => (r && r.ok ? r.json() : null)).then((d) => {
        if (!d) return;
        if (typeof d.patch === 'string') api.applyPatch({ rev: d.rev, patch: d.patch });
        else if (typeof (d.wire ?? d.cosm) === 'string') api.applySync({ rev: d.rev, wire: d.wire ?? d.cosm, state: d.state });
      }).catch(() => {});
    }
    const ws = wsUrl && typeof WS === 'function' ? new WS(wsUrl) : null;
    if (ws) {
      const onMsg = (ev) => {
        try {
          const d = JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data));
          if (!d || typeof d !== 'object') return;
          if (d.type === 'patch' || typeof d.patch === 'string') api.applyPatch({ rev: d.rev, patch: d.patch });
          else if (d.type === 'sync' || typeof (d.wire ?? d.cosm) === 'string') api.applySync({ rev: d.rev, wire: d.wire ?? d.cosm, state: d.state });
        } catch { rejected++; }
      };
      if (typeof ws.addEventListener === 'function') ws.addEventListener('message', onMsg);
      else ws.onmessage = onMsg;
    }
    return { close: () => { try { ws && ws.close(); } catch {} }, getState: () => state, getStats: () => api.getStats() };
  }

  const api = { applySync, applyPatch, setAura, connectTransfusionRoom, getState: () => state, getStats: () => ({ lastRev, rejected }) };
  return opts.reflex ? createReflexBridge(api, { onReflex: opts.onReflex }) : api;
}
