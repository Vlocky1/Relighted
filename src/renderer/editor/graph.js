// The network: image nodes (a live preview) and signal nodes (their numbers, live). Wires go from an
// output port (right) to an input port (left). A signal wire dropped on an image node drives one of
// its knobs: those links are drawn dashed. Click a node: its properties open on the right.
// Drag the background to pan, wheel to zoom, Ctrl/Shift + drag to select several, Tab or double-click
// to add a node there.
import { h } from '../dom.js';
import { FAMILIES } from '../../shared/ops.js';

const NODE_W = 196;
const SIG_W = 176;
const PORT_Y = (i, n) => (n <= 1 ? 64 : 34 + i * (80 / Math.max(1, n - 1)));
const SIG_PORT_Y = (i) => 30 + i * 20;
const COLORS = Object.fromEntries(FAMILIES.map((f) => [f.id, f.color]));
const fmt = (v) => (!Number.isFinite(v) ? '0' : Number.isInteger(v) ? String(v) : Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(3));

export class GraphView {
  /** @param {import('../app.js').App} app */
  constructor(app) {
    this.app = app;
    this.view = { x: 40, y: 40, s: 1 };
    this.cards = new Map();
    this.el = h('div.graph');
    this.world = h('div.world');
    this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.classList.add('wires');
    this.svg.setAttribute('width', '10'); this.svg.setAttribute('height', '10');
    this.world.append(this.svg);
    this.el.append(this.world);
    this.drag = null;
    this.el.addEventListener('mousedown', (e) => this.down(e));
    window.addEventListener('mousemove', (e) => this.move(e));
    window.addEventListener('mouseup', (e) => this.up(e));
    this.el.addEventListener('wheel', (e) => { e.preventDefault(); this.zoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.1 : 1 / 1.1); }, { passive: false });
    this.el.addEventListener('dblclick', (e) => { if (e.target === this.el || e.target === this.world) this.app.quickAdd(e.clientX, e.clientY); });
    this.el.addEventListener('mousemove', (e) => { this.mouse = { x: e.clientX, y: e.clientY }; });
    this.box = h('div.selbox', { hidden: true });
    this.hint = h('div.graph-hint', {}, h('b', {}, 'Tab'), ' add a node · click a node to tune it · drag from a right dot to a left dot to wire');
    this.el.append(this.box, this.hint);
    this.apply();
  }

  apply() { this.world.style.transform = `translate(${this.view.x}px, ${this.view.y}px) scale(${this.view.s})`; }

  zoomAt(cx, cy, k) {
    const r = this.el.getBoundingClientRect();
    const s = Math.max(0.3, Math.min(2, this.view.s * k));
    const px = cx - r.left; const py = cy - r.top;
    this.view.x = px - (px - this.view.x) * (s / this.view.s);
    this.view.y = py - (py - this.view.y) * (s / this.view.s);
    this.view.s = s; this.apply();
  }

  /** Screen point → world coordinates. */
  toWorld(cx, cy) {
    const r = this.el.getBoundingClientRect();
    return { x: (cx - r.left - this.view.x) / this.view.s, y: (cy - r.top - this.view.y) / this.view.s };
  }

  centre() { const r = this.el.getBoundingClientRect(); return this.toWorld(r.left + r.width / 2 - 100, r.top + r.height / 2 - 70); }

  isSig(n) { return this.app.ops[n?.op]?.kind === 'signal'; }
  widthOf(n) { return this.isSig(n) ? SIG_W : NODE_W; }
  heightOf(n) { const c = this.cards.get(n.id); return c?.el.offsetHeight || (this.isSig(n) ? 90 : 152); }

  /** Rebuild cards for the current patch (keeps existing ones). */
  render() {
    const { patch, ops } = this.app;
    for (const [id, c] of this.cards) if (!patch.nodes[id]) { c.el.remove(); this.cards.delete(id); }
    for (const n of Object.values(patch.nodes)) {
      let c = this.cards.get(n.id);
      if (!c || c.op !== n.op || c.inputs !== n.inputs.length) { c?.el.remove(); c = this.card(n); this.cards.set(n.id, c); this.world.append(c.el); }
      c.el.style.left = `${n.x}px`; c.el.style.top = `${n.y}px`;
      c.title.textContent = n.label || ops[n.op].label;
      c.idEl.textContent = n.id;
      c.el.classList.toggle('sel', this.app.selected === n.id);
      c.el.classList.toggle('multi', this.app.selection.has(n.id) && this.app.selected !== n.id);
      c.el.classList.toggle('bypass', !!n.bypass);
      c.el.classList.toggle('out-node', patch.output === n.id);
      c.el.classList.toggle('err', !!this.app.engine?.errors.has(n.id));
      c.ins.forEach((p, i) => p.classList.toggle('filled', !!n.inputs[i]));
      if (c.links) {
        const links = Object.keys(n.binds ?? {});
        c.links.textContent = links.length ? `⚡ ${links.map((k) => ops[n.op].params.find((p) => p.id === k)?.label ?? k).join(' · ')}` : '';
      }
    }
    this.hint.hidden = Object.keys(patch.nodes).length > 3;
    this.wires();
  }

  card(n) {
    const def = this.app.ops[n.op];
    const sig = def.kind === 'signal';
    const title = h('b'); const idEl = h('small');
    const color = COLORS[def.group] ?? '#888';
    const head = h('div.nh', { dataset: { role: 'move' } }, h('span.dot', { style: { background: color } }), title, idEl);
    const el = h(`div.node${sig ? '.sig-node' : ''}`, { dataset: { id: n.id, group: def.group } }, head);
    el.style.setProperty('--fam', color);
    const c = { el, op: n.op, inputs: n.inputs.length, title, idEl, ins: [], sig };
    if (sig) {
      c.body = h('div.chans');
      el.append(c.body);
      c.rows = new Map();
    } else {
      c.canvas = h('canvas', { width: 194, height: 109 });
      c.ctx = c.canvas.getContext('2d');
      c.links = h('div.links');
      el.append(c.canvas, c.links);
    }
    for (let i = 0; i < def.inputs; i++) {
      const p = h('div.port.in', { title: sig ? `Input ${'ABCD'[i]}` : `Input ${i + 1}`, dataset: { role: 'in', slot: i } });
      p.style.top = `${(sig ? SIG_PORT_Y(i) : PORT_Y(i, def.inputs)) + 4}px`;
      if (sig && def.inputs > 1) p.append(h('span', {}, 'ABCD'[i]));
      el.append(p); c.ins.push(p);
    }
    if (n.op !== 'output') {
      const out = h('div.port.out', { title: sig ? 'Drag to a signal input, or onto an image node to drive one of its knobs' : 'Drag to an input', dataset: { role: 'out' } });
      if (sig) out.style.top = `${SIG_PORT_Y(0) + 4}px`;
      el.append(out);
    }
    return c;
  }

  portPos(id, kind, slot = 0) {
    const n = this.app.patch.nodes[id]; if (!n) return { x: 0, y: 0 };
    const def = this.app.ops[n.op];
    if (this.isSig(n)) return kind === 'out' ? { x: n.x + SIG_W, y: n.y + SIG_PORT_Y(0) + 11 } : { x: n.x, y: n.y + SIG_PORT_Y(slot) + 11 };
    return kind === 'out' ? { x: n.x + NODE_W, y: n.y + 64 + 7 + 4 } : { x: n.x, y: n.y + PORT_Y(slot, def.inputs) + 11 };
  }

  wires(extra = null) {
    const paths = [];
    const curve = (a, b) => { const dx = Math.max(40, Math.abs(b.x - a.x) * 0.5); return `M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}`; };
    const nodes = this.app.patch.nodes;
    for (const n of Object.values(nodes)) {
      const sig = this.isSig(n);
      n.inputs.forEach((from, i) => { if (from && nodes[from]) paths.push(`<path class="${sig ? 'sigwire' : ''}${n.bypass && i === 0 ? ' through' : ''}" d="${curve(this.portPos(from, 'out'), this.portPos(n.id, 'in', i))}"/>`); });
      // signal → knob links: dashed, into the top of the node
      const seen = new Set();
      for (const b of Object.values(n.binds ?? {})) {
        const m = /^op\.([a-z][a-z0-9_]*)\./.exec(b?.src ?? '');
        if (!m || !nodes[m[1]] || seen.has(m[1])) continue;
        seen.add(m[1]);
        paths.push(`<path class="bindwire" d="${curve(this.portPos(m[1], 'out'), { x: n.x + 14, y: n.y + 12 })}"/>`);
      }
    }
    if (extra) paths.push(`<path class="live" d="${curve(extra.a, extra.b)}"/>`);
    this.svg.innerHTML = paths.join('');
  }

  down(e) {
    const bg = e.target === this.el || e.target === this.world;
    if (e.button === 0 && bg && (e.ctrlKey || e.shiftKey)) {
      const r = this.el.getBoundingClientRect();
      this.drag = { kind: 'box', sx: e.clientX, sy: e.clientY, r, add: new Set(this.app.selection) };
      return;
    }
    if (e.button === 1 || (e.button === 0 && bg)) {
      this.drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, vx: this.view.x, vy: this.view.y };
      this.el.classList.add('panning');
      if (e.button === 0) this.app.select(null);
      return;
    }
    const nodeEl = e.target.closest('.node');
    if (!nodeEl || e.button !== 0) return;
    const id = nodeEl.dataset.id;
    const port = e.target.closest('[data-role]');
    const role = port?.dataset.role;
    if (role === 'out') {
      e.preventDefault();
      this.drag = { kind: 'wire', from: id };
      return;
    }
    if (role === 'in') {
      // grab an existing wire off this input to move it
      const slot = +port.dataset.slot; const n = this.app.patch.nodes[id];
      const from = n.inputs[slot];
      if (from) { this.app.edit(() => this.app.api.disconnect({ to: id, slot }), 'Unlink'); this.drag = { kind: 'wire', from }; }
      e.preventDefault();
      return;
    }
    if (e.ctrlKey || e.shiftKey) { this.app.toggleSelect(id); return; }
    if (!this.app.selection.has(id)) this.app.select(id); else this.app.focusNode(id);
    this.app.beginLight();
    const group = [...this.app.selection].filter((x) => this.app.patch.nodes[x]).map((x) => ({ id: x, nx: this.app.patch.nodes[x].x, ny: this.app.patch.nodes[x].y }));
    this.drag = { kind: 'node', id, sx: e.clientX, sy: e.clientY, group, moved: false };
  }

  move(e) {
    const d = this.drag; if (!d) return;
    if (d.kind === 'pan') { this.view.x = d.vx + e.clientX - d.sx; this.view.y = d.vy + e.clientY - d.sy; this.apply(); }
    else if (d.kind === 'node') {
      // a click is not a move: 4 px before the node follows
      if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 4) return;
      const dx = (e.clientX - d.sx) / this.view.s; const dy = (e.clientY - d.sy) / this.view.s;
      for (const g of d.group) {
        const n = this.app.patch.nodes[g.id]; if (!n) continue;
        n.x = Math.round(g.nx + dx); n.y = Math.round(g.ny + dy);
        const c = this.cards.get(g.id); if (c) { c.el.style.left = `${n.x}px`; c.el.style.top = `${n.y}px`; }
      }
      d.moved = true;
      this.wires();
    } else if (d.kind === 'box') {
      const x0 = Math.min(d.sx, e.clientX); const y0 = Math.min(d.sy, e.clientY);
      const x1 = Math.max(d.sx, e.clientX); const y1 = Math.max(d.sy, e.clientY);
      Object.assign(this.box.style, { left: `${x0 - d.r.left}px`, top: `${y0 - d.r.top}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` });
      this.box.hidden = false;
      const a = this.toWorld(x0, y0); const b = this.toWorld(x1, y1);
      const inBox = Object.values(this.app.patch.nodes).filter((n) => n.x + this.widthOf(n) > a.x && n.x < b.x && n.y + this.heightOf(n) > a.y && n.y < b.y).map((n) => n.id);
      this.app.setSelection([...new Set([...d.add, ...inBox])]);
    } else if (d.kind === 'wire') this.wires({ a: this.portPos(d.from, 'out'), b: this.toWorld(e.clientX, e.clientY) });
  }

  up(e) {
    const d = this.drag; this.drag = null;
    this.el.classList.remove('panning');
    if (!d) return;
    if (d.kind === 'box') { this.box.hidden = true; return; }
    if (d.kind === 'node') { this.app.commitLight(); if (d.moved) this.app.changed('Move', { keepPanel: true }); }
    if (d.kind === 'wire') {
      const t = document.elementFromPoint(e.clientX, e.clientY);
      const nodeEl = t?.closest?.('.node');
      if (nodeEl && nodeEl.dataset.id !== d.from) this.dropWire(d.from, nodeEl.dataset.id, t.closest('[data-role=in]'), e.clientX, e.clientY);
      this.wires();
    }
  }

  /** A wire let go on a node: into an input, or (signal onto an image node) onto one of its knobs. */
  dropWire(from, to, port, cx, cy) {
    const n = this.app.patch.nodes[to];
    if (this.isSig(this.app.patch.nodes[from]) && !this.isSig(n)) { this.app.panels.bindMenu(from, to, cx, cy); return; }
    let slot = port ? +port.dataset.slot : n.inputs.findIndex((x) => !x);
    if (slot < 0) slot = 0;
    if (n.inputs.length) this.app.edit(() => this.app.api.connect({ from, to, slot }), 'Link');
  }

  /** The next few image cards to refresh (a few per frame so the GPU keeps its time for the show). */
  nextPreviews(n = 4) {
    const ids = [...this.cards.entries()].filter(([, c]) => !c.sig).map(([id]) => id);
    if (!ids.length) return [];
    this.pi = (this.pi ?? 0) % ids.length;
    const out = [];
    for (let k = 0; k < Math.min(n, ids.length); k++) out.push(ids[(this.pi + k) % ids.length]);
    this.pi += out.length;
    return out;
  }

  /** Draw those cards' previews (a bypassed node shows what passes through it). */
  previews(engine, ids) {
    for (const id of ids) {
      const c = this.cards.get(id); if (!c?.ctx) continue;
      const shown = engine.shown(this.app.patch, id);
      if (shown && engine.texOf(shown)) engine.preview(shown, c.ctx);
      else { c.ctx.fillStyle = '#000'; c.ctx.fillRect(0, 0, c.canvas.width, c.canvas.height); }
    }
  }

  /** Signal cards: each channel with its value and a bar (bits as lamps). `outs` from evalSignals. */
  signalValues(outs) {
    for (const [id, c] of this.cards) {
      if (!c.sig) continue;
      const ch = outs[id] ?? [];
      const key = ch.map(([k]) => k).join(',');
      if (key !== c.key) {
        c.key = key; c.rows.clear();
        const plain = ch.filter(([k]) => !/^bit\d+$/.test(k));
        const bits = ch.filter(([k]) => /^bit\d+$/.test(k));
        const rows = [];
        for (const [k] of plain.slice(0, 8)) {
          const v = h('em'); const bar = h('i');
          rows.push(h('div.chan', {}, h('span', {}, k), h('div.cbar', {}, bar), v));
          c.rows.set(k, { v, bar });
        }
        if (plain.length > 8) rows.push(h('div.chan.more', {}, `+ ${plain.length - 8} more`));
        if (bits.length) {
          rows.push(h('div.bits', { title: 'Bits, highest on the left' }, ...bits.slice().reverse().map(([k]) => {
            const l = h('i', {}, k.slice(3)); c.rows.set(k, { lamp: l }); return l;
          })));
        }
        c.body.replaceChildren(...rows);
      }
      for (const [k, v] of ch) {
        const r = c.rows.get(k); if (!r) continue;
        if (r.lamp) { r.lamp.classList.toggle('on', v > 0.5); continue; }
        r.v.textContent = fmt(v);
        const a = Math.abs(v); const norm = a <= 1 ? a : a <= 127 ? a / 127 : 1;
        r.bar.style.width = `${norm * 100}%`;
      }
    }
  }

  /** Fit the view on some nodes (all when none given). */
  frame(ids = null) {
    const ns = (ids?.length ? ids.map((id) => this.app.patch.nodes[id]).filter(Boolean) : Object.values(this.app.patch.nodes));
    if (!ns.length) return;
    const x0 = Math.min(...ns.map((n) => n.x)) - 40; const y0 = Math.min(...ns.map((n) => n.y)) - 40;
    const x1 = Math.max(...ns.map((n) => n.x + this.widthOf(n))) + 40; const y1 = Math.max(...ns.map((n) => n.y + this.heightOf(n))) + 40;
    const r = this.el.getBoundingClientRect();
    const s = Math.max(0.3, Math.min(1.4, Math.min(r.width / (x1 - x0), r.height / (y1 - y0))));
    this.view = { s, x: (r.width - (x1 - x0) * s) / 2 - x0 * s, y: (r.height - (y1 - y0) * s) / 2 - y0 * s };
    this.apply();
  }
}
