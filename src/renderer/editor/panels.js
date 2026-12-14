// Dialogs: AI (shader / whole patch / image), patches (presets, saved, files), settings (output screen,
// resolution, sound input, Gemini key, Claude Code link, licence).
import { h, toast, modal } from '../dom.js';
import { PRESETS } from '../../shared/presets.js';
import { shaderPrompt, patchPrompt, parseJsonAnswer } from '../../shared/ai-prompts.js';
import { OPS } from '../../shared/ops.js';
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
      h('h4', { id: 'update' }, 'Updates'),
      h('div.row', {}, h('span', {}, `Relighted ${app.version ?? ''}`), h('button', { onclick: () => app.updateClick() }, app.update?.newer ? `Install ${app.update.latest}` : 'Check for updates')),
      h('p.hint', {}, 'Relighted checks every 30 minutes; the version button in the top bar turns orange when a new one is out.'),
      h('h4', { id: 'licence' }, 'Licence'),
      h('div.row', {}, h('span', { class: 'licence-pill' }, licText)),
      h('div.row', {}, licKey, h('button', { onclick: async () => { try { await window.rl.license.activate(licKey.value); toast('Licence activated'); app.refreshLicence(); } catch (err) { toast(err.message, { bad: true }); } } }, 'Activate')),
      h('p.hint', {}, `Relighted ${lic.product?.price ?? '5 €'} for life · Reboxed + Relighted pack ${lic.product?.packPrice ?? '9 €'} (one key for both). Free during the open beta.`),
      lic.key ? h('div.row', {}, h('span.hint', {}, `Key ${lic.key}`), h('button', { onclick: async () => { await window.rl.license.deactivate(); toast('This computer is free for the licence'); app.refreshLicence(); } }, 'Free this computer')) : null);
    modal('Settings', body, [{ label: 'Apply', primary: true, run: () => {
      app.setCfg({ display: +disp.value, res: res.value, audioIn: audio.value });
    } }]);
    if (focus) body.querySelector(`#${focus}`)?.scrollIntoView();
  }

  /** Tab / double-click: a small finder where the mouse is. Enter adds the first match. */
  quickAdd(cx, cy, done) {
    document.querySelector('.quick-add')?.remove();
    const input = h('input', { type: 'text', placeholder: 'Operator…' });
    const list = h('div.qa-list');
    const box = h('div.quick-add', { style: { left: `${Math.min(cx, innerWidth - 260)}px`, top: `${Math.min(cy, innerHeight - 320)}px` } }, input, list);
    const all = Object.entries(OPS).map(([id, d]) => ({ id, d, text: `${id} ${d.label} ${d.group}`.toLowerCase() }));
    let hits = []; let at = 0;
    const close = () => { box.remove(); window.removeEventListener('mousedown', outside, true); };
    const outside = (e) => { if (!box.contains(e.target)) close(); };
    const pick = (id) => { close(); done(id); };
    const paint = () => {
      const t = input.value.trim().toLowerCase();
      hits = all.filter((o) => !t || t.split(/\s+/).every((w) => o.text.includes(w)));
      hits.sort((a, b) => (b.id.startsWith(t) || b.d.label.toLowerCase().startsWith(t)) - (a.id.startsWith(t) || a.d.label.toLowerCase().startsWith(t)));
      at = Math.min(at, Math.max(0, hits.length - 1));
      list.replaceChildren(...hits.slice(0, 40).map((o, i) => h(`button${i === at ? '.on' : ''}`, { dataset: { group: o.d.group }, onmousedown: (e) => { e.preventDefault(); pick(o.id); } }, o.d.label, h('small', {}, o.d.group))));
    };
    input.addEventListener('input', () => { at = 0; paint(); });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowDown') { at = Math.min(hits.length - 1, at + 1); paint(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { at = Math.max(0, at - 1); paint(); e.preventDefault(); }
      else if (e.key === 'Enter' && hits[at]) pick(hits[at].id);
    });
    document.body.append(box);
    window.addEventListener('mousedown', outside, true);
    paint(); input.focus();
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
      k('Tab / double-click', 'Find an operator and add it here (after the selected node)'),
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
      h('p.hint', {}, 'Drag a chip from the bottom strip onto a node, or press ⚡ next to a knob. Learn picks the next control you move: on Reboxed\'s controller, or on a MIDI controller plugged into this computer.')), []);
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
