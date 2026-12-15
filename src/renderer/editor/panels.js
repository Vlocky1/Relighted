// Dialogs: AI (shader / whole patch / image), patches (presets, saved, files), settings (output screen,
// resolution, sound input, Gemini key, Claude Code link, licence).
import { h, toast, modal } from '../dom.js';
import { PRESETS } from '../../shared/presets.js';
import { shaderPrompt, patchPrompt, parseJsonAnswer } from '../../shared/ai-prompts.js';
import { OPS, FAMILIES } from '../../shared/ops.js';
import { SIGNAL_KINDS } from '../../shared/patch.js';
import { signalCatalogue } from '../../shared/signals.js';

export class Panels {
  constructor(app) { this.app = app; }

  async needKey() {
    const s = await window.rl.ai.status();
    if (s.hasKey) return true;
    toast('Add your Gemini API key first (Settings › AI)', { bad: true });
    this.settings('ai');
    return false;
  }

  /** Ask Gemini for a shader; compile it; on error send the error back once to get it fixed. */
  async makeShader(description, previous = null) {
    let ans = parseJsonAnswer(await window.rl.ai.ask(shaderPrompt(description, { previous })));
    for (let i = 0; i < 2; i++) {
      const err = this.app.engine.check('shader', String(ans.code ?? ''));
      if (!err) return ans;
      ans = parseJsonAnswer(await window.rl.ai.ask(shaderPrompt(description, { previous: ans.code, error: err })));
    }
    const err = this.app.engine.check('shader', String(ans.code ?? ''));
    if (err) throw new Error(`The AI shader does not compile:\n${err}`);
    return ans;
  }

  ai(tab = 'shader') {
    const desc = h('textarea', { rows: 4, placeholder: 'e.g. "liquid chrome rings that burst on every kick, purple and gold"' });
    const kind = h('select', {}, h('option', { value: 'shader', selected: tab === 'shader' }, 'A new shader node'), h('option', { value: 'patch', selected: tab === 'patch' }, 'A whole patch (replaces this one, Undo brings it back)'), h('option', { value: 'edit', selected: tab === 'edit' }, 'Change this patch'), h('option', { value: 'image', selected: tab === 'image' }, 'An image for the library'));
    const status = h('p.hint', {}, 'Uses your Gemini API key. Only your description (and the patch for "Change") is sent.');
    const m = modal('✦ Create with AI', h('div', {}, h('div.row', {}, h('label', {}, 'Make'), kind), desc, status,
      h('p.hint', {}, 'Prefer your own agent? Settings › Claude Code links Relighted to Claude Code: it can build patches and shaders live.')), [
      { label: 'Create', primary: true, run: async () => {
        const d = desc.value.trim();
        if (!d) { toast('Describe what you want'); return false; }
        if (!(await this.needKey())) return false;
        m.box.classList.add('busy'); status.textContent = 'Asking Gemini…';
        try {
          if (kind.value === 'shader') {
            const ans = await this.makeShader(d);
            this.app.edit(() => {
              const at = this.app.graph.centre();
              const id = this.app.api.write_shader({ code: ans.code, x: at.x, y: at.y }).id;
              this.app.patch.nodes[id].label = String(ans.name ?? '').slice(0, 40) || undefined;
              for (const l of Array.isArray(ans.links) ? ans.links.slice(0, 4) : []) { try { this.app.api.bind({ id, param: String(l.param), src: String(l.src), amount: +l.amount || 0.5, smooth: 0.3 }); } catch { /* skip */ } }
              this.app.select(id);
            }, 'AI shader');
            toast(`✦ ${ans.name ?? 'Shader'} added — wire it to the output`);
          } else if (kind.value === 'image') {
            status.textContent = 'Gemini is drawing…';
            const name = await window.rl.ai.image(d, d.slice(0, 30));
            this.app.edit(() => { const at = this.app.graph.centre(); this.app.select(this.app.api.add_node({ op: 'image', x: at.x, y: at.y, params: { file: name } }).id); }, 'AI image');
            toast('✦ Image added to the library and the patch');
          } else {
            const ans = parseJsonAnswer(await window.rl.ai.ask(patchPrompt(d, kind.value === 'edit' ? this.app.patch : null)));
            this.app.edit(() => this.app.api.new_patch({ patch: ans }), 'AI patch');
            toast(`✦ ${this.app.patch.name}: ${Object.keys(this.app.patch.nodes).length} nodes`);
          }
        } catch (err) {
          status.textContent = String(err.message ?? err); m.box.classList.remove('busy'); return false;
        }
        return true;
      } },
    ]);
    desc.focus();
  }

  async aiShader(id) {
    const n = this.app.patch.nodes[id];
    const desc = h('textarea', { rows: 3, placeholder: 'What should change? e.g. "slower, add a glow, make knob A the zoom"' });
    const status = h('p.hint');
    const m = modal('✦ Change this shader', h('div', {}, desc, status), [{ label: 'Change', primary: true, run: async () => {
      if (!desc.value.trim() || !(await this.needKey())) return false;
      m.box.classList.add('busy'); status.textContent = 'Asking Gemini…';
      try {
        const ans = await this.makeShader(desc.value.trim(), n.code);
        this.app.edit(() => this.app.api.write_shader({ id, code: ans.code }), 'AI shader');
        return true;
      } catch (err) { status.textContent = String(err.message ?? err); m.box.classList.remove('busy'); return false; }
    } }]);
  }

  async patches() {
    const saved = await window.rl.patch.list();
    const list = h('div', {},
      h('h4', {}, 'Starting points'),
      ...PRESETS.map((p) => h('div.row', {}, h('button', { onclick: () => { this.app.edit(() => this.app.api.new_patch({ patch: p }), 'Preset'); m.close(); } }, p.name))),
      h('h4', {}, 'Saved'),
      saved.length ? null : h('p.hint', {}, 'Nothing saved yet.'),
      ...saved.map((n) => h('div.row', {}, h('button', { onclick: async () => { const p = await window.rl.patch.load(n); this.app.edit(() => this.app.api.new_patch({ patch: p }), 'Open'); m.close(); } }, n),
        h('button.ghost', { title: 'Delete', onclick: async () => { await window.rl.patch.remove(n); m.close(); this.patches(); } }, '✕'))));
    const m = modal('Patches', list, [
      { label: 'Save this patch', primary: true, run: async () => { const n = await window.rl.patch.save(this.app.patch.name, this.app.patch); toast(`Saved as “${n}”`); } },
      { label: 'Export file…', run: async () => { const f = await window.rl.patch.exportFile(this.app.patch); if (f) toast('Exported'); return false; } },
      { label: 'Import file…', run: async () => { const p = await window.rl.patch.importFile(); if (p) this.app.edit(() => this.app.api.new_patch({ patch: p }), 'Import'); } },
    ]);
  }

  async settings(focus = null) {
    const app = this.app;
    const displays = await window.rl.displays();
    const ai = await window.rl.ai.status();
    const mcp = await window.rl.mcp.info();
    const lic = await window.rl.license.status();
    const intro = h('input', { type: 'checkbox', checked: app.cfg.intro !== false });
    const disp = h('select', {}, ...displays.map((d) => h('option', { value: d.id, selected: d.id === app.cfg.display }, d.label)));
    const res = h('select', {}, ...[['1280x720', '1280 × 720 (light)'], ['1920x1080', '1920 × 1080'], ['2560x1440', '2560 × 1440 (strong GPU)']].map(([v, l]) => h('option', { value: v, selected: v === app.cfg.res }, l)));
    const devices = (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter((d) => d.kind === 'audioinput');
    const audio = h('select', {}, h('option', { value: '' }, 'Off (Reboxed only)'), ...devices.map((d, i) => h('option', { value: d.deviceId, selected: d.deviceId === app.cfg.audioIn }, d.label || `Input ${i + 1}`)));
    const key = h('input', { type: 'password', placeholder: ai.hasKey ? `Key saved (${ai.keyHint}) — paste to replace` : 'Paste your Gemini API key', style: { flex: 1 } });
    const licKey = h('input', { type: 'text', placeholder: 'Licence key', style: { flex: 1 } });
    const licText = { beta: `Free beta — ${lic.daysLeft ?? '?'} days left`, licensed: 'Licensed — thank you!', trial: `Trial — ${lic.daysLeft} days left`, dev: 'Developer copy', expired: 'No valid licence' }[lic.mode] ?? lic.mode;
    const body = h('div', {},
      h('h4', {}, 'Output'),
      h('div.row', {}, h('label', {}, 'Screen'), disp, h('button', { onclick: () => app.openOutput(+disp.value, true) }, 'Open full screen')),
      h('div.row', {}, h('label', {}, 'Resolution'), res),
      h('h4', {}, 'Sound'),
      h('div.row', {}, h('label', {}, 'Sound card input'), audio),
      h('p.hint', {}, 'Reboxed sends its decks, stems and controller by itself. A sound card input adds audio.level / low / mid / high / kick (another DJ app, a mic…).'),
      h('h4', { id: 'ai' }, 'AI (Gemini)'),
      h('div.row', {}, key, h('button', { onclick: async () => { try { await window.rl.ai.configure({ key: key.value }); toast('Gemini key saved (encrypted on this computer)'); key.value = ''; } catch (err) { toast(err.message, { bad: true }); } } }, 'Save')),
      h('p.hint', {}, 'Free key: aistudio.google.com › Get API key. It stays encrypted on this computer.'),
      h('h4', {}, 'Claude Code (your AI agent)'),
      h('p.hint', {}, 'Run this once in a terminal: Claude Code can then read and build your patch live (nodes, links, shaders, screenshots). Relighted must be open.'),
      h('div.cmd', {}, mcp.command),
      h('div.row', {}, h('button', { onclick: () => { navigator.clipboard.writeText(mcp.command); toast('Copied'); } }, 'Copy the command')),
      h('h4', {}, 'Look'),
      h('div.row', {}, h('label', {}, 'Launch animation'), intro),
      h('p.hint', {}, 'The logo drawing itself when Relighted opens.'),
      h('h4', { id: 'update' }, 'Updates'),
      h('div.row', {}, h('span', {}, `Relighted ${app.version ?? ''}`), h('button', { onclick: () => app.updateClick() }, app.update?.newer ? `Install ${app.update.latest}` : 'Check for updates')),
      h('p.hint', {}, 'Relighted checks every 30 minutes; the version button in the top bar turns orange when a new one is out.'),
      h('h4', { id: 'licence' }, 'Licence'),
      h('div.row', {}, h('span', { class: 'licence-pill' }, licText)),
      h('div.row', {}, licKey, h('button', { onclick: async () => { try { await window.rl.license.activate(licKey.value); toast('Licence activated'); app.refreshLicence(); } catch (err) { toast(err.message, { bad: true }); } } }, 'Activate')),
      h('p.hint', {}, `Relighted ${lic.product?.price ?? '5 €'} for life · Reboxed + Relighted pack ${lic.product?.packPrice ?? '9 €'} (one key for both). Free during the open beta.`),
      lic.key ? h('div.row', {}, h('span.hint', {}, `Key ${lic.key}`), h('button', { onclick: async () => { await window.rl.license.deactivate(); toast('This computer is free for the licence'); app.refreshLicence(); } }, 'Free this computer')) : null);
    modal('Settings', body, [{ label: 'Apply', primary: true, run: () => {
      app.setCfg({ display: +disp.value, res: res.value, audioIn: audio.value, intro: intro.checked });
    } }]);
    if (focus) body.querySelector(`#${focus}`)?.scrollIntoView();
  }

  /**
   * Tab / double-click: the Add menu where the mouse is. Families as tabs on top (← → or Tab to
   * switch), the operators of the family below; typing searches every family. Enter adds.
   */
  quickAdd(cx, cy, done) {
    document.querySelector('.tab-menu')?.remove();
    const all = Object.entries(OPS).map(([id, d]) => ({ id, d, text: `${id} ${d.label} ${d.group} ${d.help ?? ''}`.toLowerCase() }));
    const fam = (id) => FAMILIES.find((f) => f.id === id) ?? FAMILIES[0];
    let current = this.lastFam && FAMILIES.some((f) => f.id === this.lastFam) ? this.lastFam : FAMILIES[0].id;
    let hits = []; let at = 0;
    const input = h('input', { type: 'text', placeholder: 'Search every family…' });
    const tabs = h('div.tm-fams');
    const grid = h('div.tm-grid');
    const info = h('div.tm-info');
    const W = 560; const H = 420;
    const box = h('div.tab-menu', { style: { left: `${Math.max(8, Math.min(cx, innerWidth - W - 8))}px`, top: `${Math.max(8, Math.min(cy, innerHeight - H - 8))}px` } }, input, tabs, grid, info);
    const close = () => { box.remove(); window.removeEventListener('mousedown', outside, true); };
    const outside = (e) => { if (!box.contains(e.target)) close(); };
    const pick = (id) => { this.lastFam = OPS[id].group; close(); done(id); };
    const describe = (o) => {
      if (!o) { info.textContent = ''; return; }
      const f = fam(o.d.group);
      const ins = o.d.inputs ? `${o.d.inputs} input${o.d.inputs > 1 ? 's' : ''}` : 'no input';
      info.replaceChildren(...[h('b', { style: { color: f.color } }, o.d.label), h('span', {}, ` · ${f.label} · ${ins}`), o.d.help ? h('p', {}, o.d.help) : null].filter(Boolean));
    };
    const paint = () => {
      const t = input.value.trim().toLowerCase();
      tabs.replaceChildren(...FAMILIES.map((f) => h(`button${!t && f.id === current ? '.on' : ''}`, { title: f.hint, style: { '--fam': f.color }, onmousedown: (e) => { e.preventDefault(); current = f.id; input.value = ''; at = 0; paint(); input.focus(); } }, f.label)));
      tabs.querySelectorAll('button').forEach((b, i) => b.style.setProperty('--fam', FAMILIES[i].color));
      hits = t ? all.filter((o) => t.split(/\s+/).every((w) => o.text.includes(w))) : all.filter((o) => o.d.group === current);
      if (t) hits.sort((a, b) => (b.id.startsWith(t) || b.d.label.toLowerCase().startsWith(t)) - (a.id.startsWith(t) || a.d.label.toLowerCase().startsWith(t)));
      at = Math.min(at, Math.max(0, hits.length - 1));
      grid.replaceChildren(...(hits.length ? hits.map((o, i) => {
        const b = h(`button${i === at ? '.on' : ''}`, { title: o.d.help ?? o.d.label, onmouseenter: () => describe(o), onmousedown: (e) => { e.preventDefault(); pick(o.id); } }, o.d.label, t ? h('small', {}, fam(o.d.group).label) : null);
        b.style.setProperty('--fam', fam(o.d.group).color);
        return b;
      }) : [h('p.hint', {}, 'Nothing by that name.')]));
      grid.querySelector('button.on')?.scrollIntoView({ block: 'nearest' });
      describe(hits[at]);
    };
    const cols = () => Math.max(1, Math.round(grid.clientWidth / 130));
    input.addEventListener('input', () => { at = 0; paint(); });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      const t = input.value.trim();
      const shift = (k) => { const i = FAMILIES.findIndex((f) => f.id === current); current = FAMILIES[(i + k + FAMILIES.length) % FAMILIES.length].id; at = 0; paint(); };
      if (e.key === 'Escape') close();
      else if (e.key === 'Tab') { e.preventDefault(); input.value = ''; shift(e.shiftKey ? -1 : 1); }
      else if (e.key === 'ArrowRight' && !t) { e.preventDefault(); at = Math.min(hits.length - 1, at + 1); paint(); }
      else if (e.key === 'ArrowLeft' && !t) { e.preventDefault(); at = Math.max(0, at - 1); paint(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); at = Math.min(hits.length - 1, at + (t ? 1 : cols())); paint(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); at = Math.max(0, at - (t ? 1 : cols())); paint(); }
      else if (e.key === 'PageDown') { e.preventDefault(); shift(1); }
      else if (e.key === 'PageUp') { e.preventDefault(); shift(-1); }
      else if (e.key === 'Enter' && hits[at]) pick(hits[at].id);
    });
    document.body.append(box);
    window.addEventListener('mousedown', outside, true);
    paint(); input.focus();
  }

  /** A signal wire let go on an image node: pick the knob it drives (and the channel). */
  bindMenu(from, to, cx, cy) {
    document.querySelector('.tab-menu')?.remove();
    const app = this.app;
    const n = app.patch.nodes[to]; const src = app.patch.nodes[from];
    const knobs = (OPS[n.op].params ?? []).filter((p) => p.type === 'float' || p.type === 'int');
    if (!knobs.length) { toast(`${OPS[n.op].label} has no knob a signal can move`, { bad: true }); return; }
    const chans = app.channelsOf(from);
    let ch = chans[0] ?? 'value';
    const chSel = h('select', { onchange: (e) => { ch = e.target.value; } }, ...chans.map((c) => h('option', { value: c, selected: c === ch }, c)));
    const box = h('div.tab-menu.bind-menu', { style: { left: `${Math.min(cx, innerWidth - 300)}px`, top: `${Math.min(cy, innerHeight - 360)}px` } },
      h('div.tm-title', {}, h('b', {}, src.label || OPS[src.op].label), ' → ', h('b', {}, n.label || OPS[n.op].label)),
      chans.length > 1 ? h('div.row', {}, h('span.hint', {}, 'Channel'), chSel) : null,
      h('div.hint', {}, src.op === 'midiin' ? 'Moves this knob from its min (MIDI 0) to its max (MIDI 127). Tune it with ⚡ in the properties.' : 'Moves this knob from its min (signal 0) to its max (signal 1). Tune it with ⚡ in the properties.'),
      h('div.tm-list', {}, ...knobs.map((p) => h('button', { onmousedown: (e) => {
        e.preventDefault(); close();
        const base = n.params[p.id];
        const scale = src.op === 'midiin' && ch === 'value' ? (src.params.type === 'pitch' ? 16383 : 127) : 1;
        app.edit(() => app.api.bind({ id: to, param: p.id, src: `op.${from}.${ch}`, amount: (p.max - p.min) / scale, offset: p.min - base, smooth: 0 }), 'Link signal');
        app.select(to);
        toast(`${p.label} follows ${from} › ${ch}`);
      } }, p.label, n.binds?.[p.id] ? h('small', {}, `⚡ ${n.binds[p.id].src}`) : null))));
    const close = () => { box.remove(); window.removeEventListener('mousedown', outside, true); };
    const outside = (e) => { if (!box.contains(e.target)) close(); };
    document.body.append(box);
    window.addEventListener('mousedown', outside, true);
    return box;
  }

  /** Your own signals: make, tune, remove. They are saved with the patch. */
  signals(editName = null) {
    const app = this.app;
    const keys = () => signalCatalogue(4, app.patch.signals).map((k) => k.key).concat([...app.signals.seenCtl]);
    const srcSel = (value, onPick) => {
      const ks = [...new Set(keys())];
      if (value && !ks.includes(value)) ks.unshift(value);
      return h('select', { onchange: (e) => onPick(e.target.value) }, ...ks.map((k) => h('option', { value: k, selected: k === value }, k)));
    };
    const num = (label, value, min, max, step, onSet) => h('div.row', {}, h('label', {}, label), h('input', { type: 'number', value, min, max, step, style: { width: '90px' }, onchange: (e) => onSet(+e.target.value) }));
    const body = h('div.sigedit');
    const paint = () => {
      const list = app.patch.signals ?? [];
      const rows = list.map((c) => {
        const set = (k, v) => app.edit(() => app.api.set_signal({ ...c, [k]: v }), 'Signal');
        const fields = [];
        if (c.kind === 'slider') fields.push(h('div.row', {}, h('label', {}, 'Value'), h('input', { type: 'range', min: 0, max: 1, step: 0.001, value: c.value, oninput: (e) => { c.value = +e.target.value; app.changed('Slider', { keepPanel: true, quiet: true }); } })));
        if (c.kind === 'lfo') fields.push(h('div.row', {}, h('label', {}, 'Shape'), h('select', { onchange: (e) => set('shape', e.target.value) }, ...['sine', 'triangle', 'saw', 'square', 'random'].map((x) => h('option', { selected: x === c.shape }, x)))), num('Beats per cycle', c.beats, 0.125, 64, 0.125, (v) => set('beats', v)), num('Phase (0–1)', c.phase, 0, 1, 0.05, (v) => set('phase', v)));
        if (c.kind === 'random') fields.push(num('New value every … beats', c.beats, 0.25, 64, 0.25, (v) => set('beats', v)), num('Glide (0–0.99)', c.smooth, 0, 0.99, 0.05, (v) => set('smooth', v)));
        if (c.kind === 'counter') fields.push(num('Step every … beats', c.beats, 0.25, 64, 0.25, (v) => set('beats', v)), num('Steps', c.steps, 2, 64, 1, (v) => set('steps', v)));
        if (c.kind === 'envelope') fields.push(h('div.row', {}, h('label', {}, 'Follows'), srcSel(c.src, (v) => set('src', v))), num('Rise (s)', c.attack, 0, 5, 0.01, (v) => set('attack', v)), num('Fall (s)', c.release, 0, 10, 0.05, (v) => set('release', v)), num('Gain', c.gain, 0, 10, 0.1, (v) => set('gain', v)));
        if (c.kind === 'trigger') fields.push(h('div.row', {}, h('label', {}, 'Watches'), srcSel(c.src, (v) => set('src', v))), num('Fires above', c.threshold, 0, 1, 0.05, (v) => set('threshold', v)), num('Fade (s)', c.release, 0.01, 10, 0.05, (v) => set('release', v)));
        if (c.kind === 'toggle') fields.push(h('div.row', {}, h('label', {}, 'Each press of'), srcSel(c.src, (v) => set('src', v))));
        if (c.kind === 'math') fields.push(h('div.row', {}, h('label', {}, 'A'), srcSel(c.a, (v) => set('a', v))), h('div.row', {}, h('label', {}, 'Do'), h('select', { onchange: (e) => set('op', e.target.value) }, ...['add', 'subtract', 'multiply', 'max', 'min', 'average', 'difference'].map((x) => h('option', { selected: x === c.op }, x)))), h('div.row', {}, h('label', {}, 'B'), srcSel(c.b, (v) => set('b', v))), num('Gain', c.gain, 0, 10, 0.1, (v) => set('gain', v)));
        const bar = h('i');
        (this.sigBars ??= []).push({ bar, key: `my.${c.name}` });
        return h(`details.sigcard${c.name === editName ? '' : ''}`, { open: c.name === editName },
          h('summary', {}, h('b', {}, `my.${c.name}`), h('span.hint', {}, SIGNAL_KINDS[c.kind]), h('div.bar', {}, bar),
            h('button.ghost', { title: 'Remove', onclick: (e) => { e.preventDefault(); app.edit(() => app.api.remove_signal({ name: c.name }), 'Remove signal'); paint(); } }, '✕')),
          ...fields);
      });
      body.replaceChildren(...(rows.length ? rows : [h('p.hint', {}, 'No signal of your own yet. They appear in the bottom strip and in every ⚡ link menu as my.<name>.')]));
    };
    const name = h('input', { type: 'text', placeholder: 'name (a-z, 0-9, _)', style: { width: '150px' } });
    const kind = h('select', {}, ...Object.entries(SIGNAL_KINDS).map(([k, l]) => h('option', { value: k }, l)));
    const add = h('div.row', {}, name, kind, h('button.primary', { onclick: () => {
      const n = name.value.trim().toLowerCase() || `${kind.value}${(app.patch.signals?.length ?? 0) + 1}`;
      if (app.edit(() => app.api.set_signal({ name: n, kind: kind.value }), 'New signal')) { editName = n; name.value = ''; this.sigBars = []; paint(); }
    } }, '+ Add'));
    this.sigBars = [];
    paint();
    const tick = setInterval(() => { for (const b of this.sigBars ?? []) b.bar.style.width = `${Math.max(0, Math.min(1, Math.abs(app.signals.get(b.key)))) * 100}%`; }, 50);
    const m = modal('∿ Your signals', h('div', {}, h('p.hint', {}, 'Build movement from the beat, the stems or your controller, then link any knob to it with ⚡.'), add, body), []);
    const close = m.close; m.close = () => { clearInterval(tick); close(); };
    new MutationObserver((_, o) => { if (!document.body.contains(m.box)) { clearInterval(tick); o.disconnect(); } }).observe(document.body, { childList: true, subtree: true });
    return m;
  }

  help() {
    const k = (keys, what) => h('div.row', {}, h('kbd', {}, keys), h('span', {}, what));
    modal('Shortcuts', h('div.help', {},
      h('h4', {}, 'Graph'),
      k('Tab / double-click', 'Add menu: families on top (Tab / Page Up-Down to switch), type to search, Enter adds'),
      k('Click a node', 'Its properties open on the right'),
      k('Ctrl/Shift + click, Ctrl + drag', 'Select several nodes (box)'),
      k('Ctrl+C / Ctrl+V / Ctrl+X', 'Copy, paste, cut nodes (links between them kept)'),
      k('Ctrl+D', 'Duplicate'), k('Delete', 'Remove the selection'), k('Ctrl+A', 'Select all'),
      k('B', 'Bypass: the node lets its input through'),
      k('F / Home', 'Frame the selection / everything'),
      k('V', 'Monitor: the output or the selected node'),
      k('Ctrl+Z / Ctrl+Y', 'Undo / redo'),
      h('h4', {}, 'Show'),
      k('F11', 'Output full screen on the chosen screen'), k('Ctrl+S', 'Patches'),
      h('h4', {}, 'Signals'),
      h('p.hint', {}, 'Signal nodes (Tab › Signal · In / Math) are numbers: MIDI In, Reboxed, Beat, LFO… then Range, Binary, Math, Compare, Expression. Wire them together, then drop a signal wire on an image node to drive one of its knobs (drawn dashed). Or press ⚡ next to any knob, and Learn to pick a control by moving it.')), []);
  }

  /** The licence window: no Close. Buy Relighted or the pack (one key for both apps), or type a key. */
  gate(lic, onClosed) {
    const back = h('div.overlay.licence-gate');
    const close = () => { back.remove(); onClosed?.(); };
    const p = lic.product ?? {};
    const why = { betaKey: 'Relighted is free during the open beta: get your free beta key (it takes an email), then paste it below.', betaOver: 'The free beta is over. Thank you for testing Relighted!', trial: 'The trial is over.', offline: 'Relighted could not check your licence for a while: connect to the internet once.', revoked: 'This licence key was refunded or disabled.', clock: 'The computer clock went back in time: set it right.', }[lic.reason] ?? 'Relighted needs a licence.';
    const key = h('input', { type: 'text', placeholder: 'Licence key (Relighted, or the Reboxed + Relighted pack)', style: { flex: 1 } });
    const status = h('span.hint');
    const offer = (title, price, text, url, primary) => h('div.offer', {},
      h('b', {}, title), h('span.price', {}, price), h('span.hint', {}, text),
      h(`button${primary ? '.primary' : ''}`, { disabled: !url, onclick: () => url && window.rl.openExternal(url) }, url ? 'Buy' : 'Soon'));
    const box = h('div.dialog', {}, h('h2', {}, 'Relighted licence'), h('div.dialog-body', {},
      h('p', {}, why),
      lic.reason === 'betaKey' ? h('div.offers.one', {}, offer('Free beta key', '0 €', `Until ${p.betaEndsAt ?? 'the end of the beta'}: get it, then paste it below`, p.betaUrl, true)) : null,
      h('div.offers', {},
        offer('Relighted', p.price ?? '5 €', 'For life, on 3 computers', p.buyUrl, false),
        offer('Reboxed + Relighted', p.packPrice ?? '9 €', 'One key opens both apps', p.packUrl, lic.reason !== 'betaKey')),
      h('h4', {}, 'I have a key'),
      h('div.row', {}, key, h('button.primary', { onclick: async () => {
        status.textContent = 'Checking…';
        try { await window.rl.license.activate(key.value); toast('Licence activated — thank you!'); close(); this.app.refreshLicence(); } catch (err) { status.textContent = err.message; }
      } }, 'Activate')), status),
      h('div.dialog-buttons', {}, h('button', { onclick: () => window.rl.openExternal('https://reboxed.github.io/remboursement.html') }, 'Refunds'), h('button', { onclick: () => this.settings() }, 'Settings')));
    back.append(box);
    document.body.append(back);
    return { close: () => back.remove() };
  }
}
