// The node graph: cards with a live preview, wires from an output port (right) to an input port
// (left). Drag the background to pan, wheel to zoom, Ctrl/Shift + drag to select several nodes,
// double-click the background (or Tab) to add a node there, drop operators from the palette, drop
// a signal chip from the bottom strip onto a node to link it to that node's first number knob.
import { h } from '../dom.js';

const NODE_W = 196;
const PORT_Y = (i, n) => (n <= 1 ? 64 : 34 + i * (80 / Math.max(1, n - 1)));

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
    this.el.addEventListener('dragover', (e) => e.preventDefault());
    this.el.addEventListener('drop', (e) => this.drop(e));
    this.el.addEventListener('dblclick', (e) => { if (e.target === this.el || e.target === this.world) this.app.quickAdd(e.clientX, e.clientY); });
    this.el.addEventListener('mousemove', (e) => { this.mouse = { x: e.clientX, y: e.clientY }; });
    this.box = h('div.selbox', { hidden: true });
    this.el.append(this.box);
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
      c.el.classList.toggle('err', this.app.engine?.errors.has(n.id));
      c.ins.forEach((p, i) => p.classList.toggle('filled', !!n.inputs[i]));
      const links = Object.entries(n.binds ?? {}).map(([k, b]) => `${k} ← ${b.src}`);
      c.links.textContent = links.length ? `⚡ ${links.join(' · ')}` : '';
    }
    this.wires();
  }

  card(n) {
    const def = this.app.ops[n.op];
    const title = h('b'); const idEl = h('small');
    const canvas = h('canvas', { width: 194, height: 109 });
    const links = h('div.links');
    const el = h('div.node', { dataset: { id: n.id, group: def.group } }, h('div.nh', { dataset: { role: 'move' } }, h('span.dot'), title, idEl), canvas, links);
    const ins = [];
    for (let i = 0; i < def.inputs; i++) {
      const p = h('div.port.in', { title: `Input ${i + 1}`, dataset: { role: 'in', slot: i } });
      p.style.top = `${PORT_Y(i, def.inputs) + 4}px`;
      el.append(p); ins.push(p);
    }
    if (n.op !== 'output') el.append(h('div.port.out', { title: 'Drag to an input', dataset: { role: 'out' } }));
    return { el, op: n.op, inputs: n.inputs.length, title, idEl, canvas, ctx: canvas.getContext('2d'), links, ins };
  }

  portPos(id, kind, slot = 0) {
    const n = this.app.patch.nodes[id]; if (!n) return { x: 0, y: 0 };
    const def = this.app.ops[n.op];
    return kind === 'out' ? { x: n.x + NODE_W, y: n.y + 64 + 7 + 4 } : { x: n.x, y: n.y + PORT_Y(slot, def.inputs) + 11 };
  }

  wires(extra = null) {
    const paths = [];
    const curve = (a, b) => { const dx = Math.max(40, Math.abs(b.x - a.x) * 0.5); return `M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}`; };
    for (const n of Object.values(this.app.patch.nodes)) {
      n.inputs.forEach((from, i) => { if (from && this.app.patch.nodes[from]) paths.push(`<path${n.bypass && i === 0 ? ' class="through"' : ''} d="${curve(this.portPos(from, 'out'), this.portPos(n.id, 'in', i))}"/>`); });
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
    if (!nodeEl) return;
    const id = nodeEl.dataset.id;
    const role = e.target.dataset.role ?? e.target.closest('[data-role]')?.dataset.role;
    if (role === 'out') {
      e.preventDefault();
      this.drag = { kind: 'wire', from: id };
      return;
    }
    if (role === 'in') {
      // grab an existing wire off this input to move it, or just clear it
      const slot = +e.target.dataset.slot; const n = this.app.patch.nodes[id];
      const from = n.inputs[slot];
      if (from) { this.app.edit(() => this.app.api.disconnect({ to: id, slot }), 'Unlink'); this.drag = { kind: 'wire', from }; }
      e.preventDefault();
      return;
    }
    if (e.ctrlKey || e.shiftKey) { this.app.toggleSelect(id); return; }
    if (!this.app.selection.has(id)) this.app.select(id); else this.app.focusNode(id);
    if (role === 'move' || e.target === nodeEl || e.target.tagName === 'CANVAS') {
      this.app.beginLight();
      const group = [...this.app.selection].filter((x) => this.app.patch.nodes[x]).map((x) => ({ id: x, nx: this.app.patch.nodes[x].x, ny: this.app.patch.nodes[x].y }));
      this.drag = { kind: 'node', id, sx: e.clientX, sy: e.clientY, group, moved: false };
    }
  }

  move(e) {
    const d = this.drag; if (!d) return;
    if (d.kind === 'pan') { this.view.x = d.vx + e.clientX - d.sx; this.view.y = d.vy + e.clientY - d.sy; this.apply(); }
    else if (d.kind === 'node') {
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
      const inBox = Object.values(this.app.patch.nodes).filter((n) => n.x + NODE_W > a.x && n.x < b.x && n.y + 140 > a.y && n.y < b.y).map((n) => n.id);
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
      if (nodeEl && nodeEl.dataset.id !== d.from) {
        const to = nodeEl.dataset.id;
        const n = this.app.patch.nodes[to];
        let slot = t.dataset.role === 'in' ? +t.dataset.slot : n.inputs.findIndex((x) => !x);
        if (slot < 0) slot = 0;
        if (n.inputs.length) this.app.edit(() => this.app.api.connect({ from: d.from, to, slot }), 'Link');
      }
      this.wires();
    }
  }

  drop(e) {
    const op = e.dataTransfer.getData('text/relighted-op');
    const sig = e.dataTransfer.getData('text/relighted-signal');
    const at = this.toWorld(e.clientX, e.clientY);
    if (op) this.app.edit(() => this.app.api.add_node({ op, x: at.x - 98, y: at.y - 30 }), 'Add');
    if (sig) {
      const id = e.target.closest?.('.node')?.dataset.id;
      if (!id) return;
      const n = this.app.patch.nodes[id];
      const p = (this.app.ops[n.op].params ?? []).find((x) => ['float', 'int'].includes(x.type) && !n.binds[x.id]);
      if (p) { this.app.edit(() => this.app.api.bind({ id, param: p.id, src: sig, amount: (p.max - p.min) * 0.5 }), 'Link signal'); this.app.select(id); }
    }
  }

  /** The next few cards to refresh (a few per frame so the GPU keeps its time for the show). */
  nextPreviews(n = 4) {
    const ids = [...this.cards.keys()];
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
      const c = this.cards.get(id); if (!c) continue;
      const shown = engine.shown(this.app.patch, id);
      if (shown && engine.texOf(shown)) engine.preview(shown, c.ctx);
      else { c.ctx.fillStyle = '#000'; c.ctx.fillRect(0, 0, c.canvas.width, c.canvas.height); }
    }
  }

  /** Fit the view on some nodes (all when none given). */
  frame(ids = null) {
    const ns = (ids?.length ? ids.map((id) => this.app.patch.nodes[id]).filter(Boolean) : Object.values(this.app.patch.nodes));
    if (!ns.length) return;
    const x0 = Math.min(...ns.map((n) => n.x)) - 40; const y0 = Math.min(...ns.map((n) => n.y)) - 40;
    const x1 = Math.max(...ns.map((n) => n.x + NODE_W)) + 40; const y1 = Math.max(...ns.map((n) => n.y + 150)) + 40;
    const r = this.el.getBoundingClientRect();
    const s = Math.max(0.3, Math.min(1.4, Math.min(r.width / (x1 - x0), r.height / (y1 - y0))));
    this.view = { s, x: (r.width - (x1 - x0) * s) / 2 - x0 * s, y: (r.height - (y1 - y0) * s) / 2 - y0 * s };
    this.apply();
  }
}
