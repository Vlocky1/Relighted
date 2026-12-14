// Right panel: the properties of the clicked node. Every number knob can follow a signal (⚡): pick it
// from the list (signal nodes first), or press Learn and move a fader / jog / pad on the controller.
// Signal nodes also show their values live, and MIDI In the last controls that moved.
import { h, toast, modal } from '../dom.js';
import { signalCatalogue } from '../../shared/signals.js';
import { FAMILIES } from '../../shared/ops.js';
import { midiKey } from '../../shared/sigops.js';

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
      this.el.replaceChildren(h('div.empty', {}, h('b', {}, 'Properties'), h('p.hint', {}, 'Click a node to tune it here.'),
        h('p.hint', {}, 'Tab (or a double-click on the network) opens the Add menu, sorted by family: images to make, change and mix; signals (MIDI, Reboxed, beat…) and maths to drive them.'),
        h('p.hint', {}, 'Wire a right dot into a left dot. Drop a signal wire on an image node to make one of its knobs move.')));
      this.chans = null; this.midiList = null;
      return;
    }
    const def = ops[n.op];
    const sig = def.kind === 'signal';
    const fam = FAMILIES.find((f) => f.id === def.group);
    const rows = [];
    const famTag = h('span.famtag', {}, fam?.label ?? def.group);
    if (fam) famTag.style.setProperty('--fam', fam.color);
    rows.push(famTag);
    rows.push(h('h3', {}, h('span', {}, def.label), h('input', { type: 'text', value: n.label ?? '', placeholder: n.id, onchange: (e) => { n.label = e.target.value.slice(0, 40) || undefined; this.app.changed('Rename'); } })));
    const actions = h('div.actions', {},
      n.op === 'output' || sig ? null : h('button', { onclick: () => this.app.edit(() => this.app.api.set_output({ id: n.id }), 'Show') }, patch.output === n.id ? '● On screen' : 'Show on screen'),
      def.inputs && n.op !== 'output' ? h(`button${n.bypass ? '.on' : ''}`, { title: 'Let the input through unchanged (B)', onclick: () => this.app.toggleBypass([n.id]) }, n.bypass ? 'Bypassed' : 'Bypass') : null,
      h('button', { onclick: () => this.app.duplicate(n.id) }, 'Duplicate'),
      h('button', { onclick: () => this.app.edit(() => this.app.api.remove_node({ id: n.id }), 'Delete') }, 'Delete'));
    rows.push(actions);
    if (def.help) rows.push(h('p.hint.help', {}, def.help));
    this.chans = null; this.midiList = null;
    if (n.op === 'midiin') rows.push(this.midiMonitor(n));
    if (def.params?.length) rows.push(h('h5', {}, 'Settings'));
    for (const p of def.params ?? []) rows.push(this.paramRow(n, p));
    if (def.custom) rows.push(...this.codeEditor(n));
    if (sig) {
      this.chans = { id: n.id, el: h('div.chanlist'), key: null };
      rows.push(h('h5', {}, 'Values (live)'), this.chans.el);
      if (n.op === 'expression') { this.exprErr = h('div.error'); rows.push(this.exprErr); }
      rows.push(h('p.hint', {}, 'Use them: wire this node into another signal node, or drag its right dot onto an image node to move one of its knobs. Every ⚡ menu also lists them.'));
      const users = Object.values(patch.nodes).flatMap((m) => Object.entries(m.binds ?? {}).filter(([, b]) => b.src?.startsWith(`op.${n.id}.`)).map(([k, b]) => `${m.label || m.id} › ${ops[m.op].params.find((p) => p.id === k)?.label ?? k} ← ${b.src.split('.').pop()}`));
      if (users.length) rows.push(h('h5', {}, 'Drives'), ...users.map((u) => h('div.drives', {}, u)));
    } else {
      const bound = Object.entries(n.binds ?? {});
      if (bound.length) rows.push(h('p.hint', {}, `⚡ ${bound.length} knob${bound.length > 1 ? 's' : ''} follow${bound.length > 1 ? '' : 's'} a signal (violet ⚡ below).`));
    }
    this.el.replaceChildren(...rows);
  }

  /** MIDI In: the last controls that moved on this computer, Learn, and a click to use one. */
  midiMonitor(n) {
    const learn = h(`button.learn${this.app.learning ? '.on' : ''}`, { onclick: () => {
      if (this.app.learning) { this.app.learning = null; learn.classList.remove('on'); learn.textContent = 'Learn'; return; }
      learn.classList.add('on'); learn.textContent = 'Move a knob, fader or pad…';
      this.app.learning = (key) => { this.app.learning = null; if (key.startsWith('midi.')) this.useMidi(n, key); else toast('That came from Reboxed: use a Reboxed node for it', { bad: true }); this.render(); };
    } }, 'Learn');
    this.midiList = { id: n.id, el: h('div.midilist'), key: null };
    return h('div.midimon', {}, h('div.mm-head', {}, h('b', {}, 'MIDI monitor'), learn), this.midiList.el,
      h('p.hint', {}, 'Every control that moves shows here with its raw value (0–127). Click one to listen to it.'));
  }

  useMidi(n, key) {
    const [, type, ch, num] = key.split('.');
    this.app.edit(() => this.app.api.set_params({ id: n.id, params: { type, channel: +ch, number: +(num ?? 0) } }), 'MIDI');
    toast(`${n.label || n.id} listens to ${type.toUpperCase()} ${num ?? ''} on channel ${ch}`);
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
      if (n.op === 'reboxed' && p.id === 'key') return this.reboxedRow(n, p);
      if (n.op === 'expression' || n.op === 'select') return h('div.prow', {}, h('div.pl', {}, h('span', {}, p.label)), h('input', { type: 'text', value: v, style: { width: '100%', fontFamily: 'Consolas, monospace' }, onchange: (e) => set(e.target.value, false) }));
      return h('div.prow', {}, h('div.pl', {}, h('span', {}, p.label)), h('textarea', { rows: 2, value: v, oninput: (e) => set(e.target.value), onchange: () => this.app.commitLight() }));
    }
    // wide knobs (−100 000…100 000) get a slider on their usual range, the number field takes any value
    const [lo, hi] = p.soft ? [Math.min(p.soft[0], v), Math.max(p.soft[1], v)] : [p.min, p.max];
    const step = p.type === 'int' ? 1 : (hi - lo) / 1000;
    const em = p.soft || p.type === 'int'
      ? h('input.num', { type: 'number', value: v, min: p.min, max: p.max, step: p.type === 'int' ? 1 : 'any', onchange: (e) => { set(+e.target.value, false); this.render(); } })
      : h('em', {}, fmt(v));
    const show = (x) => { if (em.tagName === 'EM') em.textContent = fmt(x); else em.value = String(+x.toFixed(4)); };
    const slider = h('input', { type: 'range', min: lo, max: hi, step, value: v, oninput: (e) => { set(+e.target.value); show(+e.target.value); }, onchange: () => this.app.commitLight() });
    slider.addEventListener('dblclick', () => { set(p.default, false); this.render(); });
    const b = n.binds?.[p.id];
    const bindBtn = h(`button.bindbtn${b ? '.bound' : ''}`, { title: b ? `Follows ${b.src}` : 'Follow a signal (music, controller…)', onclick: () => { this.openBind = this.openBind === `${n.id}.${p.id}` ? null : `${n.id}.${p.id}`; this.render(); } }, '⚡');
    const liveBar = h('i');
    const row = h('div.prow', {}, h('div.pl', {}, h('span', {}, p.label), em, bindBtn), slider);
    if (b) { row.append(h('div.live', {}, liveBar)); this.lives.push({ bar: liveBar, em, show, id: n.id, param: p.id, p }); }
    if (this.openBind === `${n.id}.${p.id}`) row.append(this.bindBox(n, p, b));
    return row;
  }

  bindBox(n, p, b) {
    const cur = b ?? { src: 'pulse', amount: (p.max - p.min) * 0.5, offset: 0, smooth: 0.2, curve: 'lin' };
    const apply = (patch) => { this.app.beginLight(); this.app.api.bind({ id: n.id, param: p.id, ...cur, ...patch }); Object.assign(cur, patch); this.app.changed('Link signal', { keepPanel: true }); clearTimeout(this.commitT); this.commitT = setTimeout(() => this.app.commitLight(), 600); };
    const keys = [];
    for (const m of Object.values(this.app.patch.nodes)) {
      if (this.app.ops[m.op].kind !== 'signal' || m.id === n.id) continue;
      for (const c of this.app.channelsOf(m.id)) keys.push({ key: `op.${m.id}.${c}`, label: `${m.label || this.app.ops[m.op].label} › ${c}` });
    }
    keys.push(...signalCatalogue(4, this.app.patch.signals));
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

  reboxedRow(n, p) {
    const keys = signalCatalogue(4, []).filter((k) => !k.key.startsWith('my.') && !k.key.startsWith('midi.'));
    for (const k of this.app.signals.seenCtl) if (k.startsWith('ctl.') && !keys.some((x) => x.key === k)) keys.push({ key: k, label: k });
    const sel = h('select', { style: { width: '100%' }, onchange: (e) => this.app.edit(() => this.app.api.set_params({ id: n.id, params: { key: e.target.value } }), 'Signal') },
      ...keys.map((k) => h('option', { value: k.key, selected: k.key === n.params.key, title: k.label }, `${k.key} — ${k.label}`)));
    if (!keys.some((k) => k.key === n.params.key)) sel.prepend(h('option', { value: n.params.key, selected: true }, n.params.key));
    return h('div.prow', {}, h('div.pl', {}, h('span', {}, p.label)), sel);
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
      if (document.activeElement !== l.em) l.show(v);
    }
    // a signal node: its channels
    const c = this.chans;
    if (c && this.app.patch.nodes[c.id]) {
      const ch = this.app.sigOuts?.[c.id] ?? [];
      const key = ch.map(([k]) => k).join(',');
      if (key !== c.key) {
        c.key = key; c.rows = ch.map(([k]) => { const v = h('em'); const bar = h('i'); return { k, v, bar, el: h('div.chan', { title: `op.${c.id}.${k} — in every ⚡ menu` }, h('span', {}, k), h('div.cbar', {}, bar), v) }; });
        c.el.replaceChildren(...c.rows.map((r) => r.el));
      }
      ch.forEach(([, v], i) => { const r = c.rows[i]; if (!r) return; r.v.textContent = fmt(v); const a = Math.abs(v); r.bar.style.width = `${(a <= 1 ? a : a <= 127 ? a / 127 : 1) * 100}%`; });
      if (this.exprErr) this.exprErr.textContent = this.app.sigStore?.get(c.id)?.err ?? '';
    }
    // MIDI In: what moved lately
    const m = this.midiList;
    if (m && this.app.patch.nodes[m.id]) {
      const log = this.app.signals.midi.log;
      const n = this.app.patch.nodes[m.id];
      const mine = midiKey(n.params);
      const key = log.map((x) => `${x.key}:${x.raw}`).join('|') + mine;
      if (key !== m.key) {
        m.key = key;
        const fresh = Date.now() - 400;
        m.el.replaceChildren(...(log.length ? log.slice(0, 12).map((x) => h(`button.midirow${x.at > fresh ? '.hot' : ''}${x.key === mine || (!n.params.channel && x.type === n.params.type && (x.type === 'pitch' || x.number === n.params.number)) ? '.mine' : ''}`, { title: x.device ? `From ${x.device} — click to listen to it` : 'Click to listen to it', onclick: () => this.useMidi(n, x.key) },
          h('span', {}, x.type === 'cc' ? 'CC' : x.type === 'note' ? 'Note' : 'Pitch'), h('span', {}, x.type === 'pitch' ? '' : String(x.number)), h('span', {}, `ch ${x.channel}`), h('div.cbar', {}, h('i', { style: { width: `${(x.raw / (x.type === 'pitch' ? 16383 : 127)) * 100}%` } })), h('em', {}, String(x.raw))))
          : [h('p.hint', {}, 'Nothing yet: move a knob or hit a pad on a MIDI controller plugged into this computer.')]));
      }
    }
  }
}
