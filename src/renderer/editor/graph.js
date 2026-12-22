// The network: image nodes (a live preview) and signal nodes (their numbers, live). Wires go from an
// output port (right) to an input port (left). A signal wire dropped on an image node drives one of
// its knobs: those links are drawn dashed. Click a node: its properties open on the right.
// Drag the background to pan, wheel to zoom, Ctrl/Shift + drag to select several, Tab or double-click
// to add a node there, right-click for the menus.
// What is drawn here never costs the show: only what moved is written again, and a gesture only moves
// layers (the text gets sharp again when it ends).
import { contextMenu, fill, h, put } from '../dom.js';
import { famColor } from '../families.js';
import { sayIt, tx } from '../../shared/i18n.js';

const NODE_W = 196; const PIC_W = 194; const PIC_H = 109;
const SIG_W = 176;
const PORT_Y = (i, n) => (n <= 1 ? 64 : 34 + i * (80 / Math.max(1, n - 1)));
const SIG_PORT_Y = (i) => 30 + i * 20;
const ZOOM = [0.2, 2];
const SVG = 'http://www.w3.org/2000/svg';
const quiet = new URLSearchParams(location.search).has('quiet'); // the self-test without a graphics card: tiny previews
export const fmtValue = (v) => (!Number.isFinite(v) ? '0' : Number.isInteger(v) ? String(v) : Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(3));
/** How far a channel's bar goes: 0–1 as it is, a MIDI value out of 127. */
export const barOf = (v) => { const a = Math.abs(v); return a <= 1 ? a : a <= 127 ? a / 127 : 1; };
const curve = (a, b) => { const dx = Math.max(40, Math.abs(b.x - a.x) * 0.5); return `M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}`; };

export class GraphView {
  /** @param {import('../app.js').App} app */
  constructor(app) {
    this.app = app;
    this.view = { x: 40, y: 40, s: 1 };
    this.cards = new Map();
    this.paths = new Map();      // wire -> {el, d, cls}
    this.size = { w: 1000, h: 700 };
    this.onScreen = new Set();   // signal cards in sight
    this.svg = document.createElementNS(SVG, 'svg');
    this.svg.classList.add('wires');
    this.world = h('div.world', {}, this.svg);
    this.dots = h('div.dots');
    this.box = h('div.selbox', { hidden: true });
    this.hint = h('div.graph-hint', {}, h('span', {}, h('kbd', {}, 'Tab'), tx('add a node')), h('span', {}, tx('click a node to tune it')), h('span', {}, tx('drag from a right dot to a left dot to wire')));
    this.el = h('div.graph', {}, this.dots, this.world, this.box, this.hint);
    this.drag = null;
    this.el.addEventListener('pointerdown', (e) => this.down(e));
    this.el.addEventListener('pointermove', (e) => { this.mouse = { x: e.clientX, y: e.clientY }; this.move(e); });
    this.el.addEventListener('pointerup', (e) => this.up(e));
    this.el.addEventListener('pointercancel', () => this.cancel());
    this.el.addEventListener('wheel', (e) => { e.preventDefault(); this.zoomAt(e.clientX, e.clientY, Math.exp(-Math.max(-120, Math.min(120, e.deltaY)) * 0.00095)); }, { passive: false });
    // (the mouse is held by the network during a click: what is under it is asked again)
    this.el.addEventListener('dblclick', (e) => { if (this.isBack(document.elementFromPoint(e.clientX, e.clientY))) this.app.quickAdd(e.clientX, e.clientY); });
    this.el.addEventListener('contextmenu', (e) => { e.preventDefault(); this.menu(e); });
    new ResizeObserver(() => { const r = this.el.getBoundingClientRect(); this.size = { w: r.width, h: r.height }; this.look(); }).observe(this.el);
    this.apply();
  }

  isBack(t) { return t === this.el || t === this.world || t === this.svg; } // (the dots let the mouse through)

  // ------------------------------------------------------------------ the view
  apply() {
    const { x, y, s } = this.view;
    this.world.style.transform = `translate(${x}px, ${y}px) scale(${s})`;
    // the dots repeat every 32 px: they never move further than that; zoomed out, one in two is kept
    let k = s; while (k < 0.75) k *= 2; while (k > 1.5) k /= 2;
    const step = 32 * k; const m = (v) => (((v % step) + step) % step) - step;
    this.dots.style.transform = `translate(${m(x)}px, ${m(y)}px) scale(${k})`;
    this.look();
  }

  /** While a gesture lasts the network is one layer that slides; it is drawn again, sharp, when it ends. */
  gesture() {
    this.el.classList.add('moving');
    clearTimeout(this.rest);
    this.rest = setTimeout(() => { this.el.classList.remove('moving'); this.look(); }, 160);
  }

  zoomAt(cx, cy, k) {
    const r = this.el.getBoundingClientRect();
    const s = Math.max(ZOOM[0], Math.min(ZOOM[1], this.view.s * k));
    const px = cx - r.left; const py = cy - r.top;
    this.view.x = px - (px - this.view.x) * (s / this.view.s);
    this.view.y = py - (py - this.view.y) * (s / this.view.s);
    this.view.s = s; this.gesture(); this.apply();
  }

  /** Tell the engine which previews are in sight, and how big they are (once per frame at most). */
  look() {
    if (this.looking) return;
    this.looking = requestAnimationFrame(() => {
      this.looking = null;
      const { x, y, s } = this.view; const cards = [];
      this.onScreen.clear();
      for (const [id, c] of this.cards) {
        const n = this.app.patch.nodes[id]; if (!n) continue;
        const l = n.x * s + x; const t = n.y * s + y;
        if (l > this.size.w || t > this.size.h || l + this.widthOf(n) * s < 0 || t + 260 * s < 0) continue;
        if (c.sig) this.onScreen.add(id); else cards.push(id);
      }
      const next = { cards };
      if (!quiet && !this.el.classList.contains('moving')) {
        const want = s * devicePixelRatio; const k = [0.5, 0.75, 1, 1.5, 2].find((z) => z >= want * 0.95) ?? 2;
        Object.assign(next, { cardW: Math.round(PIC_W * k), cardH: Math.round(PIC_H * k) });
      }
      this.app.engine.show(next);
    });
  }

  /** Screen point → world coordinates. */
  toWorld(cx, cy) {
    const r = this.el.getBoundingClientRect();
    return { x: (cx - r.left - this.view.x) / this.view.s, y: (cy - r.top - this.view.y) / this.view.s };
  }

  centre() { const r = this.el.getBoundingClientRect(); return this.toWorld(r.left + r.width / 2 - 100, r.top + r.height / 2 - 70); }

  /** Fit the view on some nodes (all when none given). */
  frame(ids = null) {
    const ns = (ids?.length ? ids.map((id) => this.app.patch.nodes[id]).filter(Boolean) : Object.values(this.app.patch.nodes));
    if (!ns.length) return;
    const x0 = Math.min(...ns.map((n) => n.x)) - 40; const y0 = Math.min(...ns.map((n) => n.y)) - 40;
    const x1 = Math.max(...ns.map((n) => n.x + this.widthOf(n))) + 40; const y1 = Math.max(...ns.map((n) => n.y + this.heightOf(n))) + 40;
    const r = this.el.getBoundingClientRect();
    const s = Math.max(ZOOM[0], Math.min(1.4, Math.min(r.width / (x1 - x0), r.height / (y1 - y0))));
    this.view = { s, x: (r.width - (x1 - x0) * s) / 2 - x0 * s, y: (r.height - (y1 - y0) * s) / 2 - y0 * s };
    this.apply();
  }

  // ------------------------------------------------------------------ the cards
  isSig(n) { return this.app.ops[n?.op]?.kind === 'signal'; }
  widthOf(n) { return this.isSig(n) ? SIG_W : NODE_W; }
  heightOf(n) { const c = this.cards.get(n.id); return c?.el.offsetHeight || (this.isSig(n) ? 90 : 152); }

  /** Bring the cards in line with the patch: only what differs is written. */
  render() {
    const { patch, ops, selected, selection } = this.app;
    for (const [id, c] of this.cards) if (!patch.nodes[id]) this.forget(id, c);
    for (const n of Object.values(patch.nodes)) {
      let c = this.cards.get(n.id);
      if (!c || c.op !== n.op || c.inputs !== n.inputs.length) { if (c) this.forget(n.id, c); c = this.card(n); this.cards.set(n.id, c); this.world.append(c.el); }
      this.put(c, n);
      put(c.title, n.label || tx(ops[n.op].label));
      const cl = c.el.classList;
      cl.toggle('sel', selected === n.id);
      cl.toggle('multi', selection.has(n.id) && selected !== n.id);
      cl.toggle('bypass', !!n.bypass);
      cl.toggle('out-node', patch.output === n.id);
      c.ins.forEach((p, i) => p.classList.toggle('filled', !!n.inputs[i]));
      if (c.links) {
        const links = Object.keys(n.binds ?? {});
        put(c.links, links.length ? `⚡ ${links.map((k) => tx(ops[n.op].params.find((p) => p.id === k)?.label ?? k)).join(' · ')}` : '');
      }
    }
    this.hint.hidden = Object.keys(patch.nodes).length > 3;
    this.errors(); this.wires(); this.look();
  }

  put(c, n) { if (c.x !== n.x || c.y !== n.y) { c.x = n.x; c.y = n.y; c.el.style.transform = `translate(${n.x}px, ${n.y}px)`; } }

  forget(id, c) { c.el.remove(); this.cards.delete(id); if (!c.sig) this.app.engine.remove(`card:${id}`); }

  card(n) {
    const def = this.app.ops[n.op];
    const sig = def.kind === 'signal';
    const title = h('b'); const why = h('div.why', { hidden: true });
    const el = h(`div.node${sig ? '.sig-node' : ''}`, { dataset: { id: n.id, group: def.group }, style: { '--fam': famColor(def.group) } },
      h('div.nh', { dataset: { role: 'move' } }, h('span.dot'), title, h('small', {}, n.id)));
    const c = { el, op: n.op, inputs: n.inputs.length, title, why, ins: [], sig };
    if (sig) {
      c.body = h('div.chans'); c.rows = new Map();
      el.append(c.body, why);
    } else {
      c.links = h('div.links');
      const pic = h('div.pic');
      el.append(pic, why, c.links);
      this.app.engine.place(`card:${n.id}`, pic, PIC_W, PIC_H);
    }
    for (let i = 0; i < def.inputs; i++) {
      const p = h('div.port.in', { title: sig ? tx`Input ${'ABCD'[i]}` : tx`Input ${i + 1}`, dataset: { role: 'in', slot: i }, style: { top: `${(sig ? SIG_PORT_Y(i) : PORT_Y(i, def.inputs)) + 4}px` } }, sig && def.inputs > 1 ? h('span', {}, 'ABCD'[i]) : null);
      el.append(p); c.ins.push(p);
    }
    if (n.op !== 'output') el.append(h('div.port.out', { title: sig ? tx('Drag to a signal input, or onto an image node to drive one of its knobs') : tx('Drag to an input'), dataset: { role: 'out' }, style: { top: `${(sig ? SIG_PORT_Y(0) : 64) + 4}px` } }));
    return c;
  }

  /** Why a node shows nothing, on its card. */
  errors() {
    const { errors } = this.app.engine;
    for (const [id, c] of this.cards) {
      const e = errors.get(id) ?? '';
      if (c.err === e) continue;
      c.err = e;
      c.el.classList.toggle('err', !!e);
      c.why.hidden = !e; put(c.why, e ? sayIt(e).split('\n')[0] : ''); c.why.title = e ? sayIt(e) : '';
    }
  }

  /** Signal cards in sight: each channel with its value and a bar (bits as lamps). `outs`: {id: [[channel, value], …]}. */
  signalValues(outs) {
    const words = performance.now() - (this.wordsAt ?? 0) > 90; if (words) this.wordsAt = performance.now();
    for (const id of this.onScreen) {
      const c = this.cards.get(id); if (!c) continue;
      const ch = outs[id] ?? [];
      const key = ch.map(([k]) => k).join(','); const fresh = key !== c.key;
      if (fresh) {
        c.key = key; c.rows.clear();
        const plain = ch.filter(([k]) => !/^bit\d+$/.test(k));
        const bits = ch.filter(([k]) => /^bit\d+$/.test(k));
        const rows = [];
        for (const [k] of plain.slice(0, 8)) {
          const v = h('em'); const bar = h('i');
          rows.push(h('div.chan', {}, h('span', {}, k), h('div.cbar', {}, bar), v));
          c.rows.set(k, { v, bar });
        }
        if (plain.length > 8) rows.push(h('div.chan.more', {}, tx`+ ${plain.length - 8} more`));
        if (bits.length) {
          rows.push(h('div.bits', { title: tx('Bits, highest on the left') }, bits.slice().reverse().map(([k]) => {
            const l = h('i', {}, k.slice(3)); c.rows.set(k, { lamp: l }); return l;
          })));
        }
        c.body.replaceChildren(...rows);
      }
      for (const [k, v] of ch) {
        const r = c.rows.get(k); if (!r) continue;
        if (r.lamp) { r.lamp.classList.toggle('on', v > 0.5); continue; }
        if (words || fresh) put(r.v, fmtValue(v));
        fill(r.bar, barOf(v));
      }
    }
  }

  // ------------------------------------------------------------------ the wires
  portPos(id, kind, slot = 0) {
    const n = this.app.patch.nodes[id]; if (!n) return { x: 0, y: 0 };
    const def = this.app.ops[n.op];
    if (this.isSig(n)) return kind === 'out' ? { x: n.x + SIG_W, y: n.y + SIG_PORT_Y(0) + 11 } : { x: n.x, y: n.y + SIG_PORT_Y(slot) + 11 };
    return kind === 'out' ? { x: n.x + NODE_W, y: n.y + 64 + 11 } : { x: n.x, y: n.y + PORT_Y(slot, def.inputs) + 11 };
  }

  /** One path per wire, kept from one time to the next: only those that moved are drawn again. */
  wires(extra = null) {
    const nodes = this.app.patch.nodes; const left = new Set(this.paths.keys());
    const wire = (key, cls, d) => {
      left.delete(key);
      let p = this.paths.get(key);
      if (!p) { p = { el: document.createElementNS(SVG, 'path') }; this.paths.set(key, p); this.svg.append(p.el); }
      if (p.cls !== cls) { p.cls = cls; p.el.setAttribute('class', cls); }
      if (p.d !== d) { p.d = d; p.el.setAttribute('d', d); }
    };
    for (const n of Object.values(nodes)) {
      const sig = this.isSig(n);
      n.inputs.forEach((from, i) => { if (from && nodes[from]) wire(`${n.id}<${i}`, `wire${sig ? ' sigwire' : ''}${n.bypass && i === 0 ? ' through' : ''}`, curve(this.portPos(from, 'out'), this.portPos(n.id, 'in', i))); });
      // signal → knob links: dashed, into the top of the node
      for (const b of Object.values(n.binds ?? {})) {
        const m = /^op\.([a-z][a-z0-9_]*)\./.exec(b?.src ?? '');
        if (m && nodes[m[1]]) wire(`${n.id}~${m[1]}`, 'bindwire', curve(this.portPos(m[1], 'out'), { x: n.x + 14, y: n.y + 12 }));
      }
    }
    if (extra) wire('live', 'live', curve(extra.a, extra.b));
    for (const key of left) { this.paths.get(key).el.remove(); this.paths.delete(key); }
  }

  // ------------------------------------------------------------------ the mouse
  down(e) {
    if (this.drag) return;
    const bg = this.isBack(e.target);
    const hold = (drag) => { this.drag = drag; try { this.el.setPointerCapture(e.pointerId); } catch { /* a test's own event */ } };
    if (bg && document.activeElement !== document.body) document.activeElement?.blur?.(); // a text field gives the keys back
    if (e.button === 0 && bg && (e.ctrlKey || e.shiftKey)) { hold({ kind: 'box', sx: e.clientX, sy: e.clientY, r: this.el.getBoundingClientRect(), add: new Set(this.app.selection) }); return; }
    if (e.button === 1 || (e.button === 0 && bg)) {
      e.preventDefault();
      hold({ kind: 'pan', sx: e.clientX, sy: e.clientY, vx: this.view.x, vy: this.view.y });
      this.el.classList.add('panning');
      if (e.button === 0) this.app.select(null);
      return;
    }
    const nodeEl = e.target.closest?.('.node');
    if (!nodeEl || e.button !== 0) return;
    const { id } = nodeEl.dataset;
    const port = e.target.closest('[data-role]');
    const role = port?.dataset.role;
    if (role === 'out') { e.preventDefault(); hold({ kind: 'wire', from: id }); return; }
    if (role === 'in') {
      // grab an existing wire off this input to move it
      const slot = +port.dataset.slot; const from = this.app.patch.nodes[id].inputs[slot];
      if (from) { this.app.edit(() => this.app.api.disconnect({ to: id, slot }), 'Unlink'); hold({ kind: 'wire', from }); }
      e.preventDefault();
      return;
    }
    if (document.activeElement !== document.body) document.activeElement?.blur?.();
    if (e.ctrlKey || e.shiftKey) { this.app.toggleSelect(id); return; }
    if (!this.app.selection.has(id)) this.app.select(id); else this.app.focusNode(id);
    this.app.beginLight();
    const group = this.app.selectedIds().map((x) => ({ id: x, nx: this.app.patch.nodes[x].x, ny: this.app.patch.nodes[x].y }));
    hold({ kind: 'node', id, sx: e.clientX, sy: e.clientY, group, moved: false });
  }

  move(e) {
    const d = this.drag; if (!d) return;
    if (d.kind === 'pan') { this.view.x = d.vx + e.clientX - d.sx; this.view.y = d.vy + e.clientY - d.sy; this.gesture(); this.apply(); }
    else if (d.kind === 'node') {
      // a click is not a move: 4 px before the node follows
      if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 4) return;
      const dx = (e.clientX - d.sx) / this.view.s; const dy = (e.clientY - d.sy) / this.view.s;
      for (const g of d.group) {
        const n = this.app.patch.nodes[g.id]; const c = this.cards.get(g.id); if (!n || !c) continue;
        n.x = Math.round(g.nx + dx); n.y = Math.round(g.ny + dy);
        if (!d.moved) c.el.classList.add('lifted');
        this.put(c, n);
      }
      d.moved = true;
      this.wires();
    } else if (d.kind === 'box') {
      const x0 = Math.min(d.sx, e.clientX); const y0 = Math.min(d.sy, e.clientY);
      const x1 = Math.max(d.sx, e.clientX); const y1 = Math.max(d.sy, e.clientY);
      Object.assign(this.box.style, { left: `${x0 - d.r.left}px`, top: `${y0 - d.r.top}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` });
      this.box.hidden = false;
      const a = this.toWorld(x0, y0); const b = this.toWorld(x1, y1);
      d.tall ??= new Map(Object.values(this.app.patch.nodes).map((n) => [n.id, this.heightOf(n)]));
      const inBox = Object.values(this.app.patch.nodes).filter((n) => n.x + this.widthOf(n) > a.x && n.x < b.x && n.y + d.tall.get(n.id) > a.y && n.y < b.y).map((n) => n.id);
      this.app.setSelection([...new Set([...d.add, ...inBox])]);
    } else if (d.kind === 'wire') this.wires({ a: this.portPos(d.from, 'out'), b: this.toWorld(e.clientX, e.clientY) });
  }

  up(e) {
    const d = this.drag; if (!d) return;
    this.cancel();
    if (d.kind === 'node') { this.app.commitLight(); if (d.moved) this.app.changed('Move', { only: 'place' }); }
    if (d.kind === 'wire') {
      const t = document.elementFromPoint(e.clientX, e.clientY);
      const nodeEl = t?.closest?.('.node');
      if (nodeEl && nodeEl.dataset.id !== d.from) this.dropWire(d.from, nodeEl.dataset.id, t.closest('[data-role=in]'), e.clientX, e.clientY);
      this.wires();
    }
  }

  /** The gesture ends (or Windows took the mouse away in the middle of it). */
  cancel() {
    const d = this.drag; this.drag = null;
    this.el.classList.remove('panning'); this.box.hidden = true;
    if (d?.kind === 'node') for (const g of d.group) this.cards.get(g.id)?.el.classList.remove('lifted');
    if (d?.kind === 'wire') this.wires();
  }

  /** A wire let go on a node: into an input, or (signal onto an image node) onto one of its knobs. */
  dropWire(from, to, port, cx, cy) {
    const n = this.app.patch.nodes[to];
    if (this.isSig(this.app.patch.nodes[from]) && !this.isSig(n)) { this.app.panels.bindMenu(from, to, cx, cy); return; }
    let slot = port ? +port.dataset.slot : n.inputs.findIndex((x) => !x);
    if (slot < 0) slot = 0;
    if (n.inputs.length) this.app.edit(() => this.app.api.connect({ from, to, slot }), 'Link');
  }

  menu(e) {
    const { app } = this; const id = e.target.closest?.('.node')?.dataset.id;
    if (!id) {
      contextMenu(e.clientX, e.clientY, [
        { label: tx('Add a node here…'), icon: 'plus', keys: 'Tab', action: () => app.quickAdd(e.clientX, e.clientY) },
        { label: tx('Paste'), icon: 'paste', keys: 'Ctrl+V', disabled: !app.clip, action: () => { const w = this.toWorld(e.clientX, e.clientY); app.pasteAt(w.x, w.y); } },
        '-',
        { label: tx('Select all'), keys: 'Ctrl+A', action: () => app.setSelection(Object.keys(app.patch.nodes)) },
        { label: tx('Frame everything'), icon: 'frame', keys: tx('Home'), action: () => this.frame() },
        '-',
        { label: tx('Create with AI…'), icon: 'sparkle', action: () => app.panels.ai() },
      ]);
      return;
    }
    if (!app.selection.has(id)) app.select(id); else app.focusNode(id);
    const n = app.patch.nodes[id]; const def = app.ops[n.op]; const image = def.kind !== 'signal';
    const linked = n.inputs.map((x, i) => [x, i]).filter(([x]) => x);
    contextMenu(e.clientX, e.clientY, [
      image && n.op !== 'output' ? { label: tx('Show on screen'), icon: 'screen', checked: app.patch.output === id, action: () => app.edit(() => app.api.set_output({ id }), 'Show') } : null,
      def.inputs && n.op !== 'output' ? { label: tx('Bypass'), icon: 'skip', keys: 'B', checked: !!n.bypass, action: () => app.toggleBypass() } : null,
      image ? { label: tx('Look at it in the monitor'), icon: 'eye', keys: 'V', action: () => { app.setCfg({ viewer: 'selected' }); app.focusNode(id); } } : null,
      linked.length ? { label: linked.length > 1 ? tx('Unplug its inputs') : tx('Unplug its input'), icon: 'link', action: () => app.edit(() => { for (const [, slot] of linked) app.api.disconnect({ to: id, slot }); }, 'Unlink') } : null,
      '-',
      { label: tx('Copy'), icon: 'copy', keys: 'Ctrl+C', action: () => app.copySelection() },
      { label: tx('Duplicate'), keys: 'Ctrl+D', action: () => app.duplicate() },
      { label: tx('Frame the selection'), icon: 'frame', keys: 'F', action: () => this.frame(app.selectedIds()) },
      '-',
      { label: app.selection.size > 1 ? tx`Delete ${app.selection.size} nodes` : tx('Delete'), icon: 'trash', keys: tx('Del'), action: () => app.deleteSelection() },
    ]);
  }
}
