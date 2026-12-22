// The editor's windows and menus: AI (a shader, a whole patch, an image), the Add menu (Tab), the menu of
// a signal wire dropped on an image node, the patch's own signals.
import { fill, h, help, modal, put, slider, toast } from '../dom.js';
import { icon } from '../icons.js';
import { famColor, familyOf } from '../families.js';
import { signalLabel } from './inspector.js';
import { openSettings } from './settings.js';
import { shaderPrompt, patchPrompt, parseJsonAnswer } from '../../shared/ai-prompts.js';
import { OPS, FAMILIES } from '../../shared/ops.js';
import { SIGNAL_KINDS } from '../../shared/patch.js';
import { signalCatalogue } from '../../shared/signals.js';
import { errText, tx } from '../../shared/i18n.js';

/** For searching: small letters, no accents. */
export const plain = (s) => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Keep a small window inside the page, near a point. */
function putNear(box, cx, cy) {
  document.body.append(box);
  box.style.left = `${Math.max(8, Math.min(cx, innerWidth - box.offsetWidth - 8))}px`;
  box.style.top = `${Math.max(8, Math.min(cy, innerHeight - box.offsetHeight - 8))}px`;
}

export class Panels {
  constructor(app) { this.app = app; }

  settings(page) { return openSettings(this.app, page); }
  help() { return this.settings('keyboard'); }

  // ------------------------------------------------------------------ AI
  async needKey() {
    const s = await window.rl.ai.status();
    if (s.hasKey) return true;
    toast(tx('Add your Gemini key first'), { bad: true });
    this.settings('ai');
    return false;
  }

  /** Ask Gemini for a shader; compile it; on error send the error back to get it fixed (twice at most). */
  async makeShader(description, previous = null) {
    let ans = parseJsonAnswer(await window.rl.ai.ask(shaderPrompt(description, { previous }))); let bad = null;
    for (let i = 0; i < 3; i++) {
      bad = await this.app.engine.check('shader', String(ans.code ?? ''));
      if (!bad) return ans;
      if (i < 2) ans = parseJsonAnswer(await window.rl.ai.ask(shaderPrompt(description, { previous: ans.code, error: bad })));
    }
    throw new Error(`The AI shader does not compile:\n${bad}`);
  }

  ai(tab = 'shader') {
    const { app } = this;
    const desc = h('textarea.text', { rows: 4, dataset: { focus: '' }, placeholder: tx('e.g. "liquid chrome rings that burst on every kick, purple and gold"') });
    const kind = h('select', {}, [['shader', tx('A new shader node')], ['patch', tx('A whole patch (replaces this one, Undo brings it back)')], ['edit', tx('Change this patch')], ['image', tx('An image for the library')]].map(([v, l]) => h('option', { value: v, selected: v === tab }, l)));
    const status = h('p.ai-status', { hidden: true });
    const say = (text, bad = false) => { status.hidden = !text; status.classList.toggle('bad', bad); put(status, text); };
    const m = modal(tx('Create with AI'), h('div.ai-make', {},
      h('div.form-grid', {}, h('label', {}, tx('Make')), kind), desc, status,
      help(tx('Uses your own Gemini key. Only your description is sent (and the patch, for "Change this patch").'), tx('Prefer your own agent? Preferences > AI agent links Relighted to Claude Code: it builds patches and shaders live.'))), [
      { label: tx('Create'), primary: true, run: async () => {
        const d = desc.value.trim();
        if (!d) { toast(tx('Describe what you want')); return false; }
        if (!(await this.needKey())) return false;
        m.box.classList.add('busy'); say(tx('Asking Gemini…'));
        try {
          if (kind.value === 'shader') {
            const ans = await this.makeShader(d);
            app.edit(() => {
              const at = app.graph.centre();
              const id = app.api.write_shader({ code: ans.code, x: at.x, y: at.y }).id;
              app.patch.nodes[id].label = String(ans.name ?? '').slice(0, 40) || undefined;
              for (const l of Array.isArray(ans.links) ? ans.links.slice(0, 4) : []) { try { app.api.bind({ id, param: String(l.param), src: String(l.src), amount: +l.amount || 0.5, smooth: 0.3 }); } catch { /* skip */ } }
              app.select(id);
            }, 'AI shader');
            toast(tx`✦ ${ans.name ?? 'Shader'} added: wire it to the output`);
          } else if (kind.value === 'image') {
            say(tx('Gemini is drawing…'));
            const name = await window.rl.ai.image(d, d.slice(0, 30));
            app.edit(() => { const at = app.graph.centre(); app.select(app.api.add_node({ op: 'image', x: at.x, y: at.y, params: { file: name } }).id); }, 'AI image');
            toast(tx('✦ Image added to the library and to the patch'));
          } else {
            const ans = parseJsonAnswer(await window.rl.ai.ask(patchPrompt(d, kind.value === 'edit' ? app.patch : null)));
            app.edit(() => app.api.new_patch({ patch: ans }), 'AI patch');
            toast(tx`✦ ${app.patch.name}: ${Object.keys(app.patch.nodes).length} nodes`);
          }
        } catch (err) { say(errText(err), true); m.box.classList.remove('busy'); return false; }
        return true;
      } },
    ], { cls: 'ai-dialog' });
    return m;
  }

  aiShader(id) {
    const n = this.app.patch.nodes[id];
    const desc = h('textarea.text', { rows: 3, dataset: { focus: '' }, placeholder: tx('What should change? e.g. "slower, add a glow, make knob A the zoom"') });
    const status = h('p.ai-status', { hidden: true });
    const say = (text, bad = false) => { status.hidden = !text; status.classList.toggle('bad', bad); put(status, text); };
    const m = modal(tx('Change this shader'), h('div.ai-make', {}, desc, status), [{ label: tx('Change'), primary: true, run: async () => {
      if (!desc.value.trim() || !(await this.needKey())) return false;
      m.box.classList.add('busy'); say(tx('Asking Gemini…'));
      try {
        const ans = await this.makeShader(desc.value.trim(), n.code);
        if (!this.app.patch.nodes[id]) throw new Error(`No node "${id}"`);
        this.app.edit(() => this.app.api.write_shader({ id, code: ans.code }), 'AI shader');
        return true;
      } catch (err) { say(errText(err), true); m.box.classList.remove('busy'); return false; }
    } }], { cls: 'ai-dialog' });
    return m;
  }

  // ------------------------------------------------------------------ the Add menu
  closeMenu() { this.menuOff?.(); }

  /** A small window near the mouse: a click elsewhere or Esc closes it. */
  float(box, cx, cy) {
    this.closeMenu();
    const outside = (e) => { if (!box.contains(e.target)) close(); };
    const close = () => { box.remove(); window.removeEventListener('pointerdown', outside, true); if (this.menuOff === close) this.menuOff = null; };
    this.menuOff = close;
    putNear(box, cx, cy);
    window.addEventListener('pointerdown', outside, true);
    return close;
  }

  /**
   * Tab / double-click: the Add menu where the mouse is. Families as tabs on top (← → or Tab to
   * switch), the operators of the family below; typing searches every family. Enter adds.
   */
  quickAdd(cx, cy, done, family = null) {
    // found by its name in both languages, whatever the accents
    const all = Object.entries(OPS).map(([id, d]) => ({ id, d, name: plain(tx(d.label)), text: plain(`${id} ${d.label} ${tx(d.label)} ${familyOf(d.group).label} ${tx(familyOf(d.group).label)} ${d.help ?? ''} ${d.help ? tx(d.help) : ''}`) }));
    let current = family ?? (FAMILIES.some((f) => f.id === this.lastFam) ? this.lastFam : FAMILIES[0].id);
    let hits = []; let at = 0;
    const input = h('input.text', { type: 'text', spellcheck: false, placeholder: tx('Search every family…') });
    const tabs = h('div.tm-fams'); const grid = h('div.tm-grid'); const info = h('div.tm-info');
    const box = h('div.tab-menu', { role: 'dialog' }, h('div.tm-search', {}, icon('search'), input), tabs, grid, info);
    const close = this.float(box, cx, cy);
    const pick = (id) => { this.lastFam = OPS[id].group; close(); done(id); };
    const describe = (o) => {
      if (!o) { info.replaceChildren(); return; }
      const ins = !o.d.inputs ? tx('no input') : o.d.inputs === 1 ? tx('1 input') : tx`${o.d.inputs} inputs`;
      info.replaceChildren(...[h('b', { style: { color: famColor(o.d.group) } }, tx(o.d.label)), h('span', {}, ` · ${tx(familyOf(o.d.group).label)} · ${ins}`), o.d.help ? h('p', {}, tx(o.d.help)) : null].filter(Boolean));
    };
    const paint = () => {
      const t = plain(input.value.trim());
      tabs.replaceChildren(...FAMILIES.map((f) => h(`button${!t && f.id === current ? '.on' : ''}`, { title: tx(f.hint), style: { '--fam': famColor(f.id) }, onpointerdown: (e) => { e.preventDefault(); current = f.id; input.value = ''; at = 0; paint(); input.focus(); } }, tx(f.label))));
      hits = t ? all.filter((o) => t.split(/\s+/).every((w) => o.text.includes(w))) : all.filter((o) => o.d.group === current);
      if (t) { const first = (o) => o.id.startsWith(t) || o.name.startsWith(t) || plain(o.d.label).startsWith(t); hits.sort((a, b) => first(b) - first(a)); }
      at = Math.min(at, Math.max(0, hits.length - 1));
      grid.replaceChildren(...(hits.length ? hits.map((o, i) => h(`button${i === at ? '.on' : ''}`, { style: { '--fam': famColor(o.d.group) }, onpointerenter: () => describe(o), onpointerdown: (e) => { if (e.button) return; e.preventDefault(); pick(o.id); } }, h('span', {}, tx(o.d.label)), t ? h('small', {}, tx(familyOf(o.d.group).label)) : null))
        : [h('p.hint', {}, tx('Nothing by that name.'))]));
      grid.querySelector('button.on')?.scrollIntoView({ block: 'nearest' });
      describe(hits[at]);
    };
    const cols = () => getComputedStyle(grid).gridTemplateColumns.split(' ').length;
    input.addEventListener('input', () => { at = 0; paint(); });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      const t = input.value.trim();
      const shift = (k) => { const i = FAMILIES.findIndex((f) => f.id === current); current = FAMILIES[(i + k + FAMILIES.length) % FAMILIES.length].id; at = 0; paint(); };
      const go = (k) => { e.preventDefault(); at = Math.max(0, Math.min(hits.length - 1, at + k)); paint(); };
      if (e.key === 'Escape') close();
      else if (e.key === 'Tab') { e.preventDefault(); input.value = ''; shift(e.shiftKey ? -1 : 1); }
      else if (e.key === 'ArrowRight' && !t) go(1);
      else if (e.key === 'ArrowLeft' && !t) go(-1);
      else if (e.key === 'ArrowDown') go(cols());
      else if (e.key === 'ArrowUp') go(-cols());
      else if (e.key === 'PageDown') { e.preventDefault(); shift(1); }
      else if (e.key === 'PageUp') { e.preventDefault(); shift(-1); }
      else if (e.key === 'Enter' && hits[at]) { e.preventDefault(); pick(hits[at].id); }
    });
    paint(); input.focus({ preventScroll: true });
    putNear(box, cx, cy);
    return box;
  }

  /** A signal wire let go on an image node: pick the knob it drives (and the channel). */
  bindMenu(from, to, cx, cy) {
    const { app } = this;
    const n = app.patch.nodes[to]; const src = app.patch.nodes[from];
    const knobs = (OPS[n.op].params ?? []).filter((p) => p.type === 'float' || p.type === 'int');
    if (!knobs.length) { toast(tx`${tx(OPS[n.op].label)} has no knob a signal can move`, { bad: true }); return null; }
    const chans = app.channelsOf(from);
    let ch = chans[0] ?? 'value';
    const pick = (p) => {
      close();
      const base = n.params[p.id];
      const scale = src.op === 'midiin' && ch === 'value' ? (src.params.type === 'pitch' ? 16383 : 127) : 1;
      app.edit(() => app.api.bind({ id: to, param: p.id, src: `op.${from}.${ch}`, amount: (p.max - p.min) / scale, offset: p.min - base, smooth: 0 }), 'Link signal');
      app.select(to);
      toast(tx`${tx(p.label)} follows ${from} › ${ch}`);
    };
    const box = h('div.tab-menu.bind-menu', { role: 'dialog', tabIndex: -1, onkeydown: (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } } },
      h('div.tm-title', {}, h('b', {}, src.label || tx(OPS[src.op].label)), ' → ', h('b', {}, n.label || tx(OPS[n.op].label))),
      chans.length > 1 ? h('div.form-grid', {}, h('label', {}, tx('Channel')), h('select', { onchange: (e) => { ch = e.target.value; } }, chans.map((c) => h('option', { value: c, selected: c === ch }, c)))) : null,
      h('p.hint', {}, src.op === 'midiin' ? tx('Moves this knob from its min (MIDI 0) to its max (MIDI 127). Tune it with ⚡ in the properties.') : tx('Moves this knob from its min (signal 0) to its max (signal 1). Tune it with ⚡ in the properties.')),
      h('div.tm-list', {}, knobs.map((p) => h('button', { onpointerdown: (e) => { if (e.button) return; e.preventDefault(); pick(p); } }, h('span', {}, tx(p.label)), n.binds?.[p.id] ? h('small', {}, `⚡ ${n.binds[p.id].src}`) : null))));
    const close = this.float(box, cx, cy);
    box.focus({ preventScroll: true });
    return box;
  }

  // ------------------------------------------------------------------ the patch's own signals
  /** Your own signals: make, tune, remove. They are saved with the patch. */
  signals(editName = null) {
    const { app } = this; let bars = [];
    const known = () => new Map([...signalCatalogue(4, app.patch.signals).map((k) => [k.key, signalLabel(k)]), ...[...app.signals.seenCtl].map((k) => [k, ''])]);
    const srcSel = (value, onPick) => {
      const ks = known(); if (value && !ks.has(value)) ks.set(value, '');
      return h('select', { onchange: (e) => onPick(e.target.value) }, [...ks].map(([k, l]) => h('option', { value: k, selected: k === value }, l ? `${k} · ${l}` : k)));
    };
    const body = h('div.sigedit');
    const row = (label, ctl) => [h('label', {}, label), ctl];
    const num = (label, value, min, max, step, onSet) => row(label, h('input.num', { type: 'number', value, min, max, step, onchange: (e) => { if (Number.isFinite(e.target.valueAsNumber)) onSet(e.target.valueAsNumber); } }));
    const pick = (label, value, options, onSet) => row(label, h('select', { onchange: (e) => onSet(e.target.value) }, options.map((x) => h('option', { value: x, selected: x === value }, tx(x)))));
    const card = (c) => {
      const set = (k, v) => app.edit(() => app.api.set_signal({ ...app.patch.signals.find((x) => x.name === c.name), [k]: v }), 'Signal');
      const fields = {
        slider: () => row(tx('Value'), slider({ min: 0, max: 1, step: 0.001, value: c.value, onpointerdown: () => app.beginLight(), oninput: (e) => { app.beginLight(); const mine = app.patch.signals.find((x) => x.name === c.name); if (mine) mine.value = +e.target.value; app.changed('Slider', { only: 'params' }); }, onchange: () => app.commitLight() })),
        lfo: () => [pick(tx('Shape'), c.shape, ['sine', 'triangle', 'saw', 'square', 'random'], (v) => set('shape', v)), num(tx('Beats per cycle'), c.beats, 0.125, 64, 0.125, (v) => set('beats', v)), num(tx('Phase (0–1)'), c.phase, 0, 1, 0.05, (v) => set('phase', v))],
        random: () => [num(tx('New value every … beats'), c.beats, 0.25, 64, 0.25, (v) => set('beats', v)), num(tx('Glide (0–0.99)'), c.smooth, 0, 0.99, 0.05, (v) => set('smooth', v))],
        counter: () => [num(tx('Step every … beats'), c.beats, 0.25, 64, 0.25, (v) => set('beats', v)), num(tx('Steps'), c.steps, 2, 64, 1, (v) => set('steps', v))],
        envelope: () => [row(tx('Follows'), srcSel(c.src, (v) => set('src', v))), num(tx('Rise (s)'), c.attack, 0, 5, 0.01, (v) => set('attack', v)), num(tx('Fall (s)'), c.release, 0, 10, 0.05, (v) => set('release', v)), num(tx('Gain'), c.gain, 0, 10, 0.1, (v) => set('gain', v))],
        trigger: () => [row(tx('Watches'), srcSel(c.src, (v) => set('src', v))), num(tx('Fires above'), c.threshold, 0, 1, 0.05, (v) => set('threshold', v)), num(tx('Fade (s)'), c.release, 0.01, 10, 0.05, (v) => set('release', v))],
        toggle: () => row(tx('Each press of'), srcSel(c.src, (v) => set('src', v))),
        math: () => [row('A', srcSel(c.a, (v) => set('a', v))), pick(tx('Do'), c.op, ['add', 'subtract', 'multiply', 'max', 'min', 'average', 'difference'], (v) => set('op', v)), row('B', srcSel(c.b, (v) => set('b', v))), num(tx('Gain'), c.gain, 0, 10, 0.1, (v) => set('gain', v))],
      }[c.kind]?.() ?? [];
      const bar = h('i');
      bars.push({ bar, key: `my.${c.name}` });
      return h('details.sigcard', { open: c.name === editName, ontoggle: (e) => { if (e.target.open) editName = c.name; } },
        h('summary', {}, h('b', {}, `my.${c.name}`), h('span.hint', {}, tx(SIGNAL_KINDS[c.kind])), h('div.cbar', {}, bar),
          h('button.ghost', { title: tx('Remove'), onclick: (e) => { e.preventDefault(); app.edit(() => app.api.remove_signal({ name: c.name }), 'Remove signal'); paint(); } }, icon('trash'))),
        h('div.form-grid', {}, fields));
    };
    const paint = () => {
      bars = [];
      const list = app.patch.signals ?? [];
      body.replaceChildren(...(list.length ? list.map(card) : [h('p.hint', {}, tx('No signal of your own yet. They appear in every ⚡ menu as my.<name>.'))]));
      app.engine.show({ keys: bars.map((b) => b.key) });
    };
    const name = h('input.text', { type: 'text', placeholder: tx('name (a-z, 0-9, _)') });
    const kind = h('select', {}, Object.entries(SIGNAL_KINDS).map(([k, l]) => h('option', { value: k }, tx(l))));
    const add = () => {
      const made = name.value.trim().toLowerCase() || `${kind.value}${(app.patch.signals?.length ?? 0) + 1}`;
      if (app.edit(() => app.api.set_signal({ name: made, kind: kind.value }), 'New signal')) { editName = made; name.value = ''; paint(); }
    };
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
    const off = app.watch((s) => { for (const b of bars) fill(b.bar, Math.abs(s.keys?.[b.key] ?? 0)); });
    paint();
    return modal(tx('Your signals'), h('div', {}, h('p.hint', {}, tx('Build movement from the beat, the stems or your controller, then link any knob to it with ⚡.')),
      h('div.frow.sig-add', {}, name, kind, h('button.dbtn.primary', { onclick: add }, tx('Add'))), body), [], { cls: 'wide', onClose: () => { off(); app.engine.show({ keys: [] }); } });
  }
}
