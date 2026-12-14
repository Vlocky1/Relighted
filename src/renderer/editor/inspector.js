// Right panel: the selected node's knobs. Every number knob can follow a signal (⚡): pick it from the
// list, or press Learn and move a fader / jog / pad on the controller.
import { h, toast, modal } from '../dom.js';
import { signalCatalogue } from '../../shared/signals.js';

const fmt = (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));
const hex = (c) => `#${c.map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, '0')).join('')}`;
const unhex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16) / 255);

export class Inspector {
  constructor(app) {
    this.app = app;
    this.el = h('div.inspector');
    this.lives = []; // [{bar, id, param, p}] live value bars
    this.openBind = null;
  }

  render() {
    const { patch, ops, selected } = this.app;
    this.lives = [];
    const n = selected && patch.nodes[selected];
    if (!n) {
      this.el.replaceChildren(h('div.empty', {}, 'Select a node to tune it.', h('p.hint', {}, 'Drag an operator from the left, wire outputs (right dot) into inputs (left dots). Drag a signal from the bottom strip onto a node to make it move with the music.')));
      return;
    }
    const def = ops[n.op];
    const rows = [];
    rows.push(h('h3', {}, h('span', {}, def.label), h('input', { type: 'text', value: n.label ?? '', placeholder: n.id, onchange: (e) => { n.label = e.target.value.slice(0, 40) || undefined; this.app.changed('Rename'); } })));
    const actions = h('div.row', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '6px' } },
      n.op === 'output' ? null : h('button', { onclick: () => this.app.edit(() => this.app.api.set_output({ id: n.id }), 'Show') }, patch.output === n.id ? '● On screen' : 'Show on screen'),
      def.inputs && n.op !== 'output' ? h(`button${n.bypass ? '.on' : ''}`, { title: 'Let the input through unchanged (B)', onclick: () => this.app.toggleBypass([n.id]) }, n.bypass ? 'Bypassed' : 'Bypass') : null,
      h('button', { onclick: () => this.app.duplicate(n.id) }, 'Duplicate'),
      h('button', { onclick: () => this.app.edit(() => this.app.api.remove_node({ id: n.id }), 'Delete') }, 'Delete'));
    rows.push(actions);
    for (const p of def.params ?? []) rows.push(this.paramRow(n, p));
    if (def.custom) rows.push(...this.codeEditor(n));
    this.el.replaceChildren(...rows);
  }

  paramRow(n, p) {
    const v = n.params[p.id];
    const set = (val, light = true) => {
      this.app.beginLight();
      this.app.api.set_params({ id: n.id, params: { [p.id]: val } });
      if (!light) this.app.commitLight();
      this.app.changed('Change', { keepPanel: true });
    };
    if (p.type === 'color') return h('div.prow', {}, h('div.pl', {}, h('span', {}, p.label), h('input', { type: 'color', value: hex(v), oninput: (e) => set(unhex(e.target.value)), onchange: () => this.app.commitLight() })));
    if (p.type === 'choice') return h('div.prow', {}, h('div.pl', {}, h('span', {}, p.label), h('select', { onchange: (e) => set(e.target.value, false) }, ...p.options.map((o) => h('option', { value: o, selected: o === v }, o)))));
    if (p.type === 'text') {
      if (n.op === 'image') return this.imageRow(n, p);
      if (n.op === 'video' && p.id === 'file') return this.videoRow(n, p);
      if (n.op === 'camera' && p.id === 'device') return this.cameraRow(n, p);
      return h('div.prow', {}, h('div.pl', {}, h('span', {}, p.label)), h('textarea', { rows: 2, value: v, oninput: (e) => set(e.target.value), onchange: () => this.app.commitLight() }));
    }
    const step = p.type === 'int' ? 1 : (p.max - p.min) / 1000;
    const em = h('em', {}, fmt(v));
    const slider = h('input', { type: 'range', min: p.min, max: p.max, step, value: v, oninput: (e) => { set(+e.target.value); em.textContent = fmt(+e.target.value); }, onchange: () => this.app.commitLight() });
    slider.addEventListener('dblclick', () => { set(p.default, false); this.render(); });
    const b = n.binds?.[p.id];
    const bindBtn = h(`button.bindbtn${b ? '.bound' : ''}`, { title: b ? `Follows ${b.src}` : 'Follow a signal (music, controller…)', onclick: () => { this.openBind = this.openBind === `${n.id}.${p.id}` ? null : `${n.id}.${p.id}`; this.render(); } }, '⚡');
    const liveBar = h('i');
    const row = h('div.prow', {}, h('div.pl', {}, h('span', {}, p.label), em, bindBtn), slider);
    if (b) { row.append(h('div.live', {}, liveBar)); this.lives.push({ bar: liveBar, em, id: n.id, param: p.id, p }); }
    if (this.openBind === `${n.id}.${p.id}`) row.append(this.bindBox(n, p, b));
    return row;
  }

  bindBox(n, p, b) {
    const cur = b ?? { src: 'pulse', amount: (p.max - p.min) * 0.5, offset: 0, smooth: 0.2, curve: 'lin' };
    const apply = (patch) => { this.app.beginLight(); this.app.api.bind({ id: n.id, param: p.id, ...cur, ...patch }); Object.assign(cur, patch); this.app.changed('Link signal', { keepPanel: true }); clearTimeout(this.commitT); this.commitT = setTimeout(() => this.app.commitLight(), 600); };
    const keys = signalCatalogue(4, this.app.patch.signals);
    for (const k of this.app.signals.seenCtl) if (!keys.some((x) => x.key === k)) keys.push({ key: k, label: k });
    const sel = h('select', { onchange: (e) => apply({ src: e.target.value }) }, ...keys.map((k) => h('option', { value: k.key, selected: k.key === cur.src, title: k.label }, k.key)));
    if (!keys.some((k) => k.key === cur.src)) sel.prepend(h('option', { value: cur.src, selected: true }, cur.src));
    const range = p.max - p.min;
    const learn = h('button.learn', { onclick: () => {
      if (this.app.learning) { this.app.learning = null; learn.classList.remove('on'); learn.textContent = 'Learn'; return; }
      learn.classList.add('on'); learn.textContent = 'Move a control…';
      this.app.learning = (key) => { this.app.learning = null; apply({ src: key }); toast(`${p.label} follows ${key}`); this.render(); };
    } }, 'Learn');
    return h('div.bindbox', {},
      h('label', {}, 'Signal'), sel,
      h('label', {}, 'Amount'), h('input', { type: 'range', min: -range, max: range, step: range / 500, value: cur.amount, oninput: (e) => apply({ amount: +e.target.value }) }),
      h('label', {}, 'Offset'), h('input', { type: 'range', min: -range, max: range, step: range / 500, value: cur.offset ?? 0, oninput: (e) => apply({ offset: +e.target.value }) }),
      h('label', {}, 'Smooth'), h('input', { type: 'range', min: 0, max: 0.95, step: 0.01, value: cur.smooth ?? 0, oninput: (e) => apply({ smooth: +e.target.value }) }),
      h('label', {}, 'Curve'), h('select', { onchange: (e) => apply({ curve: e.target.value }) }, ...['lin', 'sq', 'sqrt'].map((c) => h('option', { value: c, selected: c === cur.curve }, { lin: 'straight', sq: 'punchy (squared)', sqrt: 'soft (root)' }[c]))),
      h('div.row2', {}, learn, b ? h('button', { onclick: () => { this.app.api.bind({ id: n.id, param: p.id, src: null }); this.openBind = null; this.app.changed('Unlink signal'); } }, 'Remove link') : h('button.primary', { onclick: () => { apply({}); this.render(); } }, 'Link')));
  }

  imageRow(n, p) {
    const pick = async () => {
      const list = await window.rl.assets.list();
      const grid = h('div.assets', {}, ...list.map((f) => h('img', { src: `asset://local/${encodeURIComponent(f)}`, title: f, onclick: () => { this.app.api.set_params({ id: n.id, params: { file: f } }); this.app.changed('Image'); m.close(); } })));
      const m = modal('Images', h('div', {}, list.length ? grid : h('p.hint', {}, 'No image yet: import some, or draw one with AI.')), [
        { label: 'Import…', run: async () => { await window.rl.assets.importFiles(); m.close(); pick(); return false; } },
      ]);
    };
    return h('div.prow', {}, h('div.pl', {}, h('span', {}, p.label), h('em', {}, n.params.file ? n.params.file.replace(/^[a-z0-9]+-/, '') : 'none')), h('button', { onclick: pick }, 'Choose an image…'));
  }

  videoRow(n, p) {
    const pick = async () => {
      const list = (await window.rl.assets.list()).filter((f) => /\.(mp4|webm|mov|m4v|ogv)$/i.test(f));
      const m = modal('Videos', h('div', {}, list.length ? h('div.vlist', {}, ...list.map((f) => h('button', { onclick: () => { this.app.edit(() => this.app.api.set_params({ id: n.id, params: { file: f } }), 'Video'); m.close(); } }, f.replace(/^[a-z0-9]+-/, ''))))
        : h('p.hint', {}, 'No video yet: import an MP4 or WebM loop (they play muted, looped).')), [
        { label: 'Import…', run: async () => { await window.rl.assets.importFiles(); m.close(); pick(); return false; } },
      ]);
    };
    return h('div.prow', {}, h('div.pl', {}, h('span', {}, p.label), h('em', {}, n.params.file ? n.params.file.replace(/^[a-z0-9]+-/, '') : 'none')), h('button', { onclick: pick }, 'Choose a video…'));
  }

  cameraRow(n, p) {
    const sel = h('select', { onchange: (e) => this.app.edit(() => this.app.api.set_params({ id: n.id, params: { device: e.target.value } }), 'Camera') }, h('option', { value: '' }, 'Default camera'));
    navigator.mediaDevices?.enumerateDevices().then((ds) => {
      ds.filter((d) => d.kind === 'videoinput').forEach((d, i) => sel.append(h('option', { value: d.deviceId, selected: d.deviceId === n.params.device }, d.label || `Camera ${i + 1}`)));
    }).catch(() => {});
    return h('div.prow', {}, h('div.pl', {}, h('span', {}, p.label)), sel);
  }

  codeEditor(n) {
    const err = h('div.error', {}, this.app.engine.errors.get(n.id) ?? '');
    const ta = h('textarea.code', { spellcheck: false, value: n.code ?? '' });
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') { e.preventDefault(); const s = ta.selectionStart; ta.setRangeText('  ', s, ta.selectionEnd, 'end'); }
      if (e.key === 'Enter' && e.ctrlKey) run();
      e.stopPropagation();
    });
    const run = () => {
      const e = this.app.engine.check(n.op, ta.value);
      err.textContent = e ?? '';
      if (e) return;
      n.code = ta.value; this.app.changed('Shader code', { keepPanel: true });
    };
    return [h('div.pl', { style: { marginTop: '12px', display: 'flex', gap: '6px' } }, h('span', { style: { flex: 1, color: 'var(--dim)' } }, 'Code (GLSL) · Ctrl+Enter'), h('button.primary', { onclick: run }, 'Run'), h('button.ai', { onclick: () => this.app.panels.aiShader(n.id) }, '✦ Ask AI')), ta, err];
  }

  /** Live values of linked knobs (called every frame). */
  tick() {
    for (const l of this.lives) {
      const v = this.app.engine.last?.[l.id]?.[l.param];
      if (v === undefined) continue;
      l.bar.style.width = `${Math.max(0, Math.min(1, (v - l.p.min) / (l.p.max - l.p.min))) * 100}%`;
      l.em.textContent = fmt(v);
    }
  }
}
