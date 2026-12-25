// Makes src/data/fixtures from two open libraries (their files are read, nothing of them is run but the
// Open Fixture Library's own model):
//   node scripts/build-fixtures.mjs <qlcplus checkout> <open-fixture-library checkout>
// One file per brand, and index.json: [brand, file, [[model, type, number of modes, place in the file], …]].
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fromQxf } from '../src/shared/dmx/convert.js';
import { cleanProfile, ENDLESS, namedColour, openOf, restOf } from '../src/shared/dmx/profile.js';

const [qlc, ofl] = process.argv.slice(2);
const out = join(import.meta.dirname, '..', 'src', 'data', 'fixtures');
const key = (s) => s.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '');
const SAME = { adj: 'americandj', etcelectronictheatrecontrols: 'etc', claypakyspa: 'claypaky', robelighting: 'robe', martinprofessional: 'martin', eurolitesteinigke: 'eurolite' };
const brandKey = (b) => SAME[key(b)] ?? key(b);
const all = new Map(); const failed = []; const brands = new Map(); let twice = 0;
const add = (p) => { const b = brandKey(p.brand); if (!brands.has(b)) brands.set(b, p.brand); p.brand = brands.get(b); const k = `${b}/${key(p.model).replace(new RegExp(`^${b}`), '')}`; if (all.has(k)) twice++; else all.set(k, p); };

for (const d of (await readdir(join(qlc, 'resources', 'fixtures'), { withFileTypes: true })).filter((x) => x.isDirectory())) {
  for (const f of (await readdir(join(qlc, 'resources', 'fixtures', d.name))).filter((x) => x.endsWith('.qxf'))) {
    try { add(fromQxf(await readFile(join(qlc, 'resources', 'fixtures', d.name, f), 'utf8'))); } catch (err) { failed.push(`${f}: ${err.message}`); }
  }
}
const nQlc = all.size;

// ---- Open Fixture Library
const { fixtureFromFile } = await import(pathToFileURL(join(ofl, 'lib', 'model.js')));
const ROLE = { Red: 'red', Green: 'green', Blue: 'blue', White: 'white', 'Warm White': 'warm', 'Cold White': 'cool', Amber: 'amber', UV: 'uv', Lime: 'lime', Indigo: 'indigo', Cyan: 'cyan', Magenta: 'magenta', Yellow: 'yellow' };
const TYPE = { 'Moving Head': 'Moving Head', Scanner: 'Scanner', Laser: 'Laser', Smoke: 'Smoke', Hazer: 'Hazer', Fan: 'Fan', Strobe: 'Strobe', 'Pixel Bar': 'LED Bar (Pixels)', 'Color Changer': 'Color Changer', Dimmer: 'Dimmer', Flower: 'Flower', Effect: 'Effect' };
function oflChannel(c, fx) {
  const caps = c.capabilities.map((q) => { const r = q.getDmxRangeWithResolution(1); const one = q.colors?.allColors?.length === 1 ? q.colors.allColors[0] : q.wheelSlot?.length === 1 || q.wheelSlot?.[0]?.colors ? q.wheelSlot?.[0]?.colors?.allColors?.[0] : null; return { min: r.start, max: r.end, text: `${q.name}`, type: q.type, open: q.type === 'ShutterStrobe' && q.shutterEffect === 'Open', col: /^#[0-9a-f]{6}$/i.test(one ?? '') ? one.slice(1) : namedColour(q.name) }; });
  const d = c.hasDefaultValue ? c.getDefaultValueWithResolution(1) : null; const n = c.name;
  const t = c.type; const base = { n };
  if (t === 'Single Color' && ROLE[c.color]) return { ...base, r: ROLE[c.color] };
  if (t === 'Intensity' || (t === 'Dimmer')) { const k = caps.filter((q) => q.type === 'Intensity').sort((a, b) => (b.max - b.min) - (a.max - a.min))[0]; return { ...base, r: 'dim', ...(k && (k.min > 1 || k.max < 254) ? { k: [k.min, k.max] } : {}) }; }
  if (t === 'Pan Continuous' || t === 'Tilt Continuous' || ((t === 'Pan' || t === 'Tilt') && (ENDLESS.test(n) || caps.some((q) => /Continuous/.test(q.type))))) return { ...base, r: 'other', d: d ?? restOf(caps) };
  if (t === 'Pan') return { ...base, r: 'pan' }; if (t === 'Tilt') return { ...base, r: 'tilt' };
  if (t === 'Zoom') return { ...base, r: 'zoom', d: d ?? 128 };
  if (t === 'Shutter' || t === 'Strobe') {
    const open = caps.find((q) => q.open); const k = caps.find((q) => q.type === 'Intensity' && q.max - q.min > 40);
    const o = open ? Math.round((open.min + open.max) / 2) : openOf(caps.map((q) => ({ ...q, preset: '' }))); return { ...base, r: 'shutter', o, d: o, ...(k ? { k: [k.min, k.max] } : {}) };
  }
  const w = caps.filter((q) => q.col && ['ColorPreset', 'WheelSlot'].includes(q.type)).map((q) => [Math.round((q.min + q.max) / 2), q.col]);
  if (w.length > 2) return { ...base, r: 'wheel', w, d: d ?? restOf(caps) };
  return { ...base, r: 'other', d: d ?? restOf(caps) };
}
async function fromOfl(file) {
  const fx = await fixtureFromFile(file); const ch = []; const seen = new Map();
  const indexOf = (c) => {
    if (!c || c.constructor.name === 'NullChannel') return -1;
    if (c.constructor.name === 'SwitchingChannel') c = c.defaultChannel;
    if (seen.has(c.key)) return seen.get(c.key);
    let o;
    if (c.constructor.name === 'FineChannel') { const q = oflChannel(c.coarseChannel, fx); o = c.resolution === 2 && ['pan', 'tilt', 'dim', ...Object.values(ROLE)].includes(q.r) ? { n: c.name, r: q.r, f: 1 } : { n: c.name, r: 'other' }; } else o = oflChannel(c, fx);
    seen.set(c.key, ch.push(o) - 1); return ch.length - 1;
  };
  const mx = fx.matrix;
  const modes = fx.modes.map((m) => {
    const c = m.channels.map(indexOf); const o = { n: m.name, c };
    if (mx && mx.pixelCount > 1) {
      const place = new Map(); mx.pixelKeyStructure.forEach((z, k) => z.forEach((row, j) => row.forEach((p, i) => { if (p !== null) place.set(p, (k * mx.pixelCountY + j) * mx.pixelCountX + i); })));
      o.p = m.channels.map((x) => { const q = x?.constructor.name === 'SwitchingChannel' ? x.defaultChannel : x; const px = q?.pixelKey ?? q?.coarseChannel?.pixelKey; return place.get(px) ?? -1; });
      o.g = [mx.pixelCountX, mx.pixelCountY * mx.pixelCountZ];
    }
    return o;
  });
  const cat = fx.categories.find((c) => ['Laser', 'Smoke', 'Hazer', 'Fan'].includes(c)) ?? fx.categories.find((c) => TYPE[c]) ?? fx.mainCategory;
  return cleanProfile({ brand: fx.manufacturer.name, model: fx.name, type: TYPE[cat] ?? cat, src: 'ofl', ch, modes });
}
for (const d of (await readdir(join(ofl, 'fixtures'), { withFileTypes: true })).filter((x) => x.isDirectory())) {
  for (const f of (await readdir(join(ofl, 'fixtures', d.name))).filter((x) => x.endsWith('.json'))) {
    try { if (JSON.parse(await readFile(join(ofl, 'fixtures', d.name, f), 'utf8')).redirectTo) continue; add(await fromOfl(join(ofl, 'fixtures', d.name, f))); } catch (err) { failed.push(`${d.name}/${f}: ${err.message}`); }
  }
}

// ---- files
for (const f of await readdir(out).catch(() => [])) if (f.endsWith('.json')) await rm(join(out, f));
await mkdir(out, { recursive: true });
const by = new Map(); for (const [k, p] of all) { const b = k.split('/')[0]; if (!by.has(b)) by.set(b, []); by.get(b).push(p); }
const index = [];
for (const [b, list] of [...by].sort((x, y) => (brands.get(x[0]).toLowerCase() < brands.get(y[0]).toLowerCase() ? -1 : 1))) {
  list.sort((x, y) => x.model.localeCompare(y.model, 'en', { numeric: true }));
  await writeFile(join(out, `${b}.json`), `[\n${list.map((p) => JSON.stringify(p)).join(',\n')}\n]\n`);
  index.push([brands.get(b), b, list.map((p, i) => [p.model, p.type, p.modes.length, i])]);
}
await writeFile(join(out, 'index.json'), `[\n${index.map((x) => JSON.stringify(x)).join(',\n')}\n]\n`);
console.log(`${all.size} lights of ${index.length} brands (${nQlc} from QLC+, ${all.size - nQlc} from the Open Fixture Library, ${twice} in both)`);
if (failed.length) console.log(`${failed.length} could not be read:\n${failed.join('\n')}`);
