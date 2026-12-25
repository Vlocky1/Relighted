// The lights of the place and how they are fed: kept on this computer, not in a patch (the same rig
// plays every patch).
import { cleanProfile, HELD, layout } from './profile.js';

export const OUTPUTS = ['artnet', 'sacn', 'enttec', 'opendmx'];
export const MOVES = ['still', 'follow'];
const num = (v, lo, hi, or) => (v === null || v === '' || !Number.isFinite(+v) ? or : Math.max(lo, Math.min(hi, +v)));
const int = (v, lo, hi, or) => Math.round(num(v, lo, hi, or));
const id = (s, or) => (/^[a-z0-9_-]{1,24}$/i.test(s ?? '') ? s : or);
/** An address of the network: numbers only, so that nothing has to be looked up. */
export const okHost = (h) => /^(\d{1,3})(\.\d{1,3}){3}$/.test(h ?? '') && h.split('.').every((n) => +n < 256);

export const emptyRig = () => ({ on: false, master: 1, gamma: 2, outputs: [], lights: [] });

export function cleanOutput(o, i = 0) {
  const kind = OUTPUTS.includes(o?.kind) ? o.kind : 'artnet'; const serial = kind === 'enttec' || kind === 'opendmx';
  const out = { id: id(o?.id, `o${i + 1}`), kind, universe: int(o?.universe, 1, 512, 1), count: serial ? 1 : int(o?.count, 1, 64, 1) };
  if (serial) out.port = String(o?.port ?? '').slice(0, 60);
  else { out.host = okHost(o?.host) ? o.host : ''; out.first = kind === 'artnet' ? int(o?.first, 0, 32767, 0) : int(o?.first, 1, 63999, 1); }
  return out;
}

export function cleanLight(l, i = 0) {
  const profile = cleanProfile(l?.profile); const mode = int(l?.mode, 0, profile.modes.length - 1, 0); const size = profile.modes[mode].c.length;
  const w = num(l?.w, 0.01, 1, 0.2); const h = num(l?.h, 0.01, 1, 0.3);
  const set = {}; for (const [k, v] of Object.entries(l?.set ?? {})) if (/^\d+$/.test(k) && +k < size && Number.isFinite(+v)) set[k] = int(v, 0, 255, 0);
  return { id: id(l?.id, `l${i + 1}`), name: String(l?.name ?? '').trim().slice(0, 60) || profile.model, profile, mode,
    universe: int(l?.universe, 1, 512, 1), address: int(l?.address, 1, Math.max(1, 513 - size), 1),
    x: num(l?.x, 0, 1 - w, 0), y: num(l?.y, 0, 1 - h, 0), w, h, flip: !!l?.flip, level: num(l?.level, 0, 1, 1), smooth: num(l?.smooth, 0, 0.98, 0.3),
    move: MOVES.includes(l?.move) ? l.move : 'follow', span: num(l?.span, 0, 1, 0.25), pan: num(l?.pan, 0, 1, 0.5), tilt: num(l?.tilt, 0, 1, 0.5),
    hold: l?.hold === undefined ? HELD.includes(profile.type) : !!l.hold, set };
}

/** A rig as it must be, whatever the file says: a light that cannot be read is left out. */
export function cleanRig(r) {
  const own = new Set(); const uniq = (x) => { let k = x.id; for (let n = 2; own.has(k); n++) k = `${x.id}_${n}`; own.add(k); x.id = k; return x; };
  const lights = []; for (const l of Array.isArray(r?.lights) ? r.lights.slice(0, 1000) : []) { try { lights.push(uniq(cleanLight(l, lights.length))); } catch { /* unreadable */ } }
  return { on: !!r?.on, master: num(r?.master, 0, 1, 1), gamma: num(r?.gamma, 1, 3, 2), outputs: (Array.isArray(r?.outputs) ? r.outputs.slice(0, 32) : []).map((o, i) => uniq(cleanOutput(o, i))), lights };
}

export const sizeOf = (l) => l.profile.modes[l.mode].c.length;

/** The first free place for `size` channels, from a universe on. */
export function freeAddress(lights, size, from = 1) {
  for (let u = from; u <= 512; u++) {
    const there = lights.filter((l) => l.universe === u).sort((a, b) => a.address - b.address); let at = 1;
    for (const l of there) { if (l.address - at >= size) break; at = Math.max(at, l.address + sizeOf(l)); }
    if (at + size <= 513) return { universe: u, address: at };
  }
  return { universe: 1, address: 1 };
}

/** Lights that share channels with another one (two of the same kind on the same address are twins: fine). */
export function overlaps(lights) {
  const bad = new Set();
  for (let i = 0; i < lights.length; i++) for (let j = i + 1; j < lights.length; j++) {
    const a = lights[i]; const b = lights[j];
    if (a.universe !== b.universe || a.address + sizeOf(a) <= b.address || b.address + sizeOf(b) <= a.address) continue;
    if (a.address === b.address && a.profile.model === b.profile.model && a.mode === b.mode) continue;
    bad.add(a.id); bad.add(b.id);
  }
  return bad;
}

/** Side by side over the whole picture, in the order of the list. */
export function spread(lights) { const n = lights.length; return lights.map((l, i) => ({ ...l, x: i / n, w: 1 / n, y: 0, h: 1 })); }

export { layout };
