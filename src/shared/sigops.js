// Signal nodes: numbers that live in the graph next to the image nodes. A signal node has signal
// inputs (other signal nodes), parameters, and one or more output channels. Each frame the app
// evaluates them in order and publishes every channel as `op.<node id>.<channel>`, so any image
// knob can follow it (⚡ link) and other signal nodes can read it through a wire.
//
// Values are plain numbers. A wire carries all the channels of a node; math nodes work channel by
// channel (input B: same index, or its first channel).

const f = (id, label, min, max, def, extra = {}) => ({ id, label, type: 'float', min, max, default: def, ...extra });
const int = (id, label, min, max, def) => ({ id, label, type: 'int', min, max, default: def });
const choice = (id, label, options, def = options[0]) => ({ id, label, type: 'choice', options, default: def });
const text = (id, label, def = '') => ({ id, label, type: 'text', default: def });

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const first = (ch) => (ch?.length ? ch[0][1] : 0);
const each = (a, fn) => (a?.length ? a.map(([k, v], i) => [k, fn(v, i)]) : [['value', fn(0, 0)]]);
const bAt = (b, i) => (b?.length ? (b[i] ?? b[0])[1] : null);

// ------------------------------------------------------------------ safe expressions
// Numbers, a b c d (first channel of inputs 1–4), v (this channel of input 1), i (channel index),
// t (seconds), beat (beats counted), + - * / % ^, comparisons (< <= > >= == !=, give 1 or 0),
// && || !, ( ), and a few functions. No other names: nothing outside the expression is reachable.
const FUNCS = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan, abs: Math.abs, floor: Math.floor, ceil: Math.ceil, round: Math.round,
  sqrt: (x) => Math.sqrt(Math.max(0, x)), exp: Math.exp, log: (x) => (x > 0 ? Math.log(x) : 0), sign: Math.sign,
  min: Math.min, max: Math.max, pow: Math.pow, clamp: (x, lo = 0, hi = 1) => clamp(x, lo, hi), fract: (x) => x - Math.floor(x),
  mix: (a, b, k) => a + (b - a) * k, step: (e, x) => (x >= e ? 1 : 0), bit: (x, n) => (Math.floor(x) >> Math.floor(n)) & 1,
  mod: (a, b) => (b ? ((a % b) + b) % b : 0),
};
const VARS = new Set(['a', 'b', 'c', 'd', 'v', 'i', 't', 'beat', 'pi']);

export function compileExpr(src) {
  const s = String(src ?? '');
  if (s.length > 300) throw new Error('Expression too long');
  const toks = [];
  const re = /\s*(?:(\d+\.?\d*(?:e[+-]?\d+)?|\.\d+)|([A-Za-z_]\w*)|(<=|>=|==|!=|&&|\|\||[-+*/%^(),<>!]))/gy;
  let m; let pos = 0;
  while (pos < s.length) {
    re.lastIndex = pos;
    m = re.exec(s);
    if (!m) { if (/^\s*$/.test(s.slice(pos))) break; throw new Error(`Unexpected "${s.slice(pos).trim()[0]}"`); }
    pos = re.lastIndex;
    if (m[1]) toks.push({ k: 'n', v: parseFloat(m[1]) });
    else if (m[2]) { const w = m[2].toLowerCase(); if (FUNCS[w]) toks.push({ k: 'f', v: w }); else if (VARS.has(w)) toks.push({ k: 'v', v: w }); else throw new Error(`Unknown name "${m[2]}"`); }
    else toks.push({ k: 'o', v: m[3] });
  }
  let i = 0;
  const peek = () => toks[i]; const eat = (v) => { if (toks[i]?.v === v) { i++; return true; } return false; };
  const need = (v) => { if (!eat(v)) throw new Error(`Missing "${v}"`); };
  // precedence climbing; each level returns a closure (env) => number
  const LEVELS = [['||'], ['&&'], ['==', '!='], ['<', '<=', '>', '>='], ['+', '-'], ['*', '/', '%']];
  const BIN = {
    '||': (x, y) => (x || y ? 1 : 0), '&&': (x, y) => (x && y ? 1 : 0), '==': (x, y) => (x === y ? 1 : 0), '!=': (x, y) => (x !== y ? 1 : 0),
    '<': (x, y) => (x < y ? 1 : 0), '<=': (x, y) => (x <= y ? 1 : 0), '>': (x, y) => (x > y ? 1 : 0), '>=': (x, y) => (x >= y ? 1 : 0),
    '+': (x, y) => x + y, '-': (x, y) => x - y, '*': (x, y) => x * y, '/': (x, y) => (y ? x / y : 0), '%': (x, y) => (y ? x % y : 0),
  };
  const level = (n) => {
    if (n >= LEVELS.length) return power();
    let left = level(n + 1);
    for (;;) {
      const t = peek();
      if (t?.k !== 'o' || !LEVELS[n].includes(t.v)) return left;
      i++;
      const right = level(n + 1); const op = BIN[t.v]; const l = left;
      left = (e) => op(l(e), right(e));
    }
  };
  const power = () => {
    const base = unary();
    if (eat('^')) { const ex = power(); return (e) => Math.pow(base(e), ex(e)); }
    return base;
  };
  const unary = () => {
    if (eat('-')) { const x = unary(); return (e) => -x(e); }
    if (eat('+')) return unary();
    if (eat('!')) { const x = unary(); return (e) => (x(e) ? 0 : 1); }
    return atom();
  };
  const atom = () => {
    const t = toks[i++];
    if (!t) throw new Error('The expression ends too early');
    if (t.k === 'n') return () => t.v;
    if (t.k === 'v') return t.v === 'pi' ? () => Math.PI : (e) => e[t.v] ?? 0;
    if (t.k === 'f') {
      need('('); const args = [];
      if (!eat(')')) { do args.push(level(0)); while (eat(',')); need(')'); }
      const fn = FUNCS[t.v];
      return (e) => fn(...args.map((a) => a(e)));
    }
    if (t.v === '(') { const x = level(0); need(')'); return x; }
    throw new Error(`Unexpected "${t.v}"`);
  };
  if (!toks.length) return () => 0;
  const fn = level(0);
  if (i < toks.length) throw new Error(`Unexpected "${toks[i].v}"`);
  return (e) => { const r = fn(e); return Number.isFinite(r) ? r : 0; };
}

// ------------------------------------------------------------------ the operators
// eval(ctx) → [[channel, value], …]. ctx: { p: params, in: [channels of input 1..n], s: state object,
// sig: Signals (Reboxed, audio, MIDI), dt, t, beats, midi: recent MIDI messages }
const LFO_SHAPES = ['sine', 'triangle', 'saw', 'square', 'random'];
const MIDI_TYPES = ['cc', 'note', 'pitch'];

export const SIGOPS = {
  // ---------------- inputs
  midiin: {
    label: 'MIDI In', group: 'Signal In', kind: 'signal', inputs: 0, midiView: true,
    help: 'A knob, fader, pad or key of a MIDI controller plugged into this computer: its raw value 0–127 (pitch bend 0–16383), and "on" (1 while above 0). Learn picks the next control you move. Wire it into Range to get 0–1, into Binary for its bits.',
    params: [choice('type', 'Type', MIDI_TYPES), int('channel', 'MIDI channel (0 = any)', 0, 16, 0), int('number', 'CC / note number', 0, 127, 1)],
    channels: () => ['value', 'on'],
    eval({ p, midi }) {
      const key = midiKey(p);
      const raw = midi.raw[key] ?? (p.channel ? undefined : anyChannel(midi.raw, p)) ?? 0;
      return [['value', raw], ['on', raw > 0 ? 1 : 0]];
    },
  },
  reboxed: {
    label: 'Reboxed', group: 'Signal In', kind: 'signal', inputs: 0,
    help: 'A live value from Reboxed: beat, stems, levels, controller, mixer… (the list in the menu).',
    params: [text('key', 'Signal', 'pulse')],
    channels: () => ['value'],
    eval: ({ p, sig }) => [['value', sig.get(p.key)]],
  },
  beat: {
    label: 'Beat', group: 'Signal In', kind: 'signal', inputs: 0,
    help: 'The beat of the deck on air in Reboxed (or 120 BPM when nothing plays).',
    params: [],
    channels: () => ['beat', 'bar', 'pulse', 'barpulse', 'bpm', 'beats'],
    eval: ({ sig }) => [['beat', sig.get('beat')], ['bar', sig.get('bar')], ['pulse', sig.get('pulse')], ['barpulse', sig.get('barpulse')], ['bpm', sig.get('bpm') * 200], ['beats', sig.get('beats')]],
  },
  audio: {
    label: 'Sound In', group: 'Signal In', kind: 'signal', inputs: 0,
    help: 'The sound card input chosen in the Preferences (level and three bands).',
    params: [],
    channels: () => ['level', 'low', 'mid', 'high'],
    eval: ({ sig }) => [['level', sig.get('audio.level')], ['low', sig.get('audio.low')], ['mid', sig.get('audio.mid')], ['high', sig.get('audio.high')]],
  },
  constant: {
    label: 'Constant', group: 'Signal In', kind: 'signal', inputs: 0,
    help: 'A number you set (or move live with the slider).',
    params: [f('value', 'Value', -1000, 1000, 1, { soft: [0, 1] })],
    channels: () => ['value'],
    eval: ({ p }) => [['value', p.value]],
  },
  lfo: {
    label: 'LFO', group: 'Signal In', kind: 'signal', inputs: 0,
    help: 'A wave that follows the beat: one cycle every N beats.',
    params: [choice('shape', 'Shape', LFO_SHAPES), f('beats', 'Beats per cycle', 0.125, 64, 4), f('phase', 'Phase', 0, 1, 0), f('amp', 'Amplitude', 0, 100, 1, { soft: [0, 1] }), f('offset', 'Offset', -100, 100, 0, { soft: [-1, 1] })],
    channels: () => ['value'],
    eval({ p, beats, s }) {
      const pos = beats / (p.beats || 4) + p.phase;
      const t = ((pos % 1) + 1) % 1; const idx = Math.floor(pos);
      if (p.shape === 'random' && s.idx !== idx) { s.idx = idx; s.r = Math.random(); }
      const w = { sine: 0.5 - 0.5 * Math.cos(t * Math.PI * 2), triangle: 1 - Math.abs(t * 2 - 1), saw: t, square: t < 0.5 ? 1 : 0, random: s.r ?? 0 }[p.shape] ?? t;
      return [['value', p.offset + p.amp * w]];
    },
  },
  random: {
    label: 'Random', group: 'Signal In', kind: 'signal', inputs: 0,
    help: 'A new random number every N beats, gliding or jumping.',
    params: [f('beats', 'Every … beats', 0.25, 64, 1), f('min', 'Min', -100, 100, 0, { soft: [0, 1] }), f('max', 'Max', -100, 100, 1, { soft: [0, 1] }), f('glide', 'Glide', 0, 0.99, 0)],
    channels: () => ['value'],
    eval({ p, beats, s, dt }) {
      const idx = Math.floor(beats / (p.beats || 1));
      if (s.idx !== idx) { s.idx = idx; s.target = p.min + Math.random() * (p.max - p.min); }
      s.v ??= s.target;
      s.v += (s.target - s.v) * (p.glide > 0 ? 1 - Math.pow(p.glide, dt * 60) : 1);
      return [['value', s.v]];
    },
  },
  counter: {
    label: 'Counter', group: 'Signal In', kind: 'signal', inputs: 1,
    help: 'Counts up: on each rising edge of its input, or every N beats when nothing is wired. Wraps at Steps.',
    params: [f('beats', 'Step every … beats (no input)', 0.25, 64, 1), int('steps', 'Steps', 2, 1024, 8), f('threshold', 'Input threshold', -100, 100, 0.5, { soft: [0, 1] })],
    channels: () => ['count', 'norm'],
    eval({ p, in: ins, beats, s }) {
      const n = Math.max(2, p.steps);
      if (ins[0]) {
        const x = first(ins[0]);
        if (x >= p.threshold && !(s.prev >= p.threshold)) s.c = ((s.c ?? 0) + 1) % n;
        s.prev = x;
      } else s.c = ((Math.floor(beats / (p.beats || 1)) % n) + n) % n;
      const c = s.c ?? 0;
      return [['count', c], ['norm', c / (n - 1)]];
    },
  },

  // ---------------- math
  range: {
    label: 'Range', group: 'Math', kind: 'signal', inputs: 1,
    help: 'Maps a range onto another: e.g. a MIDI knob 0–127 to 0–1, or 0–1 to −90…90.',
    params: [f('inLow', 'From low', -100000, 100000, 0, { soft: [0, 127] }), f('inHigh', 'From high', -100000, 100000, 127, { soft: [0, 127] }), f('outLow', 'To low', -100000, 100000, 0, { soft: [0, 1] }), f('outHigh', 'To high', -100000, 100000, 1, { soft: [0, 1] }), choice('clamp', 'Clamp', ['on', 'off'])],
    channels: (n) => n,
    eval: ({ p, in: ins }) => each(ins[0], (v) => {
      const k = p.inHigh === p.inLow ? 0 : (v - p.inLow) / (p.inHigh - p.inLow);
      const kk = p.clamp === 'on' ? clamp(k, 0, 1) : k;
      return p.outLow + (p.outHigh - p.outLow) * kk;
    }),
  },
  binary: {
    label: 'Binary', group: 'Math', kind: 'signal', inputs: 1,
    help: 'Turns a whole number into its bits: 5 → bit0 = 1, bit1 = 0, bit2 = 1. "int" is the rounded number.',
    params: [int('bits', 'Bits', 1, 16, 7), choice('rounding', 'Rounding', ['round', 'floor'])],
    channels: (_n, p) => ['int', ...Array.from({ length: p?.bits ?? 7 }, (_, i) => `bit${i}`)],
    eval({ p, in: ins }) {
      const x = first(ins[0]);
      const n = Math.max(0, p.rounding === 'floor' ? Math.floor(x) : Math.round(x));
      return [['int', n], ...Array.from({ length: p.bits }, (_, i) => [`bit${i}`, Math.floor(n / 2 ** i) % 2])];
    },
  },
  math: {
    label: 'Math', group: 'Math', kind: 'signal', inputs: 2,
    help: 'Combines input A with input B (or with the Value when B is not wired), then gain and offset.',
    params: [choice('op', 'Operation', ['add', 'subtract', 'multiply', 'divide', 'min', 'max', 'average', 'difference', 'power', 'modulo']), f('value', 'Value (no input B)', -100000, 100000, 0, { soft: [-1, 1] }), f('gain', 'Gain after', -1000, 1000, 1, { soft: [0, 2] }), f('offset', 'Offset after', -100000, 100000, 0, { soft: [-1, 1] })],
    channels: (n) => n,
    eval: ({ p, in: ins }) => each(ins[0], (a, i) => {
      const b = bAt(ins[1], i) ?? p.value;
      const r = { add: a + b, subtract: a - b, multiply: a * b, divide: b ? a / b : 0, min: Math.min(a, b), max: Math.max(a, b), average: (a + b) / 2, difference: Math.abs(a - b), power: Math.pow(a, b), modulo: b ? ((a % b) + b) % b : 0 }[p.op];
      return (Number.isFinite(r) ? r : 0) * p.gain + p.offset;
    }),
  },
  compare: {
    label: 'Compare / Logic', group: 'Math', kind: 'signal', inputs: 2,
    help: 'Gives 1 when true, 0 when not. Compares A with B (or with the Value), or does logic on them.',
    params: [choice('op', 'Test', ['>', '>=', '<', '<=', '==', '!=', 'between', 'and', 'or', 'xor', 'not']), f('value', 'Value (no input B)', -100000, 100000, 0.5, { soft: [0, 1] }), f('high', 'Up to (between)', -100000, 100000, 1, { soft: [0, 1] })],
    channels: (n) => n,
    eval: ({ p, in: ins }) => each(ins[0], (a, i) => {
      const b = bAt(ins[1], i) ?? p.value;
      const A = a > 0.5; const B = b > 0.5;
      return { '>': a > b, '>=': a >= b, '<': a < b, '<=': a <= b, '==': Math.abs(a - b) < 1e-6, '!=': Math.abs(a - b) >= 1e-6, between: a >= b && a <= p.high, and: A && B, or: A || B, xor: A !== B, not: !A }[p.op] ? 1 : 0;
    }),
  },
  round: {
    label: 'Round / Steps', group: 'Math', kind: 'signal', inputs: 1,
    help: 'Snaps the value to steps (Step = 1: whole numbers; 0.25: quarters).',
    params: [f('step', 'Step', 0.0001, 1000, 1, { soft: [0, 1] }), choice('mode', 'Mode', ['round', 'floor', 'ceil'])],
    channels: (n) => n,
    eval: ({ p, in: ins }) => each(ins[0], (v) => Math[p.mode](v / p.step) * p.step),
  },
  clamp: {
    label: 'Limit', group: 'Math', kind: 'signal', inputs: 1,
    help: 'Keeps the value between Min and Max.',
    params: [f('min', 'Min', -100000, 100000, 0, { soft: [0, 1] }), f('max', 'Max', -100000, 100000, 1, { soft: [0, 1] })],
    channels: (n) => n,
    eval: ({ p, in: ins }) => each(ins[0], (v) => clamp(v, Math.min(p.min, p.max), Math.max(p.min, p.max))),
  },
  smooth: {
    label: 'Smooth', group: 'Math', kind: 'signal', inputs: 1,
    help: 'Follows the input slowly: Rise and Fall in seconds (0 = at once).',
    params: [f('rise', 'Rise (s)', 0, 10, 0.05), f('fall', 'Fall (s)', 0, 10, 0.3)],
    channels: (n) => n,
    eval({ p, in: ins, s, dt }) {
      s.v ??= [];
      return each(ins[0], (x, i) => {
        const cur = s.v[i] ?? x; const tc = x > cur ? p.rise : p.fall;
        s.v[i] = cur + (x - cur) * (tc > 0 ? 1 - Math.exp(-dt / tc) : 1);
        return s.v[i];
      });
    },
  },
  trigger: {
    label: 'Trigger', group: 'Math', kind: 'signal', inputs: 1,
    help: 'Flashes to 1 when the input goes above the threshold, then fades.',
    params: [f('threshold', 'Threshold', -100000, 100000, 0.5, { soft: [0, 1] }), f('fade', 'Fade (s)', 0.01, 10, 0.25)],
    channels: (n) => n,
    eval({ p, in: ins, s, dt }) {
      s.prev ??= []; s.v ??= [];
      return each(ins[0], (x, i) => {
        if (x >= p.threshold && !(s.prev[i] >= p.threshold)) s.v[i] = 1;
        else s.v[i] = (s.v[i] ?? 0) * Math.exp(-dt / p.fade);
        s.prev[i] = x;
        return s.v[i];
      });
    },
  },
  toggle: {
    label: 'Toggle', group: 'Math', kind: 'signal', inputs: 1,
    help: 'Each press (the input going above the threshold) switches between 0 and 1.',
    params: [f('threshold', 'Threshold', -100000, 100000, 0.5, { soft: [0, 1] })],
    channels: (n) => n,
    eval({ p, in: ins, s }) {
      s.prev ??= []; s.on ??= [];
      return each(ins[0], (x, i) => {
        if (x >= p.threshold && !(s.prev[i] >= p.threshold)) s.on[i] = !s.on[i];
        s.prev[i] = x;
        return s.on[i] ? 1 : 0;
      });
    },
  },
  hold: {
    label: 'Sample & Hold', group: 'Math', kind: 'signal', inputs: 2,
    help: 'Keeps the value of input A, and takes a new one each time input B rises (B not wired: every N beats).',
    params: [f('beats', 'Every … beats (no input B)', 0.25, 64, 1)],
    channels: (n) => n,
    eval({ p, in: ins, s, beats }) {
      let fire;
      if (ins[1]) { const b = first(ins[1]); fire = b > 0.5 && !(s.prevB > 0.5); s.prevB = b; } else { const idx = Math.floor(beats / p.beats); fire = s.idx !== idx; s.idx = idx; }
      if (fire || !s.v) s.v = (ins[0] ?? [['value', 0]]).map(([, v]) => v);
      return each(ins[0], (_v, i) => s.v[i] ?? 0);
    },
  },
  expression: {
    label: 'Expression', group: 'Math', kind: 'signal', inputs: 4,
    help: 'Your own formula. a b c d = inputs 1–4, v = this channel of input 1, t = seconds, beat = beats counted. Ex: round(a / 127 * 8), bit(a, 3), a > 64, sin(t * 2) * 0.5 + 0.5',
    params: [text('expr', 'Formula', 'v / 127')],
    channels: (n) => n,
    eval({ p, in: ins, s, t, beats }) {
      if (s.src !== p.expr) { s.src = p.expr; try { s.fn = compileExpr(p.expr); s.err = null; } catch (err) { s.fn = () => 0; s.err = err.message; } }
      const env = { a: first(ins[0]), b: first(ins[1]), c: first(ins[2]), d: first(ins[3]), t, beat: beats };
      return each(ins[0], (v, i) => s.fn({ ...env, v, i }));
    },
  },
  select: {
    label: 'Pick Channel', group: 'Math', kind: 'signal', inputs: 1,
    help: 'Keeps one channel of its input (e.g. bit3 of a Binary, or bpm of a Beat).',
    params: [text('name', 'Channel name or number', '0')],
    channels: () => ['value'],
    eval({ p, in: ins }) {
      const ch = ins[0] ?? [];
      const byName = ch.find(([k]) => k === p.name);
      const n = Number(p.name);
      return [['value', byName ? byName[1] : (Number.isInteger(n) ? ch[n]?.[1] ?? 0 : 0)]];
    },
  },
  merge: {
    label: 'Merge', group: 'Math', kind: 'signal', inputs: 4,
    help: 'Puts the channels of up to 4 inputs side by side (named 1:value, 2:value…).',
    params: [],
    channels: (n) => n,
    eval: ({ in: ins }) => ins.flatMap((ch, k) => (ch ?? []).map(([name, v]) => [`${k + 1}:${name}`, v])),
  },
};

export function midiKey(p) {
  if (p.type === 'pitch') return `midi.pitch.${p.channel}`;
  return `midi.${p.type}.${p.channel}.${p.number}`;
}
function anyChannel(raw, p) {
  for (let c = 1; c <= 16; c++) {
    const k = p.type === 'pitch' ? `midi.pitch.${c}` : `midi.${p.type}.${c}.${p.number}`;
    if (raw[k] !== undefined) return raw[k];
  }
  return undefined;
}

/** The order to evaluate signal nodes: inputs first (loops are cut). */
export function signalOrder(patch, ops) {
  const out = []; const state = new Map();
  const visit = (id) => {
    const n = patch.nodes[id];
    if (!n || ops[n.op]?.kind !== 'signal' || state.get(id)) return;
    state.set(id, 1);
    n.inputs.forEach(visit);
    state.set(id, 2); out.push(id);
  };
  Object.keys(patch.nodes).forEach(visit);
  return out;
}

/**
 * Evaluate every signal node once (call each frame). Publishes `op.<id>.<channel>` into sig.v and
 * returns { id: [[channel, value], …] }. `store` keeps per-node state between frames; `order` is
 * signalOrder's answer when it is already known (the engine works it out once per patch).
 */
export function evalSignals(patch, ops, sig, store, { dt, t, midi, order = signalOrder(patch, ops) }) {
  const outs = {};
  const beats = sig.get('beats');
  for (const id of order) {
    const n = patch.nodes[id]; const def = ops[n.op];
    const s = store.get(id) ?? {}; store.set(id, s);
    const vals = { ...n.params };
    for (const [k, b] of Object.entries(n.binds ?? {})) {
      const pd = def.params.find((x) => x.id === k);
      if (pd && b?.src) vals[k] = clamp(sig.apply ? sig.apply(`${id}.${k}`, n.params[k], b, pd) : n.params[k], pd.min, pd.max);
    }
    let ch;
    if (n.bypass) ch = outs[n.inputs[0]] ?? [['value', 0]];
    else {
      try { ch = def.eval({ p: vals, in: n.inputs.map((x) => (x ? outs[x] ?? null : null)), s, sig, dt, t, beats, midi }); } catch { ch = [['value', 0]]; }
    }
    outs[id] = ch;
    s.chans = ch.map(([k]) => k);
    for (const [k, v] of ch) sig.v[`op.${id}.${k}`] = Number.isFinite(v) ? v : 0;
  }
  for (const id of [...store.keys()]) if (!patch.nodes[id]) store.delete(id);
  return outs;
}
