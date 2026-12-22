// A Relighted patch: visual nodes (each renders an image) wired together, one of them sent to the
// output. Pure data + pure edits, shared by the app, the AI helpers and the MCP server.
//
// {
//   v: 1, name, output: nodeId,
//   nodes: { [id]: { id, op, x, y, params: {name: value}, inputs: [nodeId|null…], binds: {param: Bind} , code? } },
// }
// Bind = { src: signal key, amount, offset?, smooth? (0..0.99), curve? 'lin'|'sq'|'sqrt' }
// node.bypass: the node passes its first input through unchanged.
// patch.signals: the user's own signals ("my.<name>"), see shared/signals.js CUSTOM_KINDS.
// A param value at render time = clamp(base + offset + amount * f(signal)).

export const PATCH_VERSION = 1;

export function emptyPatch(name = 'Untitled') {
  return { v: PATCH_VERSION, name, output: null, nodes: {}, signals: [] };
}

const ID = /^[a-z][a-z0-9_]{0,31}$/;
const place = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(-1e6, Math.min(1e6, n)) : 0; };
const plain = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {}); // whatever a file holds there
const listOf = (v) => (Array.isArray(v) ? v : []);

export function newId(patch, op) {
  const base = String(op).toLowerCase().replace(/[^a-z0-9]/g, '') || 'node';
  for (let i = 1; ; i++) { const id = `${base}${i}`; if (!patch.nodes[id]) return id; }
}

/** Default values for an operator (catalogue entry). */
export function defaultsOf(def) {
  const o = {};
  for (const p of def.params ?? []) o[p.id] = p.default ?? (p.type === 'color' ? [1, 1, 1] : 0);
  return o;
}

export function clampParam(p, v) {
  if (p.type === 'color') return Array.isArray(v) ? [0, 1, 2].map((i) => Math.max(0, Math.min(1, Number(v[i]) || 0))) : [...(p.default ?? [1, 1, 1])];
  if (p.type === 'choice') return p.options.includes(v) ? v : p.default;
  if (p.type === 'text') return String(v ?? '').slice(0, 400);
  const n = Number(v);
  if (!Number.isFinite(n)) return p.default ?? 0;
  return Math.max(p.min ?? -1e6, Math.min(p.max ?? 1e6, p.type === 'int' ? Math.round(n) : n));
}

export function addNode(patch, ops, op, { id, x = 0, y = 0, params = {}, code } = {}) {
  const def = ops[op];
  if (!def) throw new Error(`Unknown operator "${op}"`);
  const nid = id ?? newId(patch, op);
  if (!ID.test(nid)) throw new Error(`Bad node id "${nid}" (a-z, 0-9, _)`);
  if (patch.nodes[nid]) throw new Error(`Node "${nid}" already exists`);
  const node = { id: nid, op, x: place(x), y: place(y), params: defaultsOf(def), inputs: Array(def.inputs ?? 0).fill(null), binds: {} };
  if (def.custom) node.code = typeof code === 'string' ? code : def.template;
  patch.nodes[nid] = node;
  for (const [k, b] of Object.entries(def.binds ?? {})) node.binds[k] = { ...b };
  for (const [k, v] of Object.entries(params)) setParam(patch, ops, nid, k, v);
  if (!patch.output && op === 'output') patch.output = nid;
  return node;
}

export function removeNode(patch, id) {
  if (!patch.nodes[id]) return false;
  delete patch.nodes[id];
  for (const n of Object.values(patch.nodes)) n.inputs = n.inputs.map((x) => (x === id ? null : x));
  if (patch.output === id) patch.output = Object.values(patch.nodes).find((n) => n.op === 'output')?.id ?? null;
  return true;
}

export function paramDef(ops, node, name) {
  return ops[node.op]?.params?.find((p) => p.id === name) ?? null;
}

export function setParam(patch, ops, id, name, value) {
  const n = patch.nodes[id];
  if (!n) throw new Error(`No node "${id}"`);
  const p = paramDef(ops, n, name);
  if (!p) throw new Error(`"${n.op}" has no parameter "${name}"`);
  n.params[name] = clampParam(p, value);
  return n.params[name];
}

/** Would wiring `from` into `to` make a loop? (Feedback nodes read the previous frame, so they break loops.) */
export function makesCycle(patch, from, to, ops = null) {
  const seen = new Set();
  const walk = (id) => {
    if (id === to) return true;
    if (!id || seen.has(id)) return false;
    seen.add(id);
    const n = patch.nodes[id];
    if (!n || ops?.[n.op]?.breaksLoop) return false;
    return n.inputs.some(walk);
  };
  return walk(from);
}

export function connect(patch, from, to, slot = 0, ops = null) {
  const a = patch.nodes[from]; const b = patch.nodes[to];
  if (!a) throw new Error(`No node "${from}"`);
  if (!b) throw new Error(`No node "${to}"`);
  if (!(slot >= 0 && slot < b.inputs.length)) throw new Error(`"${b.op}" has no input ${slot}`);
  if (ops && (ops[a.op]?.kind === 'signal') !== (ops[b.op]?.kind === 'signal')) {
    throw new Error(ops[a.op]?.kind === 'signal' ? 'A signal drives a knob: drop its wire on the node body, or use ⚡ next to the knob' : 'An image cannot go into a signal node');
  }
  if (from === to || makesCycle(patch, from, to, ops)) throw new Error('That link would make a loop (use a Feedback node)');
  b.inputs[slot] = from;
}

export function disconnect(patch, to, slot = 0) {
  const b = patch.nodes[to];
  if (b && slot >= 0 && slot < b.inputs.length) b.inputs[slot] = null;
}

export function bind(patch, ops, id, name, b) {
  const n = patch.nodes[id];
  if (!n) throw new Error(`No node "${id}"`);
  const p = paramDef(ops, n, name);
  if (!p || !['float', 'int'].includes(p.type)) throw new Error(`"${name}" cannot follow a signal`);
  if (!b) { delete n.binds[name]; return null; }
  if (typeof b.src !== 'string' || !b.src) throw new Error('A link needs a signal (src)');
  n.binds[name] = {
    src: b.src.slice(0, 80),
    amount: Number.isFinite(+b.amount) ? +b.amount : 1,
    offset: Number.isFinite(+b.offset) ? +b.offset : 0,
    smooth: Math.max(0, Math.min(0.99, +b.smooth || 0)),
    curve: ['lin', 'sq', 'sqrt'].includes(b.curve) ? b.curve : 'lin',
  };
  return n.binds[name];
}

/** Nodes needed for `root`, dependencies first. Feedback inputs are drawn after (they read last frame). */
export function renderOrder(patch, root = patch.output, ops = null) {
  const out = []; const state = new Map();
  const visit = (id) => {
    if (!id || !patch.nodes[id]) return;
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) return; // loop guard
    state.set(id, 1);
    const n = patch.nodes[id];
    if (!ops?.[n.op]?.breaksLoop) n.inputs.forEach(visit);
    state.set(id, 2);
    out.push(id);
    if (ops?.[n.op]?.breaksLoop) n.inputs.forEach(visit); // its source still needs drawing this frame
  };
  visit(root);
  return out;
}

/** Repair anything loaded from disk / an AI answer: unknown ops dropped, params clamped, links checked.
 *  Whatever it is given it answers a patch, never an error: a broken file cannot stop the app. */
export function sanitize(raw, ops) {
  const p = emptyPatch(typeof raw?.name === 'string' ? raw.name.slice(0, 80) : 'Untitled');
  const src = plain(raw?.nodes);
  for (const [id, n] of Object.entries(src)) {
    if (!ID.test(id) || typeof n?.op !== 'string' || !Object.hasOwn(ops, n.op)) continue;
    try {
      addNode(p, ops, n.op, { id, x: n.x, y: n.y, code: n.code });
      for (const [k, v] of Object.entries(plain(n.params))) { try { setParam(p, ops, id, k, v); } catch { /* old param */ } }
    } catch { /* skip */ }
  }
  for (const [id, n] of Object.entries(src)) {
    if (!p.nodes[id]) continue;
    listOf(n.inputs).forEach((from, slot) => { if (typeof from === 'string' && p.nodes[from]) { try { connect(p, from, id, slot, ops); } catch { /* loop */ } } });
    for (const [k, b] of Object.entries(plain(n.binds))) { try { bind(p, ops, id, k, b); } catch { /* skip */ } }
  }
  for (const [id, n] of Object.entries(src)) {
    if (!p.nodes[id]) continue;
    if (n.bypass && ops[n.op].inputs && n.op !== 'output') p.nodes[id].bypass = true;
    if (typeof n.label === 'string' && n.label.trim()) p.nodes[id].label = n.label.slice(0, 40);
    if (n.binds && typeof n.binds === 'object') for (const k of Object.keys(p.nodes[id].binds)) if (!(k in n.binds)) delete p.nodes[id].binds[k]; // a default link the user removed
  }
  p.signals = sanitizeSignals(raw?.signals);
  p.output = typeof raw?.output === 'string' && p.nodes[raw.output] ? raw.output : (Object.values(p.nodes).find((n) => n.op === 'output')?.id ?? null);
  return p;
}

// ------------------------------------------------------------------ the user's own signals
export const SIGNAL_KINDS = {
  slider: 'Slider (you move it)',
  lfo: 'LFO (synced to the beat)',
  random: 'Random on the beat',
  counter: 'Step counter',
  envelope: 'Follower (smooth a signal)',
  trigger: 'Trigger (flash when a signal crosses)',
  toggle: 'Toggle (each press flips)',
  math: 'Math (two signals)',
};
const SIG_NAME = /^[a-z][a-z0-9_]{0,23}$/;

/** One signal, cleaned: {name, kind, …settings}. Throws on a bad name or kind. */
export function cleanSignal(s) {
  const name = String(s?.name ?? '').toLowerCase();
  if (!SIG_NAME.test(name)) throw new Error('A signal name is a-z, 0-9, _ (starts with a letter)');
  if (!SIGNAL_KINDS[s?.kind]) throw new Error(`Unknown signal kind "${s?.kind}"`);
  const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
  const src = (v, d = 'pulse') => (typeof v === 'string' && v ? v.slice(0, 80) : d);
  const o = { name, kind: s.kind };
  if (s.kind === 'slider') o.value = num(s.value, 0.5, 0, 1);
  if (s.kind === 'lfo') { o.shape = ['sine', 'triangle', 'saw', 'square', 'random'].includes(s.shape) ? s.shape : 'sine'; o.beats = num(s.beats, 4, 0.125, 64); o.phase = num(s.phase, 0, 0, 1); }
  if (s.kind === 'random') { o.beats = num(s.beats, 1, 0.25, 64); o.smooth = num(s.smooth, 0.2, 0, 0.99); }
  if (s.kind === 'counter') { o.beats = num(s.beats, 1, 0.25, 64); o.steps = Math.round(num(s.steps, 4, 2, 64)); }
  if (s.kind === 'envelope') { o.src = src(s.src, 'level'); o.attack = num(s.attack, 0.02, 0, 5); o.release = num(s.release, 0.3, 0, 10); o.gain = num(s.gain, 1, 0, 10); }
  if (s.kind === 'trigger') { o.src = src(s.src, 'drums'); o.threshold = num(s.threshold, 0.6, 0, 1); o.release = num(s.release, 0.25, 0.01, 10); }
  if (s.kind === 'toggle') o.src = src(s.src, 'ctl.Pad.1');
  if (s.kind === 'math') { o.a = src(s.a, 'drums'); o.b = src(s.b, 'bass'); o.op = ['add', 'subtract', 'multiply', 'max', 'min', 'average', 'difference'].includes(s.op) ? s.op : 'max'; o.gain = num(s.gain, 1, 0, 10); }
  return o;
}

export function sanitizeSignals(list) {
  const out = []; const seen = new Set();
  for (const s of Array.isArray(list) ? list.slice(0, 64) : []) {
    try { const c = cleanSignal(s); if (!seen.has(c.name)) { seen.add(c.name); out.push(c); } } catch { /* skip */ }
  }
  return out;
}

/** Add or replace one of the user's signals. */
export function setSignal(patch, s) {
  const c = cleanSignal(s);
  patch.signals ??= [];
  const i = patch.signals.findIndex((x) => x.name === c.name);
  if (i >= 0) patch.signals[i] = c; else { if (patch.signals.length >= 64) throw new Error('64 signals at most'); patch.signals.push(c); }
  return c;
}

export function removeSignal(patch, name) {
  const i = (patch.signals ?? []).findIndex((x) => x.name === name);
  if (i < 0) return false;
  patch.signals.splice(i, 1);
  return true;
}

// ------------------------------------------------------------------ copy / paste
/** The chosen nodes as a clip (links to nodes outside the clip are dropped). */
export function copyNodes(patch, ids) {
  const set = new Set(ids.filter((id) => patch.nodes[id]));
  const nodes = [...set].map((id) => {
    const n = structuredClone(patch.nodes[id]);
    n.inputs = n.inputs.map((x) => (set.has(x) ? x : null));
    return n;
  });
  return { relighted: 'nodes', nodes };
}

/** Paste a clip: fresh ids, moved by (dx, dy), links inside the clip kept. Returns the new ids. */
export function pasteNodes(patch, ops, clip, dx = 40, dy = 40) {
  if (clip?.relighted !== 'nodes' || !Array.isArray(clip.nodes)) throw new Error('Nothing to paste');
  const map = new Map(); const made = [];
  for (const n of clip.nodes.slice(0, 200)) {
    if (typeof n?.op !== 'string' || !Object.hasOwn(ops, n.op) || n.op === 'output' && Object.values(patch.nodes).some((x) => x.op === 'output')) continue;
    const m = addNode(patch, ops, n.op, { x: (+n.x || 0) + dx, y: (+n.y || 0) + dy, code: n.code });
    for (const [k, v] of Object.entries(plain(n.params))) { try { setParam(patch, ops, m.id, k, v); } catch { /* a knob of another version */ } }
    m.binds = {};
    for (const [k, b] of Object.entries(plain(n.binds))) { try { bind(patch, ops, m.id, k, b); } catch { /* skip */ } }
    if (n.bypass) m.bypass = true;
    if (n.label) m.label = String(n.label).slice(0, 40);
    map.set(n.id, m.id); made.push(m.id);
  }
  for (const n of clip.nodes) {
    const to = map.get(n?.id); if (!to) continue;
    listOf(n.inputs).forEach((from, slot) => { if (map.has(from)) { try { connect(patch, map.get(from), to, slot, ops); } catch { /* loop */ } } });
  }
  return made;
}

/** The node whose picture a node really shows: a bypassed node shows its first input. */
export function resolveBypass(patch, id) {
  for (let i = 0; i < 64 && id; i++) {
    const n = patch.nodes[id];
    if (!n?.bypass) return id;
    id = n.inputs[0] ?? null;
  }
  return id;
}
