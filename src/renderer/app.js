// Relighted's editor: the patch, the shared API (the interface and AI agents use the same calls), the
// selection, undo, the top bar. The show itself (signals, drawing, output screen) runs in the engine's
// worker: nothing done here can hold it back, and what gives way there is started again by itself.
import { contextMenu, h, put, toast } from './dom.js';
import { icon } from './icons.js';
import { OPS, FAMILIES } from '../shared/ops.js';
import * as P from '../shared/patch.js';
import { Signals, signalCatalogue } from '../shared/signals.js';
import { PRESETS } from '../shared/presets.js';
import { SHADER_CONTRACT } from '../shared/ai-prompts.js';
import { EngineHost } from './engine/host.js';
import { GraphView } from './editor/graph.js';
import { Inspector } from './editor/inspector.js';
import { Panels } from './editor/panels.js';
import { CollectionWindow } from './editor/collection.js';
import { RESOLUTIONS } from './editor/settings.js';
import { openGate, pillText, statusText } from './editor/licence.js';
import { openUpdate, sayUpdate } from './editor/updates.js';
import { LightsWindow } from './editor/lights.js';
import { AudioIn } from './audio-in.js';
import { Look } from './look.js';
import { famColor } from './families.js';
import { playIntro } from './intro.js';
import { errText, lang, locale, tx } from '../shared/i18n.js';

const CFG_KEY = 'relighted.cfg';
const UPDATE_EVERY = 30 * 60 * 1000;
const asked = new URLSearchParams(location.search);
const smokeMode = asked.has('smoke'); const quiet = asked.has('quiet');
const readCfg = () => { try { const c = JSON.parse(localStorage.getItem(CFG_KEY) || '{}'); return c && typeof c === 'object' && !Array.isArray(c) ? c : {}; } catch { return {}; } };

export class App {
  constructor(root) {
    this.ops = OPS;
    this.patch = P.sanitize(PRESETS[0], OPS);
    this.selected = null;          // the node shown in the inspector
    this.selection = new Set();    // every selected node (Ctrl/Shift + click, box)
    this.undoStack = []; this.redoStack = [];
    this.signals = new Signals();  // the page's own copy: only the controls that moved (Learn, the MIDI monitor)
    this.cfg = { display: null, res: '1280x720', fps: 0, audioIn: '', viewer: 'output', look: 'reboxed', ...readCfg() };
    if (!RESOLUTIONS.some(([r]) => r === this.cfg.res)) this.cfg.res = '1280x720';
    this.look = new Look(this);
    this.output = { open: false, full: false, waiting: false, display: null }; this.outWin = null; this.outN = 0;
    this.linkState = { connected: false }; this.midiNames = []; this.soundState = { on: false, lost: false };
    this.learning = null; this.clip = null; this.version = ''; this.watchers = new Set();
    this.api = this.makeApi();
    this.panels = new Panels(this);
    this.collection = new CollectionWindow(this);
    this.lights = new LightsWindow(this);
    this.build(root);
  }

  // ------------------------------------------------------------------ layout
  build(root) {
    const [width, height] = quiet ? [256, 144] : this.cfg.res.split('x').map(Number);
    this.engine = new EngineHost({ width, height, assets: 'asset://local/', onState: (s) => this.heard(s), onNews: (n) => this.news(n), onStart: () => this.engine && this.plugIn() });
    this.audioIn = new AudioIn({ port: (p) => this.engine.port('sound', p), silent: (values) => this.engine.send({ k: 'audio', values }), onState: (s) => this.sound(s) });
    this.graph = new GraphView(this);
    this.inspector = new Inspector(this);
    const btn = (ico, label, title, onclick) => h('button.gbtn', { title, onclick }, icon(ico), h('span', {}, label));
    const small = (what, title, onclick) => h('button.lbtn', { title, 'aria-label': title, onclick }, what);
    this.nameInput = h('input.patch-name', { type: 'text', value: this.patch.name, title: tx('Patch name'), spellcheck: false, onchange: (e) => { this.patch.name = e.target.value.trim().slice(0, 60) || 'Untitled'; this.changed('Rename'); }, onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); } });
    this.undoBtn = small(icon('undo'), tx('Undo (Ctrl+Z)'), () => this.undo());
    this.redoBtn = small(icon('redo'), tx('Redo (Ctrl+Y)'), () => this.redo());
    this.addBtn = btn('plus', tx('ADD'), tx('Add a node (Tab)'), () => { const r = this.addBtn.getBoundingClientRect(); this.quickAdd(r.left, r.bottom + 6); });
    this.outBtn = btn('screen', tx('OUTPUT'), tx('Show the output on a screen or projector (F11). Right-click: which one'), () => this.toggleOutput());
    this.outBtn.addEventListener('contextmenu', (e) => { e.preventDefault(); this.outputMenu(e.clientX, e.clientY); });
    this.lightsBtn = btn('spot', tx('LIGHTS'), tx('Play the picture on DMX lights (Art-Net, sACN, USB)'), () => this.lights.open());
    this.licPill = h('button.trial-pill', { hidden: true, onclick: () => this.panels.settings('about') });
    this.verBtn = h('button.update-pill', { onclick: () => this.updateClick() }, 'v…');
    this.fpsNum = h('b', {}, '—'); this.fpsMs = h('small');
    this.fpsPill = h('span.gstat.perf-meter', { title: tx('Frames per second of the show · time the graphics card takes for one') }, this.fpsNum, h('span', {}, 'fps'), this.fpsMs);
    this.linkName = h('span', {}, 'Reboxed'); this.linkPill = h('span.gstat.link', { title: tx('Reboxed sends its decks, stems and controller here') }, icon('link'), this.linkName);
    this.midiCount = h('span', {}, 'MIDI'); this.midiPill = h('span.gstat.midi', { title: tx('No MIDI controller plugged in') }, icon('midi'), this.midiCount);
    this.lamp = h('i.lamp'); this.bpm = h('span.val', {}, '—'); this.beatPill = h('span.gstat.beat', { title: tx('The beat of the deck on air in Reboxed') }, this.lamp, this.bpm);
    this.clock = h('span.gstat.clock');
    const bar = h('header.gbar', {},
      h('div.gbar-left', {}, h('div.wordmark', {}, h('img', { src: 'assets/logo.svg', alt: '' }), h('span', {}, 're', h('b', {}, 'light'), 'ed')), this.nameInput, h('div.lbtns', {}, this.undoBtn, this.redoBtn)),
      h('div.gbar-center', {},
        h('div.ggroup', { title: tx('Patch') }, this.addBtn,
          btn('collection', tx('COLLECTION'), tx('Your saved patches, starting points, import / export (.rltd)'), () => this.collection.open()),
          btn('wave', tx('SIGNALS'), tx('Your own signals: LFO, counters, followers, triggers…'), () => this.panels.signals())),
        h('div.ggroup.ai-group', { title: tx('Artificial intelligence') }, btn('sparkle', tx('AI'), tx('Create a shader, a patch or an image from a description'), () => this.panels.ai())),
        h('div.ggroup', { title: tx('Show') }, this.outBtn, this.lightsBtn)),
      h('div.gbar-right', {}, this.licPill, this.verBtn, this.fpsPill, this.linkPill, this.midiPill, this.beatPill, this.clock,
        h('div.lbtns', {}, h('button.lbtn.help-key', { title: tx('Shortcuts (F1)'), onclick: () => this.panels.help() }, '?'), small(icon('palette'), tx('Appearance'), () => this.panels.settings('look')), small(icon('gear'), tx('Preferences'), () => this.panels.settings()))));
    // monitor: the output, or the selected node
    this.screen = h('div.screen');
    this.viewTag = h('button.tag', { title: tx('Show the output or the selected node here (V)'), onclick: () => this.flipViewer() });
    const legend = h('div.legend', {}, FAMILIES.filter((f) => f.id !== 'Output').map((f) => h('button', { title: tx(f.hint), style: { '--fam': famColor(f.id) }, onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); this.quickAdd(r.left, r.top - 430, f.id); } }, h('i'), tx(f.label))));
    this.graph.el.append(legend);
    const side = h('aside.side', {}, h('div.monitor', {}, this.screen, this.viewTag), this.inspector.el);
    root.classList.add('app');
    root.replaceChildren(bar, h('main.work', {}, this.graph.el, side));
    this.engine.place('monitor', this.screen, 640, 360);
    this.engine.setPatch(this.patch);
    this.engine.show({ limit: this.cfg.fps, ...(quiet ? { cardW: 48, cardH: 27 } : {}) });
    this.graph.render(); this.inspector.render(); this.viewer(); this.paintUndo();
    this.tellTime(); setInterval(() => this.tellTime(), 5000);
    window.addEventListener('keydown', (e) => this.key(e));
    const clip = (e) => { if (this.typing(e) || !this.copySelection()) return false; e.clipboardData.setData('text/plain', JSON.stringify(this.clip)); e.preventDefault(); return true; };
    window.addEventListener('copy', clip);
    window.addEventListener('cut', (e) => { if (clip(e)) this.deleteSelection('Cut'); });
    window.addEventListener('paste', (e) => { if (this.typing(e)) return; let got = null; try { got = JSON.parse(e.clipboardData.getData('text/plain')); } catch { got = this.clip; } if (got?.relighted === 'nodes') { e.preventDefault(); this.paste(got); } });
  }

  tellTime() { put(this.clock, new Date().toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })); }

  /** In a field where letters are typed? (a slider or a box to tick keeps the shortcuts) */
  typing(e) { const t = e.target; return !!t?.closest?.('textarea, select, [contenteditable]') || (t?.tagName === 'INPUT' && !/^(range|checkbox|color|button)$/.test(t.type)); }

  key(e) {
    if (e.defaultPrevented || this.typing(e) || document.querySelector('.overlay')) return;
    const k = e.key.toLowerCase(); const ctrl = e.ctrlKey || e.metaKey;
    const run = (fn) => { e.preventDefault(); fn(); };
    if (ctrl && k === 'z') run(() => (e.shiftKey ? this.redo() : this.undo()));
    else if (ctrl && k === 'y') run(() => this.redo());
    else if (ctrl && k === 'a') run(() => this.setSelection(Object.keys(this.patch.nodes)));
    else if (ctrl && k === 'd') run(() => this.duplicate());
    else if (ctrl && k === 's') run(() => this.collection.save());
    else if (e.key === 'Delete' || e.key === 'Backspace') this.deleteSelection();
    else if (e.key === 'Tab') { if (this.graph.el.matches(':hover') || e.target === document.body || smokeMode) run(() => this.addAtMouse()); }
    else if (k === 'b' && !ctrl) this.toggleBypass();
    else if (k === 'f' && !ctrl) this.graph.frame(this.selection.size ? [...this.selection] : null);
    else if (e.key === 'Home') this.graph.frame();
    else if (k === 'v' && !ctrl) this.flipViewer();
    else if (e.key === 'Escape') { if (this.learning) { this.learning = null; this.inspector.render(); } else this.setSelection([]); }
    else if (e.key === 'F11') run(() => this.toggleOutput());
    else if (e.key === '?' || e.key === 'F1') run(() => this.panels.help());
  }

  addAtMouse() { const m = this.graph.mouse; const r = this.graph.el.getBoundingClientRect(); this.quickAdd(m?.x ?? r.left + r.width / 2, m?.y ?? r.top + r.height / 2); }

  // ------------------------------------------------------------------ selection
  /** Another node goes to the inspector (and to the monitor, when it shows the selected one). */
  aim(id) { if (this.selected === id) return false; this.selected = id; this.inspector.openBind = null; this.learning = null; this.viewer(); return true; }

  select(id) { this.selection = new Set(id ? [id] : []); this.aim(id); this.graph.render(); this.inspector.render(); }

  /** Ctrl/Shift + click: add or take out of the selection. */
  toggleSelect(id) {
    if (this.selection.has(id)) this.selection.delete(id); else this.selection.add(id);
    this.aim(this.selection.has(id) ? id : [...this.selection].at(-1) ?? null);
    this.graph.render(); this.inspector.render();
  }

  setSelection(ids) {
    this.selection = new Set(ids.filter((id) => this.patch.nodes[id]));
    if (this.aim(this.selection.has(this.selected) ? this.selected : [...this.selection].at(-1) ?? null)) this.inspector.render();
    this.graph.render();
  }

  /** Click on a node already in the selection: it goes to the inspector, the selection stays. */
  focusNode(id) { if (this.aim(id)) { this.inspector.render(); this.graph.render(); } }

  selectedIds() { return [...this.selection].filter((id) => this.patch.nodes[id]); }

  // ------------------------------------------------------------------ edits
  snapshot() { return JSON.stringify(this.patch); }
  keep(before) { this.undoStack.push(before); if (this.undoStack.length > 200) this.undoStack.shift(); this.redoStack = []; this.paintUndo(); }
  paintUndo() { this.undoBtn.disabled = !this.undoStack.length; this.redoBtn.disabled = !this.redoStack.length; }

  /** Run an edit with undo; errors become a message. Returns the edit's result. */
  edit(fn, label = 'Edit', how = {}) {
    this.commitLight();
    const before = this.snapshot();
    try {
      const r = fn();
      if (this.snapshot() !== before) this.keep(before);
      this.changed(label, how);
      return r;
    } catch (err) {
      if (this.snapshot() !== before) { this.patch = JSON.parse(before); this.fixSelection(); this.changed(label); } // half done: as it was
      toast(errText(err), { bad: true }); return null;
    }
  }

  /** Slider drags / node moves: one Undo step for the whole gesture. */
  beginLight() { this.lightUndo ??= this.snapshot(); }
  commitLight() { if (this.lightUndo && this.lightUndo !== this.snapshot()) this.keep(this.lightUndo); this.lightUndo = null; }

  /** The patch changed: the engine, the screen and the disk follow. `only`: 'params' (knobs) or 'place' (nodes moved). */
  changed(_label, { only = null } = {}) {
    this.signals.custom = this.patch.signals ?? [];
    this.engine.setPatch(this.patch);
    if (only === 'place') this.graph.wires(); else this.graph.render();
    if (!only) {
      this.inspector.render();
      if (this.frameNext) { this.frameNext = false; requestAnimationFrame(() => this.graph.frame()); }
    }
    if (this.nameInput.value !== this.patch.name && document.activeElement !== this.nameInput) this.nameInput.value = this.patch.name;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 800);
  }

  /** What is on screen, kept for the next launch. */
  async saveNow() { clearTimeout(this.saveTimer); try { await window.rl.patch.current(this.patch); } catch (err) { toast(tx`The patch on screen could not be written: ${errText(err)}`, { bad: true, key: 'save' }); } }

  back(from, to) { this.commitLight(); const s = from.pop(); if (!s) return; to.push(this.snapshot()); this.patch = JSON.parse(s); this.fixSelection(); this.changed('Undo'); this.paintUndo(); }
  undo() { this.back(this.undoStack, this.redoStack); }
  redo() { this.back(this.redoStack, this.undoStack); }
  fixSelection() { this.selection = new Set(this.selectedIds()); if (this.selected && !this.patch.nodes[this.selected]) this.aim([...this.selection].at(-1) ?? null); }

  /** Add an operator: at the centre, wired after the selected node when it takes an input. */
  addOp(op, at = null) {
    const from = this.patch.nodes[this.selected] && this.patch.nodes[this.selected].op !== 'output' ? this.selected : null;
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
  quickAdd(cx, cy, family = null) {
    const r = this.graph.el.getBoundingClientRect();
    const inside = !family && cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom;
    const at = inside ? this.graph.toWorld(cx, cy) : null;
    return this.panels.quickAdd(cx, cy, (op) => this.addOp(op, at && { x: at.x - 98, y: at.y - 30 }), family);
  }

  /** The channels a signal node gives. */
  channelsOf(id) {
    const n = this.patch.nodes[id]; const def = OPS[n?.op];
    if (def?.kind !== 'signal') return [];
    const live = this.engine.state.outs[id]?.map(([k]) => k);
    return live?.length ? live : def.channels(['value'], n.params) ?? ['value'];
  }

  deleteSelection(label = 'Delete') {
    const ids = this.selectedIds(); if (!ids.length) return;
    this.edit(() => { for (const id of ids) this.api.remove_node({ id }); }, label);
    this.setSelection([]); this.inspector.render();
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

  pasteAt(x, y) { const ns = this.clip?.nodes ?? []; if (ns.length) this.paste(this.clip, x - Math.min(...ns.map((n) => n.x)), y - Math.min(...ns.map((n) => n.y))); }

  /** Ctrl+D: the selected nodes again, with their links between them. */
  duplicate(id = null) { const ids = id ? [id] : this.selectedIds(); if (ids.length) this.paste(P.copyNodes(this.patch, ids), 30, 30); }

  /** B: a bypassed node lets its first input through unchanged. */
  toggleBypass(ids = this.selectedIds()) {
    const list = ids.filter((id) => this.patch.nodes[id] && OPS[this.patch.nodes[id].op].inputs && this.patch.nodes[id].op !== 'output');
    if (!list.length) return;
    const on = !list.every((id) => this.patch.nodes[id].bypass);
    this.edit(() => { for (const id of list) this.api.set_bypass({ id, on }); }, on ? 'Bypass' : 'Bypass off');
  }

  // ------------------------------------------------------------------ API (the interface + AI agents)
  makeApi() {
    const app = this;
    const node = (id) => { const n = app.patch.nodes[id]; if (!n) throw new Error(`No node "${id}"`); return n; };
    const brief = (n) => { const error = app.engine?.errors.get(n.id); return { id: n.id, op: n.op, label: n.label, x: n.x, y: n.y, params: n.params, inputs: n.inputs, binds: n.binds, ...(n.bypass ? { bypass: true } : {}), ...(n.code ? { code: n.code } : {}), ...(error ? { error } : {}) }; };
    const spot = (x, y) => (x === undefined ? app.freeSpot() : { x, y: y ?? 0 });
    return {
      // ---- what does not change the patch
      get_patch: () => ({ name: app.patch.name, output: app.patch.output, nodes: Object.values(app.patch.nodes).map(brief), signals: app.patch.signals ?? [], reboxed: app.engine.state.linked }),
      list_operators: () => ({ operators: Object.fromEntries(Object.entries(OPS).map(([id, d]) => [id, { label: d.label, group: d.group, kind: d.kind ?? 'image', inputs: d.inputs, params: d.params, ...(d.help ? { help: d.help } : {}) }])), families: FAMILIES.map((f) => ({ id: f.id, label: f.label, hint: f.hint })), signalNodes: 'Signal nodes publish op.<id>.<channel>: bind any image knob to it (bind src "op.<id>.<channel>"), or connect signal nodes together.', shaderContract: SHADER_CONTRACT }),
      list_signals: async () => {
        const list = signalCatalogue(4, app.patch.signals); const now = await app.engine.ask('values', { keys: list.map((s) => s.key) });
        return { signals: list.map((s) => ({ ...s, value: +(now[s.key] ?? 0).toFixed(3) })), controllerSeen: [...app.signals.seenCtl], kinds: P.SIGNAL_KINDS };
      },
      screenshot: async ({ id } = {}) => { const nid = id ?? app.patch.output; if (!nid) throw new Error('No such node'); node(nid); const { url, width, height } = await app.engine.picture({ id: nid }); return { id: nid, png: url, width, height }; },
      list_assets: () => window.rl.assets.list(),
      generate_image: async ({ prompt }) => window.rl.ai.image(String(prompt), String(prompt).slice(0, 30)),
      // ---- edits (at once: the shaders they bring are checked before, see verify)
      add_node: ({ op, id, x, y, params, code }) => { const at = spot(x, y); return brief(P.addNode(app.patch, OPS, op, { id, x: at.x, y: at.y, params: params ?? {}, code })); },
      set_params: ({ id, params }) => { const out = {}; for (const [k, v] of Object.entries(params ?? {})) out[k] = P.setParam(app.patch, OPS, id, k, v); return out; },
      connect: ({ from, to, slot = 0 }) => { P.connect(app.patch, from, to, slot, OPS); if (!app.patch.output && node(to).op === 'output') app.patch.output = to; return `${from} → ${to}[${slot}]`; },
      disconnect: ({ to, slot = 0 }) => { P.disconnect(app.patch, to, slot); return 'ok'; },
      remove_node: ({ id }) => { if (!P.removeNode(app.patch, id)) throw new Error(`No node "${id}"`); app.selection.delete(id); if (app.selected === id) app.aim(null); return 'removed'; },
      bind: ({ id, param, src, amount, offset, smooth, curve }) => P.bind(app.patch, OPS, id, param, src ? { src, amount, offset, smooth, curve } : null),
      set_bypass: ({ id, on = true }) => { const n = node(id); if (!OPS[n.op].inputs || n.op === 'output') throw new Error(`"${id}" has no input to let through`); if (on) n.bypass = true; else delete n.bypass; return { id, bypass: !!n.bypass }; },
      set_signal: (s) => P.setSignal(app.patch, s),
      remove_signal: ({ name }) => { if (!P.removeSignal(app.patch, name)) throw new Error(`No signal "${name}"`); return 'removed'; },
      write_shader: ({ id, code, x, y }) => {
        if (id && app.patch.nodes[id]) { if (!OPS[app.patch.nodes[id].op].custom) throw new Error(`"${id}" is not a shader node`); app.patch.nodes[id].code = String(code); return brief(app.patch.nodes[id]); }
        const at = spot(x, y);
        return brief(P.addNode(app.patch, OPS, 'shader', { id, x: at.x, y: at.y, code: String(code) }));
      },
      set_output: ({ id }) => { node(id); app.patch.output = id; return `output: ${id}`; },
      new_patch: ({ patch }) => {
        const next = P.sanitize(patch, OPS);
        if (!next.output) throw new Error('The new patch has no output node');
        app.patch = next; app.selection = new Set(); app.aim(null); app.frameNext = true;
        return { name: next.name, nodes: Object.keys(next.nodes).length };
      },
    };
  }

  /** The shader a call brings must compile before the patch takes it. */
  async verify(method, { op, code } = {}) {
    if (method === 'write_shader') { const bad = await this.engine.check('shader', String(code ?? '')); if (bad) throw new Error(`Shader does not compile (nothing changed):\n${bad}`); }
    if (method === 'add_node' && code !== undefined && OPS[op]?.custom) { const bad = await this.engine.check(op, String(code)); if (bad) throw new Error(`Shader does not compile:\n${bad}`); }
  }

  freeSpot() {
    const xs = Object.values(this.patch.nodes);
    const maxX = xs.length ? Math.max(...xs.map((n) => n.x)) : -260;
    return { x: maxX + 260, y: 40 + (xs.length % 3) * 200 };
  }

  /** AI agent calls (through the MCP server): those that change the patch get an Undo step. */
  async rpc({ id, method, params }) {
    const READ = ['get_patch', 'list_operators', 'list_signals', 'screenshot', 'list_assets', 'generate_image'];
    try {
      if (!Object.hasOwn(this.api, method)) throw new Error(`Unknown call ${method}`);
      let result;
      if (READ.includes(method)) result = await this.api[method](params ?? {});
      else {
        await this.verify(method, params);
        this.commitLight();
        const before = this.snapshot();
        try { result = this.api[method](params ?? {}); } catch (err) { if (this.snapshot() !== before) { this.patch = JSON.parse(before); this.fixSelection(); } throw err; }
        if (this.snapshot() !== before) this.keep(before);
        this.changed(`AI: ${method}`);
      }
      window.rl.rpcReply({ id, result });
    } catch (err) { window.rl.rpcReply({ id, error: String(err?.message ?? err) }); }
  }

  // ------------------------------------------------------------------ the output window, the monitor
  toggleOutput() { if (this.outWin && !this.outWin.closed) this.closeOutput(); else this.openOutput(); }

  /** Open the output on its screen (or move it there). */
  openOutput({ display = this.cfg.display, full = true } = {}) {
    if (this.outWin && !this.outWin.closed) { window.rl.output.place({ display, full }); return; }
    const w = window.open('output.html', `relighted-output-${Date.now().toString(36)}-${++this.outN}`);
    if (!w) { toast(tx('The output window could not open'), { bad: true }); return; }
    this.outWin = w;
    let tries = 0;
    const ready = () => {
      if (this.outWin !== w || w.closed) return;
      const holder = w.document?.getElementById('out');
      if (!holder) { if (++tries < 400) setTimeout(ready, 25); return; }
      w.document.title = tx('Relighted: output');
      this.engine.place('output', holder, ...Object.values(this.engine.size));
      const flip = () => window.rl.output.full(!this.output.full);
      w.document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.output.full) { e.preventDefault(); window.rl.output.full(false); } if (e.key === 'F11') { e.preventDefault(); flip(); } });
      w.document.addEventListener('dblclick', flip);
      window.rl.output.place({ display, full });
    };
    ready();
    this.paintOutput({ ...this.output, open: true });
  }

  closeOutput() { this.outWin?.close(); }

  /** What the main process says of the output window: where it is, closed by hand, its screen unplugged… */
  paintOutput(s) {
    const before = this.output; this.output = s;
    if (!s.open) { this.engine.remove('output'); this.outWin = null; }
    this.outBtn.classList.toggle('on', s.open); this.outBtn.classList.toggle('waiting', !!s.waiting);
    try { this.outWin?.document?.body?.classList.toggle('full', !!s.full); } catch { /* it is closing */ }
    if (s.waiting && !before.waiting) toast(tx('The output\'s screen is gone: the output waits and comes back on it'), { bad: true, ms: 8000, key: 'output' });
    if (!s.waiting && before.waiting && s.open) toast(tx('The output is back on its screen'), { key: 'output' });
    this.settingsWin?.refresh();
  }

  async outputMenu(x, y) {
    const list = await window.rl.displays(); const o = this.output;
    contextMenu(x, y, [
      ...list.map((d) => ({ label: `${tx`Screen ${d.n}`} · ${d.w} × ${d.h}${d.editor ? ` · ${tx('the editor is on it')}` : ''}`, checked: o.open && o.display === d.id, action: () => { this.setCfg({ display: d.id }); if (!o.open) this.openOutput({ display: d.id }); } })),
      '-', { label: tx('Full screen'), checked: o.open && o.full, disabled: !o.open, action: () => window.rl.output.full(!o.full) },
      { label: o.open ? tx('Close the output') : tx('Open in a window'), action: () => (o.open ? this.closeOutput() : this.openOutput({ full: false })) },
      '-', { label: tx('Output settings…'), icon: 'gear', action: () => this.panels.settings('output') },
    ]);
  }

  flipViewer() { this.setCfg({ viewer: this.cfg.viewer === 'selected' ? 'output' : 'selected' }); }

  /** The monitor shows the output, or the selected node. */
  viewer() {
    const sel = this.cfg.viewer === 'selected'; const n = this.patch.nodes[this.selected];
    this.engine.show({ selected: this.selected, viewer: sel && n && OPS[n.op].kind !== 'signal' ? n.id : null });
    put(this.viewTag, sel ? (n ? tx`NODE · ${n.id}` : tx('NODE · none')) : tx('OUTPUT')); this.viewTag.classList.toggle('on', sel);
  }

  setCfg(c) {
    const was = { ...this.cfg };
    Object.assign(this.cfg, c);
    try { localStorage.setItem(CFG_KEY, JSON.stringify(this.cfg)); } catch { /* private storage */ }
    if (this.cfg.res !== was.res && !quiet) this.engine.resize(...this.cfg.res.split('x').map(Number));
    if (this.cfg.fps !== was.fps) this.engine.show({ limit: this.cfg.fps });
    if (this.cfg.audioIn !== was.audioIn) this.listen();
    if (this.cfg.display !== was.display && this.output.open) window.rl.output.place({ display: this.cfg.display, full: this.output.full });
    if (this.cfg.viewer !== was.viewer) this.viewer();
  }

  // ------------------------------------------------------------------ the engine
  /** A new engine runs: its direct lines to Reboxed and to the sound card are given again. */
  plugIn() { window.rl.link.port(); this.audioIn.wire(); }

  /** ~30 times a second: what the engine shows. Drawn once per frame of the window at most. */
  heard() { if (!this.painting) this.painting = requestAnimationFrame(() => { this.painting = null; this.paint(); }); }

  paint() {
    const s = this.engine.state; const t = performance.now();
    this.graph.signalValues(s.outs); this.inspector.tick();
    if (this.engine.errors !== this.errorsShown) { this.errorsShown = this.engine.errors; this.graph.errors(); this.inspector.errors(); }
    const glow = Math.round(20 + 80 * s.pulse) / 100; if (glow !== this.glow) { this.glow = glow; this.lamp.style.opacity = glow; }
    if (t - (this.toldAt ?? 0) > 250) {
      this.toldAt = t;
      put(this.bpm, s.linked ? `${s.bpm.toFixed(1)} BPM` : '—');
      put(this.fpsNum, String(Math.round(s.fps))); put(this.fpsMs, s.ms === null ? '' : `${s.ms.toFixed(1)} ms`);
      this.fpsPill.classList.toggle('slow', s.behind || (s.fps > 0 && s.fps < Math.min(45, (this.cfg.fps || 60) * 0.75)));
    }
    for (const fn of this.watchers) fn(s);
  }

  /** Something in a window follows the live values. Answers how to stop. */
  watch(fn) { this.watchers.add(fn); return () => this.watchers.delete(fn); }

  news({ k, times }) {
    if (k === 'restart' || k === 'dead') toast(times > 2 ? tx('The show keeps stopping: undo the last change, or lower the resolution (Preferences > Output and sound)') : tx('The show stopped for a moment: it is starting again by itself'), { bad: true, ms: 7000, key: 'engine' });
    if (k === 'lost') toast(tx('The graphics card stopped for a moment: the picture comes back by itself'), { bad: true, ms: 7000, key: 'engine' });
    if (k === 'restored') toast(tx('The picture is back'), { key: 'engine' });
  }

  // ------------------------------------------------------------------ sound input
  async listen() { try { await this.audioIn.start(this.cfg.audioIn); } catch (err) { if (!this.soundState.lost) toast(tx`Sound input: ${errText(err)}`, { bad: true }); } }

  sound(s) {
    const before = this.soundState; this.soundState = s;
    if (s.lost && before.on) toast(tx('The sound input is unplugged: it is taken back when it returns'), { bad: true, ms: 6000, key: 'sound' });
    if (s.on && before.lost) toast(tx('The sound input is back'), { key: 'sound' });
    this.settingsWin?.refresh();
  }

  // ------------------------------------------------------------------ updates
  /** Ask GitHub for a newer Relighted. `manual`: say the result even when there is nothing new. */
  async checkUpdate(manual = false) {
    const u = await window.rl.update.check().catch((err) => ({ error: errText(err), current: this.version }));
    if (!u.error || !this.update?.newer) this.update = u;
    this.paintVersion();
    if (!manual && u.newer && this.saidUpdate !== u.latest) { this.saidUpdate = u.latest; sayUpdate(u); }
    return u;
  }

  paintVersion() {
    const u = this.update; const newer = !!u?.newer;
    this.verBtn.classList.toggle('new', newer);
    put(this.verBtn, newer ? tx`UPDATE ${u.latest}` : `v${this.version}`);
    this.verBtn.title = newer ? tx`Relighted ${u.latest} is out: see what is new and install it` : tx('Check for a new version');
  }

  async updateClick() {
    if (this.update?.newer) { openUpdate(this); return; }
    this.verBtn.disabled = true;
    const u = await this.checkUpdate(true);
    this.verBtn.disabled = false;
    if (u.newer) openUpdate(this, u);
    else toast(u.error ? tx`Could not check: ${u.error}` : u.dev ? tx('Run from the source: updates come with the installed app.') : tx`Relighted ${u.current} is the latest version`, { bad: !!u.error });
  }

  // ------------------------------------------------------------------ licence
  async refreshLicence() { this.applyLicence(await window.rl.license.status()); }

  /** Like Reboxed: without a valid licence the output goes black and a window asks for a key. */
  applyLicence(s) {
    this.licence = s; this.expired = s.mode === 'expired';
    const text = pillText(s);
    this.licPill.hidden = !text; put(this.licPill, text); this.licPill.title = statusText(s);
    this.engine.show({ dark: this.expired });
    if (this.expired && !this.gate) this.gate = openGate(this, s, () => { this.gate = null; });
    else if (!this.expired && this.gate) { this.gate.close(); this.gate = null; }
  }

  // ------------------------------------------------------------------ MIDI (controllers on this computer)
  async startMidi() {
    if (!navigator.requestMIDIAccess) return;
    try {
      const access = await navigator.requestMIDIAccess({ sysex: false });
      const hook = () => {
        const ins = [...access.inputs.values()].filter((i) => i.state !== 'disconnected');
        for (const i of ins) i.onmidimessage = (m) => this.onMidi(m.data, i.name);
        this.midiNames = ins.map((i) => i.name);
        this.midiPill.classList.toggle('on', ins.length > 0);
        put(this.midiCount, ins.length > 1 ? `MIDI ${ins.length}` : 'MIDI');
        this.midiPill.title = ins.length ? tx`MIDI in: ${this.midiNames.join(', ')}` : tx('No MIDI controller plugged in');
        this.settingsWin?.refresh();
      };
      access.onstatechange = hook; hook();
    } catch { this.midiPill.title = tx('MIDI is not available'); }
  }

  onMidi(data, device = '') {
    const key = this.signals.takeMidi(data, device);
    this.engine.midi(data, device);
    const kind = data[0] & 0xf0;
    if (key && this.learning && kind !== 0x80 && !(kind === 0x90 && data[2] === 0)) this.learning(key);
  }

  /** What the DJ touches in Reboxed: for Learn and the list of controls. */
  onControls(events) {
    for (const e of events) {
      this.signals.takeEvent(e);
      if (!this.learning) continue;
      const name = String(e?.name ?? '').replace(/[^A-Za-z0-9_]/g, ''); const d = Number.isInteger(e?.deck) ? `.${e.deck + 1}` : '';
      if (Number.isFinite(e?.delta) && /jog/i.test(name)) this.learning(`ctl.jog${d || '.1'}`);
      else if (Number.isFinite(e?.value01) || e?.press) this.learning(`ctl.${name}${d}`);
    }
  }

  // ------------------------------------------------------------------ live
  async start() {
    const { rl } = window;
    document.documentElement.lang = lang; rl.lang(lang);
    window.addEventListener('message', (e) => { if (e.source === window && e.data === 'relighted:link' && e.ports[0]) this.engine.port('link', e.ports[0]); });
    rl.link.onEvents((events) => this.onControls(events));
    const linked = (s) => { this.linkState = s; this.linkPill.classList.toggle('on', !!s.connected); put(this.linkName, s.connected ? `Reboxed ${s.version ?? ''}`.trim() : 'Reboxed'); this.settingsWin?.refresh(); };
    rl.link.onState(linked); rl.link.state().then(linked, () => {});
    rl.onRpc((m) => this.rpc(m));
    rl.output.onState((s) => this.paintOutput(s));
    rl.onDisplays(() => { if (this.settingsWin?.page === 'output') this.settingsWin.again(); });
    rl.onClosing(async () => { if (this.lights.timer) await this.lights.save(); rl.bye(this.patch); });
    rl.license.onChanged(() => this.refreshLicence());
    this.plugIn(); this.look.start(); this.startMidi(); this.collection.listenDrops();
    this.lights.load().catch((err) => toast(tx`The lights could not be opened: ${errText(err)}`, { bad: true, ms: 8000 }));
    if (this.cfg.audioIn) this.listen();
    this.refreshLicence().catch(() => {});
    const info = await rl.info();
    this.version = info.version; this.paintVersion();
    if (info.output) this.openOutput(info.output); // the page had to be opened again: the output comes back too
    if (!smokeMode && this.cfg.checkUpdates !== false) this.checkUpdate();
    if (!smokeMode) setInterval(() => { if (!this.update?.newer && this.cfg.checkUpdates !== false) this.checkUpdate(); }, UPDATE_EVERY);
  }

  /** The patch that was on screen the last time. */
  async restore() {
    try {
      const saved = await window.rl.patch.current();
      if (saved?.nodes) { const p = P.sanitize(saved, OPS); if (typeof saved.from === 'string') p.from = saved.from; this.patch = p; this.changed('Restore'); }
    } catch (err) { toast(tx`The last patch could not be opened: ${errText(err)}`, { bad: true, ms: 8000 }); }
    requestAnimationFrame(() => this.graph.frame());
  }
}

window.addEventListener('unhandledrejection', (e) => console.error('unhandled', e.reason));
const app = new App(document.getElementById('app'));
window.relighted = app;
const ready = (async () => { if (!smokeMode) await app.restore(); await app.start(); })();
if (!smokeMode && app.cfg.intro !== false) playIntro({ ready });
await ready;
if (smokeMode) { app.graph.frame(); (await import('./smoke.js')).smoke(app); }
