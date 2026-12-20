// Relighted editor: patch state, the shared API (the UI and AI agents use the same calls), the render
// loop, the output window, the Reboxed link, MIDI, updates and the self-test.
import { h, toast } from './dom.js';
import { OPS, FAMILIES } from '../shared/ops.js';
import { evalSignals } from '../shared/sigops.js';
import * as P from '../shared/patch.js';
import { Signals, signalCatalogue } from '../shared/signals.js';
import { PRESETS } from '../shared/presets.js';
import { SHADER_CONTRACT } from '../shared/ai-prompts.js';
import { Engine } from './engine/gl.js';
import { GraphView } from './editor/graph.js';
import { Inspector } from './editor/inspector.js';
import { Panels } from './editor/panels.js';
import { CollectionWindow } from './editor/collection.js';
import { AudioIn } from './audio-in.js';
import { playIntro } from './intro.js';

const CFG_KEY = 'relighted.cfg';
const UPDATE_EVERY = 30 * 60 * 1000;

export class App {
  constructor(root) {
    this.ops = OPS;
    this.patch = P.sanitize(PRESETS[0], OPS);
    this.selected = null;          // the node shown in the inspector
    this.selection = new Set();    // every selected node (Ctrl/Shift + click, box)
    this.undoStack = []; this.redoStack = [];
    this.signals = new Signals();
    this.sigStore = new Map();     // signal nodes' state between frames
    this.sigOuts = {};             // signal nodes' channels this frame
    this.cfg = { display: null, res: '1280x720', audioIn: '', viewer: 'output', ...JSON.parse(localStorage.getItem(CFG_KEY) || '{}') };
    this.audioIn = new AudioIn();
    this.learning = null;
    this.clip = null;
    this.api = this.makeApi();
    this.panels = new Panels(this);
    this.collection = new CollectionWindow(this);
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
    this.nameInput = h('input.pname', { type: 'text', value: this.patch.name, title: 'Patch name', onchange: (e) => { this.patch.name = e.target.value.slice(0, 60) || 'Untitled'; this.changed('Rename'); } });
    this.linkPill = h('span.pill', { title: 'Reboxed sends its decks, stems and controller here' }, h('i'), 'Reboxed');
    this.midiPill = h('span.pill', { title: 'MIDI controllers plugged into this computer (they work without Reboxed too)' }, h('i'), 'MIDI');
    this.beatPill = h('span.pill.beat', { title: 'Beat' }, h('i'), '—');
    this.fpsPill = h('span.pill.fps', { title: 'Frames per second · GPU time of the patch' }, '— fps');
    this.licPill = h('span.pill.licence-pill', { hidden: true, onclick: () => this.panels.settings('licence') });
    this.verBtn = h('button.ver', { title: 'Check for a new version', onclick: () => this.updateClick() }, 'v…');
    this.outBtn = h('button.out-btn', { title: 'Show the output on a screen or projector (F11)', onclick: () => (this.outWin && !this.outWin.closed ? this.closeOutput() : this.openOutput(this.cfg.display, true)) }, '▶ Output');
    const top = h('div.top', {},
      h('div.wordmark', {}, h('img', { src: 'assets/logo.svg', alt: '' }), h('span', {}, 're', h('b', {}, 'light'), 'ed')),
      this.nameInput,
      h('button', { title: 'Your saved patches, starting points, import / export (.rltd)', onclick: () => this.collection.open() }, 'Collection'),
      h('button.icon', { title: 'Undo (Ctrl+Z)', onclick: () => this.undo() }, '↶'),
      h('button.icon', { title: 'Redo (Ctrl+Y)', onclick: () => this.redo() }, '↷'),
      h('span.sep'),
      h('button.add-btn', { title: 'Add a node (Tab)', onclick: (e) => { const r = e.target.getBoundingClientRect(); this.quickAdd(r.left, r.bottom + 4); } }, '+ Add'),
      h('button.ai', { onclick: () => this.panels.ai() }, '✦ AI'),
      h('span.grow'),
      this.outBtn,
      h('button.icon', { title: 'Shortcuts', onclick: () => this.panels.help() }, '?'),
      this.verBtn,
      h('button', { onclick: () => this.panels.settings() }, 'Settings'));
    // monitor: the output, or the selected node (viewer)
    this.viewCanvas = h('canvas.viewer', { width: 640, height: 360, hidden: this.cfg.viewer !== 'selected' });
    this.viewCtx = this.viewCanvas.getContext('2d');
    this.viewTag = h('button.tag', { title: 'Show the output or the selected node here', onclick: () => this.setCfg({ viewer: this.cfg.viewer === 'selected' ? 'output' : 'selected' }) }, 'OUTPUT');
    const side = h('div.side', {}, h('div.monitor', {}, this.monitorCanvas, this.viewCanvas, this.viewTag), this.inspector.el);
    // status bar: what is linked, the beat, the speed — nothing to grab
    const legend = h('div.legend', {}, ...FAMILIES.map((f) => { const x = h('span', { title: f.hint }, f.label); x.style.setProperty('--fam', f.color); return x; }));
    this.status = h('div.status', {}, this.linkPill, this.midiPill, this.beatPill, legend, h('span.grow'), this.licPill, this.fpsPill);
    root.append(top, this.graph.el, side, this.status);
    this.graph.render(); this.inspector.render();
    this.applyViewer();
    window.addEventListener('keydown', (e) => this.key(e));
    window.addEventListener('copy', (e) => { if (this.typing(e)) return; if (this.copySelection()) { e.clipboardData.setData('text/plain', JSON.stringify(this.clip)); e.preventDefault(); } });
    window.addEventListener('cut', (e) => { if (this.typing(e)) return; if (this.copySelection()) { e.clipboardData.setData('text/plain', JSON.stringify(this.clip)); e.preventDefault(); this.deleteSelection('Cut'); } });
    window.addEventListener('paste', (e) => { if (this.typing(e)) return; const t = e.clipboardData.getData('text/plain'); let clip = null; try { clip = JSON.parse(t); } catch { clip = this.clip; } if (clip?.relighted === 'nodes') { e.preventDefault(); this.paste(clip); } });
  }

  typing(e) { return !!e.target.closest?.('input, textarea, select, [contenteditable]'); }

  key(e) {
    if (this.typing(e) || document.querySelector('.overlay')) return;
    const k = e.key.toLowerCase();
    if (e.ctrlKey && k === 'z') { e.preventDefault(); if (e.shiftKey) this.redo(); else this.undo(); }
    else if (e.ctrlKey && k === 'y') { e.preventDefault(); this.redo(); }
    else if (e.ctrlKey && k === 'a') { e.preventDefault(); this.setSelection(Object.keys(this.patch.nodes)); }
    else if (e.ctrlKey && k === 'd') { e.preventDefault(); this.duplicate(); }
    else if (e.ctrlKey && k === 's') { e.preventDefault(); this.collection.save(); }
    else if (e.key === 'Delete' || e.key === 'Backspace') this.deleteSelection();
    else if (e.key === 'Tab') { e.preventDefault(); const m = this.graph.mouse; const r = this.graph.el.getBoundingClientRect(); this.quickAdd(m?.x ?? r.left + r.width / 2, m?.y ?? r.top + r.height / 2); }
    else if (k === 'b' && !e.ctrlKey) this.toggleBypass();
    else if (k === 'f' && !e.ctrlKey) this.graph.frame(this.selection.size ? [...this.selection] : null);
    else if (e.key === 'Home') this.graph.frame();
    else if (k === 'v' && !e.ctrlKey) this.setCfg({ viewer: this.cfg.viewer === 'selected' ? 'output' : 'selected' });
    else if (e.key === 'Escape') this.setSelection([]);
    else if (e.key === 'F11') this.openOutput(this.cfg.display, true);
    else if (e.key === '?' || e.key === 'F1') this.panels.help();
  }

  // ------------------------------------------------------------------ selection
  select(id) {
    this.selection = new Set(id ? [id] : []);
    if (this.selected !== id) { this.selected = id; this.inspector.openBind = null; }
    this.graph.render(); this.inspector.render();
  }

  /** Ctrl/Shift + click: add or take out of the selection. */
  toggleSelect(id) {
    if (this.selection.has(id)) this.selection.delete(id); else this.selection.add(id);
    this.selected = this.selection.has(id) ? id : [...this.selection].at(-1) ?? null;
    this.inspector.openBind = null;
    this.graph.render(); this.inspector.render();
  }

  setSelection(ids) {
    this.selection = new Set(ids.filter((id) => this.patch.nodes[id]));
    const keep = this.selection.has(this.selected) ? this.selected : [...this.selection].at(-1) ?? null;
    if (keep !== this.selected) { this.selected = keep; this.inspector.openBind = null; this.inspector.render(); }
    this.graph.render();
  }

  /** Click on a node already in the selection: it goes to the inspector, the selection stays. */
  focusNode(id) { if (this.selected !== id) { this.selected = id; this.inspector.openBind = null; this.inspector.render(); this.graph.render(); } }

  selectedIds() { return [...this.selection].filter((id) => this.patch.nodes[id]); }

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

  changed(_label, { keepPanel = false, quiet = false } = {}) {
    this.signals.custom = this.patch.signals ?? [];
    if (!quiet) {
      this.graph.render();
      if (this.frameNext) { this.frameNext = false; requestAnimationFrame(() => this.graph.frame()); }
      if (!keepPanel) this.inspector.render();
      if (this.nameInput.value !== this.patch.name && document.activeElement !== this.nameInput) this.nameInput.value = this.patch.name;
    }
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => window.rl.patch.current(this.patch), 800);
  }

  undo() { const s = this.undoStack.pop(); if (!s) return; this.redoStack.push(this.snapshot()); this.patch = JSON.parse(s); this.fixSelection(); this.changed('Undo'); }
  redo() { const s = this.redoStack.pop(); if (!s) return; this.undoStack.push(this.snapshot()); this.patch = JSON.parse(s); this.fixSelection(); this.changed('Redo'); }
  fixSelection() {
    this.selection = new Set(this.selectedIds());
    if (this.selected && !this.patch.nodes[this.selected]) this.selected = null;
  }

  /** Add an operator: at the centre, wired after the selected node when it takes an input. */
  addOp(op, at = null) {
    const from = this.selected && this.patch.nodes[this.selected] && this.patch.nodes[this.selected].op !== 'output' ? this.selected : null;
    const id = this.edit(() => {
      const src = from ? this.patch.nodes[from] : null;
      const pos = at ?? (src ? { x: src.x + 240, y: src.y } : this.graph.centre());
      const n = this.api.add_node({ op, x: pos.x, y: pos.y });
      const same = (OPS[src?.op]?.kind === 'signal') === (OPS[op].kind === 'signal');
      if (src && same && OPS[op].inputs && OPS[op].group !== 'Make' && OPS[op].group !== 'Signal In') this.api.connect({ from, to: n.id, slot: 0 });
      return n.id;
    }, 'Add');
    if (id) this.select(id);
    return id;
  }

  /** Tab / double-click: type to find an operator, Enter adds it where the mouse is. */
  quickAdd(cx, cy) {
    const r = this.graph.el.getBoundingClientRect();
    const inGraph = cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom;
    this.panels.quickAdd(cx, cy, (op) => this.addOp(op, inGraph ? (() => { const w = this.graph.toWorld(cx, cy); return { x: w.x - 98, y: w.y - 30 }; })() : null));
  }

  /** The channels a signal node gives (known after its first frame). */
  channelsOf(id) {
    const n = this.patch.nodes[id]; const def = OPS[n?.op];
    if (!n || def?.kind !== 'signal') return [];
    return this.sigStore.get(id)?.chans ?? def.channels(['value'], n.params) ?? ['value'];
  }

  deleteSelection(label = 'Delete') {
    const ids = this.selectedIds(); if (!ids.length) return;
    this.edit(() => { for (const id of ids) this.api.remove_node({ id }); }, label);
    this.setSelection([]); this.selected = null; this.inspector.render();
  }

  copySelection() {
    const ids = this.selectedIds(); if (!ids.length) return false;
    this.clip = P.copyNodes(this.patch, ids);
    navigator.clipboard?.writeText(JSON.stringify(this.clip)).catch(() => {});
    return true;
  }

  paste(clip = this.clip, dx = 40, dy = 40) {
    if (!clip) return [];
    const made = this.edit(() => P.pasteNodes(this.patch, OPS, clip, dx, dy), 'Paste') ?? [];
    if (made.length) { this.setSelection(made); this.focusNode(made.at(-1)); }
    return made;
  }

  /** Ctrl+D: the selected nodes again, with their links between them. */
  duplicate(id = null) {
    const ids = id ? [id] : this.selectedIds(); if (!ids.length) return;
    this.paste(P.copyNodes(this.patch, ids), 30, 30);
  }

  /** B: a bypassed node lets its first input through unchanged. */
  toggleBypass(ids = this.selectedIds()) {
    const list = ids.filter((id) => this.patch.nodes[id] && OPS[this.patch.nodes[id].op].inputs && this.patch.nodes[id].op !== 'output');
    if (!list.length) return;
    const on = !list.every((id) => this.patch.nodes[id].bypass);
    this.edit(() => { for (const id of list) this.api.set_bypass({ id, on }); }, on ? 'Bypass' : 'Bypass off');
  }

  // ------------------------------------------------------------------ API (UI + AI agents)
  makeApi() {
    const app = this;
    const node = (id) => { const n = app.patch.nodes[id]; if (!n) throw new Error(`No node "${id}"`); return n; };
    const brief = (n) => ({ id: n.id, op: n.op, label: n.label, x: n.x, y: n.y, params: n.params, inputs: n.inputs, binds: n.binds, ...(n.bypass ? { bypass: true } : {}), ...(n.code ? { code: n.code } : {}), ...(app.engine?.errors.get(n.id) ? { error: app.engine.errors.get(n.id) } : {}) });
    return {
      get_patch: () => ({ name: app.patch.name, output: app.patch.output, nodes: Object.values(app.patch.nodes).map(brief), signals: app.patch.signals ?? [], reboxed: app.signals.linked(performance.now() / 1000) }),
      list_operators: () => ({ operators: Object.fromEntries(Object.entries(OPS).map(([id, d]) => [id, { label: d.label, group: d.group, kind: d.kind ?? 'image', inputs: d.inputs, params: d.params, ...(d.help ? { help: d.help } : {}) }])), families: FAMILIES.map((f) => ({ id: f.id, label: f.label, hint: f.hint })), signalNodes: 'Signal nodes publish op.<id>.<channel>: bind any image knob to it (bind src "op.<id>.<channel>"), or connect signal nodes together.', shaderContract: SHADER_CONTRACT }),
      list_signals: () => ({ signals: signalCatalogue(4, app.patch.signals).map((s) => ({ ...s, value: +app.signals.get(s.key).toFixed(3) })), controllerSeen: [...app.signals.seenCtl], kinds: P.SIGNAL_KINDS }),
      add_node: ({ op, id, x, y, params, code }) => {
        const at = x === undefined ? app.freeSpot() : { x, y: y ?? 0 };
        if (code !== undefined && OPS[op]?.custom) { const err = app.engine.check(op, String(code)); if (err) throw new Error(`Shader does not compile:\n${err}`); }
        return brief(P.addNode(app.patch, OPS, op, { id, x: at.x, y: at.y, params: params ?? {}, code }));
      },
      set_params: ({ id, params }) => { const out = {}; for (const [k, v] of Object.entries(params ?? {})) out[k] = P.setParam(app.patch, OPS, id, k, v); return out; },
      connect: ({ from, to, slot = 0 }) => { P.connect(app.patch, from, to, slot, OPS); if (!app.patch.output && node(to).op === 'output') app.patch.output = to; return `${from} → ${to}[${slot}]`; },
      disconnect: ({ to, slot = 0 }) => { P.disconnect(app.patch, to, slot); return 'ok'; },
      remove_node: ({ id }) => { if (!P.removeNode(app.patch, id)) throw new Error(`No node "${id}"`); app.selection.delete(id); if (app.selected === id) app.selected = null; return 'removed'; },
      bind: ({ id, param, src, amount, offset, smooth, curve }) => P.bind(app.patch, OPS, id, param, src ? { src, amount, offset, smooth, curve } : null),
      set_bypass: ({ id, on = true }) => { const n = node(id); if (!OPS[n.op].inputs || n.op === 'output') throw new Error(`"${id}" has no input to let through`); if (on) n.bypass = true; else delete n.bypass; return { id, bypass: !!n.bypass }; },
      set_signal: (s) => P.setSignal(app.patch, s),
      remove_signal: ({ name }) => { if (!P.removeSignal(app.patch, name)) throw new Error(`No signal "${name}"`); return 'removed'; },
      write_shader: ({ id, code, x, y }) => {
        const err = app.engine.check('shader', String(code ?? ''));
        if (err) throw new Error(`Shader does not compile (nothing changed):\n${err}`);
        if (id && app.patch.nodes[id]) { if (!OPS[app.patch.nodes[id].op].custom) throw new Error(`"${id}" is not a shader node`); app.patch.nodes[id].code = String(code); return brief(app.patch.nodes[id]); }
        const at = x === undefined ? app.freeSpot() : { x, y: y ?? 0 };
        return brief(P.addNode(app.patch, OPS, 'shader', { id, x: at.x, y: at.y, code: String(code) }));
      },
      set_output: ({ id }) => { node(id); app.patch.output = id; return `output: ${id}`; },
      new_patch: ({ patch }) => { app.patch = P.sanitize(patch, OPS); app.selected = null; app.selection = new Set(); app.frameNext = true; if (!app.patch.output) throw new Error('The new patch has no output node'); return { name: app.patch.name, nodes: Object.keys(app.patch.nodes).length }; },
      screenshot: ({ id } = {}) => {
        const nid = id ?? app.patch.output;
        if (!nid || !app.patch.nodes[nid]) throw new Error('No such node');
        app.engine.render(app.patch, app.signals, performance.now() / 1000, [nid]);
        const shown = app.engine.shown(app.patch, nid) ?? nid;
        const png = app.engine.snapshot(shown);
        app.engine.present(app.engine.shown(app.patch, app.patch.output));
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

  // ------------------------------------------------------------------ output window + viewer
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

  applyViewer() {
    const sel = this.cfg.viewer === 'selected';
    this.viewCanvas.hidden = !sel;
    this.viewTag.textContent = sel ? `VIEWER · ${this.selected ?? 'none'}` : 'OUTPUT';
    this.viewTag.classList.toggle('on', sel);
  }

  setCfg(c) {
    const resChanged = c.res && c.res !== this.cfg.res;
    const audioChanged = c.audioIn !== undefined && c.audioIn !== this.cfg.audioIn;
    Object.assign(this.cfg, c);
    localStorage.setItem(CFG_KEY, JSON.stringify(this.cfg));
    if (resChanged) { const [w, hh] = this.cfg.res.split('x').map(Number); this.engine.resize(w, hh); }
    if (audioChanged) this.audioIn.start(this.cfg.audioIn).catch((err) => toast(`Sound input: ${err.message}`, { bad: true }));
    if (c.display !== undefined && this.outWin && !this.outWin.closed) window.rl.placeOutput({ display: this.cfg.display, full: true });
    if (c.viewer) this.applyViewer();
  }

  // ------------------------------------------------------------------ updates
  /** Ask GitHub for a newer Relighted. `manual`: say the result even when there is nothing new. */
  async checkUpdate(manual = false) {
    this.verBtn.disabled = true;
    const u = await window.rl.update.check().catch((err) => ({ error: err.message }));
    this.verBtn.disabled = false;
    this.update = u;
    this.paintVersion();
    if (manual) {
      if (u?.error) toast(`Could not check: ${u.error}`, { bad: true });
      else if (u?.dev) toast('Run from the source: updates come with the installed app');
      else if (!u?.newer) toast(`Relighted ${u?.current ?? ''} is the latest version`);
    } else if (u?.newer) toast(`Relighted ${u.latest} is out — UPDATE in the top bar`, { ms: 8000 });
    return u;
  }

  paintVersion() {
    const u = this.update;
    const v = u?.current ?? this.version ?? '';
    this.verBtn.classList.toggle('primary', !!u?.newer);
    this.verBtn.textContent = u?.newer ? `⤓ Update ${u.latest}` : `v${v}`;
    this.verBtn.title = u?.newer ? `Relighted ${u.latest} is out: download and install it (Relighted restarts)` : 'Check for a new version';
  }

  async updateClick() {
    const u = this.update?.newer ? this.update : await this.checkUpdate(true);
    if (!u?.newer) return;
    this.verBtn.disabled = true; this.verBtn.textContent = 'Downloading…';
    try {
      const file = await window.rl.update.download(u.asset);
      this.verBtn.textContent = 'Installing…';
      await window.rl.update.install(file);
    } catch (err) { this.verBtn.disabled = false; this.paintVersion(); toast(`Update: ${err.message}`, { bad: true }); }
  }

  // ------------------------------------------------------------------ licence
  async refreshLicence() { this.applyLicence(await window.rl.license.status()); }

  /** Like Reboxed: without a valid licence the output goes black and a window asks for a key. */
  applyLicence(s) {
    this.licence = s;
    const show = s.mode === 'beta' || s.mode === 'trial' || s.mode === 'expired';
    this.licPill.hidden = !show;
    this.licPill.textContent = s.mode === 'beta' ? `Free beta · ${s.daysLeft} d` : s.mode === 'trial' ? `Trial · ${s.daysLeft} d` : s.mode === 'expired' ? 'Licence needed' : '';
    this.expired = s.mode === 'expired';
    if (this.expired && !this.gate) this.gate = this.panels.gate(s, () => { this.gate = null; });
    else if (!this.expired && this.gate) { this.gate.close(); this.gate = null; }
  }

  // ------------------------------------------------------------------ MIDI (controllers on this computer)
  async startMidi() {
    if (!navigator.requestMIDIAccess) return;
    try {
      const access = await navigator.requestMIDIAccess({ sysex: false });
      const hook = () => {
        const ins = [...access.inputs.values()];
        for (const i of ins) i.onmidimessage = (m) => this.onMidi(m.data, i.name);
        this.midiPill.classList.toggle('ok', ins.length > 0);
        this.midiPill.lastChild.textContent = ins.length ? `MIDI ${ins.length}` : 'MIDI';
        this.midiPill.title = ins.length ? `MIDI in: ${ins.map((i) => i.name).join(', ')}` : 'No MIDI controller plugged in';
      };
      access.onstatechange = hook; hook();
    } catch { this.midiPill.title = 'MIDI is not available'; }
  }

  onMidi(data, device = '') {
    const key = this.signals.takeMidi(data, device);
    if (key && this.learning && (data[0] & 0xf0) !== 0x80 && !((data[0] & 0xf0) === 0x90 && data[2] === 0)) this.learning(key);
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
    window.rl.info().then((i) => { this.version = i.version; this.paintVersion(); });
    if (this.cfg.audioIn) this.audioIn.start(this.cfg.audioIn).catch(() => {});
    this.startMidi();
    this.collection.listenDrops();
    this.signals.custom = this.patch.signals ?? [];
    this.refreshLicence();
    this.checkUpdate();
    setInterval(() => { if (!this.update?.newer) this.checkUpdate(); }, UPDATE_EVERY);
    let last = performance.now() / 1000;
    let frames = 0; let fpsT = last; let fpsN = 0; let gpuMs = 0;
    const loop = () => {
      const now = performance.now() / 1000; const dt = now - last; last = now;
      const a = this.audioIn.read(dt); if (a) this.signals.takeAudio(a);
      this.signals.tick(now);
      try { this.sigOuts = evalSignals(this.patch, OPS, this.signals, this.sigStore, { dt, t: now, midi: this.signals.midi }); } catch (err) { console.error(err); }
      try {
        const t0 = performance.now();
        // only what is seen: the output chain, the cards refreshed this frame, the viewer
        const previews = frames % 2 === 0 ? this.graph.nextPreviews(4) : [];
        const viewer = this.cfg.viewer === 'selected' && this.selected ? [this.selected] : [];
        this.engine.render(this.patch, this.signals, now, [...previews, ...viewer]);
        if (previews.length) this.graph.previews(this.engine, previews);
        if (viewer.length) {
          const shown = this.engine.shown(this.patch, viewer[0]);
          if (shown && this.engine.texOf(shown)) this.engine.preview(shown, this.viewCtx);
        }
        this.engine.present(this.expired ? null : this.engine.shown(this.patch, this.patch.output));
        gpuMs = gpuMs * 0.9 + (performance.now() - t0) * 0.1;
      } catch (err) { console.error(err); }
      fpsN++;
      if (now - fpsT >= 1) { this.fps = fpsN / (now - fpsT); fpsT = now; fpsN = 0; this.fpsPill.textContent = `${Math.round(this.fps)} fps · ${gpuMs.toFixed(1)} ms`; this.fpsPill.classList.toggle('slow', this.fps < 45); }
      if (frames % 3 === 0) {
        this.inspector.tick();
        this.graph.signalValues(this.sigOuts);
        this.beatPill.firstChild.style.background = `rgba(242,155,38,${0.15 + 0.85 * this.signals.get('pulse')})`;
        const bpm = this.signals.get('bpm') * 200;
        this.beatPill.lastChild.textContent = this.signals.linked(now) ? `${bpm.toFixed(1)} BPM` : '—';
        if (frames % 30 === 0) for (const [id, c] of this.graph.cards) c.el.classList.toggle('err', this.engine.errors.has(id));
        if (this.cfg.viewer === 'selected') this.viewTag.textContent = `VIEWER · ${this.selected ?? 'none'}`;
      }
      frames++; this.frames = frames;
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  async restore() {
    const saved = await window.rl.patch.current().catch(() => null);
    if (saved?.nodes) { this.patch = P.sanitize(saved, OPS); if (typeof saved.from === 'string') this.patch.from = saved.from; this.changed('Restore'); }
    requestAnimationFrame(() => this.graph.frame());
  }
}

// ------------------------------------------------------------------ self-test (--smoke)
async function smoke(app) {
  const steps = [];
  const step = (name, ok, info = '') => steps.push({ name, ok: !!ok, info: String(info) });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    // the launch intro: the drawn logo and the name, gone after a click
    const intro = playIntro({ word: ['re', 'light', 'ed'], ms: 60000 });
    await wait(250);
    const introOk = !!intro && document.body.contains(intro) && intro.querySelector('.intro-logo')?.getAttribute('src') === 'assets/logo-anim.webp' && intro.textContent === 'relighted';
    intro?.dispatchEvent(new PointerEvent('pointerdown'));
    await wait(600);
    step('launch intro shows the logo, a click removes it', introOk && !document.querySelector('.intro'), `intro ${introOk}`);
    // every operator compiles and draws
    const bad = [];
    const IMG = Object.entries(OPS).filter(([, d]) => d.kind !== 'signal');
    for (const [id, d] of IMG) {
      const err = app.engine.check(id, d.custom ? d.template : null);
      if (err) bad.push(`${id}: ${err.split('\n')[0]}`);
    }
    step(`all ${IMG.length} image operators compile`, !bad.length, bad.join(' | '));
    // generators make an image, effects change it
    const dark = [];
    for (const [id, d] of Object.entries(OPS)) {
      if (d.kind === 'signal' || d.inputs || d.source === 'image' || d.source === 'video' || d.source === 'camera' || id === 'output') continue;
      const p = P.emptyPatch('t'); P.addNode(p, OPS, id, { id: 'g' });
      app.engine.render(p, app.signals, 1.3, ['g']);
      const m = app.engine.read('g').mean;
      if (m[0] + m[1] + m[2] < 1) dark.push(id);
    }
    step('every generator draws something', !dark.length, dark.length ? `black: ${dark.join(', ')}` : 'ok');
    // every effect keeps a picture alive (none goes black or crashes on a plasma)
    const deadFx = [];
    for (const [id, d] of Object.entries(OPS)) {
      if (d.kind === 'signal' || !d.inputs || d.group === 'Make' || id === 'output' || id === 'freeze') continue;
      const p = P.emptyPatch('t'); P.addNode(p, OPS, 'plasma', { id: 'src' }); P.addNode(p, OPS, id, { id: 'fx' });
      for (let i = 0; i < d.inputs; i++) P.connect(p, 'src', 'fx', i, OPS);
      app.engine.render(p, app.signals, 1.7, ['fx']);
      const m = app.engine.read('fx').mean;
      if (m[0] + m[1] + m[2] < 2) deadFx.push(id);
    }
    step('every effect shows something from a plasma', !deadFx.length, deadFx.length ? `black: ${deadFx.join(', ')}` : 'ok');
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
    // bypass lets the input through; freeze holds the picture
    P.setParam(p, OPS, 'c', 'bright', 0); p.nodes.c.binds = {};
    p.nodes.c.bypass = true;
    app.engine.render(p, sig, 0, ['c']);
    const through = app.engine.read(app.engine.shown(p, 'c')).mean[0];
    step('bypass: a bypassed node lets its input through', through > 200, `${through.toFixed(0)} (the black node is skipped)`);
    // Reboxed link (main runs a stand-in Reboxed for the smoke)
    for (let i = 0; i < 60 && !app.signals.linked(performance.now() / 1000); i++) await wait(100);
    await wait(300);
    const fader = app.signals.get('ctl.ChannelFader.1');
    step('Reboxed link: decks, stems and controller arrive', app.signals.linked(performance.now() / 1000) && Math.abs(fader - 0.7) < 1e-6 && app.signals.get('drums') > 0.5 && app.signals.get('bpm') * 200 > 127,
      `linked ${app.signals.linked(performance.now() / 1000)} · fader ${fader} · drums ${app.signals.get('drums').toFixed(2)} · bpm ${(app.signals.get('bpm') * 200).toFixed(1)}`);
    // MIDI straight from a controller: a CC becomes a signal, Learn picks it
    let learnt = null; app.learning = (k) => { learnt = k; app.learning = null; };
    app.onMidi([0xb0, 21, 127]); app.onMidi([0x91, 36, 100]);
    step('MIDI in: a knob and a pad become signals, Learn picks the control', app.signals.get('midi.cc.1.21') === 1 && app.signals.get('midi.note.2.36') > 0.7 && learnt === 'midi.cc.1.21', `cc ${app.signals.get('midi.cc.1.21')} · note ${app.signals.get('midi.note.2.36').toFixed(2)} · learnt ${learnt}`);
    // signal nodes: a MIDI knob 0–127 → Range 0–1 drives a knob; → Binary shows its bits as lamps
    app.edit(() => {
      app.api.add_node({ op: 'midiin', id: 'smkmidi', x: -400, y: 0, params: { type: 'cc', channel: 1, number: 21 } });
      app.api.add_node({ op: 'range', id: 'smkrange', x: -200, y: 0 }); app.api.connect({ from: 'smkmidi', to: 'smkrange' });
      app.api.add_node({ op: 'binary', id: 'smkbin', x: -200, y: 140 }); app.api.connect({ from: 'smkmidi', to: 'smkbin' });
      app.api.add_node({ op: 'colour', id: 'smkcol', x: 0, y: 0 });
    }, 'Signals');
    app.onMidi([0xb0, 21, 100], 'Test pad');
    await wait(150);
    const menu = app.panels.bindMenu('smkrange', 'smkcol', 300, 300);
    menu?.querySelector('.tm-list button')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    const bound = app.patch.nodes.smkcol.binds && Object.values(app.patch.nodes.smkcol.binds).some((b) => b.src === 'op.smkrange.value');
    await wait(150);
    const lamps = [...(app.graph.cards.get('smkbin')?.el.querySelectorAll('.bits i') ?? [])].map((l) => (l.classList.contains('on') ? 1 : 0)).join('');
    const dashed = app.graph.svg.querySelectorAll('path.bindwire').length;
    app.select('smkmidi'); await wait(120);
    const monitor = app.inspector.el.querySelector('.midirow.mine em')?.textContent;
    step('signal nodes: MIDI knob 100 → Range → drives a knob (dashed link), Binary lamps, MIDI monitor', Math.abs(app.signals.get('op.smkrange.value') - 100 / 127) < 1e-9 && bound && lamps === '1100100' && dashed >= 1 && monitor === '100',
      `range ${app.signals.get('op.smkrange.value').toFixed(3)} · bound ${bound} · lamps ${lamps} · dashed ${dashed} · monitor ${monitor}`);
    app.undo(); app.undo(); app.select(null);
    // no strip to grab, no operator column: network + properties + status bar
    step('layout: no bottom strip, no operator list; status bar with link, MIDI, beat', !document.querySelector('.signals, .palette') && !!document.querySelector('.status .pill') && !document.querySelector('.status [draggable=true]'), document.querySelector('.status')?.textContent.slice(0, 80));
    // the editor: add, connect, select several, copy / paste, bypass, undo
    const n0 = Object.keys(app.patch.nodes).length;
    app.edit(() => app.api.add_node({ op: 'blur', id: 'smokeblur' }), 'Add');
    app.edit(() => app.api.connect({ from: Object.keys(app.patch.nodes)[0], to: 'smokeblur' }), 'Link');
    const added = !!app.graph.cards.get('smokeblur') && app.graph.svg.querySelectorAll('path').length > 0;
    app.setSelection(['smokeblur']);
    app.copySelection(); const pasted = app.paste();
    app.toggleBypass(['smokeblur']);
    const byp = app.patch.nodes.smokeblur?.bypass === true && app.graph.cards.get('smokeblur').el.classList.contains('bypass');
    app.undo(); app.undo(); app.undo(); app.undo();
    step('editor: add, link, copy / paste, bypass, undo', added && pasted.length === 1 && byp && Object.keys(app.patch.nodes).length === n0, `cards ${app.graph.cards.size} · pasted ${pasted.join(',')} · bypass ${byp} · back to ${Object.keys(app.patch.nodes).length}/${n0}`);
    // quick add (Tab): finds an operator by name and adds it after the selected node
    const first = Object.values(app.patch.nodes).find((n) => n.op !== 'output').id;
    app.select(first);
    app.quickAdd(400, 300);
    const fams = [...document.querySelectorAll('.tab-menu .tm-fams button')].map((b) => b.textContent);
    const qa = document.querySelector('.tab-menu input');
    qa.value = 'kaleid'; qa.dispatchEvent(new Event('input'));
    qa.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    const k = app.patch.nodes[app.selected];
    step('Tab menu: 6 families; find "kaleid", Enter adds it wired after the selected node', fams.length === 6 && k?.op === 'kaleido' && k.inputs[0] === first && !document.querySelector('.tab-menu'), `${fams.join(' / ')} · ${k?.op} ← ${k?.inputs?.[0]}`);
    app.undo();
    // a shader that does not compile is refused, a good one is added
    let refused = false;
    try { app.api.write_shader({ code: 'vec4 fx(vec2 uv) { return oops; }' }); } catch { refused = true; }
    const good = app.api.write_shader({ id: 'smokesh', code: OPS.shader.template });
    app.api.remove_node({ id: 'smokesh' });
    step('custom shaders: errors refused, good code added', refused && good.id === 'smokesh');
    step('frames drawn', app.frames > 20, `${app.frames} · ${Math.round(app.fps ?? 0)} fps`);
    // licence: a licensed copy shows no pill; without one, output off and a window with both offers
    app.applyLicence({ mode: 'licensed', product: {} });
    const pillGone = app.licPill.hidden && getComputedStyle(app.licPill).display === 'none';
    app.applyLicence({ mode: 'expired', reason: 'betaOver', product: { price: '5 €', packPrice: '9 €', buyUrl: 'https://example.com/a', packUrl: 'https://example.com/p' } });
    const gate = document.querySelector('.licence-gate');
    const offers = [...(gate?.querySelectorAll('.offer') ?? [])].map((x) => x.textContent);
    const off = app.expired;
    app.applyLicence({ mode: 'beta', daysLeft: 9, product: {} });
    step('licence: no pill once licensed; without one, output off and the 5 € / 9 € offers', pillGone && !!gate && app.gate === null && !document.querySelector('.licence-gate') && offers.length === 2 && offers.some((o) => o.includes('9 €')) && off, `licensed pill hidden ${pillGone} · ${offers.join(' | ')}`);
    // a video loop plays into a texture (only where a test loop sits in the smoke assets)
    if ((await window.rl.assets.list()).includes('smoke-loop.webm')) {
      app.edit(() => app.api.add_node({ op: 'video', id: 'vid', params: { file: 'smoke-loop.webm', fit: 'stretch' } }), 'Video');
      let m = [0, 0, 0];
      for (let i = 0; i < 40 && m[0] < 100; i++) { await wait(100); app.engine.render(app.patch, app.signals, i * 0.05, ['vid']); m = app.engine.read('vid').mean; }
      const v = app.engine.sources.get('vid')?.video;
      const vinfo = v ? `ready ${v.readyState} · ${v.videoWidth}x${v.videoHeight} · t ${v.currentTime.toFixed(2)} · err ${v.error?.code ?? '-'} ${v.error?.message ?? ''} · src ${v.currentSrc}` : 'no video element';
      app.undo();
      step('video: a loop from the library plays in a node', m[0] > 100, `mean ${m.map((x) => x.toFixed(0)).join(',')} · ${vinfo}`);
    }
    // the collection: save with a picture, a taken name is asked about, .rltd out and back in with its image
    {
      const dir = await window.rl.smokeDir();
      for (const p of await window.rl.patch.list()) await window.rl.patch.remove(p.name);
      const press = (text) => [...document.querySelectorAll('.dialog-buttons button')].find((b) => b.textContent.startsWith(text))?.click();
      app.edit(() => app.api.new_patch({ patch: PRESETS[1] }), 'Open');
      const c = document.createElement('canvas'); c.width = 64; c.height = 36;
      const x = c.getContext('2d'); x.fillStyle = '#e33'; x.fillRect(0, 0, 64, 36); x.fillStyle = '#fff'; x.fillText(String(Date.now()).slice(-8), 2, 20);
      const pic = await window.rl.smokeImage(c.toDataURL('image/png'));
      app.edit(() => app.api.add_node({ op: 'image', id: 'pic', params: { file: pic } }), 'Image');
      app.patch.name = 'Été néon';
      const n1 = await app.collection.save();
      app.edit(() => app.api.set_params({ id: 'grid', params: { lines: 9 } }), 'Lines');
      const again = await app.collection.save();
      app.edit(() => app.api.new_patch({ patch: { ...PRESETS[0], name: 'Été néon' } }), 'Open');
      await wait(300);
      const asked = app.collection.save(); await wait(400);
      press('Keep both');
      const n2 = await asked;
      await app.collection.open(); await wait(200);
      const cards = [...document.querySelectorAll('.pcard')];
      const pics = cards.filter((k) => k.querySelector('img')?.naturalWidth === 320).length;
      step('collection: saved with a picture, over its own entry, a taken name is asked about', n1 === 'Été néon' && again === n1 && n2 === 'Été néon (2)' && cards.length === 2 && pics === 2 && document.querySelector('.pcard.now .pname')?.textContent === n2 && document.querySelector('.pcard.now .pinfo span')?.textContent === 'open',
        `${n1} · ${again} · ${n2} · ${pics}/${cards.length} pictures · ${document.querySelector('.pcard.now')?.textContent}`);
      const list = await window.rl.patch.list();
      const before = JSON.stringify((await window.rl.patch.load(n1)).nodes);
      const out = await app.collection.exportFile(list, `${dir}\\smoke.rltd`);
      const twice = await window.rl.rltd.open(out.path);
      for (const p of list) await window.rl.patch.remove(p.name);
      await window.rl.assets.remove(pic);
      const job = app.collection.importFile(out.path); await wait(500);
      const rows = document.querySelectorAll('.prow2').length;
      press('Import');
      const got = await job;
      const back = await window.rl.patch.load(n1);
      await app.collection.openPatch(n1); await wait(400);
      step('collection .rltd: exported, imported back with its image, nothing twice', out.patches === 2 && out.media === 1 && twice.patches.every((p) => p.state === 'same') && twice.mediaNew === 0 && rows === 2 && got.added.length === 2 && got.media === 1 && JSON.stringify(back.nodes) === before && !!back.thumb && (await window.rl.assets.list()).includes(pic) && app.patch.nodes.pic?.params.file === pic && app.patch.from === n1 && !document.querySelector('.overlay'),
        `${out.patches} patches, ${out.media} image, ${out.size} bytes · back ${got.added.join(', ')} · windows left ${document.querySelectorAll('.overlay').length}`);
      document.querySelectorAll('.overlay').forEach((o) => o.remove());
      const shot = new URLSearchParams(location.search).get('collection');
      if (shot === 'import') { await window.rl.patch.remove(n2); app.collection.importFile(out.path); await wait(400); window.rl.smokeDone({ steps }); return; }
      if (shot) { await app.collection.open(); await wait(200); window.rl.smokeDone({ steps }); return; }
    }
    // the version button: always there, checks on click
    step('version / update button in the top bar', /^v\d/.test(app.verBtn.textContent) && !app.verBtn.hidden, app.verBtn.textContent);
    // a scene for the screenshot (--shot): a MIDI knob through Range drives the tunnel, Binary beside it
    try {
      app.edit(() => app.api.new_patch({ patch: PRESETS[0] }), 'Shot');
      const first = Object.values(app.patch.nodes).find((n) => n.op !== 'output');
      app.edit(() => {
        app.api.add_node({ op: 'midiin', id: 'knob', x: first.x - 520, y: first.y - 40, params: { type: 'cc', channel: 1, number: 21 } });
        app.api.add_node({ op: 'range', id: 'to_speed', x: first.x - 290, y: first.y - 40, params: { outLow: 0, outHigh: 1 } }); app.api.connect({ from: 'knob', to: 'to_speed' });
        app.api.add_node({ op: 'binary', id: 'bits', x: first.x - 290, y: first.y + 120 }); app.api.connect({ from: 'knob', to: 'bits' });
        const p = OPS[first.op].params.find((x) => x.type === 'float');
        app.api.bind({ id: first.id, param: p.id, src: 'op.to_speed.value', amount: p.max - p.min, offset: p.min - first.params[p.id] });
      }, 'Shot');
      app.onMidi([0xb0, 21, 77], 'DDJ'); app.onMidi([0x90, 36, 127], 'DDJ'); app.onMidi([0xb0, 21, 100], 'DDJ');
      await wait(200); app.graph.frame(); app.select('knob'); await wait(300);
      if (new URLSearchParams(location.search).has('menu')) { const r = app.graph.el.getBoundingClientRect(); app.quickAdd(r.left + 30, r.bottom - 440); document.querySelector('.tab-menu input')?.blur(); }
    } catch (err) { console.error(err); }
  } catch (err) { step('smoke crashed', false, err.stack ?? err); }
  window.rl.smokeDone({ steps });
}

const app = new App(document.getElementById('app'));
window.relighted = app;
const smokeMode = new URLSearchParams(location.search).has('smoke');
if (!smokeMode && app.cfg.intro !== false) playIntro({ word: ['re', 'light', 'ed'] });
if (!smokeMode) await app.restore();
app.start();
if (smokeMode) requestAnimationFrame(() => app.graph.frame());
if (smokeMode) setTimeout(() => smoke(app), 500);
