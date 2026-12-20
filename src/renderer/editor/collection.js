// The collection window: the saved patches with their picture (open, rename, delete, tick), the starting
// points, and the .rltd file that carries a collection (with its images and videos) to another Relighted.
import { h, toast, modal } from '../dom.js';
import { PRESETS } from '../../shared/presets.js';
import { OPS } from '../../shared/ops.js';
import { sanitize } from '../../shared/patch.js';
import { contentKey, safeName } from '../../shared/collection.js';

const why = (err) => String(err?.message ?? err).replace(/^Error invoking remote method '[^']*': (\w*Error: )?/, '');
const patches = (n) => `${n} patch${n === 1 ? '' : 'es'}`;
const media = (n) => `${n} image${n === 1 ? '' : 's'} / video${n === 1 ? '' : 's'}`;
const mb = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
const picture = (thumb) => (thumb ? h('img', { src: thumb, alt: '', draggable: 'false' }) : h('span.nopic', {}, 'no picture yet'));

export class CollectionWindow {
  constructor(app) { this.app = app; this.ticked = new Set(); }

  /** The output as a small picture (none when there is nothing to draw). */
  thumb() {
    const { app } = this;
    try {
      const c = document.createElement('canvas'); c.width = 320; c.height = 180;
      app.engine.render(app.patch, app.signals, performance.now() / 1000);
      const id = app.engine.shown(app.patch, app.patch.output);
      if (!id) return undefined;
      app.engine.preview(id, c.getContext('2d'));
      app.engine.present(app.expired ? null : id);
      return c.toDataURL('image/jpeg', 0.8);
    } catch { return undefined; }
  }

  /** Ctrl+S / Save: over its own entry, or as a new one. A name used by another patch is asked about. */
  async save() {
    const { app } = this; const patch = structuredClone(app.patch); const thumb = this.thumb();
    const done = (name) => { app.patch.from = name; app.patch.name = name; app.changed('Save', { keepPanel: true }); toast(`Saved in your collection: “${name}”`); this.refresh(); return name; };
    try {
      const own = !!patch.from && patch.from.toLowerCase() === safeName(patch.name).toLowerCase();
      const r = await window.rl.patch.save(patch.name, patch, { thumb, replace: own });
      if (!r.exists) return done(r.name);
      return await new Promise((resolve) => {
        const as = (name, replace) => async () => {
          try { resolve(done((await window.rl.patch.save(name, patch, { thumb, replace })).name)); return true; } catch (err) { toast(`Not saved: ${why(err)}`, { bad: true }); return false; }
        };
        modal('This name is already used', h('p', {}, `Another patch of your collection is called “${r.name}”.`), [
          { label: 'Replace it', run: as(r.name, true) },
          { label: `Keep both (“${r.free}”)`, primary: true, run: as(r.free, false) },
        ]);
      });
    } catch (err) { toast(`Not saved: ${why(err)}`, { bad: true }); return null; }
  }

  async openPatch(name) {
    try {
      const p = await window.rl.patch.load(name);
      this.app.edit(() => { this.app.api.new_patch({ patch: { ...p, name } }); this.app.patch.from = name; }, 'Open');
      this.win?.close();
    } catch (err) { toast(`Could not open “${name}”: ${why(err)}`, { bad: true }); }
  }

  async open() {
    document.querySelector('.coll')?.closest('.overlay')?.remove();
    this.ticked.clear();
    this.body = h('div.coll');
    this.win = modal('Collection', this.body, []);
    this.win.box.classList.add('wide');
    await this.refresh();
  }

  async refresh() {
    const { body, app } = this;
    if (!body?.isConnected) return;
    const list = await window.rl.patch.list();
    for (const n of this.ticked) if (!list.some((p) => p.name === n)) this.ticked.delete(n);
    // is what is on screen the same as its saved copy?
    const from = list.find((p) => p.name === app.patch.from && !p.broken)?.name;
    const kept = from ? await window.rl.patch.load(from).catch(() => null) : null;
    const edited = !!kept && contentKey(sanitize(kept, OPS)) !== contentKey(app.patch);
    const exp = h('button', { disabled: !list.some((p) => !p.broken), title: 'One .rltd file with the patches, their images and videos, for another Relighted', onclick: () => this.exportFile(list) });
    const paint = () => { exp.textContent = this.ticked.size ? `Export ${patches(this.ticked.size)}…` : 'Export all…'; };
    paint();
    const card = (p) => h(`div.pcard${p.name === from ? '.now' : ''}`, {},
      h('button.pic', { title: p.broken ? 'This file cannot be read' : `Open “${p.name}”`, disabled: !!p.broken, onclick: () => this.openPatch(p.name) }, p.broken ? h('span.nopic', {}, 'unreadable file') : picture(p.thumb)),
      p.broken ? null : h('input.tick', { type: 'checkbox', checked: this.ticked.has(p.name), title: 'Choose what to export', onchange: (e) => { if (e.target.checked) this.ticked.add(p.name); else this.ticked.delete(p.name); paint(); } }),
      h('div.pname', { title: p.name }, p.name),
      h('div.pinfo', {}, h('span', {}, p.name === from ? (edited ? 'open · changes not saved' : 'open') : `${p.nodes ?? 0} nodes · ${new Date(p.at).toLocaleDateString()}`), h('span.grow'),
        p.broken ? null : h('button.ghost', { title: 'Rename', onclick: () => this.rename(p.name) }, '✎'),
        h('button.ghost', { title: 'Delete (goes to the Windows recycle bin)', onclick: (e) => this.remove(p.name, e.currentTarget) }, '✕')));
    body.replaceChildren(
      h('div.coll-bar', {},
        h('button.primary', { title: 'Ctrl+S', onclick: () => this.save() }, `Save “${app.patch.name}”`), h('span.grow'),
        h('button', { title: 'Add the patches of a .rltd file (or drop the file on the window)', onclick: () => this.importFile() }, 'Import…'), exp),
      h('h4', {}, `My patches${list.length ? ` (${list.length})` : ''}`),
      list.length ? h('div.pgrid', {}, ...list.map(card)) : h('p.hint', {}, 'Nothing saved yet. Save the patch on screen, or import the .rltd file of another Relighted.'),
      h('h4', {}, 'Starting points'),
      h('div.row', {}, ...PRESETS.map((p) => h('button', { onclick: () => { app.edit(() => app.api.new_patch({ patch: p }), 'Preset'); this.win.close(); } }, p.name))));
  }

  rename(name) {
    const input = h('input', { type: 'text', value: name, maxLength: 60, style: { width: '100%' } });
    const go = async () => {
      try {
        const n = await window.rl.patch.rename(name, input.value); const p = this.app.patch;
        if (p.from === name) { if (p.name === name) p.name = n; p.from = n; this.app.changed('Rename', { keepPanel: true }); }
        if (this.ticked.delete(name)) this.ticked.add(n);
        this.refresh(); return true;
      } catch (err) { toast(why(err), { bad: true }); return false; }
    };
    const m = modal('Rename', input, [{ label: 'Rename', primary: true, run: go }]);
    input.addEventListener('keydown', async (e) => { if (e.key === 'Enter' && await go()) m.close(); });
    input.focus(); input.select();
  }

  /** The first click asks, the second deletes. */
  async remove(name, btn) {
    if (!btn.classList.contains('sure')) {
      btn.classList.add('sure'); btn.textContent = 'Delete?';
      setTimeout(() => { btn.classList.remove('sure'); btn.textContent = '✕'; }, 3000);
      return;
    }
    try { await window.rl.patch.remove(name); toast(`“${name}” is in the recycle bin`); } catch (err) { toast(`Not deleted: ${why(err)}`, { bad: true }); }
    this.refresh();
  }

  /** A long copy, with its percentage in a message. */
  async busy(label, run) {
    const off = window.rl.rltd.onProgress((f) => toast(`${label} ${Math.round(f * 100)} %`, { ms: 60000 }));
    try { return await run(); } finally { off(); }
  }

  async exportFile(list, path) {
    const names = list.filter((p) => !p.broken && (!this.ticked.size || this.ticked.has(p.name))).map((p) => p.name);
    try {
      const r = await this.busy('Exporting…', () => window.rl.rltd.exportTo(names, path));
      if (!r) return null;
      toast(`Exported: ${patches(r.patches)}, ${media(r.media)} (${mb(r.size)})${r.missing.length ? ` · ${r.missing.length} not found on this computer` : ''}`, { bad: r.missing.length > 0, ms: 6000 });
      return r;
    } catch (err) { toast(`Not exported: ${why(err)}`, { bad: true, ms: 6000 }); return null; }
  }

  /** Look in a .rltd file first, then bring in what is ticked. Answers what came in, or null. */
  async importFile(path) {
    let f;
    try { f = await window.rl.rltd.open(path); } catch (err) { toast(why(err), { bad: true, ms: 6000 }); return null; }
    if (!f) return null;
    if (f.patch) { this.app.edit(() => this.app.api.new_patch({ patch: f.patch }), 'Import'); this.win?.close(); toast('Patch opened: Ctrl+S keeps it in your collection'); return null; }
    const picks = new Set(f.patches.filter((p) => p.state !== 'same').map((p) => p.i));
    const note = { new: () => 'new', same: () => 'already in your collection', renamed: (p) => `name taken: comes in as “${p.as}”` };
    const rows = f.patches.map((p) => h(`label.prow2${p.state === 'same' ? '.off' : ''}`, {},
      h('input', { type: 'checkbox', checked: picks.has(p.i), disabled: p.state === 'same', onchange: (e) => { if (e.target.checked) picks.add(p.i); else picks.delete(p.i); } }),
      h('span.mini', {}, picture(p.thumb)), h('b', {}, p.name), h('span.grow'), h('small', {}, note[p.state](p))));
    return new Promise((resolve) => {
      const m = modal(`Import ${f.file}`, h('div', {},
        h('p.hint', {}, `${patches(f.patches.length)}, ${media(f.media)}${f.media ? ` (${f.media - f.mediaNew} already here)` : ''} · ${mb(f.size)}. Nothing in your collection is replaced.`),
        h('div.plist', {}, ...rows)), [{ label: 'Import', primary: true, run: async () => {
        if (!picks.size) { toast('Nothing new to import'); return false; }
        m.box.classList.add('busy');
        try {
          const r = await this.busy('Importing…', () => window.rl.rltd.importFrom(f.path, [...picks]));
          if (this.body?.isConnected) await this.refresh(); else await this.open();
          toast(`${patches(r.added.length)} added to your collection`);
          m.close(); resolve(r); return true;
        } catch (err) { m.box.classList.remove('busy'); toast(`Not imported: ${why(err)}`, { bad: true, ms: 6000 }); return false; }
      } }]);
    });
  }

  /** A .rltd file dropped anywhere on the window. */
  listenDrops() {
    const isFile = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
    window.addEventListener('dragover', (e) => { if (isFile(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
    window.addEventListener('drop', (e) => {
      if (!isFile(e)) return;
      e.preventDefault();
      const f = [...e.dataTransfer.files].find((x) => /\.rltd$/i.test(x.name));
      if (f) this.importFile(window.rl.rltd.pathOf(f)); else toast('Drop a Relighted collection (.rltd) here', { bad: true });
    });
  }
}
