// Fixture files of other programs, read into Relighted's short form (profile.js):
//   .qxf  QLC+ (Apache 2.0 library, thousands of lights; the Open Fixture Library exports it too)
//   GDTF  the description.xml of a .gdtf file (DIN SPEC 15800, given by the makers)
import { cleanProfile, dimPart, ENDLESS, namedColour, openOf, restOf } from './profile.js';
import { deep, kid, kids, readXml, textOf } from './xml.js';

const hex = (s) => /^#?([0-9a-f]{6})$/i.exec(s ?? '')?.[1].toLowerCase() ?? null;

// ------------------------------------------------------------------ QLC+
const QROLE = { IntensityRed: 'red', IntensityGreen: 'green', IntensityBlue: 'blue', IntensityWhite: 'white', IntensityAmber: 'amber', IntensityUV: 'uv', IntensityLime: 'lime', IntensityIndigo: 'indigo', IntensityCyan: 'subc', IntensityMagenta: 'subm', IntensityYellow: 'suby', IntensityHue: 'hue', IntensitySaturation: 'sat', IntensityLightness: 'val', IntensityValue: 'val', IntensityDimmer: 'dim', IntensityMasterDimmer: 'dim', PositionPan: 'pan', PositionTilt: 'tilt', PositionXAxis: 'pan', PositionYAxis: 'tilt' };
const QCOLOUR = { Red: 'red', Green: 'green', Blue: 'blue', White: 'white', Amber: 'amber', UV: 'uv', Lime: 'lime', Indigo: 'indigo', Cyan: 'subc', Magenta: 'subm', Yellow: 'suby' };
/** Presets with no list of values: the value at rest. */
const QREST = { SpeedPanTiltSlowFast: 255, SpeedPanSlowFast: 255, SpeedTiltSlowFast: 255, ShutterIrisMinToMax: 255, BeamZoomSmallBig: 128, BeamZoomBigSmall: 128, BeamFocusNearFar: 128, BeamFocusFarNear: 128 };

function whiteKind(name) { return /warm|\bww\b/i.test(name) ? 'warm' : /cold|cool|\bcw\b/i.test(name) ? 'cool' : 'white'; }

function qxfChannel(el) {
  const n = el.at.Name; const preset = el.at.Preset ?? '';
  const g = kid(el, 'Group'); const group = g?.text.trim() ?? ''; const colour = textOf(el, 'Colour');
  const caps = kids(el, 'Capability').map((c) => ({ min: +c.at.Min, max: +c.at.Max, text: c.text.trim(), preset: c.at.Preset ?? '', col: hex(c.at.Res1), two: !!c.at.Res2 }));
  const f = /Fine$/.test(preset) || g?.at.Byte === '1';
  const base = { n, ...(f ? { f: 1 } : {}) };
  const role = QROLE[preset.replace(/Fine$/, '')] ?? (group === 'Intensity' ? QCOLOUR[colour] ?? 'dim' : group === 'Pan' ? 'pan' : group === 'Tilt' ? 'tilt' : null);
  if ((role === 'pan' || role === 'tilt') && (ENDLESS.test(n) || caps.some((c) => ENDLESS.test(c.text)))) return { ...base, r: 'other', d: f ? 0 : restOf(caps) };
  if (role) {
    const r = role === 'white' ? whiteKind(n) : role;
    const k = r === 'dim' && !f ? dimPart(caps) : null;
    return { ...base, r, ...(k ? { k } : {}) };
  }
  if (preset) return { ...base, r: /Zoom/.test(preset) ? 'zoom' : 'other', d: f ? 0 : QREST[preset] ?? 0 };
  if (f) return { ...base, r: 'other' };
  if (group === 'Shutter') { const o = openOf(caps); const k = dimPart(caps); return { ...base, r: 'shutter', o, d: o, ...(k ? { k } : {}) }; }
  if (/^(Colour|Effect|Gobo)$/.test(group)) {
    // one colour when it has one, else what its name says
    const w = caps.map((c) => [Math.round((c.min + c.max) / 2), (c.two ? null : c.col) ?? namedColour(c.text) ?? c.col]).filter((s) => s[1]);
    if (w.length > (group === 'Colour' ? 1 : 3)) return { ...base, r: 'wheel', w, d: restOf(caps) };
  }
  return { ...base, r: 'other', d: restOf(caps) };
}

export function fromQxf(src) {
  const x = readXml(src);
  if (x.tag !== 'FixtureDefinition') throw new Error('This is not a QLC+ fixture (.qxf)');
  const els = kids(x, 'Channel'); const ch = els.map(qxfChannel); const byName = new Map(els.map((e, i) => [e.at.Name, i]));
  // cyan, magenta and yellow next to red are more lamps; alone they are filters in front of a white one
  const adds = ch.some((c) => c.r === 'red');
  for (const c of ch) if (adds && /^sub/.test(c.r)) c.r = { subc: 'cyan', subm: 'magenta', suby: 'yellow' }[c.r];
  const shape = (el) => { const l = kid(kid(el, 'Physical'), 'Layout'); return l ? [+l.at.Width, +l.at.Height] : null; };
  const modes = kids(x, 'Mode').map((m) => {
    const c = []; for (const s of kids(m, 'Channel')) c[+s.at.Number] = byName.get(s.text.trim()) ?? -1;
    for (let i = 0; i < c.length; i++) c[i] ??= -1;
    const heads = kids(m, 'Head').map((h) => kids(h, 'Channel').map((s) => +s.text));
    const o = { n: m.at.Name, c };
    if (heads.length > 1) {
      o.p = c.map(() => -1); heads.forEach((h, i) => { for (const s of h) if (s < c.length) o.p[s] = heads.filter((q) => q.includes(s)).length > 1 ? -1 : i; });
      const g = shape(m) ?? shape(x); o.g = g && g[0] * g[1] === heads.length ? g : [heads.length, 1];
    }
    return o;
  });
  return cleanProfile({ brand: textOf(x, 'Manufacturer'), model: textOf(x, 'Model'), type: textOf(x, 'Type'), src: 'qlc', ch, modes });
}

// ------------------------------------------------------------------ GDTF
const GROLE = [[/^Dimmer$/, 'dim'], [/^Pan$/, 'pan'], [/^Tilt$/, 'tilt'], [/^Zoom$/, 'zoom'], [/^(ColorAdd_R|ColorRGB_Red)$/, 'red'], [/^(ColorAdd_G|ColorRGB_Green)$/, 'green'], [/^(ColorAdd_B|ColorRGB_Blue)$/, 'blue'], [/^ColorAdd_W$/, 'white'], [/^ColorAdd_WW$/, 'warm'], [/^ColorAdd_CW$/, 'cool'], [/^ColorAdd_(A|RY)$/, 'amber'], [/^ColorAdd_UV$/, 'uv'], [/^ColorAdd_(L|GY)$/, 'lime'], [/^ColorAdd_(I|BM)$/, 'indigo'], [/^ColorAdd_C$/, 'cyan'], [/^ColorAdd_M$/, 'magenta'], [/^ColorAdd_Y$/, 'yellow'], [/^(ColorSub_C|ColorRGB_Cyan)$/, 'subc'], [/^(ColorSub_M|ColorRGB_Magenta)$/, 'subm'], [/^(ColorSub_Y|ColorRGB_Yellow)$/, 'suby'], [/^HSB_Hue$/, 'hue'], [/^HSB_Saturation$/, 'sat'], [/^HSB_Brightness$/, 'val'], [/^Shutter\d+(Strobe)?$/, 'shutter'], [/^Color\d+$/, 'wheel']];
/** "128/1" (value / bytes) as the first byte and the second one. */
const gvalue = (s) => { const [v, b] = String(s ?? '0/1').split('/'); const n = +(b ?? '1').replace(/\D/g, '') || 1; const x = Math.max(0, +v || 0); return [Math.floor(x / 256 ** (n - 1)) & 255, n > 1 ? Math.floor(x / 256 ** (n - 2)) & 255 : 0]; };
/** CIE xyY "0.3127,0.3290,100" as the colour on a screen. */
function xyY(s) {
  const [x, y, Y] = String(s ?? '').split(',').map(Number); if (!(y > 0)) return null;
  const X = x / y; const Z = (1 - x - y) / y; const rgb = [3.2406 * X - 1.5372 - 0.4986 * Z, -0.9689 * X + 1.8758 + 0.0415 * Z, 0.0557 * X - 0.204 + 1.057 * Z].map((v) => Math.max(0, v));
  const top = Math.max(...rgb); if (!(top > 0) || Y === 0) return null;
  return rgb.map((v) => Math.round(255 * (v / top) ** (1 / 2.2)).toString(16).padStart(2, '0')).join('');
}

export function fromGdtf(src) {
  const root = readXml(src); const x = kid(root, 'FixtureType');
  if (root.tag !== 'GDTF' || !x) throw new Error('This is not a GDTF fixture');
  const wheels = new Map(deep(kid(x, 'Wheels'), 'Wheel').map((w) => [w.at.Name, kids(w, 'Slot').map((s) => xyY(s.at.Color))]));
  const refs = deep(kid(x, 'Geometries'), 'GeometryReference');
  const ch = []; let type = 'Other';
  const modes = kids(kid(x, 'DMXModes'), 'DMXMode').map((m) => {
    const c = []; const p = [];
    for (const el of kids(kid(m, 'DMXChannels'), 'DMXChannel')) {
      const at = String(el.at.Offset ?? '').split(',').map(Number).filter((n) => n > 0); if (!at.length) continue;
      if (+(el.at.DMXBreak ?? 1) > 1 && !refs.some((r) => r.at.Geometry === el.at.Geometry)) continue;
      const log = kid(el, 'LogicalChannel'); const fns = kids(log, 'ChannelFunction'); const attr = log?.at.Attribute ?? '';
      const first = fns.find((q) => String(el.at.InitialFunction ?? '').endsWith(`.${q.at.Name}`)) ?? fns[0];
      const [d, d2] = gvalue(first?.at.Default ?? el.at.Default);
      let r = GROLE.find(([re]) => re.test(attr))?.[1] ?? 'other'; const add = {};
      const sets = fns.flatMap((q) => kids(q, 'ChannelSet').map((s) => ({ min: gvalue(s.at.DMXFrom)[0], text: s.at.Name ?? '', slot: +(s.at.WheelSlotIndex ?? 0), wheel: q.at.Wheel })));
      if (r === 'shutter') add.o = sets.find((s) => /open/i.test(s.text))?.min ?? d;
      if (r === 'wheel') { add.w = sets.map((s) => [s.min, wheels.get(s.wheel)?.[s.slot - 1]]).filter((s) => s[1]); if (add.w.length < 2) { r = 'other'; delete add.w; } }
      if (['pan', 'tilt'].includes(r)) type = 'Moving Head'; else if (r === 'red' && type === 'Other') type = 'Color Changer';
      const name = attr || el.at.Geometry; const i = ch.push({ n: name, r, d, ...add }) - 1; const fine = at.length > 1 ? ch.push({ n: `${name} fine`, r: r === 'shutter' || r === 'wheel' ? 'other' : r, f: 1, d: d2 }) - 1 : -1;
      const copies = refs.filter((q) => q.at.Geometry === el.at.Geometry);
      const put = (from, px) => at.forEach((o, k) => { c[from + o - 1] = k === 0 ? i : k === 1 ? fine : -1; p[from + o - 1] = px; });
      if (copies.length) copies.forEach((q, n) => { const b = kids(q, 'Break').find((e) => +(e.at.DMXBreak ?? 1) === 1) ?? kid(q, 'Break'); put(+(b?.at.DMXOffset ?? 1) - 1, copies.length > 1 ? n : -1); }); else put(0, -1);
    }
    for (let i = 0; i < c.length; i++) { c[i] ??= -1; p[i] ??= -1; }
    return { n: m.at.Name, c, p };
  });
  return cleanProfile({ brand: x.at.Manufacturer, model: x.at.LongName || x.at.Name, type, src: 'gdtf', ch, modes });
}
