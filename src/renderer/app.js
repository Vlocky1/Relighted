// Relighted editor: patch state, the shared API (the UI and AI agents use the same calls), the render
// loop, the output window, the Reboxed link and the self-test.
import { h, toast } from './dom.js';
import { OPS } from '../shared/ops.js';
import * as P from '../shared/patch.js';
import { Signals, signalCatalogue } from '../shared/signals.js';
import { PRESETS } from '../shared/presets.js';
import { SHADER_CONTRACT } from '../shared/ai-prompts.js';
import { Engine } from './engine/gl.js';
import { GraphView } from './editor/graph.js';
import { Inspector } from './editor/inspector.js';
import { Panels } from './editor/panels.js';
import { AudioIn } from './audio-in.js';

const STRIP = ['pulse', 'beat', 'bar', 'level', 'drums', 'bass', 'other', 'vocals', 'lfo.sin4', 'mix.crossfader', 'ctl.jogabs.1', 'ctl.jogabs.2', 'audio.level'];
const CFG_KEY = 'relighted.cfg';

export class App {
  constructor(root) {
    this.ops = OPS;
    this.patch = P.sanitize(PRESETS[0], OPS);
    this.selected = null;
    this.undoStack = []; this.redoStack = [];
    this.signals = new Signals();
    this.cfg = { display: null, res: '1280x720', audioIn: '', ...JSON.parse(localStorage.getItem(CFG_KEY) || '{}') };
    this.audioIn = new AudioIn();
    this.learning = null;
    this.api = this.makeApi();
    this.panels = new Panels(this);
    this.build(root);
  }

  // ------------------------------------------------------------------ layout
  build(root) {
    const [w, hgt] = this.cfg.res.split('x').map(Number);
    this.monitorCanvas = h('canvas');
    this.engine = new Engine(this.monitorCanvas, OPS, { width: w, height: hgt });
    this.engine.resolveAsset = (f) => `asset://local/${encodeURIComponent(f)}`;
    this.graph = new GraphView(this);
    this.inspector = new Inspector(this);
    this.nameInput = h('input.pname', { type: 'text', value: this.patch.name, onchange: (e) => { this.patch.name = e.target.value.slice(0, 60) || 'Untitled'; this.changed('Rename'); } });
    this.linkPill = h('span.pill', { title: 'Reboxed sends its decks, stems and controller here' }, h('i'), 'Reboxed');
    this.beatPill = h('span.pill.beat', { title: 'Beat' }, h('i'), '—');
    this.licPill = h('span.pill.licence-pill', { hidden: true, onclick: () => this.panels.settings() });
    this.outBtn = h('button.out-btn', { onclick: () => (this.outWin && !this.outWin.closed ? this.closeOutput() : this.openOutput(this.cfg.display, true)) }, '▶ Output');
    const top = h('div.top', {},
      h('div.wordmark', {}, h('img', { src: 'assets/logo.svg', alt: '' }), h('span', {}, 're', h('b', {}, 'light'), 'ed')),
      this.nameInput,
      h('button', { onclick: () => this.panels.patches() }, 'Patches'),
      h('button.icon', { title: 'Undo (Ctrl+Z)', onclick: () => this.undo() }, '↶'),
      h('button.icon', { title: 'Redo (Ctrl+Y)', onclick: () => this.redo() }, '↷'),
      h('span.sep'),
      h('button.ai', { onclick: () => this.panels.ai() }, '✦ Create with AI'),
      h('span.grow'),
      this.licPill, this.beatPill, this.linkPill, h('span.sep'), this.outBtn,
      h('button', { onclick: () => this.panels.settings() }, 'Settings'));
    const groups = {};
    for (const [id, d] of Object.entries(OPS)) (groups[d.group] ??= []).push([id, d]);
    const palette = h('div.palette', {}, ...Object.entries(groups).map(([g, list]) => [h('h4', {}, g), ...list.map(([id, d]) => {
      const b = h('button.op', { draggable: true, dataset: { group: d.group }, title: `${d.inputs} input(s)`, onclick: () => this.edit(() => { const at = this.graph.centre(); this.select(this.api.add_node({ op: id, x: at.x, y: at.y }).id); }, 'Add') }, d.label, d.inputs ? h('small', {}, '◂'.repeat(d.inputs)) : null);
      b.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/relighted-op', id));
      return b;
    })]));
    const side = h('div.side', {}, h('div.monitor', {}, this.monitorCanvas, h('span.tag', {}, 'OUTPUT')), this.inspector.el);
    this.stripEls = STRIP.map((k) => {
      const bar = h('i');
      const el = h('div.sig', { draggable: true, title: `${signalCatalogue(4).find((x) => x.key === k)?.label ?? k} — drag onto a node` }, h('b', {}, k), h('div.bar', {}, bar));
      el.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/relighted-signal', k));
      return { k, bar };
    });
    const strip = h('div.signals', {}, ...this.stripEls.map((s) => s.bar.parentElement.parentElement));
    root.append(top, palette, this.graph.el, side, strip);
    this.graph.render(); this.inspector.render();
    window.addEventListener('keydown', (e) => this.key(e));
  }

  key(e) {
    if (e.target.closest('input, textarea, select')) return;
    if (e.ctrlKey && e.key.toLowerCase() === 'z') { e.preventDefault(); this.undo(); }
    else if (e.ctrlKey && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) { e.preventDefault(); this.redo(); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && this.selected) this.edit(() => this.api.remove_node({ id: this.selected }), 'Delete');
    else if (e.ctrlKey && e.key.toLowerCase() === 'd' && this.selected) { e.preventDefault(); this.duplicate(this.selected); }
    else if (e.key === 'F11') this.openOutput(this.cfg.display, true);
  }

  // ------------------------------------------------------------------ edits
  snapshot() { return JSON.stringify(this.patch); }

  /** Run an edit with undo; errors become a message. Returns the edit's result. */
  edit(fn, label = 'Edit') {
    const before = this.snapshot();
    try {
      const r = fn();
      if (this.snapshot() !== before) { this.undoStack.push(before); if (this.undoStack.length > 200) this.undoStack.shift(); this.redoStack = []; }
      this.changed(label);
      return r;
    } catch (err) { toast(String(err.message ?? err), { bad: true }); return null; }
  }

  /** Slider drags / node moves: one Undo step for the whole gesture. */
  beginLight() { this.lightUndo ??= this.snapshot(); }
  commitLight() {
    if (this.lightUndo && this.lightUndo !== this.snapshot()) { this.undoStack.push(this.lightUndo); this.redoStack = []; }
    this.lightUndo = null;
  }

  changed(_label, { keepPanel = false } = {}) {
    this.graph.render();
    if (!keepPanel) this.inspector.render();
    if (this.nameInput.value !== this.patch.name && document.activeElement !== this.nameInput) this.nameInput.value = this.patch.name;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => window.rl.patch.current(this.patch), 800);
  }

  undo() { const s = this.undoStack.pop(); if (!s) return; this.redoStack.push(this.snapshot()); this.patch = JSON.parse(s); this.fixSelection(); this.changed('Undo'); }
  redo() { const s = this.redoStack.pop(); if (!s) return; this.undoStack.push(this.snapshot()); this.patch = JSON.parse(s); this.fixSelection(); this.changed('Redo'); }
  fixSelection() { if (this.selected && !this.patch.nodes[this.selected]) this.selected = null; }

  select(id) { if (this.selected === id) return; this.selected = id; this.inspector.openBind = null; this.graph.render(); this.inspector.render(); }

  duplicate(id) {
    const n = this.patch.nodes[id]; if (!n) return;
    this.edit(() => {
      const c = this.api.add_node({ op: n.op, x: n.x + 30, y: n.y + 30, params: n.params, code: n.code });
      const m = this.patch.nodes[c.id];
      m.inputs = [...n.inputs]; m.binds = structuredClone(n.binds);
      this.select(c.id);
    }, 'Duplicate');
  }

  // ------------------------------------------------------------------ API (UI + AI agents)
  makeApi() {
    const app = this;
    const node = (id) => { const n = app.patch.nodes[id]; if (!n) throw new Error(`No node "${id}"`); return n; };
    const brief = (n) => ({ id: n.id, op: n.op, label: n.label, x: n.x, y: n.y, params: n.params, inputs: n.inputs, binds: n.binds, ...(n.code ? { code: n.code } : {}), ...(app.engine?.errors.get(n.id) ? { error: app.engine.errors.get(n.id) } : {}) });
    return {
      get_patch: () => ({ name: app.patch.name, output: app.patch.output, nodes: Object.values(app.patch.nodes).map(brief), reboxed: app.signals.linked(performance.now() / 1000) }),
      list_operators: () => ({ operators: Object.fromEntries(Object.entries(OPS).map(([id, d]) => [id, { label: d.label, group: d.group, inputs: d.inputs, params: d.params }])), shaderContract: SHADER_CONTRACT }),
      list_signals: () => ({ signals: signalCatalogue(4).map((s) => ({ ...s, value: +app.signals.get(s.key).toFixed(3) })), controllerSeen: [...app.signals.seenCtl] }),
      add_node: ({ op, id, x, y, params, code }) => {
        const at = x === undefined ? app.freeSpot() : { x, y: y ?? 0 };
        if (code !== undefined && OPS[op]?.custom) { const err = app.engine.check(op, String(code)); if (err) throw new Error(`Shader does not compile:\n${err}`); }
        return brief(P.addNode(app.patch, OPS, op, { id, x: at.x, y: at.y, params: params ?? {}, code }));
      },
      set_params: ({ id, params }) => { const out = {}; for (const [k, v] of Object.entries(params ?? {})) out[k] = P.setParam(app.patch, OPS, id, k, v); return out; },
      connect: ({ from, to, slot = 0 }) => { P.connect(app.patch, from, to, slot, OPS); if (!app.patch.output && node(to).op === 'output') app.patch.output = to; return `${from} → ${to}[${slot}]`; },
      disconnect: ({ to, slot = 0 }) => { P.disconnect(app.patch, to, slot); return 'ok'; },
      remove_node: ({ id }) => { if (!P.removeNode(app.patch, id)) throw new Error(`No node "${id}"`); if (app.selected === id) app.selected = null; return 'removed'; },
      bind: ({ id, param, src, amount, offset, smooth, curve }) => P.bind(app.patch, OPS, id, param, src ? { src, amount, offset, smooth, curve } : null),
      write_shader: ({ id, code, x, y }) => {
        const err = app.engine.check('shader', String(code ?? ''));
        if (err) throw new Error(`Shader does not compile (nothing changed):\n${err}`);
        if (id && app.patch.nodes[id]) { if (!OPS[app.patch.nodes[id].op].custom) throw new Error(`"${id}" is not a shader node`); app.patch.nodes[id].code = String(code); return brief(app.patch.nodes[id]); }
        const at = x === undefined ? app.freeSpot() : { x, y: y ?? 0 };
        return brief(P.addNode(app.patch, OPS, 'shader', { id, x: at.x, y: at.y, code: String(code) }));
      },
      set_output: ({ id }) => { node(id); app.patch.output = id; return `output: ${id}`; },
      new_patch: ({ patch }) => { app.patch = P.sanitize(patch, OPS); app.selected = null; if (!app.patch.output) throw new Error('The new patch has no output node'); return { name: app.patch.name, nodes: Object.keys(app.patch.nodes).length }; },
      screenshot: ({ id } = {}) => {
        const nid = id ?? app.patch.output;
        if (!nid || !app.patch.nodes[nid]) throw new Error('No such node');
        app.engine.render(app.patch, app.signals, performance.now() / 1000, [nid]);
        const png = app.engine.snapshot(nid);
        app.engine.present(app.patch.output);
        return { id: nid, png, width: Math.min(640, app.engine.w), height: Math.round(Math.min(640, app.engine.w) * app.engine.h / app.engine.w) };
      },
      list_assets: () => window.rl.assets.list(),
      generate_image: async ({ prompt }) => window.rl.ai.image(String(prompt), String(prompt).slice(0, 30)),
    };
  }

  freeSpot() {
    const xs = Object.values(this.patch.nodes);
    const maxX = xs.length ? Math.max(...xs.map((n) => n.x)) : -260;
    return { x: maxX + 260, y: 40 + (xs.length % 3) * 200 };
  }

  /** AI agent calls (through the MCP server): mutating calls get an Undo step. */
  async rpc({ id, method, params }) {
    const READ = new Set(['get_patch', 'list_operators', 'list_signals', 'screenshot', 'list_assets']);
    try {
      const fn = this.api[method];
      if (!fn) throw new Error(`Unknown call ${method}`);
      let result;
      if (READ.has(method)) result = await fn(params);
      else if (method === 'generate_image') result = await fn(params);
      else {
        const before = this.snapshot();
        result = fn(params);
        if (this.snapshot() !== before) { this.undoStack.push(before); this.redoStack = []; }
        this.changed(`AI: ${method}`);
      }
      window.rl.rpcReply({ id, result });
    } catch (err) { window.rl.rpcReply({ id, error: String(err.message ?? err) }); }
  }

  // ------------------------------------------------------------------ output window
  openOutput(display, full) {
    if (!this.outWin || this.outWin.closed) {
      this.outWin = window.open('output.html', 'relighted-output');
      if (!this.outWin) { toast('The output window could not open', { bad: true }); return; }
      const attach = () => { const v = this.outWin?.document?.getElementById('v'); if (!v) { setTimeout(attach, 50); return; } this.stream ??= this.monitorCanvas.captureStream(60); v.srcObject = this.stream; v.play().catch(() => {}); };
      attach();
    }
    window.rl.placeOutput({ display: display ?? null, full });
    this.outBtn.classList.add('live'); this.outBtn.textContent = '■ Output';
  }

  closeOutput() { this.outWin?.close(); this.outWin = null; this.outBtn.classList.remove('live'); this.outBtn.textContent = '▶ Output'; }

  setCfg(c) {
    const resChanged = c.res && c.res !== this.cfg.res;
    const audioChanged = c.audioIn !== undefined && c.audioIn !== this.cfg.audioIn;
    Object.assign(this.cfg, c);
    localStorage.setItem(CFG_KEY, JSON.stringify(this.cfg));
    if (resChanged) { const [w, hh] = this.cfg.res.split('x').map(Number); this.engine.resize(w, hh); }
    if (audioChanged) this.audioIn.start(this.cfg.audioIn).catch((err) => toast(`Sound input: ${err.message}`, { bad: true }));
    if (this.outWin && !this.outWin.closed) window.rl.placeOutput({ display: this.cfg.display, full: true });
  }

  /** A newer Relighted on GitHub: a button in the top bar downloads and installs it (Relighted restarts). */
  async checkUpdate() {
    const u = await window.rl.update.check().catch(() => null);
    if (!u?.newer) return;
    const btn = h('button.primary', { title: 'Download and install; Relighted restarts', onclick: async () => {
      btn.disabled = true; btn.textContent = 'Downloading…';
      try { const file = await window.rl.update.download(u.asset); btn.textContent = 'Installing…'; await window.rl.update.install(file); }
      catch (err) { btn.disabled = false; btn.textContent = `Update ${u.latest}`; toast(err.message, { bad: true }); }
    } }, `Update ${u.latest}`);
    this.licPill.before(btn);
  }

  async refreshLicence() { this.applyLicence(await window.rl.license.status()); }

  /** Like Reboxed: without a valid licence the output goes black and a window asks for a key. */
  applyLicence(s) {
    const show = s.mode !== 'licensed' && s.mode !== 'dev';
    this.licPill.hidden = !show;
    this.licPill.textContent = s.mode === 'beta' ? `Free beta · ${s.daysLeft} d` : s.mode === 'trial' ? `Trial · ${s.daysLeft} d` : 'Licence needed';
    this.expired = s.mode === 'expired';
    if (this.expired && !this.gate) this.gate = this.panels.gate(s, () => { this.gate = null; });
    else if (!this.expired && this.gate) { this.gate.close(); this.gate = null; }
  }

  // ------------------------------------------------------------------ live
  start() {
    window.rl.link.onFrame((f) => {
      this.signals.takeFrame(f, performance.now() / 1000);
      if (this.learning) for (const e of f.events ?? []) {
        const name = String(e.name ?? '').replace(/[^A-Za-z0-9_]/g, '');
        const d = Number.isInteger(e.deck) ? `.${e.deck + 1}` : '';
        if (Number.isFinite(e.delta) && /jog/i.test(name)) { this.learning(`ctl.jog${d || '.1'}`); break; }
        if (Number.isFinite(e.value01) || e.press) { this.learning(`ctl.${name}${d}`); break; }
      }
    });
    const linkState = (s) => { this.linkPill.classList.toggle('ok', !!s.connected); this.linkPill.lastChild.textContent = s.connected ? `Reboxed ${s.version ?? ''}`.trim() : 'Reboxed'; };
    window.rl.link.onState(linkState);
    window.rl.link.state().then(linkState);
    window.rl.onRpc((m) => this.rpc(m));
    window.rl.onOutputClosed(() => this.closeOutput());
    if (this.cfg.audioIn) this.audioIn.start(this.cfg.audioIn).catch(() => {});
    this.refreshLicence();
    this.checkUpdate();
    let last = performance.now() / 1000;
    let frames = 0;
    const loop = () => {
      const now = performance.now() / 1000; const dt = now - last; last = now;
      const a = this.audioIn.read(dt); if (a) this.signals.takeAudio(a);
      this.signals.tick(now);
      try {
        this.engine.render(this.patch, this.signals, now, Object.keys(this.patch.nodes));
        if (frames % 2 === 0) this.graph.previews(this.engine);
        this.engine.present(this.expired ? null : this.patch.output);
      } catch (err) { console.error(err); }
      if (frames % 3 === 0) {
        this.inspector.tick();
        for (const s of this.stripEls) s.bar.style.width = `${Math.max(0, Math.min(1, Math.abs(this.signals.get(s.k)))) * 100}%`;
        this.beatPill.firstChild.style.background = `rgba(255,176,46,${0.15 + 0.85 * this.signals.get('pulse')})`;
        const bpm = this.signals.get('bpm') * 200;
        this.beatPill.lastChild.textContent = this.signals.linked(now) ? `${bpm.toFixed(1)} BPM` : '—';
        if (frames % 30 === 0) for (const [id, c] of this.graph.cards) c.el.classList.toggle('err', this.engine.errors.has(id));
      }
      frames++; this.frames = frames;
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  async restore() {
    const saved = await window.rl.patch.current().catch(() => null);
    if (saved?.nodes) { this.patch = P.sanitize(saved, OPS); this.changed('Restore'); }
  }
}

// ------------------------------------------------------------------ self-test (--smoke)
async function smoke(app) {
  const steps = [];
  const step = (name, ok, info = '') => steps.push({ name, ok: !!ok, info: String(info) });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    // every operator compiles and draws
    const bad = [];
    for (const [id, d] of Object.entries(OPS)) {
      const err = app.engine.check(id, d.custom ? d.template : null);
      if (err) bad.push(`${id}: ${err.split('\n')[0]}`);
    }
    step(`all ${Object.keys(OPS).length} operators compile`, !bad.length, bad.join(' | '));
    // generators make an image, effects change it
    const dark = [];
    for (const [id, d] of Object.entries(OPS)) {
      if (d.inputs || d.source === 'image' || id === 'output') continue;
      const p = P.emptyPatch('t'); P.addNode(p, OPS, id, { id: 'g' });
      app.engine.render(p, app.signals, 1.3, ['g']);
      const m = app.engine.read('g').mean;
      if (m[0] + m[1] + m[2] < 1) dark.push(id);
    }
    step('every generator draws something', !dark.length, dark.length ? `black: ${dark.join(', ')}` : 'ok');
    // presets load and render a visible picture
    const pres = [];
    for (const pr of PRESETS) {
      const p = P.sanitize(pr, OPS);
      for (let i = 0; i < 4; i++) app.engine.render(p, app.signals, 2 + i * 0.05);
      const m = app.engine.read(p.output).mean;
      pres.push(`${pr.name} ${Math.round(m[0] + m[1] + m[2])}`);
      if (!p.output || m[0] + m[1] + m[2] < 3) bad.push(pr.name);
    }
    step('starting patches render', !bad.length, pres.join(' · '));
    // a knob linked to the beat moves the picture
    const p = P.emptyPatch('t');
    P.addNode(p, OPS, 'solid', { id: 's', params: { color: [1, 1, 1], alpha: 1 } });
    P.addNode(p, OPS, 'colour', { id: 'c', params: { bright: 0 } }); P.connect(p, 's', 'c');
    P.bind(p, OPS, 'c', 'bright', { src: 'pulse', amount: 1 });
    const sig = new Signals();
    sig.takeFrame({ master: 0, level: 0.5, decks: [{ playing: true, bpm: 120, phase: 0.98, beat: 1, level: 0.6, stems: { drums: 0.9, bass: 0.4, other: 0.2, vocals: 0 } }], events: [] }, 0);
    sig.tick(0); sig.tick(0.02);
    app.engine.render(p, sig, 0, ['c']); const lit = app.engine.read('c').mean[0];
    sig.tick(0.4); app.engine.render(p, sig, 0, ['c']); const dim = app.engine.read('c').mean[0];
    step('a knob linked to the beat flashes on the beat and fades', lit > 150 && dim < lit * 0.5, `on the beat ${lit.toFixed(0)} · later ${dim.toFixed(0)}`);
    // Reboxed link (main runs a stand-in Reboxed for the smoke)
    for (let i = 0; i < 60 && !app.signals.linked(performance.now() / 1000); i++) await wait(100);
    await wait(300);
    const fader = app.signals.get('ctl.ChannelFader.1');
    step('Reboxed link: decks, stems and controller arrive', app.signals.linked(performance.now() / 1000) && Math.abs(fader - 0.7) < 1e-6 && app.signals.get('drums') > 0.5 && app.signals.get('bpm') * 200 > 127,
      `linked ${app.signals.linked(performance.now() / 1000)} · fader ${fader} · drums ${app.signals.get('drums').toFixed(2)} · bpm ${(app.signals.get('bpm') * 200).toFixed(1)}`);
    // the editor: add, connect, undo through the UI path
    const n0 = Object.keys(app.patch.nodes).length;
    app.edit(() => app.api.add_node({ op: 'blur', id: 'smokeblur' }), 'Add');
    app.edit(() => app.api.connect({ from: Object.keys(app.patch.nodes)[0], to: 'smokeblur' }), 'Link');
    const added = !!app.graph.cards.get('smokeblur') && app.graph.svg.querySelectorAll('path').length > 0;
    app.undo(); app.undo();
    step('editor: add + link + undo', added && Object.keys(app.patch.nodes).length === n0, `cards ${app.graph.cards.size} · wires ${app.graph.svg.querySelectorAll('path').length}`);
    // a shader that does not compile is refused, a good one is added
    let refused = false;
    try { app.api.write_shader({ code: 'vec4 fx(vec2 uv) { return oops; }' }); } catch { refused = true; }
    const good = app.api.write_shader({ id: 'smokesh', code: OPS.shader.template });
    app.api.remove_node({ id: 'smokesh' });
    step('custom shaders: errors refused, good code added', refused && good.id === 'smokesh');
    step('frames drawn', app.frames > 20, `${app.frames}`);
    // no licence after the beta: the output goes black and a window asks for a key (Relighted or pack)
    app.applyLicence({ mode: 'expired', reason: 'betaOver', product: { price: '5 €', packPrice: '9 €', buyUrl: 'https://example.com/a', packUrl: 'https://example.com/p' } });
    const gate = document.querySelector('.licence-gate');
    const offers = [...(gate?.querySelectorAll('.offer') ?? [])].map((x) => x.textContent);
    const off = app.expired;
    app.applyLicence({ mode: 'beta', daysLeft: 9, product: {} });
    step('no licence: output off and a window with the 5 € and 9 € pack offers', !!gate && app.gate === null && !document.querySelector('.licence-gate') && offers.length === 2 && offers.some((o) => o.includes('9 €')) && off, offers.join(' | '));
  } catch (err) { step('smoke crashed', false, err.stack ?? err); }
  window.rl.smokeDone({ steps });
}

const app = new App(document.getElementById('app'));
window.relighted = app;
const smokeMode = new URLSearchParams(location.search).has('smoke');
if (!smokeMode) await app.restore();
app.start();
if (smokeMode) setTimeout(() => smoke(app), 500);
