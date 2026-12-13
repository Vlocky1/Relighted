// Dialogs: AI (shader / whole patch / image), patches (presets, saved, files), settings (output screen,
// resolution, sound input, Gemini key, Claude Code link, licence).
import { h, toast, modal } from '../dom.js';
import { PRESETS } from '../../shared/presets.js';
import { shaderPrompt, patchPrompt, parseJsonAnswer } from '../../shared/ai-prompts.js';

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
      h('h4', {}, 'Licence'),
      h('div.row', {}, h('span', { class: 'licence-pill' }, licText)),
      h('div.row', {}, licKey, h('button', { onclick: async () => { try { await window.rl.license.activate(licKey.value); toast('Licence activated'); app.refreshLicence(); } catch (err) { toast(err.message, { bad: true }); } } }, 'Activate')),
      h('p.hint', {}, `Relighted ${lic.product?.price ?? '5 €'} for life · Reboxed + Relighted pack ${lic.product?.packPrice ?? '9 €'} (one key for both). Free during the open beta.`),
      lic.key ? h('div.row', {}, h('span.hint', {}, `Key ${lic.key}`), h('button', { onclick: async () => { await window.rl.license.deactivate(); toast('This computer is free for the licence'); app.refreshLicence(); } }, 'Free this computer')) : null);
    modal('Settings', body, [{ label: 'Apply', primary: true, run: () => {
      app.setCfg({ display: +disp.value, res: res.value, audioIn: audio.value });
    } }]);
    if (focus) body.querySelector(`#${focus}`)?.scrollIntoView();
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
