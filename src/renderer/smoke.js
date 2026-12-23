// The self-test (npm run smoke): the page checks itself, then says the result to the main process.
import { OPS } from '../shared/ops.js';
import * as P from '../shared/patch.js';
import { PRESETS } from '../shared/presets.js';
import { SILENT } from '../shared/levels.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (s) => document.querySelector(s); const $$ = (s) => [...document.querySelectorAll(s)];
async function until(fn, ms = 15000) { for (const end = performance.now() + ms; performance.now() < end;) { const v = await fn(); if (v) return v; await wait(60); } return false; }
const closeWindows = () => { for (const b of $$('.overlay .settings-close, .overlay .dialog-buttons button:first-child')) b.click(); };

export async function smoke(app) {
  const { rl } = window; const { engine } = app; const steps = [];
  const step = async (name, fn) => { let ok = false; let info = ''; try { const r = await fn(); ok = r === true || r?.ok === true; info = r?.info ?? (ok ? '' : String(r)); } catch (err) { info = String(err?.message ?? err); } steps.push({ name, ok, info: String(info).slice(0, 300) }); };
  const only = (op, extra = {}) => { const p = P.emptyPatch(); P.addNode(p, OPS, 'plasma', { id: 'src' }); P.addNode(p, OPS, op, { id: 'n', ...extra }); for (let i = 0; i < OPS[op].inputs; i++) P.connect(p, 'src', 'n', i, OPS); return p; };
  const lit = (r) => r.mean.reduce((a, b) => a + b, 0) > 1;

  await step('every image operator compiles and draws', async () => {
    const bad = []; const skip = new Set(['image', 'video', 'camera', 'sparks', 'mask', 'freeze']);
    for (const [id, d] of Object.entries(OPS)) {
      if (d.kind === 'signal') continue;
      const [r] = await engine.ask('probe', { patch: only(id), ids: ['n'], frames: 3, time: 1.3, step: 0.05, wait: id === 'text' ? 400 : 0 }, 60000);
      if (r.error) bad.push(`${id}: ${r.error}`); else if (!skip.has(id) && !lit(r)) bad.push(`${id} is black`);
    }
    return bad.length ? bad.join(' · ') : true;
  });
  await step('the starting points draw', async () => { const bad = []; for (const x of PRESETS) { const p = P.sanitize(x, OPS); const [r] = await engine.ask('probe', { patch: p, ids: [p.output], frames: 4, time: 2, step: 0.05 }, 60000); if (r.error || !lit(r)) bad.push(x.name); } return bad.length ? bad.join() : true; });
  const linked = () => until(async () => { const v = await engine.ask('values', { keys: ['drums', 'bpm', 'ctl.ChannelFader.1'] }); return v.drums > 0.5 && v.bpm > 0.6 && Math.abs(v['ctl.ChannelFader.1'] - 0.7) < 0.01 && v; });
  await step('Reboxed: decks, stems and controller arrive', async () => !!(await linked()) && $('.gstat.link').classList.contains('on'));
  await step('Reboxed closed, then opened again: found by itself', async () => { await rl.smoke.link(false); const gone = await until(() => !engine.state.linked && !app.linkState.connected, 12000); await rl.smoke.link(true); return !!gone && !!(await until(() => engine.state.linked && app.linkState.connected, 12000)); });
  await step('MIDI: a control is heard and learnt', async () => { let got = null; app.learning = (k) => { got = k; }; app.onMidi([0xb0, 21, 100], 'Test'); app.learning = null; return !!got && !!(await until(async () => (await engine.ask('values', { keys: [got] }))[got] > 0.7, 4000)); });
  await step('editor: add, link, copy, paste, bypass, undo', async () => {
    app.edit(() => app.api.new_patch({ patch: PRESETS[0] })); const n0 = Object.keys(app.patch.nodes).length;
    const a = app.addOp('noise'); const b = app.addOp('blur'); if (app.patch.nodes[b].inputs[0] !== a) return 'not wired';
    app.setSelection([a, b]); app.copySelection(); const made = app.paste(); app.toggleBypass([b]);
    const full = Object.keys(app.patch.nodes).length === n0 + 4 && made.length === 2 && app.patch.nodes[b].bypass && $$('.node').length === n0 + 4;
    for (let i = 0; i < 4; i++) app.undo();
    return full && Object.keys(app.patch.nodes).length === n0;
  });
  await step('Tab menu: six families, a search, Enter adds', async () => {
    const n = Object.keys(app.patch.nodes).length; app.quickAdd(400, 300); await wait(50);
    const fams = $$('.tm-fams button').length; const input = $('.tab-menu input'); input.value = 'kaleid'; input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await wait(50);
    return fams === 6 && Object.keys(app.patch.nodes).length === n + 1 && !$('.tab-menu') ? true : `${fams} families`;
  });
  await step('a shader that does not compile is refused, a good one is added', async () => { let no = ''; try { await app.verify('write_shader', { code: 'vec4 render(vec2 uv) { return oops; }' }); } catch (err) { no = err.message; } await app.verify('write_shader', { code: OPS.shader.template }); return /compile/.test(no) && !!app.edit(() => app.api.write_shader({ code: OPS.shader.template })); });
  await step('an imported picture shows (it stayed black before)', async () => {
    const c = Object.assign(document.createElement('canvas'), { width: 320, height: 180 }); const g = c.getContext('2d'); g.fillStyle = '#e03010'; g.fillRect(0, 0, 320, 180);
    const file = await rl.smoke.image(c.toDataURL('image/png')); const p = P.emptyPatch(); P.addNode(p, OPS, 'image', { id: 'n', params: { file } });
    const [r] = await engine.ask('probe', { patch: p, ids: ['n'], wait: 1500 }, 30000);
    P.setParam(p, OPS, 'n', 'file', 'missing.png'); const [gone] = await engine.ask('probe', { patch: p, ids: ['n'], wait: 800 }, 30000);
    return r.mean[0] > 150 && r.mean[2] < 60 && /computer/.test(gone.error ?? '') ? true : JSON.stringify([r, gone]);
  });
  await step('the output: opens, shows the engine\'s picture, closes', async () => {
    app.openOutput({ full: false }); const c = await until(() => app.outWin?.document?.querySelector('#out canvas'), 8000); if (!c) return 'no canvas';
    await until(() => app.output.open, 3000); await wait(400); const size = c.width === engine.size.width && c.height === engine.size.height;
    app.closeOutput(); return !!(await until(() => !app.output.open && !app.outWin, 5000)) && size;
  });
  await step('the graphics card stops, then comes back: the show goes on', async () => { const n = engine.starts; await engine.ask('lose'); await wait(200); const f = engine.state.frames; return !!(await until(() => engine.state.frames > f + 5, 12000)) && engine.starts === n; });
  await step('the engine hangs: another one takes over with the same patch', async () => { const n = engine.starts; engine.ask('hang', { ms: 9000 }, 30000).catch(() => {}); if (!(await until(() => engine.starts > n, 15000))) return 'not restarted'; const p = await until(() => engine.picture().catch(() => null), 15000); return !!p?.url && !!(await linked()); });
  await step('preferences: always open on General; every page', async () => { app.panels.settings('about'); await wait(80); closeWindows(); app.panels.settings(); await wait(80); const first = app.settingsWin.page === 'general'; for (const x of ['look', 'output', 'ai', 'agent', 'keyboard', 'about', 'general']) { app.panels.settings(x); await wait(60); if (!$('.settings-content')?.textContent) return x; } closeWindows(); return first; });
  await step('appearance: the same as Reboxed, or its own', async () => {
    const seen = () => document.documentElement.dataset.theme; await rl.smoke.reboxed({ theme: 'neon' }); await app.look.refresh(); const same = seen() === 'neon';
    app.look.set('theme', 'ember'); await rl.smoke.reboxed({ theme: 'forest' }); await app.look.refresh(); const own = seen() === 'ember'; app.look.follow(true); await app.look.refresh(); const back = seen() === 'forest';
    await rl.smoke.reboxed({}); await app.look.refresh(); return same && own && back ? true : `${same} ${own} ${back}`;
  });
  await step('licence: over, the output goes dark and the window asks for a key', async () => { const now = app.licence; app.applyLicence({ ...now, mode: 'expired', reason: 'beta' }); await wait(60); const gate = !!$('.licence-gate') && engine.look.dark === true; app.applyLicence(now); await wait(60); return gate && !$('.licence-gate') && !engine.look.dark; });
  await step('collection: save, export to .rltd, read back', async () => {
    const name = `Smoke ${Date.now()}`; await rl.patch.save(name, app.patch, {}); const to = `${await rl.smoke.dir()}\\smoke.rltd`; await rl.rltd.exportTo([name], to); const inside = await rl.rltd.open(to); await rl.patch.remove(name);
    return JSON.stringify(inside).includes(name) && !(await rl.patch.list()).some((x) => (x.name ?? x) === name);
  });
  await step('collection: a list, found by name and sorted', async () => {
    const names = ['Smoke b10', 'Smoke b9', 'Smoke z1']; for (const n of names) await rl.patch.save(n, app.patch, {}); await app.collection.open();
    const rows = () => [...document.querySelectorAll('.clist-rows .crow b')].map((b) => b.textContent).filter((n) => names.includes(n)); const find = $('.coll-top input'); find.value = 'smoke b'; find.dispatchEvent(new Event('input'));
    const found = rows().length; $('.chead[data-by=name]').click(); const order = rows().join(); closeWindows(); for (const n of names) await rl.patch.remove(n);
    return found === 2 && order === 'Smoke b9,Smoke b10' ? true : `${found} ${order}`;
  });
  await step('frames keep coming', async () => { const f = engine.state.frames; await wait(2000); const n = engine.state.frames - f; return { ok: n > 20, info: `${n} in 2 s` }; });
  engine.send({ k: 'audio', values: SILENT }); app.edit(() => app.api.new_patch({ patch: PRESETS[0] })); await wait(500);
  rl.smoke.done({ ok: steps.every((s) => s.ok), steps });
}
