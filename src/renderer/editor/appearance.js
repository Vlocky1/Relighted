// Preferences > Appearance: "Same as Reboxed", or Relighted's own theme, accent colour, interface size, top
// bar and animations (the same choices as Reboxed).
import { h, put } from '../dom.js';
import { ACCENTS, THEMES, UI_SCALES, animMode, themeVars } from '../themes.js';
import { tx } from '../../shared/i18n.js';

export async function appearancePage(app) {
  const { look } = app;
  await look.refresh();
  const s = () => look.settings;
  const follow = h('input', { type: 'checkbox', onchange: (e) => { look.follow(e.target.checked); paint(); } });
  const note = h('small.hint');
  const cards = h('div.theme-grid'); const accents = h('div.accent-row'); const rest = h('div');
  const set = (key, value) => { look.set(key, value); paint(); };

  const card = (t) => {
    const v = themeVars({ theme: t.id, themeAccent: s().themeAccent });
    // a miniature of the window: top bar, network with two nodes and their wire, properties
    const node = (left, top, fam) => h('div.mini-node', { style: { left, top, background: v['--panel'], borderColor: v['--line'] } }, h('i', { style: { background: fam } }), h('b', { style: { background: v['--panel-3'] } }));
    const mini = h('div.theme-mini', { style: { background: v['--bg'] } },
      h('div.mini-bar', { style: { background: v['--bg-0'], borderColor: v['--line'] } }, h('i', { style: { background: v['--accent'] } })),
      h('div.mini-side', { style: { background: v['--bg-2'], borderColor: v['--line'] } }, h('i', { style: { background: v['--bg-0'] } }), ...[70, 45, 60].map((w) => h('b', { style: { width: `${w}%`, background: v['--dim'] } }))),
      h('i.mini-wire', { style: { background: v['--accent-2'] } }), node('9%', '32%', v['--cyan'] ?? '#33b4c8'), node('38%', '52%', v['--on'] ?? '#f29b26'));
    return h(`button.theme-card${(s().theme ?? 'dark') === t.id ? '.on' : ''}`, { type: 'button', dataset: { theme: t.id }, onclick: () => set('theme', t.id) }, mini, h('span', {}, t.name));
  };

  const paint = () => {
    const own = app.cfg.look === 'own';
    follow.checked = !own;
    put(note, own ? tx('Relighted keeps its own look: Reboxed can change without it.')
      : look.reboxed ? tx('Theme, accent, sizes and animations follow the ones chosen in Reboxed. Change one below to give Relighted its own look.')
        : tx('Reboxed has not been used on this computer yet: this is the look it starts with.'));
    cards.replaceChildren(...THEMES.map(card));
    const cur = s().themeAccent; const themeAccent = themeVars({ theme: s().theme ?? 'dark' })['--accent'];
    accents.replaceChildren(
      h(`button.accent-dot.auto${cur ? '' : '.on'}`, { type: 'button', title: tx('The theme\'s own accent'), style: { background: themeAccent }, onclick: () => set('themeAccent', null) }, 'A'),
      ...ACCENTS.map((c) => h(`button.accent-dot${cur === c ? '.on' : ''}`, { type: 'button', title: c, dataset: { accent: c }, style: { background: c }, onclick: () => set('themeAccent', c) })),
      h('label.accent-custom', { title: tx('Any colour') }, h('input', { type: 'color', value: cur ?? themeAccent, onchange: (e) => set('themeAccent', e.target.value) })));
    const pick = (key, options, value, cast = (x) => x) => h('div', {}, h('select', { dataset: { key }, onchange: (e) => set(key, cast(e.target.value)) }, options.map(([v, l]) => h('option', { value: v, selected: String(value) === String(v) }, l))));
    rest.replaceChildren(
      h('h4', {}, tx('Layout')), h('div.form-grid', {},
        h('label', {}, tx('Interface size')), pick('uiScale', UI_SCALES, s().uiScale || 1, Number),
        h('label', {}, tx('Top bar')), pick('topbarLabels', [['full', tx('Icons and names')], ['icons', tx('Icons only (more room)')]], s().topbarLabels ?? 'full')),
      h('h4', {}, tx('Animations')), h('div.form-grid', {},
        h('label', {}, tx('Animations')), h('div', {}, pick('animations', [['full', tx('Full: lights that breathe')], ['light', tx('Light: only short moves when things open')], ['off', tx('Off: everything still')]], animMode(s())).firstChild,
          h('small.hint', {}, tx('Those of the editor only: the visuals are drawn on their own and never wait for them.'))),
        h('label', {}, tx('Launch animation')), h('div', {}, h('input.intro-chk', { type: 'checkbox', checked: app.cfg.intro !== false, onchange: (e) => app.setCfg({ intro: e.target.checked }) }),
          h('small.hint', {}, tx('The logo drawing itself while Relighted opens.')))));
  };
  paint();
  return { el: h('div', {},
    h('div.form-grid', {}, h('label', {}, tx('Same as Reboxed')), h('div', {}, follow, note)),
    h('h4', {}, tx('Theme')), cards,
    h('h4', {}, tx('Accent colour')), h('p.dim', {}, tx('Buttons that are on, selections, wires, progress bars… "A" keeps the theme\'s own colour.')), accents, rest) };
}
