// From the picture to DMX: every light looks at its own zone of the picture and takes its colour from it
// (one colour per pixel for bars and panels, the brightest spot for moving heads).
import { COLOURS } from './profile.js';
import { layout, sizeOf } from './rig.js';

export const EYE = [128, 72];     // the small picture the lights look at
const clamp = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Mean colour of a zone (0–1, top-left origin) of an RGBA picture stored bottom row first (as WebGL reads it). */
export function meanOf(px, W, H, x, y, w, h) {
  const x0 = Math.min(W - 1, Math.floor(x * W)); const x1 = Math.max(x0 + 1, Math.min(W, Math.round((x + w) * W)));
  const y0 = Math.min(H - 1, Math.floor(y * H)); const y1 = Math.max(y0 + 1, Math.min(H, Math.round((y + h) * H)));
  let r = 0; let g = 0; let b = 0;
  for (let j = y0; j < y1; j++) for (let i = x0, k = ((H - 1 - j) * W + x0) * 4; i < x1; i++, k += 4) { r += px[k]; g += px[k + 1]; b += px[k + 2]; }
  const n = (x1 - x0) * (y1 - y0) * 255;
  return [r / n, g / n, b / n];
}

/** Where the light of a zone is, 0–1 from its top-left corner (null when it is dark). */
export function centreOf(px, W, H, x, y, w, h) {
  const x0 = Math.min(W - 1, Math.floor(x * W)); const x1 = Math.max(x0 + 1, Math.min(W, Math.round((x + w) * W)));
  const y0 = Math.min(H - 1, Math.floor(y * H)); const y1 = Math.max(y0 + 1, Math.min(H, Math.round((y + h) * H)));
  let s = 0; let sx = 0; let sy = 0;
  for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) { const k = ((H - 1 - j) * W + i) * 4; const l = (Math.max(px[k], px[k + 1], px[k + 2]) / 255) ** 4; s += l; sx += l * (i + 0.5 - x0); sy += l * (j + 0.5 - y0); }
  return s > 0.01 ? [sx / s / (x1 - x0), sy / s / (y1 - y0)] : null;
}

const HUE = ([r, g, b]) => { const M = Math.max(r, g, b); const d = M - Math.min(r, g, b); if (!d) return 0; return (M === r ? ((g - b) / d + 6) % 6 : M === g ? (b - r) / d + 2 : (r - g) / d + 4) / 6; };

/** A colour shared between the lamps a light really has. `c` 0–1. */
export function lamps([r, g, b], has) {
  const v = { red: r, green: g, blue: b, white: 0, amber: 0, uv: 0, lime: 0, cyan: 0, magenta: 0, yellow: 0, indigo: 0, warm: 0, cool: 0 };
  const M = Math.max(r, g, b);
  Object.assign(v, { subc: 1 - r, subm: 1 - g, suby: 1 - b, hue: HUE([r, g, b]), sat: M ? 1 - Math.min(r, g, b) / M : 0, val: M });
  if (!has.has('red')) { const l = has.has('subc') || has.has('hue') ? 0 : M; v.white = v.warm = v.cool = l; v.amber = l && !has.has('white') && !has.has('warm') && !has.has('cool') ? l : 0; return v; }
  const take = (name, a) => { // as much of that lamp as the colour holds, less of the others
    if (!has.has(name)) return; const n = Math.min(...['red', 'green', 'blue'].map((k, i) => (a[i] ? v[k] / a[i] : Infinity)));
    v[name] = Math.min(1, n); v.red -= v[name] * a[0]; v.green -= v[name] * a[1]; v.blue -= v[name] * a[2];
  };
  const whites = ['white', 'warm', 'cool'].filter((k) => has.has(k));
  if (whites.length) { const w = Math.min(v.red, v.green, v.blue); v.red -= w; v.green -= w; v.blue -= w; for (const k of whites) v[k] = whites.length > 1 && k === 'warm' && has.has('cool') ? w * 0.6 : w; }
  take('amber', [1, 0.55, 0]); take('yellow', [1, 1, 0]); take('lime', [0.6, 1, 0]); take('cyan', [0, 1, 1]); take('magenta', [1, 0, 1]);
  return v;
}

/** The slot of a colour wheel closest to a colour (the one in place keeps a small advantage: wheels are slow). */
export function slotOf(w, [r, g, b], now = null) {
  const M = Math.max(r, g, b); if (M < 0.02) return w.find(([, x]) => x === '000000')?.[0] ?? now ?? w[0][0];
  const want = [r / M, g / M, b / M]; let best = w[0][0]; let far = Infinity;
  for (const [v, x] of w) {
    const c = [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16) / 255); const top = Math.max(...c); if (top < 0.05) continue;
    const d = c.reduce((s, q, i) => s + (q / top - want[i]) ** 2, 0) * (v === now ? 0.6 : 1);
    if (d < far) { far = d; best = v; }
  }
  return best;
}

export class Lights {
  constructor() { this.rig = null; this.plan = []; this.state = new Map(); this.universes = new Map(); this.shown = new Map(); this.at = null; }

  setRig(rig) {
    this.rig = rig; this.plan = rig.lights.map((l) => { const { slots, grid } = layout(l.profile, l.mode); return { l, slots, grid, has: new Set(slots.map((s) => s.r)), pixels: slots.some((s) => s.p >= 0) }; });
    for (const id of this.state.keys()) if (!rig.lights.some((l) => l.id === id)) this.state.delete(id);
    this.universes = new Map(); for (const { l } of this.plan) if (!this.universes.has(l.universe)) this.universes.set(l.universe, new Uint8Array(512));
    for (const o of rig.outputs) for (let i = 0; i < o.count; i++) if (!this.universes.has(o.universe + i)) this.universes.set(o.universe + i, new Uint8Array(512));
  }

  /**
   * One DMX frame. px: the picture (EYE size, null = black), t: seconds, spot: a light shown at full to find it.
   * @returns {Map<number, Uint8Array>} universe -> 512 values
   */
  frame(px, t, spot = null) {
    const { rig } = this; if (!rig) return this.universes;
    const dt = this.at === null ? 0.025 : Math.max(0, Math.min(0.5, t - this.at)); this.at = t;
    for (const u of this.universes.values()) u.fill(0);
    this.shown.clear();
    for (const p of this.plan) this.light(p, px, dt, spot === p.l.id, this.universes.get(p.l.universe));
    return this.universes;
  }

  light({ l, slots, grid: [W, H], has, pixels }, px, dt, spot, out) {
    let st = this.state.get(l.id); const n = pixels ? W * H : 0;
    if (!st || st.cells.length !== n) this.state.set(l.id, (st = { all: [0, 0, 0], cells: Array.from({ length: n }, () => [0, 0, 0]), pan: l.pan, tilt: l.tilt, wheel: null }));
    // how much of the way is done in one frame: the same speed whatever the frame rate
    const go = l.smooth ? 1 - l.smooth ** (dt * 40) : 1; const { gamma, master } = this.rig;
    const toward = (now, want) => { for (let i = 0; i < 3; i++) { now[i] += (want[i] - now[i]) * go; if (now[i] < 0.0005) now[i] = 0; } return now; };
    const see = (x, y, w, h) => (spot ? [1, 1, 1] : px ? meanOf(px, EYE[0], EYE[1], x, y, w, h).map((v) => v ** gamma) : [0, 0, 0]);
    toward(st.all, see(l.x, l.y, l.w, l.h));
    for (let i = 0; i < n; i++) { const cx = l.flip ? W - 1 - (i % W) : i % W; toward(st.cells[i], see(l.x + (cx / W) * l.w, l.y + (Math.floor(i / W) / H) * l.h, l.w / W, l.h / H)); }
    if (has.has('pan') || has.has('tilt')) {
      const c = l.move === 'follow' && !spot && px ? centreOf(px, EYE[0], EYE[1], l.x, l.y, l.w, l.h) : null;
      const slow = 1 - 0.97 ** (dt * 40); // a head is heavy: it glides
      const want = l.move === 'follow' ? (c ? [l.pan + ((l.flip ? 1 - c[0] : c[0]) - 0.5) * l.span, l.tilt + (c[1] - 0.5) * l.span] : null) : [l.pan, l.tilt];
      if (want) { st.pan += (clamp(want[0]) - st.pan) * (l.move === 'follow' ? slow : 1); st.tilt += (clamp(want[1]) - st.tilt) * (l.move === 'follow' ? slow : 1); }
    }
    this.shown.set(l.id, st.all);
    // a light with a dimmer keeps full colours and dims; without one its colours carry the level
    const lead = slots.some((s) => s.r === 'dim' && s.p < 0); const level = l.level * master;
    const topAll = Math.max(...st.all); const topAny = n ? Math.max(topAll, ...st.cells.map((c) => Math.max(...c))) : topAll;
    // nothing in it dims (filters, a wheel, a plain lamp): its shutter closes in the dark
    const blinks = !slots.some((s) => s.r === 'dim' || s.r === 'val' || COLOURS.includes(s.r));
    const seen = new Map();
    const values = (p) => {
      let v = seen.get(p); if (v) return v;
      const c = p >= 0 && st.cells[p] ? st.cells[p] : st.all; const own = p >= 0 && slots.some((s) => s.r === 'dim' && s.p === p);
      const top = own ? Math.max(...c) : lead ? topAny : 0; const k = top > 0 ? 1 / top : lead || own ? 0 : level;
      const x = c.map((q) => clamp(q * k)); v = lamps(x, has); v.top = Math.max(...c);
      seen.set(p, v); return v;
    };
    for (let i = 0; i < slots.length; i++) {
      const at = l.address - 1 + i; if (at > 511) break;
      const s = slots[i]; let v;
      if (l.set[i] !== undefined) v = l.set[i];
      else if (s.r === 'pan' || s.r === 'tilt') { const x = Math.round(clamp(st[s.r]) * 65535); v = s.f ? x & 255 : x >> 8; } else if (s.r === 'other' || s.r === 'zoom') v = s.d;
      else if (l.hold && !spot) v = 0;
      else if (s.r === 'shutter') v = blinks && topAny * level < 0.03 ? 0 : s.o ?? s.d;
      else if (s.r === 'wheel') v = st.wheel = slotOf(s.w, st.all, st.wheel);
      else {
        const x = s.r === 'dim' ? clamp((s.p >= 0 ? values(s.p).top * (lead ? 1 / (topAny || 1) : level) : topAny * level)) : clamp(values(s.p)[s.r] ?? 0);
        const q = Math.round(x * 65535); v = s.f ? q & 255 : s.k ? (q ? Math.round(s.k[0] + (q / 65535) * (s.k[1] - s.k[0])) : 0) : q >> 8;
      }
      out[at] = v;
    }
  }
}
export { sizeOf };
