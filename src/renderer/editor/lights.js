// The Lights window: the lights of the place laid over the picture (each takes its colours from its own
// zone), their addresses, what they are plugged into, and the library of lights.
import { contextMenu, h, modal, put, slider, toast } from '../dom.js';
import { icon } from '../icons.js';
import { cleanLight, cleanOutput, freeAddress, okHost, overlaps, sizeOf, spread } from '../../shared/dmx/rig.js';
import { bestMode, layout, ownProfile } from '../../shared/dmx/profile.js';
import { errText, tx } from '../../shared/i18n.js';

const KINDS = { artnet: 'Art-Net', sacn: 'sACN (E1.31)', enttec: 'USB: Enttec DMX USB Pro', opendmx: 'USB: Open DMX cable' };
const KIND = (k) => (k === 'enttec' ? tx('USB: Enttec DMX USB Pro and compatible') : k === 'opendmx' ? tx('USB: Open DMX cable (FTDI)') : KINDS[k]);
const CHANNELS = [['dim', 'Dimmer'], ['red', 'Red'], ['green', 'Green'], ['blue', 'Blue'], ['white', 'White'], ['warm', 'Warm white'], ['cool', 'Cold white'], ['amber', 'Amber'], ['uv', 'UV'], ['lime', 'Lime'], ['subc', 'Cyan (filter)'], ['subm', 'Magenta (filter)'], ['suby', 'Yellow (filter)'], ['shutter', 'Shutter / strobe (value that lets light out)'], ['pan', 'Pan'], ['pan+', 'Pan fine'], ['tilt', 'Tilt'], ['tilt+', 'Tilt fine'], ['zoom', 'Zoom (value kept)'], ['other', 'Something else (value kept)']];
const plural = (n) => (n === 1 ? tx('1 channel') : tx`${n} channels`);
const CSS = (c) => `rgb(${c.map((v) => Math.round(255 * v ** (1 / 2.2))).join(' ')})`;
const select = (list, value, onPick) => h('select', { onchange: (e) => onPick(e.target.value) }, list.map(([v, l]) => h('option', { value: v, selected: String(v) === String(value) }, l)));
const num = (value, min, max, onPick) => h('input.num', { type: 'number', value, min, max, step: 1, onchange: (e) => { const v = Math.round(Number(e.target.value)); if (Number.isFinite(v)) onPick(Math.max(min, Math.min(max, v))); } });
const row = (label, ...what) => [h('label', {}, label), h('div', {}, ...what)];

let index = null;
/** Every light of the library: {brand, file, model, type, modes, i}. */
async function library() {
  index ??= (async () => (await (await fetch('/data/fixtures/index.json')).json()).flatMap(([brand, file, list]) => list.map(([model, type, modes, i]) => ({ brand, file, model, type, modes, i, find: `${brand} ${model} ${type}`.toLowerCase() }))))();
  return index;
}
const profileOf = async (e) => e.profile ?? (await (await fetch(`/data/fixtures/${e.file}.json`)).json())[e.i];

export class LightsWindow {
  constructor(app) { this.app = app; this.rig = null; this.picked = null; }

  /** At startup: the rig of the last time, to the engine. */
  async load() { this.rig = await window.rl.lights.rig(); this.app.engine.setRig(this.rig); this.badge(); }

  /** The rig changed: the engine at once, the network and the disk a moment later. */
  changed({ draw = true } = {}) {
    this.app.engine.setRig(this.rig); this.badge();
    clearTimeout(this.timer); this.timer = setTimeout(() => this.save(), 250);
    if (draw) this.draw();
  }

  async save() { clearTimeout(this.timer); this.timer = null; try { await window.rl.lights.rig(this.rig); } catch (err) { toast(tx`The lights could not be saved: ${errText(err)}`, { bad: true, key: 'lights' }); } }
  badge() { this.app.lightsBtn?.classList.toggle('on', !!this.rig?.on); }
  get light() { return this.rig.lights.find((l) => l.id === this.picked) ?? null; }
  newId(p) { for (let n = 1; ; n++) if (![...this.rig.lights, ...this.rig.outputs].some((x) => x.id === `${p}${n}`)) return `${p}${n}`; }

  open() {
    if (!this.rig || this.win) return;
    const { app } = this; this.body = h('div.lights');
    const win = this.win = modal(tx('Lights'), this.body, [], { cls: 'lights-dialog', onClose: () => {
      app.engine.remove('lights'); app.engine.show({ lights: false }); this.stop?.(); clearInterval(this.asking); this.win = null; if (this.timer) this.save();
    } });
    app.engine.show({ lights: true, light: this.picked });
    this.screen = h('div.screen'); this.zones = h('div.lzones', { onpointerdown: (e) => { if (e.target === this.zones) this.pick(null); } });
    this.top = h('div.lbar'); this.list = h('div.llist'); this.side = h('div.lside');
    this.body.append(this.top, h('div.lmain', {}, h('div.lleft', {}, h('div.lstage', {}, this.screen, this.zones), this.list), this.side));
    app.engine.place('lights', this.screen, 640, 360);
    this.stop = app.watch((s) => this.live(s));
    this.asking = setInterval(() => this.ask(), 1500); this.ask();
    this.draw(); return win;
  }

  pick(id) { this.picked = id; this.app.engine.show({ light: id }); this.draw(); }

  // ------------------------------------------------------------------ what moves
  live(s) {
    if (!s.lights) return;
    for (const [id, ...c] of s.lights) { const css = CSS(c); for (const el of this.chips.get(id) ?? []) if (el.shown !== css) { el.shown = css; el.style.setProperty('--now', css); } }
    if (s.dmx && this.meters && s.dmx.id === this.picked) s.dmx.v.forEach((v, i) => { const m = this.meters[i]; if (m && m.shown !== v) { m.shown = v; put(m.text, String(v)); m.bar.style.transform = `scaleX(${v / 255})`; } });
  }

  async ask() {
    const s = await window.rl.lights.status().catch(() => null); if (!s || !this.win) return;
    for (const [id, el] of this.states ?? []) {
      const o = this.rig.outputs.find((x) => x.id === id); if (!o) continue;
      const usb = this.app.engine.serialStates?.[id]; const serial = o.kind === 'enttec' || o.kind === 'opendmx'; let text; let bad = false;
      if (!this.rig.on) text = tx('Off: switch the lights on (top left)');
      else if (serial) { bad = usb !== 'on'; text = !o.port ? tx('Choose the box') : usb === 'on' ? tx('Sending') : usb === 'busy' ? tx('Another program uses this box: close it') : tx('Not plugged in: it is taken back when it returns'); } else { bad = !!s.errors[id] || !s.networks; text = !s.networks && !o.host ? tx('No network on this computer') : s.errors[id] ? tx`Not reached (${s.errors[id]})` : tx('Sending'); }
      put(el, text); el.classList.toggle('bad', bad);
    }
  }

  // ------------------------------------------------------------------ drawing
  draw() {
    if (!this.win) return;
    const { rig } = this; const twice = overlaps(rig.lights); this.chips = new Map(); this.meters = null; this.states = null;
    const chip = (l, el) => { if (!this.chips.has(l.id)) this.chips.set(l.id, []); this.chips.get(l.id).push(el); return el; };
    this.top.replaceChildren(
      h(`button.dbtn.lon${rig.on ? '.on' : ''}`, { onclick: () => { rig.on = !rig.on; this.changed(); if (rig.on && !rig.outputs.length) toast(tx('Say where the lights are plugged in: Connections, on the right'), { ms: 6000 }); } }, rig.on ? tx('LIGHTS ON') : tx('LIGHTS OFF')),
      h('label', {}, tx('Level')), slider({ min: 0, max: 1, step: 0.01, value: rig.master, title: tx('Level of all the lights'), oninput: (e) => { rig.master = +e.target.value; this.changed({ draw: false }); } }, '.lmaster'),
      h('span.spacer'),
      h('button.dbtn', { disabled: rig.lights.length < 2, title: tx('Side by side over the whole picture, in the order of the list'), onclick: () => { rig.lights = spread(rig.lights); this.changed(); } }, tx('Spread over the picture')),
      h('button.dbtn.primary', { onclick: () => this.addLight() }, tx('Add a light…')));
    this.zones.replaceChildren(...rig.lights.map((l) => {
      const { grid } = layout(l.profile, l.mode); const place = (el) => Object.assign(el.style, { left: `${l.x * 100}%`, top: `${l.y * 100}%`, width: `${l.w * 100}%`, height: `${l.h * 100}%` });
      const el = chip(l, h(`div.lzone${l.id === this.picked ? '.sel' : ''}`, { title: l.name, onpointerdown: (e) => this.drag(e, l, el, place) }, h('b', {}, l.name), grid[0] * grid[1] > 1 ? h('small', {}, `${grid[0]} × ${grid[1]}`) : null, h('i.grip'))); place(el); return el;
    }));
    this.list.replaceChildren(...(rig.lights.length ? rig.lights.map((l, i) => h(`div.lrow${l.id === this.picked ? '.sel' : ''}`, { tabIndex: 0, onclick: () => this.pick(l.id), onkeydown: (e) => { if (e.key === 'Enter') this.pick(l.id); if (e.key === 'Delete') this.removeLight(l); }, oncontextmenu: (e) => { e.preventDefault(); this.menu(e, l, i); } },
      chip(l, h('i.lchip')), h('b', {}, l.name), h('span.dim', {}, `${l.profile.brand} · ${l.profile.modes[l.mode].n}`), twice.has(l.id) ? h('span.lbad', { title: tx('Shares channels with another light') }, tx('address used twice')) : null,
      h('span.laddr', {}, `${l.universe}.${String(l.address).padStart(3, '0')}`))) : [h('p.hint', {}, tx('No light yet. Add the ones of the place: each one takes its colours from its zone of the picture.'))]));
    this.side.replaceChildren(...(this.light ? this.lightSide(this.light) : this.outputSide()));
    this.ask();
  }

  drag(e, l, el, place) {
    if (e.button) return; e.preventDefault(); e.stopPropagation();
    const size = e.target.classList.contains('grip'); const r = this.zones.getBoundingClientRect(); const from = { x: e.clientX, y: e.clientY, ...{ lx: l.x, ly: l.y, w: l.w, h: l.h } }; let moved = false;
    const snap = (v) => { for (const s of [0, 0.25, 0.5, 0.75, 1]) if (Math.abs(v - s) < 0.008) return s; return v; };
    const move = (m) => {
      const dx = (m.clientX - from.x) / r.width; const dy = (m.clientY - from.y) / r.height; if (!moved && Math.hypot(m.clientX - from.x, m.clientY - from.y) < 3) return; moved = true;
      if (size) { l.w = Math.max(0.02, Math.min(1 - l.x, snap(from.lx + from.w + dx) - l.x)); l.h = Math.max(0.02, Math.min(1 - l.y, snap(from.ly + from.h + dy) - l.y)); } else { l.x = Math.max(0, Math.min(1 - l.w, snap(from.lx + dx))); l.y = Math.max(0, Math.min(1 - l.h, snap(from.ly + dy))); }
      place(el); this.changed({ draw: false });
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); if (!moved || this.picked !== l.id) this.pick(l.id); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
  }

  menu(e, l, i) {
    const swap = (d) => () => { const a = this.rig.lights; [a[i], a[i + d]] = [a[i + d], a[i]]; this.changed(); };
    contextMenu(e.clientX, e.clientY, [{ label: tx('Find it (full for 3 seconds)'), icon: 'eye', action: () => this.app.engine.spot(l.id) }, { label: tx('Duplicate'), icon: 'copy', action: () => this.copy(l) }, '-', { label: tx('Move up'), disabled: i === 0, action: swap(-1) }, { label: tx('Move down'), disabled: i === this.rig.lights.length - 1, action: swap(1) }, '-', { label: tx('Remove'), icon: 'trash', action: () => this.removeLight(l) }]);
  }

  copy(l) { const n = cleanLight({ ...structuredClone(l), id: this.newId('l'), x: Math.min(1 - l.w, l.x + l.w), ...freeAddress(this.rig.lights, sizeOf(l), l.universe) }); this.rig.lights.push(n); this.picked = n.id; this.app.engine.show({ light: n.id }); this.changed(); }
  removeLight(l) { this.rig.lights = this.rig.lights.filter((x) => x !== l); if (this.picked === l.id) { this.picked = null; this.app.engine.show({ light: null }); } this.changed(); }

  // ------------------------------------------------------------------ one light
  lightSide(l) {
    const set = (k, { draw = true } = {}) => (v) => { l[k] = v; this.changed({ draw }); }; const live = (k, min, max, step = 0.01) => slider({ min, max, step, value: l[k], oninput: (e) => { l[k] = +e.target.value; this.changed({ draw: false }); } });
    const { slots } = layout(l.profile, l.mode); const heads = slots.some((s) => s.r === 'pan' || s.r === 'tilt'); const size = sizeOf(l);
    this.meters = [];
    const channels = slots.map((s, i) => {
      const own = l.set[i] !== undefined; const bar = h('i'); const text = h('span.lval', {}, '0'); this.meters[i] = { bar, text };
      return h(`div.lch${own ? '.own' : ''}`, {}, h('span.lno', {}, String(l.address + i)), h('span.lname', { title: s.n }, s.n), own ? slider({ min: 0, max: 255, step: 1, value: l.set[i], oninput: (e) => { l.set[i] = +e.target.value; this.changed({ draw: false }); } }) : h('span.lmeter', {}, bar), text,
        h('button.ghost', { title: own ? tx('Give this channel back to the picture') : tx('Set this channel by hand'), onclick: () => { if (own) delete l.set[i]; else l.set[i] = this.meters[i].shown ?? s.d; this.changed(); } }, icon(own ? 'undo' : 'pencil')));
    });
    return [h('div.lhead', {}, h('button.ghost', { title: tx('Back to the connections'), onclick: () => this.pick(null) }, '‹'), h('input.text', { type: 'text', value: l.name, spellcheck: false, onchange: (e) => { l.name = e.target.value.trim().slice(0, 60) || l.profile.model; this.changed(); } })),
      h('p.hint', {}, `${l.profile.brand} ${l.profile.model}`),
      l.hold ? h('div.lwarn', {}, h('p', {}, tx('This light waits: a laser, smoke or a fan never starts by itself. Only follow the picture with it if nobody can be hurt.')), h('button.dbtn', { onclick: () => { l.hold = false; this.changed(); } }, tx('Follow the picture'))) : null,
      h('div.form-grid', {},
        ...row(tx('Mode'), select(l.profile.modes.map((m, i) => [i, `${m.n} · ${plural(m.c.length)}`]), l.mode, (v) => { l.mode = +v; l.set = {}; l.address = Math.min(l.address, 513 - sizeOf(l)); this.changed(); })),
        ...row(tx('Universe'), num(l.universe, 1, 512, set('universe'))),
        ...row(tx('Address'), num(l.address, 1, 513 - size, set('address')), h('small.hint', {}, tx`Channels ${l.address} to ${l.address + size - 1}: set the same address on the light.`)),
        ...row(tx('Level'), live('level', 0, 1)), ...row(tx('Smoothing'), live('smooth', 0, 0.98)),
        ...row(tx('Mirror'), h('input', { type: 'checkbox', checked: l.flip, title: tx('Left and right swapped'), onchange: (e) => set('flip')(e.target.checked) })),
        ...(heads ? [...row(tx('Movement'), select([['follow', tx('Follows the brightest spot of its zone')], ['still', tx('Stays where it is')]], l.move, set('move'))),
          ...(l.move === 'follow' ? row(tx('Range'), live('span', 0, 1)) : []), ...row(tx('Pan'), live('pan', 0, 1, 0.002)), ...row(tx('Tilt'), live('tilt', 0, 1, 0.002))] : [])),
      h('div.frow', {}, h('button.dbtn', { onclick: () => { if (!this.rig.on) toast(tx('Switch the lights on first')); this.app.engine.spot(l.id); } }, tx('Find it (full for 3 seconds)')), h('button.dbtn', { onclick: () => this.copy(l) }, tx('Duplicate')), h('button.dbtn', { onclick: () => this.removeLight(l) }, tx('Remove'))),
      h('h4', {}, tx('Channels')), h('div.lchs', {}, channels)].filter(Boolean);
  }

  // ------------------------------------------------------------------ what the lights are plugged into
  outputSide() {
    const { rig } = this; this.states = new Map();
    const card = (o) => {
      const set = (k) => (v) => { o[k] = v; Object.assign(o, cleanOutput(o)); this.changed(); }; const state = h('small.hint'); this.states.set(o.id, state);
      const serial = o.kind === 'enttec' || o.kind === 'opendmx';
      const box = h('select', { onchange: (e) => set('port')(e.target.value) }, h('option', { value: o.port ?? '' }, o.port ? usbName(o.port) : tx('Looking for the boxes…')));
      if (serial) this.app.engine.ask('serial').then(({ list }) => { if (!box.isConnected) return; const all = [...(o.port && !list.some((p) => p.key === o.port) ? [[o.port, `${usbName(o.port)} (${tx('unplugged')})`]] : [['', list.length ? tx('Choose the box') : tx('No USB box found')]]), ...list.map((p) => [p.key, usbName(p.key)])]; box.replaceChildren(...all.map(([v, t]) => h('option', { value: v, selected: v === (o.port ?? '') }, t))); }, () => {});
      const host = h('input.text', { type: 'text', value: o.host ?? '', placeholder: o.kind === 'sacn' ? tx('Everybody (multicast)') : tx('Everybody on the network'), spellcheck: false, onchange: (e) => { const v = e.target.value.trim(); if (v && !okHost(v)) { toast(tx('An address looks like 192.168.1.50'), { bad: true }); e.target.value = o.host; return; } set('host')(v); } });
      return h('div.lout', {}, h('div.lhead', {}, h('b', {}, KIND(o.kind)), h('button.ghost', { title: tx('Remove'), onclick: () => { rig.outputs = rig.outputs.filter((x) => x !== o); this.changed(); } }, icon('trash'))),
        h('div.form-grid', {}, ...(serial ? row(tx('Box'), box) : row(tx('Box address'), host)), ...row(serial ? tx('Universe') : tx('First universe'), num(o.universe, 1, 512, set('universe'))),
          ...(serial ? [] : [...row(tx('How many'), num(o.count, 1, 64, set('count'))), ...row(o.kind === 'artnet' ? tx('Art-Net number') : tx('sACN number'), num(o.first, o.kind === 'artnet' ? 0 : 1, 32767, set('first')))])), state);
    };
    const add = (e) => contextMenu(e.clientX, e.clientY, Object.keys(KINDS).map((k) => ({ label: KIND(k), action: () => { rig.outputs.push(cleanOutput({ id: this.newId('o'), kind: k, count: 1 })); this.changed(); } })));
    const find = h('button.dbtn', { onclick: async () => {
      find.disabled = true; const got = await window.rl.lights.find().catch(() => []); find.disabled = false; const r = find.getBoundingClientRect();
      if (!got.length) { toast(tx('No Art-Net box answered. Is it on the same network?'), { ms: 5000 }); return; }
      contextMenu(r.left, r.bottom + 4, got.map((g) => ({ label: `${g.name} · ${g.host}`, action: () => { rig.outputs.push(cleanOutput({ id: this.newId('o'), kind: 'artnet', host: g.host, first: Math.min(...(g.outs.length ? g.outs : [0])), count: Math.max(1, g.outs.length ? Math.max(...g.outs) - Math.min(...g.outs) + 1 : 1), universe: 1 }) ); this.changed(); } })));
    } }, tx('Find the Art-Net boxes'));
    return [h('h4', {}, tx('Connections')), rig.outputs.length ? null : h('p.hint', {}, tx('How the lights are linked to this computer: a network box (Art-Net or sACN) or a USB to DMX box.')),
      ...rig.outputs.map(card), h('div.frow', {}, h('button.dbtn', { onclick: add }, tx('Add a connection…')), find),
      h('h4', {}, tx('Colours')), h('div.form-grid', {}, ...row(tx('Contrast'), slider({ min: 1, max: 3, step: 0.05, value: rig.gamma, title: tx('Higher: the dark parts of the picture light up less'), oninput: (e) => { rig.gamma = +e.target.value; this.changed({ draw: false }); } }))),
      h('p.hint', {}, tx('Pick a light, in the list or on the picture, to change its address or see its channels.'))].filter(Boolean);
  }

  // ------------------------------------------------------------------ the library
  async addLight() {
    const list = h('div.lfound'); const count = h('small.hint'); const state = { entry: null, profile: null, mode: 0, n: 1 };
    const find = h('input.text', { type: 'search', placeholder: tx('Brand, model…'), spellcheck: false, 'data-focus': '', oninput: () => show() });
    const detail = h('div.lpick'); let all = []; let turn = 0;
    const load = async () => { const own = await window.rl.lights.own(); all = [...own.map((p) => ({ brand: p.brand, model: p.model, type: p.type, modes: p.modes.length, profile: p, own: true, find: `${p.brand} ${p.model} ${p.type}`.toLowerCase() })), ...await library()]; };
    const show = () => {
      const words = find.value.toLowerCase().split(/\s+/).filter(Boolean); const seen = all.filter((e) => words.every((w) => e.find.includes(w)));
      put(count, seen.length === 1 ? tx('1 light') : tx`${seen.length} lights`);
      list.replaceChildren(...seen.slice(0, 120).map((e) => h(`button.lentry${e === state.entry ? '.on' : ''}`, { type: 'button', onclick: () => choose(e), ondblclick: () => { if (state.profile) add(); } }, h('b', {}, e.model), h('span', {}, e.brand), h('small', {}, e.own ? tx('yours') : e.type))),
        ...(seen.length ? [] : [h('p.hint', {}, tx('Not in the list: bring its file (.gdtf from gdtf-share.com, or .qxf), or describe its channels with its manual.'))]));
    };
    const choose = async (e) => {
      const mine = ++turn; state.entry = e; show(); const p = await profileOf(e); if (mine !== turn) return; state.profile = p; state.mode = bestMode(p);
      const chans = h('ol.lpreview'); const chs = () => chans.replaceChildren(...p.modes[state.mode].c.map((i) => h('li', {}, i < 0 ? '—' : p.ch[i].n)));
      chs();
      detail.replaceChildren(h('b', {}, `${p.brand} ${p.model}`), h('div.form-grid', {}, ...row(tx('Mode'), select(p.modes.map((m, i) => [i, `${m.n} · ${plural(m.c.length)}`]), state.mode, (v) => { state.mode = +v; chs(); })), ...row(tx('How many'), num(state.n, 1, 64, (v) => { state.n = v; }))), chans,
        ...(e.own ? [h('button.dbtn', { type: 'button', onclick: async () => { await window.rl.lights.remove(p.brand, p.model); state.entry = state.profile = null; detail.replaceChildren(); await load(); show(); } }, tx('Take out of my lights'))] : []));
    };
    const add = () => {
      if (!state.profile) { toast(tx('Choose a light first')); return false; }
      const size = state.profile.modes[state.mode].c.length; const { lights } = this.rig;
      for (let i = 0; i < state.n; i++) {
        const w = Math.min(0.2, 1 / state.n); const l = cleanLight({ id: this.newId('l'), profile: state.profile, mode: state.mode, name: state.n > 1 || lights.some((x) => x.name === state.profile.model) ? `${state.profile.model} ${lights.filter((x) => x.profile.model === state.profile.model).length + 1}` : state.profile.model, ...freeAddress(lights, size), x: Math.min(1 - w, state.n > 1 ? i / state.n : (lights.length * 0.2) % 1), y: 0.35, w, h: 0.3 });
        lights.push(l); this.picked = l.id;
      }
      this.app.engine.show({ light: this.picked }); this.changed(); win.close(); return true;
    };
    const bring = async () => { try { const { got, bad } = await window.rl.lights.importFiles(); if (bad.length) toast(bad.join('\n'), { bad: true, ms: 8000 }); if (got.length) { await load(); find.value = got[0].model; show(); choose(all.find((e) => e.own && e.model === got[0].model)); } } catch (err) { toast(errText(err), { bad: true }); } };
    const win = modal(tx('Add a light'), h('div.ladd', {}, h('div.lsearch', {}, find, count), h('div.lcols', {}, list, detail),
      h('div.frow', {}, h('button.dbtn', { type: 'button', onclick: bring }, tx('From a file (.gdtf, .qxf)…')), h('button.dbtn', { type: 'button', onclick: () => this.describe(async (p) => { await load(); find.value = p.model; show(); choose(all.find((e) => e.own && e.model === p.model)); }) }, tx('Not in the list? Describe it…')))),
      [{ label: tx('Add'), primary: true, run: add }], { cls: 'wide ladd-dialog', closeLabel: tx('Cancel') });
    await load(); show();
    return { win, find, choose, add, all: () => all };
  }

  /** Any light, from its manual: the list of its channels, in order. */
  describe(done) {
    const brand = h('input.text', { type: 'text', placeholder: tx('Brand') }); const model = h('input.text', { type: 'text', placeholder: tx('Model'), 'data-focus': '' }); const rows = h('div.ldesc');
    const number = () => [...rows.children].forEach((r, i) => put(r.firstChild, String(i + 1)));
    const addRow = (role = 'other', d = 0) => {
      const value = h('input.num', { type: 'number', min: 0, max: 255, value: d, title: tx('Value') }); const keep = () => { value.style.visibility = ['shutter', 'zoom', 'other'].includes(pick.value) ? '' : 'hidden'; };
      const pick = select(CHANNELS.map(([k, t]) => [k, tx(t)]), role, keep); const r = h('div.ldrow', {}, h('span.lno'), pick, value, h('button.ghost', { type: 'button', title: tx('Remove'), onclick: () => { r.remove(); number(); } }, '✕'));
      r.read = () => ({ r: pick.value.replace('+', ''), f: pick.value.endsWith('+') ? 1 : 0, n: CHANNELS.find(([k]) => k === pick.value)[1].replace(/ \(.*/, ''), d: Math.max(0, Math.min(255, +value.value || 0)) }); keep(); rows.append(r); number();
    };
    const fill = (list) => { rows.replaceChildren(); for (const [r, d] of list) addRow(r, d); };
    fill([['red'], ['green'], ['blue']]);
    modal(tx('Describe a light'), h('div', {}, h('div.frow.fill', {}, brand, model), h('p.hint', {}, tx('Its channels, in the order of its manual (the DMX table).')),
      h('div.frow', {}, [['RGB', [['red'], ['green'], ['blue']]], ['RGBW', [['red'], ['green'], ['blue'], ['white']]], ['Dimmer + RGB', [['dim'], ['red'], ['green'], ['blue']]], ['Dimmer + strobe + RGBW', [['dim'], ['shutter', 0], ['red'], ['green'], ['blue'], ['white']]], [tx('Dimmer only'), [['dim']]]].map(([n, l]) => h('button.dbtn', { type: 'button', onclick: () => fill(l) }, n))),
      rows, h('button.dbtn', { type: 'button', onclick: () => addRow() }, tx('Add a channel'))),
    [{ label: tx('Save'), primary: true, run: async () => {
      if (!model.value.trim() || !rows.children.length) { toast(tx('A model name and at least one channel are needed'), { bad: true }); return false; }
      const p = ownProfile({ brand: brand.value.trim() || tx('My lights'), model: model.value, type: 'Other', channels: [...rows.children].map((r) => r.read()) }); await window.rl.lights.add(p); done?.(p); return true;
    } }], { cls: 'ldesc-dialog', closeLabel: tx('Cancel') });
  }
}

const CHIPS = { '0403': 'FTDI', '1a86': 'CH340', '10c4': 'CP210x', '16c0': 'USB DMX', '16d0': 'USB DMX' };
function usbName(key) { const [vid, , n] = key.split(/[:#]/); return `${CHIPS[vid] ?? 'USB'} ${key.split('#')[0]}${n > 1 ? ` · ${n}` : ''}`; }
