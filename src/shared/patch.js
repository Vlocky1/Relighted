// A Relighted patch: visual nodes (each renders an image) wired together, one of them sent to the
// output. Pure data + pure edits, shared by the app, the AI helpers and the MCP server.
//
// {
//   v: 1, name, output: nodeId,
//   nodes: { [id]: { id, op, x, y, params: {name: value}, inputs: [nodeId|null…], binds: {param: Bind} , code? } },
// }
// Bind = { src: signal key, amount, offset?, smooth? (0..0.99), curve? 'lin'|'sq'|'sqrt' }
// A param value at render time = clamp(base + offset + amount * f(signal)).

export const PATCH_VERSION = 1;

export function emptyPatch(name = 'Untitled') {
  return { v: PATCH_VERSION, name, output: null, nodes: {} };
}

const ID = /^[a-z][a-z0-9_]{0,31}$/;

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
  if (p.type === 'color') return Array.isArray(v) ? v.slice(0, 3).map((x) => Math.max(0, Math.min(1, Number(x) || 0))) : p.default;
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
  const node = { id: nid, op, x: Math.round(x), y: Math.round(y), params: defaultsOf(def), inputs: Array(def.inputs ?? 0).fill(null), binds: {} };
  if (def.custom) node.code = typeof code === 'string' ? code : def.template;
  patch.nodes[nid] = node;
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

/** Repair anything loaded from disk / an AI answer: unknown ops dropped, params clamped, links checked. */
export function sanitize(raw, ops) {
  const p = emptyPatch(typeof raw?.name === 'string' ? raw.name.slice(0, 80) : 'Untitled');
  const src = raw && typeof raw.nodes === 'object' ? raw.nodes : {};
  for (const [id, n] of Object.entries(src)) {
    if (!ID.test(id) || !ops[n?.op]) continue;
    try {
      addNode(p, ops, n.op, { id, x: +n.x || 0, y: +n.y || 0, code: n.code });
      for (const [k, v] of Object.entries(n.params ?? {})) { try { setParam(p, ops, id, k, v); } catch { /* old param */ } }
    } catch { /* skip */ }
  }
  for (const [id, n] of Object.entries(src)) {
    if (!p.nodes[id]) continue;
    (n.inputs ?? []).forEach((from, slot) => { if (from && p.nodes[from]) { try { connect(p, from, id, slot, ops); } catch { /* loop */ } } });
    for (const [k, b] of Object.entries(n.binds ?? {})) { try { bind(p, ops, id, k, b); } catch { /* skip */ } }
  }
  p.output = raw?.output && p.nodes[raw.output] ? raw.output : (Object.values(p.nodes).find((n) => n.op === 'output')?.id ?? null);
  return p;
}
