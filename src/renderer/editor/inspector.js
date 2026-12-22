// Right panel: the properties of the clicked node. Every number knob can follow a signal (⚡): pick it
// from the list (signal nodes first), or press Learn and move a fader / jog / pad on the controller.
// Signal nodes also show their values live, and MIDI In the last controls that moved.
import { fill, h, modal, put, slider, toast } from '../dom.js';
import { icon } from '../icons.js';
import { famColor, familyOf } from '../families.js';
import { barOf, fmtValue } from './graph.js';
import { signalCatalogue } from '../../shared/signals.js';
import { midiKey } from '../../shared/sigops.js';
import { errText, sayIt, tx } from '../../shared/i18n.js';

const fmt = (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));
const hex = (c) => `#${c.map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, '0')).join('')}`;
const unhex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16) / 255);
export const fileTitle = (f) => f.replace(/^[a-z0-9]+-/, '');
const VIDEO = /\.(mp4|webm|mov|m4v|ogv)$/i;
const CURVES = () => ({ lin: tx('straight'), sq: tx('punchy (squared)'), sqrt: tx('soft (root)') });
export const signalLabel = (k) => sayIt(k.label);

export class Inspector {
  constructor(app) {
    this.app = app;
    this.el = h('div.inspector');
    this.lives = []; // [{bar, id, param, p}] live value bars
    this.openBind = null;
  }

  render() {
    const { patch, ops, selected } = this.app;
    this.lives = []; this.chans = null; this.midiList = null; this.why = null;
    const n = selected && patch.nodes[selected];
    if (!n) {
      this.el.replaceChildren(h('div.empty', {}, h('b', {}, tx('Properties')), h('p.hint', {}, tx('Click a node to tune it here.')),
        h('p.hint', {}, tx('Tab (or a double-click on the network) opens the Add menu, sorted by family: images to make, change and mix; signals (MIDI, Reboxed, beat…) and maths to drive them.')),
        h('p.hint', {}, tx('Wire a right dot into a left dot. Drop a signal wire on an image node to make one of its knobs move.'))));
      return;
    }
    const def = ops[n.op];
    const sig = def.kind === 'signal';
    const rows = [
      h('span.famtag', { style: { '--fam': famColor(def.group) } }, tx(familyOf(def.group).label)),
      h('div.ihead', {}, h('h3', {}, tx(def.label)), h('input.text', { type: 'text', value: n.label ?? '', placeholder: n.id, title: tx('Its name in the patch'), onchange: (e) => { this.app.edit(() => { n.label = e.target.value.trim().slice(0, 40) || undefined; }, 'Rename'); } })),
      h('div.actions', {},
        n.op === 'output' || sig ? null : h(`button.dbtn${patch.output === n.id ? '.on' : ''}`, { onclick: () => this.app.edit(() => this.app.api.set_output({ id: n.id }), 'Show') }, patch.output === n.id ? tx('On screen') : tx('Show on screen')),
        def.inputs && n.op !== 'output' ? h(`button.dbtn${n.bypass ? '.on' : ''}`, { title: tx('Let the input through unchanged (B)'), onclick: () => this.app.toggleBypass([n.id]) }, n.bypass ? tx('Bypassed') : tx('Bypass')) : null,
        h('button.dbtn', { onclick: () => this.app.duplicate(n.id) }, tx('Duplicate')),
        h('button.dbtn', { onclick: () => { this.app.edit(() => this.app.api.remove_node({ id: n.id }), 'Delete'); } }, tx('Delete'))),
    ];
    this.why = { id: n.id, el: h('div.error') };
    if (!def.custom) rows.push(this.why.el);
    if (def.help) rows.push(h('p.hint', {}, tx(def.help)));
    if (n.op === 'midiin') rows.push(this.midiMonitor(n));
    if (def.params?.length) rows.push(h('h5', {}, tx('Settings')), h('div.knobs', {}, def.params.map((p) => this.paramRow(n, p))));
    if (def.custom) rows.push(...this.codeEditor(n));
    if (sig) {
      this.chans = { id: n.id, el: h('div.chanlist'), key: null };
      rows.push(h('h5', {}, tx('Values (live)')), this.chans.el,
        h('p.hint', {}, tx('Use them: wire this node into another signal node, or drag its right dot onto an image node to move one of its knobs. Every ⚡ menu also lists them.')));
      const users = Object.values(patch.nodes).flatMap((m) => Object.entries(m.binds ?? {}).filter(([, b]) => b.src?.startsWith(`op.${n.id}.`)).map(([k, b]) => `${m.label || m.id} › ${tx(ops[m.op].params.find((p) => p.id === k)?.label ?? k)} ← ${b.src.split('.').pop()}`));
      if (users.length) rows.push(h('h5', {}, tx('Drives')), users.map((u) => h('div.drives', {}, u)));
    } else {
      const bound = Object.keys(n.binds ?? {}).length;
      if (bound) rows.push(h('p.hint', {}, bound > 1 ? tx`⚡ ${bound} knobs follow a signal.` : tx('⚡ 1 knob follows a signal.')));
    }
    this.el.replaceChildren(...rows.flat());
    this.errors(); this.tick();
  }

  /** Learn: the next control that moves answers. The button says so meanwhile. */
  learnButton(waiting, take) {
    const idle = () => { btn.classList.remove('on'); put(btn, tx('Learn')); };
    const btn = h('button.dbtn.learn', { title: tx('Then move a fader, a knob or a pad: it is picked'), onclick: () => {
      if (this.app.learning) { this.app.learning = null; idle(); return; }
      btn.classList.add('on'); put(btn, waiting);
      this.app.learning = (key) => { this.app.learning = null; idle(); take(key); };
    } });
    idle();
    return btn;
  }

  /** MIDI In: the last controls that moved on this computer, Learn, and a click to use one. */
  midiMonitor(n) {
    const learn = this.learnButton(tx('Move a knob, fader or pad…'), (key) => { if (key.startsWith('midi.')) this.useMidi(n, key); else toast(tx('That came from Reboxed: use a Reboxed node for it'), { bad: true }); this.render(); });
    this.midiList = { id: n.id, el: h('div.midilist'), key: null };
    return h('div.midimon', {}, h('div.mm-head', {}, h('b', {}, tx('MIDI monitor')), learn), this.midiList.el,
      h('p.hint', {}, tx('Every control that moves shows here with its raw value (0–127). Click one to listen to it.')));
  }

  useMidi(n, key) {
    const [, type, ch, num] = key.split('.');
    this.app.edit(() => this.app.api.set_params({ id: n.id, params: { type, channel: +ch, number: +(num ?? 0) } }), 'MIDI');
    toast(type === 'pitch' ? tx`${n.label || n.id} listens to the pitch of channel ${ch}` : tx`${n.label || n.id} listens to ${type === 'cc' ? 'CC' : 'Note'} ${num} on channel ${ch}`);
  }

  paramRow(n, p) {
    const v = n.params[p.id]; const name = tx(p.label);
    const set = (val, light = true) => {
      this.app.beginLight();
      try { this.app.api.set_params({ id: n.id, params: { [p.id]: val } }); } catch (err) { toast(errText(err), { bad: true }); }
      if (!light) this.app.commitLight();
      this.app.changed('Change', { only: 'params' });
    };
    const row = (...x) => h('div.prow', {}, ...x);
    const head = (...x) => h('div.pl', {}, h('span', {}, name), ...x);
    if (p.type === 'color') return row(head(h('input.colour', { type: 'color', value: hex(v), title: name, oninput: (e) => set(unhex(e.target.value)), onchange: () => this.app.commitLight() })));
    if (p.type === 'choice') return row(head(h('select', { onchange: (e) => { set(e.target.value, false); } }, p.options.map((o) => h('option', { value: o, selected: o === v }, tx(o))))));
    if (p.type === 'text') {
      if (n.op === 'image' || (n.op === 'video' && p.id === 'file')) return this.fileRow(n, p);
      if (n.op === 'camera' && p.id === 'device') return this.cameraRow(n, p);
      if (n.op === 'reboxed' && p.id === 'key') return this.reboxedRow(n, p);
      if (n.op === 'expression' || n.op === 'select') return row(head(), h('input.text.mono', { type: 'text', value: v, spellcheck: false, onchange: (e) => set(e.target.value, false) }));
      return row(head(), h('textarea.text', { rows: 2, value: v, spellcheck: false, oninput: (e) => set(e.target.value), onchange: () => this.app.commitLight() }));
    }
    // wide knobs (−100 000…100 000) get a slider on their usual range, the number field takes any value
    const [lo, hi] = p.soft ? [Math.min(p.soft[0], v), Math.max(p.soft[1], v)] : [p.min, p.max];
    const typed = p.soft || p.type === 'int';
    const em = typed
      ? h('input.num', { type: 'number', value: v, min: p.min, max: p.max, step: p.type === 'int' ? 1 : 'any', title: name, onchange: (e) => { if (Number.isFinite(e.target.valueAsNumber)) set(e.target.valueAsNumber, false); this.render(); } })
      : h('em', { title: tx('Click to type a value'), onclick: () => type() }, fmt(v));
    const show = (x) => { if (typed) { if (document.activeElement !== em) { const t = String(+x.toFixed(4)); if (em.value !== t) em.value = t; } } else put(em, fmt(x)); };
    const type = () => {
      const f = h('input.num', { type: 'number', value: String(+n.params[p.id].toFixed(4)), min: p.min, max: p.max, step: 'any', onblur: () => this.render(), onkeydown: (e) => { if (e.key === 'Enter') { if (Number.isFinite(f.valueAsNumber)) set(f.valueAsNumber, false); f.blur(); } else if (e.key === 'Escape') f.blur(); } });
      em.replaceWith(f); f.focus(); f.select();
    };
    const bar = slider({ min: lo, max: hi, step: p.type === 'int' ? 1 : (hi - lo) / 1000, value: v, title: tx`${name} (double-click: ${fmt(p.default)})`, oninput: (e) => { set(+e.target.value); show(+e.target.value); }, onchange: () => this.app.commitLight(), ondblclick: () => { set(p.default, false); this.render(); } });
    const b = n.binds?.[p.id]; const key = `${n.id}.${p.id}`;
    const out = row(head(em, h(`button.bindbtn${b ? '.bound' : ''}`, { title: b ? tx`Follows ${b.src}` : tx('Follow a signal (music, controller…)'), onclick: () => { this.openBind = this.openBind === key ? null : key; this.render(); } }, icon('bolt'))), bar);
    if (b) { const live = h('i'); out.append(h('div.live', {}, live)); this.lives.push({ bar: live, show, param: p.id, p }); }
    if (this.openBind === key) out.append(this.bindBox(n, p, b));
    return out;
  }

  /** Every signal a knob can follow: the signal nodes of the patch, then the catalogue, then the controls already moved. */
  signalOptions(n, cur) {
    const { app } = this; const keys = [];
    for (const m of Object.values(app.patch.nodes)) {
      if (app.ops[m.op].kind !== 'signal' || m.id === n?.id) continue;
      for (const c of app.channelsOf(m.id)) keys.push({ key: `op.${m.id}.${c}`, label: `${m.label || tx(app.ops[m.op].label)} › ${c}`, mine: true });
    }
    keys.push(...signalCatalogue(4, app.patch.signals));
    for (const k of app.signals.seenCtl) if (!keys.some((x) => x.key === k)) keys.push({ key: k, label: k });
    if (cur && !keys.some((k) => k.key === cur)) keys.unshift({ key: cur, label: cur });
    return keys.map((k) => { const l = k.mine ? k.label : signalLabel(k); return h('option', { value: k.key, selected: k.key === cur, title: k.key }, l === k.key ? k.key : `${k.key} · ${l}`); });
  }

  bindBox(n, p, b) {
    const cur = b ?? { src: 'pulse', amount: (p.max - p.min) * 0.5, offset: 0, smooth: 0.2, curve: 'lin' };
    const range = p.max - p.min;
    const apply = (patch) => {
      this.app.beginLight(); this.app.api.bind({ id: n.id, param: p.id, ...cur, ...patch }); Object.assign(cur, patch);
      this.app.changed('Link signal', { only: 'params' });
      clearTimeout(this.commitT); this.commitT = setTimeout(() => this.app.commitLight(), 600);
    };
    const line = (label, ctl) => [h('label', {}, label), ctl];
    return h('div.bindbox', {},
      line(tx('Signal'), h('select', { onchange: (e) => { apply({ src: e.target.value }); if (!b) this.render(); } }, this.signalOptions(n, cur.src))),
      line(tx('Amount'), slider({ min: -range, max: range, step: range / 500, value: cur.amount, oninput: (e) => apply({ amount: +e.target.value }) })),
      line(tx('Offset'), slider({ min: -range, max: range, step: range / 500, value: cur.offset ?? 0, oninput: (e) => apply({ offset: +e.target.value }) })),
      line(tx('Smooth'), slider({ min: 0, max: 0.95, step: 0.01, value: cur.smooth ?? 0, oninput: (e) => apply({ smooth: +e.target.value }) })),
      line(tx('Curve'), h('select', { onchange: (e) => apply({ curve: e.target.value }) }, Object.entries(CURVES()).map(([c, l]) => h('option', { value: c, selected: c === cur.curve }, l)))),
      h('div.frow', {}, this.learnButton(tx('Move a control…'), (key) => { apply({ src: key }); toast(tx`${tx(p.label)} follows ${key}`); this.render(); }),
        b ? h('button.dbtn', { onclick: () => { this.openBind = null; this.app.edit(() => this.app.api.bind({ id: n.id, param: p.id, src: null }), 'Unlink signal'); } }, tx('Remove link')) : h('button.dbtn.primary', { onclick: () => { apply({}); this.render(); } }, tx('Link'))));
  }

  /** The image or the video of a node, picked in the library. */
  fileRow(n, p) {
    const film = n.op === 'video';
    const pick = async () => {
      const list = (await window.rl.assets.list()).filter((f) => VIDEO.test(f) === film);
      const use = (f) => { m.close(); this.app.edit(() => this.app.api.set_params({ id: n.id, params: { file: f } }), film ? 'Video' : 'Image'); };
      const m = modal(film ? tx('Videos') : tx('Images'), !list.length ? h('p.hint', {}, film ? tx('No video yet: import an MP4 or WebM loop (they play muted, looped).') : tx('No image yet: import some, or draw one with AI.'))
        : film ? h('div.vlist', {}, list.map((f) => h('button', { onclick: () => use(f) }, icon('film'), h('span', {}, fileTitle(f)))))
          : h('div.assets', {}, list.map((f) => h('button', { title: fileTitle(f), onclick: () => use(f) }, h('img', { src: `asset://local/${encodeURIComponent(f)}`, alt: fileTitle(f), loading: 'lazy', decoding: 'async', draggable: 'false' })))), [
        { label: tx('Import…'), primary: !list.length, run: async () => { const got = await window.rl.assets.importFiles(); if (!got?.length) return false; this.app.engine.retry(); m.close(); const mine = got.find((f) => VIDEO.test(f) === film); if (got.length === 1 && mine) use(mine); else pick(); return true; } },
      ], { cls: 'wide' });
    };
    return h('div.prow', {}, h('div.pl', {}, h('span', {}, tx(p.label)), h('em.file', { title: n.params.file ? fileTitle(n.params.file) : '' }, n.params.file ? fileTitle(n.params.file) : tx('none'))), h('button.dbtn', { onclick: pick }, film ? tx('Choose a video…') : tx('Choose an image…')));
  }

  reboxedRow(n, p) {
    const keys = signalCatalogue(4, []).filter((k) => !k.key.startsWith('my.') && !k.key.startsWith('midi.'));
    for (const k of this.app.signals.seenCtl) if (k.startsWith('ctl.') && !keys.some((x) => x.key === k)) keys.push({ key: k, label: k });
    if (!keys.some((k) => k.key === n.params.key)) keys.unshift({ key: n.params.key, label: n.params.key });
    return h('div.prow', {}, h('div.pl', {}, h('span', {}, tx(p.label))), h('select', { onchange: (e) => this.app.edit(() => this.app.api.set_params({ id: n.id, params: { key: e.target.value } }), 'Signal') },
      keys.map((k) => { const l = signalLabel(k); return h('option', { value: k.key, selected: k.key === n.params.key }, l === k.key ? k.key : `${k.key} · ${l}`); })));
  }

  cameraRow(n, p) {
    const sel = h('select', { onchange: (e) => this.app.edit(() => this.app.api.set_params({ id: n.id, params: { device: e.target.value } }), 'Camera') }, h('option', { value: '' }, tx('Default camera')));
    navigator.mediaDevices?.enumerateDevices().then((ds) => {
      ds.filter((d) => d.kind === 'videoinput').forEach((d, i) => sel.append(h('option', { value: d.deviceId, selected: d.deviceId === n.params.device }, d.label || tx`Camera ${i + 1}`)));
    }).catch(() => {});
    return h('div.prow', {}, h('div.pl', {}, h('span', {}, tx(p.label))), sel);
  }

  codeEditor(n) {
    const err = this.why.el;
    const ta = h('textarea.text.code', { spellcheck: false, value: n.code ?? '', onkeydown: (e) => {
      if (e.key === 'Tab') { e.preventDefault(); ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end'); }
      if (e.key === 'Enter' && e.ctrlKey) run();
      e.stopPropagation();
    } });
    const btn = h('button.dbtn.primary', { onclick: () => run() }, tx('Run'));
    const run = async () => {
      const code = ta.value; btn.disabled = true;
      let bad = null;
      try { bad = await this.app.engine.check(n.op, code); } catch (e) { bad = e.message; }
      btn.disabled = false;
      put(err, bad ? sayIt(bad) : '');
      if (bad || this.app.patch.nodes[n.id] !== n) return;
      this.app.edit(() => { n.code = code; }, 'Shader code', { only: 'params' });
    };
    return [h('div.pl.code-head', {}, h('span', {}, tx('Code (GLSL) · Ctrl+Enter')), btn, h('button.dbtn.ai-btn', { onclick: () => this.app.panels.aiShader(n.id) }, '✦ ', tx('Ask AI'))), ta, err];
  }

  /** Why the node shows nothing (a missing picture, a shader that does not compile…). */
  errors() { if (this.why) put(this.why.el, sayIt(this.app.engine.errors.get(this.why.id) ?? '')); }

  /** Live values (about 30 times a second): linked knobs, a signal node's channels, the MIDI monitor. */
  tick() {
    const { app } = this; const { values, outs } = app.engine.state;
    if (values && app.engine.state.of === app.selected) for (const l of this.lives) {
      const v = values[l.param];
      if (typeof v !== 'number') continue;
      fill(l.bar, (v - l.p.min) / (l.p.max - l.p.min)); l.show(v);
    }
    const c = this.chans;
    if (c && app.patch.nodes[c.id]) {
      const ch = outs[c.id] ?? [];
      const key = ch.map(([k]) => k).join(',');
      if (key !== c.key) {
        c.key = key; c.rows = ch.map(([k]) => { const v = h('em'); const bar = h('i'); return { v, bar, el: h('div.chan', { title: tx`op.${c.id}.${k}: in every ⚡ menu` }, h('span', {}, k), h('div.cbar', {}, bar), v) }; });
        c.el.replaceChildren(...c.rows.map((r) => r.el));
      }
      ch.forEach(([, v], i) => { const r = c.rows[i]; if (r) { put(r.v, fmtValue(v)); fill(r.bar, barOf(v)); } });
    }
    const m = this.midiList;
    if (m && app.patch.nodes[m.id]) this.midiRows(m, app.patch.nodes[m.id]);
  }

  /** MIDI In: what moved lately. */
  midiRows(m, n) {
    const { log } = this.app.signals.midi;
    const mine = midiKey(n.params);
    const key = log.map((x) => `${x.key}:${x.raw}`).join('|') + mine;
    if (key === m.key) return;
    m.key = key;
    if (!log.length) { m.el.replaceChildren(h('p.hint', {}, tx('Nothing yet: move a knob or hit a pad on a MIDI controller plugged into this computer.'))); return; }
    const fresh = Date.now() - 400;
    m.el.replaceChildren(...log.slice(0, 12).map((x) => {
      const bar = h('i'); fill(bar, x.raw / (x.type === 'pitch' ? 16383 : 127));
      const on = x.key === mine || (!n.params.channel && x.type === n.params.type && (x.type === 'pitch' || x.number === n.params.number));
      return h(`button.midirow${x.at > fresh ? '.hot' : ''}${on ? '.mine' : ''}`, { title: x.device ? tx`From ${x.device}. Click to listen to it` : tx('Click to listen to it'), onclick: () => this.useMidi(n, x.key) },
        h('span', {}, { cc: 'CC', note: 'Note', pitch: 'Pitch' }[x.type]), h('span', {}, x.type === 'pitch' ? '' : String(x.number)), h('span', {}, tx`ch ${x.channel}`), h('div.cbar', {}, bar), h('em', {}, String(x.raw)));
    }));
  }
}
