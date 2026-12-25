// The settings: one window like Reboxed's Preferences. It always opens on General, unless a page is asked
// for (the palette, a missing AI key…). What is changed applies at once.
import { h, help, modal, put, toast } from '../dom.js';
import { icon } from '../icons.js';
import { appearancePage } from './appearance.js';
import { licenceSection, LINKS } from './licence.js';
import { updateRow } from './updates.js';
import { FRENCH, errText, langChoice, saveLangChoice, tx } from '../../shared/i18n.js';

export const RESOLUTIONS = [['1280x720', () => tx('1280 × 720 (light)')], ['1920x1080', () => '1920 × 1080'], ['2560x1440', () => tx('2560 × 1440 (strong graphics card)')]];
const select = (options, value, onPick) => h('select', { onchange: (e) => onPick(e.target.value) }, options.map(([v, l]) => h('option', { value: v, selected: String(v) === String(value) }, l)));
const label = (t) => h('label', {}, t);
const tick = (checked, onPick) => h('input', { type: 'checkbox', checked, onchange: (e) => onPick(e.target.checked) });

function generalPage(app) {
  const language = select([['auto', tx('Automatic (Windows language)')], ['en', 'English'], ['fr', 'Français']], langChoice(), async (v) => { saveLangChoice(v); await app.saveNow(); location.reload(); });
  const link = h('span.val'); const midi = h('span.val');
  const show = () => {
    put(link, app.linkState.connected ? tx`Linked to Reboxed ${app.linkState.version ?? ''}`.trim() : tx('Not open: visuals run at 120 BPM until a track plays'));
    link.classList.toggle('ok', !!app.linkState.connected);
    put(midi, app.midiNames.length ? app.midiNames.join(', ') : tx('None plugged in'));
  };
  show();
  return { el: h('div', {}, h('div.form-grid', {},
    ...(FRENCH ? [label(tx('Language')), h('div', {}, language, h('small.hint', {}, tx('The window opens again in this language.')))] : []),
    label(tx('Monitor')), select([['output', tx('Shows the output')], ['selected', tx('Shows the selected node')]], app.cfg.viewer, (v) => app.setCfg({ viewer: v }))),
  h('h4', {}, tx('What the visuals listen to')),
  h('div.form-grid', {},
    label('Reboxed'), h('div', {}, link, help(tx('Reboxed sends its decks, stems and controller here by itself, as soon as it is open on this computer.'), tx('Closed and opened again, it is found within two seconds. Meanwhile the visuals go on.'), { tag: 'small' })),
    label(tx('MIDI controllers')), h('div', {}, midi, h('small.hint', {}, tx('A controller plugged into this computer works without Reboxed too.'))),
    label(tx('Sound card input')), h('div', {}, h('button.dbtn', { type: 'button', onclick: () => openSettings(app, 'output') }, tx('Choose…'))))), refresh: show };
}

async function outputPage(app) {
  const displays = await window.rl.displays();
  const name = (d) => [tx`Screen ${d.n}`, `${d.w} × ${d.h}`, d.hz ? `${d.hz} Hz` : null, d.editor ? tx('the editor is on it') : null].filter(Boolean).join(' · ');
  const devices = (await navigator.mediaDevices?.enumerateDevices().catch(() => []) ?? []).filter((d) => d.kind === 'audioinput' && d.deviceId !== 'communications');
  const known = devices.some((d) => d.deviceId === app.cfg.audioIn);
  const sound = h('small.hint'); const toggle = h('button.dbtn', { type: 'button', onclick: () => app.toggleOutput() });
  const show = () => {
    put(toggle, app.output.open ? tx('Close the output') : tx('Open full screen')); toggle.classList.toggle('on', app.output.open);
    put(sound, app.soundState.lost ? tx('This device is unplugged: it is taken back when it returns.') : app.soundState.on ? tx('Listening.') : tx('Reboxed sends its own levels: choose an input for another DJ app or a microphone.'));
    sound.classList.toggle('bad', app.soundState.lost);
  };
  show();
  return { el: h('div', {}, h('h4', {}, tx('Output')), h('div.form-grid', {},
    label(tx('Screen')), h('div', {}, select([['', tx('Automatic: another screen than the editor')], ...displays.map((d) => [d.id, name(d)])], app.cfg.display ?? '', (v) => app.setCfg({ display: v ? +v : null })),
      h('div.frow', {}, toggle), help(tx('F11 opens and closes it. Esc, on the output, makes it a window.'), tx('If its screen is unplugged the output waits and comes back on it. The screens do not go to sleep while it is open.'), { tag: 'small' })),
    label(tx('Resolution')), h('div', {}, select(RESOLUTIONS.map(([v, l]) => [v, l()]), app.cfg.res, (v) => app.setCfg({ res: v })), h('small.hint', {}, tx('Lower it if the frame rate of the top bar turns orange.'))),
    label(tx('Frame rate')), select([[0, tx('The screen\'s own (smoothest)')], [60, tx('60 a second at most')], [30, tx('30 a second at most (light)')]], app.cfg.fps, (v) => app.setCfg({ fps: +v }))),
  h('h4', {}, tx('Sound')), h('div.form-grid', {},
    label(tx('Sound card input')), h('div', {}, select([['', tx('Off (Reboxed only)')], ...(app.cfg.audioIn && !known ? [[app.cfg.audioIn, tx('Unplugged device')]] : []), ...devices.map((d, i) => [d.deviceId, d.label || tx`Input ${i + 1}`])], app.cfg.audioIn, (v) => app.setCfg({ audioIn: v })),
      sound, help(tx('It fills the signals audio.level, low, mid, high and kick.'), tx('Nothing is recorded nor played back: Relighted only measures it.'), { tag: 'small' })))), refresh: show };
}

async function aiPage() {
  const st = await window.rl.ai.status();
  const key = h('input.text', { type: 'password', autocomplete: 'off', placeholder: st.hasKey ? tx`Key saved (${st.keyHint}): paste another one to replace it` : tx('Paste your Gemini key') });
  const status = h('small.hint', {}, st.hasKey ? tx`A key is saved (${st.keyHint}).` : tx('No key yet.'));
  const run = (what) => async () => { try { const s = await window.rl.ai.configure({ key: what }); key.value = ''; put(status, s.hasKey ? tx`A key is saved (${s.keyHint}).` : tx('No key yet.')); remove.hidden = !s.hasKey; toast(s.hasKey ? tx('Gemini key saved, encrypted on this computer') : tx('Gemini key removed')); } catch (err) { toast(errText(err), { bad: true }); } };
  const remove = h('button.dbtn', { type: 'button', hidden: !st.hasKey, onclick: () => run('')() }, tx('Remove the key'));
  const save = h('button.dbtn.primary', { type: 'button', onclick: () => { if (key.value.trim()) run(key.value)(); } }, tx('Save'));
  key.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save.click(); } });
  return { el: h('div', {}, h('div.form-grid', {}, label(tx('Gemini key')), h('div', {}, h('div.frow.fill', {}, key, save, remove), status)),
    h('p.dim', {}, tx('Gemini writes shaders, whole patches and images from a description (the AI button of the top bar). The key is yours and free: aistudio.google.com › Get API key. It stays encrypted on this computer.'))) };
}

async function agentPage() {
  const { command } = await window.rl.mcp.info();
  return { el: h('div', {}, h('p.dim', {}, tx('Claude Code can read and build your patch live: nodes, links, shaders, pictures of the result. Run this once in a terminal; Relighted must be open when you use it.')),
    h('div.agent-box', {}, h('code.mcp-cmd', {}, command), h('div.frow', {}, h('button.dbtn.primary', { type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(command); toast(tx('Copied')); } catch (err) { toast(errText(err), { bad: true }); } } }, tx('Copy the command')))),
    h('p.dim', {}, tx('Everything it changes can be undone (Ctrl+Z).'))) };
}

function keyboardPage() {
  const rows = (list) => h('table.shortcuts', {}, h('tbody', {}, list.map(([k, what]) => h('tr', {}, h('td', {}, k.split(' / ').flatMap((x, i) => [i ? ' / ' : null, h('kbd', {}, x)])), h('td', {}, what)))));
  return { el: h('div', {},
    h('h4', {}, tx('Network')), rows([
      [tx('Tab / double-click'), tx('Add menu: families on top (Tab or Page Up / Down to switch), type to search, Enter adds')],
      [tx('Click'), tx('A node: its properties open on the right')],
      [tx('Right-click'), tx('What can be done there')],
      [tx('Ctrl or Shift + click / Ctrl + drag'), tx('Select several nodes (box)')],
      ['Ctrl+C / Ctrl+X / Ctrl+V', tx('Copy, cut, paste nodes (the links between them are kept)')],
      ['Ctrl+D', tx('Duplicate')], [tx('Del'), tx('Remove the selection')], ['Ctrl+A', tx('Select all')],
      ['B', tx('Bypass: the node lets its input through')],
      [`F / ${tx('Home')}`, tx('Frame the selection / everything')],
      ['V', tx('Monitor: the output or the selected node')],
      ['Ctrl+Z / Ctrl+Y', tx('Undo / redo')]]),
    h('h4', {}, tx('Show')), rows([['F11', tx('Open or close the output on the chosen screen')], [tx('Esc'), tx('On the output: leave full screen')], ['Ctrl+S', tx('Save the patch in your collection')]]),
    h('h4', {}, tx('Signals')), h('p.dim', {}, tx('Signal nodes (Tab > Signal) are numbers: MIDI In, Reboxed, Beat, LFO… then Range, Binary, Math, Compare, Expression. Wire them together, then drop a signal wire on an image node to drive one of its knobs (drawn dashed). Or press ⚡ next to any knob, and Learn to pick a control by moving it.'))) };
}

function aboutPage(app) {
  const link = (text, url) => h('button.dbtn', { type: 'button', title: url, onclick: () => window.rl.openExternal(url) }, text);
  return { el: h('div', {},
    h('div.about-card', {}, h('img.about-logo', { src: 'assets/logo.svg', alt: '' }), h('div', {},
      h('div.about-name', {}, 're', h('b', {}, 'light'), 'ed'), h('div.about-version', {}, tx`Version ${app.version}`), h('div.dim', {}, tx('Visuals that move with your DJ set.')))),
    h('h4', {}, tx('Licence')), licenceSection(app),
    h('h4', {}, tx('Updates')), h('div.form-grid', {}, label(tx('New version')), updateRow(app), label(tx('Check at startup')), tick(app.cfg.checkUpdates !== false, (v) => app.setCfg({ checkUpdates: v }))),
    h('h4', {}, tx('Library of lights')), h('p.dim', {}, tx('The lights come from two open libraries: QLC+ (Apache License 2.0) and the Open Fixture Library (MIT License). Their notices are in the app folder, next to the library.')),
    h('h4', {}, tx('Links')), h('div.about-links', {}, link(tx('Website'), LINKS.website), link(tx('Release notes'), LINKS.releases), link(tx('Report a bug'), LINKS.issues))) };
}

const PAGES = () => ({
  general: ['gear', tx('General'), tx('The monitor, and what the visuals listen to.'), generalPage],
  look: ['palette', tx('Appearance'), tx('The same look as Reboxed, or Relighted\'s own.'), appearancePage],
  output: ['screen', tx('Output and sound'), tx('The screen for the public, its quality, the sound input.'), outputPage],
  ai: ['sparkle', tx('AI'), tx('Gemini, with your own key.'), aiPage],
  agent: ['plug', tx('AI agent'), tx('Claude Code builds the patch with you.'), agentPage],
  keyboard: ['keyboard', tx('Keyboard'), tx('Shortcuts of the editor and of the show.'), keyboardPage],
  about: ['info', tx('About'), tx('Version, licence, updates, links.'), aboutPage],
});

/** @param {import('../app.js').App} app @param {string} [page] General when none is asked for */
export function openSettings(app, page = 'general') {
  app.settingsWin?.close();
  const pages = PAGES();
  const pane = h('div.settings-pane'); const tabs = h('div.settings-tabs', { role: 'tablist' });
  let turn = 0; let refresh = null;
  const show = async (id) => {
    const [, title, about, build] = pages[id] ?? pages.general; const mine = ++turn;
    for (const b of tabs.querySelectorAll('button')) { b.classList.toggle('on', b.dataset.tab === id); b.setAttribute('aria-selected', String(b.dataset.tab === id)); }
    let page_;
    try { page_ = await build(app); } catch (err) { page_ = { el: h('p.error', {}, errText(err)) }; }
    if (mine !== turn) return;
    // every value cell of a grid is a block, so the rows line up and the switches keep their size
    for (const g of page_.el.querySelectorAll('.form-grid')) [...g.children].forEach((c, i) => { if (i % 2 === 1 && c.tagName !== 'DIV') { const w = h('div'); c.replaceWith(w); w.append(c); } });
    refresh = page_.refresh ?? null;
    pane.replaceChildren(h('header.settings-head', {}, h('h3', {}, title), h('p', {}, about)), h('div.settings-content', {}, page_.el));
    pane.scrollTop = 0; win.page = id;
  };
  for (const [id, [ico, title]] of Object.entries(pages)) tabs.append(h('button', { role: 'tab', type: 'button', dataset: { tab: id }, onclick: () => show(id) }, icon(ico), h('span', {}, title)));
  tabs.append(h('div.settings-version', {}, `Relighted ${app.version}`));
  const win = modal(tx('Preferences'), h('div.settings', {}, tabs, pane, h('button.settings-close', { type: 'button', title: tx('Close (Esc)'), onclick: () => win.close() }, '✕')), [], { cls: 'settings-dialog', onClose: () => { if (app.settingsWin === win) app.settingsWin = null; } });
  Object.assign(win, { show, refresh: () => refresh?.(), again: () => show(win.page) });
  app.settingsWin = win;
  win.ready = show(pages[page] ? page : 'general');
  return win;
}
