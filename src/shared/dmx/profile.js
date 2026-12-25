// What a light can do, in one short form whatever file it came from:
//   {brand, model, type, src, ch: [channel], modes: [{n: name, c: [channel index], p?: [pixel], g?: [columns, rows]}]}
//   channel: {n: name, r: role, d?: value at rest, f?: 1 (the fine half), o?: value that lets light out,
//             k?: [from, to] (the dimming part of a mixed channel), w?: [[value, 'rrggbb']] (colour wheel), i?: 1 (inverted)}
// A pixel is a cell of the mode's grid (row by row); -1 or none: the whole light.
export const COLOURS = ['red', 'green', 'blue', 'white', 'amber', 'uv', 'lime', 'cyan', 'magenta', 'yellow', 'indigo', 'warm', 'cool'];
export const ROLES = [...COLOURS, 'subc', 'subm', 'suby', 'hue', 'sat', 'val', 'dim', 'shutter', 'wheel', 'pan', 'tilt', 'zoom', 'other'];
/** Lights that wait for a person: a laser or smoke never starts by itself. */
export const HELD = ['Laser', 'Smoke', 'Hazer', 'Fan', 'Pyro'];

const byte = (v, or = 0) => (Number.isFinite(+v) ? Math.max(0, Math.min(255, Math.round(+v))) : or);
const text = (s, n = 80) => String(s ?? '').replace(/[\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n).trim();

/** Keep only what is known and in range (files come from anywhere). */
export function cleanProfile(p) {
  const ch = (Array.isArray(p?.ch) ? p.ch : []).slice(0, 2048).map((c) => {
    const o = { n: text(c?.n, 60) || 'Channel', r: ROLES.includes(c?.r) ? c.r : 'other' };
    if (byte(c?.d)) o.d = byte(c.d);
    if (c?.f) o.f = 1;
    if (c?.i) o.i = 1;
    if (c?.o !== undefined) o.o = byte(c.o);
    if (Array.isArray(c?.k) && byte(c.k[1]) > byte(c.k[0])) o.k = [byte(c.k[0]), byte(c.k[1])];
    if (Array.isArray(c?.w)) { const w = c.w.filter((s) => /^[0-9a-f]{6}$/i.test(s?.[1])).slice(0, 64).map(([v, x]) => [byte(v), x.toLowerCase()]); if (w.length) o.w = w; }
    if (o.r === 'wheel' && !o.w) o.r = 'other';
    return o;
  });
  const modes = (Array.isArray(p?.modes) ? p.modes : []).slice(0, 80).map((m) => {
    const c = (Array.isArray(m?.c) ? m.c : []).map(Number).filter((i) => i === -1 || (Number.isInteger(i) && ch[i])).slice(0, 512);
    const o = { n: text(m?.n, 60) || `${c.length} channels`, c };
    if (Array.isArray(m?.p) && m.p.some((x) => x >= 0)) {
      o.p = c.map((_, i) => (Number.isInteger(m.p[i]) && m.p[i] >= 0 && m.p[i] < 4096 ? m.p[i] : -1));
      const n = Math.max(...o.p) + 1; const [w, h] = Array.isArray(m.g) ? m.g.map(Number) : [];
      o.g = Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0 && w * h >= n && w * h <= 4096 ? [w, h] : [n, 1];
    }
    return o;
  }).filter((m) => m.c.length);
  const out = { brand: text(p?.brand, 60) || 'Other', model: text(p?.model, 80) || 'Light', type: text(p?.type, 30) || 'Other', src: text(p?.src, 10) || 'own', ch, modes };
  if (!modes.length) throw new Error('This light has no usable DMX mode');
  return out;
}

/**
 * One mode laid out: its DMX slots in order, each with what drives it.
 * @returns {{slots: {n: string, r: string, p: number, d: number}[], grid: [number, number]}}
 */
export function layout(profile, mode) {
  const m = profile.modes[mode] ?? profile.modes[0];
  const slots = m.c.map((i, k) => (i < 0 ? { n: '—', r: 'other', p: -1, d: 0 } : { ...profile.ch[i], d: profile.ch[i].d ?? 0, p: m.p?.[k] ?? -1 }));
  let grid = m.g ?? [1, 1];
  // no pixels said, but "Red" several times: the first Red, Green, Blue go together, then the second ones
  if (!m.p) {
    const packs = ['Dimmer', 'Generic'].includes(profile.type) && !slots.some((s) => COLOURS.includes(s.r));
    const times = new Map();
    for (const s of slots) if (COLOURS.includes(s.r) || (packs && s.r === 'dim')) { const key = `${s.r}${s.f ? '+' : ''}`; const n = times.get(key) ?? 0; times.set(key, n + 1); s.p = n; }
    const most = Math.max(1, ...times.values());
    if (most === 1) for (const s of slots) s.p = -1;
    else {
      // a colour that is there once (a common white…) follows the whole light
      for (const s of slots) if (s.p >= 0 && times.get(`${s.r}${s.f ? '+' : ''}`) === 1) s.p = -1;
      grid = [most, 1];
    }
  }
  const has = (...r) => slots.some((s) => r.includes(s.r));
  if (!has('dim')) for (const s of slots) if (s.r === 'shutter' && s.k) s.r = 'dim';
  const mixes = has('red', 'subc', 'hue');
  for (const s of slots) if (s.r === 'wheel' && mixes) s.r = 'other';
  return { slots, grid };
}

/** The mode to start with: the shortest one that mixes colours, else the shortest that dims, else the first. */
export function bestMode(profile) {
  const with_ = (...r) => profile.modes.map((m, i) => ({ i, n: m.c.length, ok: m.c.some((k) => r.includes(profile.ch[k]?.r)) })).filter((m) => m.ok).sort((a, b) => a.n - b.n)[0]?.i;
  return with_('red', 'subc') ?? with_('hue') ?? with_('dim', 'white', 'warm', 'cool') ?? 0;
}

/** A light made by hand: its channels in the order of its manual. */
export function ownProfile({ brand, model, type, channels }) {
  return cleanProfile({ brand, model, type, src: 'own', ch: channels.map((c) => ({ n: c.n || c.r, r: c.r, f: c.f, d: c.d, ...(c.r === 'shutter' ? { o: c.d ?? 255 } : {}) })), modes: [{ n: `${channels.length} channels`, c: channels.map((_, i) => i) }] });
}

const NAMED = [['white', 'ffffff'], ['red', 'ff0000'], ['green', '00ff00'], ['blue', '0000ff'], ['yellow', 'ffff00'], ['cyan', '00ffff'], ['magenta', 'ff00ff'], ['purple', '8000ff'], ['violet', '8000ff'], ['pink', 'ff60a0'], ['orange', 'ff8000'], ['amber', 'ffa000'], ['black ?out', '000000']].map(([n, x]) => [new RegExp(`\\b${n}\\b`, 'i'), x]);
/** The colour a value is named after: "Red + Green" is yellow. */
export function namedColour(s) {
  const got = NAMED.filter(([re]) => re.test(s)).map(([, x]) => x); if (!got.length || /fade|chang|strob|chase|auto|sound|speed|cycle|rainbow|shake|gobo/i.test(s)) return null;
  return [0, 2, 4].map((i) => Math.max(...got.map((x) => parseInt(x.slice(i, i + 2), 16))).toString(16).padStart(2, '0')).join('');
}

/** Values nobody should send by accident. */
const DANGER = /reset|lamp|shut ?down|calibrat|factory/i;
const REST = /no ?func|nothing|not used|unused|no effect|\bnone\b|^off\b|\boff$|disabled?|manual|dmx|normal|default|^open|no gobo|no colou?r|^white|idle|stop/i;
const STILL = /\bstop|no rotation|not rotating/i; const middle = (c) => Math.round((c.min + c.max) / 2);
/** A head that turns without end is a speed, not a place: it must stand still. */
export const ENDLESS = /contin|endless|infinit|unlimited|rotat|spin/i;
/** Where a channel of effects, gobos… does nothing. caps: [{min, max, text, preset}] */
export function restOf(caps) {
  if (!caps.length) return 0;
  const good = (c) => REST.test(c.text) && !DANGER.test(c.text);
  const zero = caps.find((c) => c.min <= 0 && c.max >= 0);
  if (zero && (good(zero) || (!DANGER.test(zero.text) && !/black ?out|closed?|auto|sound|music|program|clockwise|\bc?cw\b|rotat|spin|contin/i.test(zero.text)))) return 0;
  return (caps.find((c) => STILL.test(c.text)) ? middle(caps.find((c) => STILL.test(c.text))) : caps.find(good)?.min) ?? 0;
}

const OPEN = /\bopen\b|no strobe|strobe off|\bon\b|full|no func|steady|continuous|static/i;
/** The value that lets light out of a shutter / strobe channel. */
export function openOf(caps) {
  const c = caps.find((x) => x.preset === 'ShutterOpen') ?? caps.find((x) => OPEN.test(x.text) && !/clos|black/i.test(x.text));
  return c ? Math.round((c.min + c.max) / 2) : restOf(caps);
}

/** The part of a mixed channel that dims, or null when all of it does. */
export function dimPart(caps) {
  const c = caps.filter((x) => x.max - x.min > 40 && /dimm|intens|bright|0 ?%? ?(-|to|–|\.+) ?100|master/i.test(x.text) && !/strob|speed|pulse/i.test(x.text)).sort((a, b) => (b.max - b.min) - (a.max - a.min))[0];
  return c && (c.min > 1 || c.max < 254) ? [c.min, c.max] : null;
}
