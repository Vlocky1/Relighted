// The collection window: the saved patches with their picture (open, rename, delete, tick), the starting
// points, and the .rltd file that carries a collection (with its images and videos) to another Relighted.
import { contextMenu, h, modal, put, toast } from '../dom.js';
import { icon } from '../icons.js';
import { PRESETS } from '../../shared/presets.js';
import { OPS } from '../../shared/ops.js';
import { sanitize } from '../../shared/patch.js';
import { contentKey, safeName } from '../../shared/collection.js';
import { errText, locale, tx } from '../../shared/i18n.js';

const patches = (n) => (n === 1 ? tx('1 patch') : tx`${n} patches`);
const media = (n) => (n === 0 ? tx('no image or video') : n === 1 ? tx('1 image or video') : tx`${n} images and videos`);
const nodes = (n) => (n === 1 ? tx('1 node') : tx`${n} nodes`);
const size = (n) => (n >= 1e9 ? tx`${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? tx`${(n / 1e6).toFixed(1)} MB` : tx`${Math.max(1, Math.round(n / 1e3))} KB`);
const picture = (thumb) => (thumb ? h('img', { src: thumb, alt: '', draggable: 'false', decoding: 'async' }) : h('span.nopic', {}, tx('no picture yet')));

export class CollectionWindow {
  constructor(app) { this.app = app; this.ticked = new Set(); this.query = ''; this.sort = { by: 'at', dir: -1 }; }

  /** The output as a small picture (none when there is nothing to draw). */
  async thumb() {
    if (!this.app.patch.output) return undefined;
    try { return (await this.app.engine.picture({ width: 320, type: 'image/jpeg', quality: 0.8 })).url; } catch { return undefined; }
  }

  /** Ctrl+S / Save: over its own entry, or as a new one. A name used by another patch is asked about. */
  async save() {
    const { app } = this; const on = app.patch; const patch = structuredClone(app.patch); const thumb = await this.thumb();
    const done = (name) => {
      // still the same patch on screen (Undo and Open replace it): it carries its name in the collection
      if (app.patch === on || app.patch.name === patch.name) { app.patch.from = name; app.patch.name = name; app.changed('Save', { only: 'params' }); }
      toast(tx`Saved in your collection: “${name}”`); this.refresh(); return name;
    };
    try {
      const own = !!patch.from && patch.from.toLowerCase() === safeName(patch.name).toLowerCase();
      const r = await window.rl.patch.save(patch.name, patch, { thumb, replace: own });
      if (!r.exists) return done(r.name);
      return await new Promise((resolve) => {
        const as = (name, replace) => async () => {
          try { resolve(done((await window.rl.patch.save(name, patch, { thumb, replace })).name)); return true; } catch (err) { toast(tx`Not saved: ${errText(err)}`, { bad: true }); return false; }
        };
        modal(tx('This name is already used'), h('p', {}, tx`Another patch of your collection is called “${r.name}”.`), [
          { label: tx('Replace it'), run: as(r.name, true) },
          { label: tx`Keep both (“${r.free}”)`, primary: true, run: as(r.free, false) },
        ], { onClose: () => resolve(null) });
      });
    } catch (err) { toast(tx`Not saved: ${errText(err)}`, { bad: true }); return null; }
  }

  async openPatch(name) {
    try {
      const p = await window.rl.patch.load(name);
      this.app.edit(() => { this.app.api.new_patch({ patch: { ...p, name } }); this.app.patch.from = name; }, 'Open');
      this.win?.close();
    } catch (err) { toast(tx`Could not open “${name}”: ${errText(err)}`, { bad: true }); }
  }

  async open() {
    this.win?.close();
    this.ticked.clear(); this.query = '';
    this.body = h('div.coll');
    const win = this.win = modal(tx('Collection'), this.body, [], { cls: 'wide coll-dialog', onClose: () => { if (this.win === win) this.win = null; } });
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
    if (!body.isConnected) return;
    const exp = h('button.dbtn', { disabled: !list.some((p) => !p.broken), title: tx('One .rltd file with the patches, their images and videos, for another Relighted'), onclick: () => this.exportFile(list) });
    const paint = () => put(exp, this.ticked.size ? tx`Export ${patches(this.ticked.size)}…` : tx('Export all…'));
    paint();
    const line = (p) => h(`div.crow${p.name === from ? '.now' : ''}${p.broken ? '.broken' : ''}`, { tabIndex: 0, title: p.broken ? tx('This file cannot be read') : tx`Open “${p.name}”`,
      onclick: (e) => { if (!p.broken && !e.target.closest('button, input')) this.openPatch(p.name); },
      onkeydown: (e) => { if (e.key === 'Enter' && e.target === e.currentTarget && !p.broken) this.openPatch(p.name); },
      oncontextmenu: (e) => { e.preventDefault(); this.menu(e, p); } },
      p.broken ? h('span') : h('input', { type: 'checkbox', checked: this.ticked.has(p.name), title: tx('Choose what to export'), onchange: (e) => { if (e.target.checked) this.ticked.add(p.name); else this.ticked.delete(p.name); paint(); } }),
      h('span.mini', {}, p.broken ? h('span.nopic', {}, '!') : p.thumb ? picture(p.thumb) : icon('image')),
      h('span.cname', {}, h('b', {}, p.name), p.broken ? h('small', {}, tx('unreadable file')) : p.name === from ? h('small.cnow', {}, edited ? tx('open · changes not saved') : tx('open')) : null),
      h('span.cnum', {}, p.broken ? '' : nodes(p.nodes ?? 0)),
      h('span.cnum', {}, new Date(p.at).toLocaleDateString(locale)),
      h('span.cact', {}, p.broken ? null : h('button.ghost', { title: tx('Rename'), onclick: () => this.rename(p.name) }, icon('pencil')),
        h('button.ghost', { title: tx('Delete (goes to the Windows recycle bin)'), onclick: (e) => this.remove(p.name, e.currentTarget) }, icon('trash'))));
    const rows = h('div.clist-rows', { role: 'list' });
    const draw = () => {
      const q = this.query.trim().toLowerCase(); const { by, dir } = this.sort; const of = { name: (p) => p.name.toLowerCase(), nodes: (p) => p.nodes ?? 0, at: (p) => p.at }[by];
      const seen = list.filter((p) => p.name.toLowerCase().includes(q)).sort((x, y) => (by === 'name' ? of(x).localeCompare(of(y), undefined, { numeric: true }) : of(x) - of(y)) * dir);
      rows.replaceChildren(...(seen.length ? seen.map(line) : [h('p.hint', {}, tx('No patch with this name.'))]));
      heads.forEach((b) => { const on = b.dataset.by === by; b.classList.toggle('on', on); b.dataset.dir = on ? (dir > 0 ? '▴' : '▾') : ''; });
    };
    const heads = [['name', tx('Name')], ['nodes', tx('Nodes')], ['at', tx('Saved')]].map(([by, label]) => h('button.chead', { dataset: { by }, onclick: () => { this.sort = { by, dir: this.sort.by === by ? -this.sort.dir : by === 'name' ? 1 : -1 }; draw(); } }, label));
    const find = h('input.text', { type: 'search', value: this.query, placeholder: tx('Find a patch…'), spellcheck: false, oninput: () => { this.query = find.value; draw(); } });
    draw();
    body.replaceChildren(
      h('div.coll-bar', {},
        h('button.dbtn.primary', { title: 'Ctrl+S', onclick: () => this.save() }, tx`Save “${app.patch.name}”`), h('span.spacer'),
        h('button.dbtn', { title: tx('Add the patches of a .rltd file (or drop the file on the window)'), onclick: () => this.importFile() }, tx('Import…')), exp),
      h('div.coll-top', {}, h('h4', {}, list.length ? tx`My patches (${list.length})` : tx('My patches')), list.length > 1 ? find : null),
      list.length ? h('div.clist', {}, h('div.crow.chdr', {}, h('span'), h('span'), ...heads, h('span')), rows) : h('p.hint', {}, tx('Nothing saved yet. Save the patch on screen, or import the .rltd file of another Relighted.')),
      h('h4', {}, tx('Starting points')),
      h('div.frow', {}, PRESETS.map((p) => h('button.dbtn', { onclick: () => { app.edit(() => app.api.new_patch({ patch: p }), 'Preset'); this.win?.close(); } }, tx(p.name)))));
  }

  menu(e, p) {
    contextMenu(e.clientX, e.clientY, [
      p.broken ? null : { label: tx('Open'), icon: 'play', action: () => this.openPatch(p.name) },
      p.broken ? null : { label: tx('Rename…'), icon: 'pencil', action: () => this.rename(p.name) },
      p.broken ? null : { label: tx('Export this patch…'), icon: 'upload', action: () => { this.ticked.clear(); this.exportFile([p]); this.refresh(); } },
      '-',
      { label: tx('Delete (goes to the Windows recycle bin)'), icon: 'trash', action: () => this.toBin(p.name) },
    ]);
  }

  rename(name) {
    const input = h('input.text.wide', { type: 'text', value: name, maxLength: 60, dataset: { focus: '' } });
    modal(tx('Rename'), input, [{ label: tx('Rename'), primary: true, run: async () => {
      try {
        const n = await window.rl.patch.rename(name, input.value); const p = this.app.patch;
        if (p.from === name) { if (p.name === name) p.name = n; p.from = n; this.app.changed('Rename', { only: 'params' }); }
        if (this.ticked.delete(name)) this.ticked.add(n);
        this.refresh(); return true;
      } catch (err) { toast(errText(err), { bad: true }); return false; }
    } }]);
    input.select();
  }

  /** The first click asks, the second deletes. */
  async remove(name, btn) {
    if (!btn.classList.contains('sure')) {
      btn.classList.add('sure'); btn.replaceChildren(tx('Delete?'));
      setTimeout(() => { btn.classList.remove('sure'); btn.replaceChildren(icon('trash')); }, 3000);
      return;
    }
    await this.toBin(name);
  }

  async toBin(name) {
    try { await window.rl.patch.remove(name); toast(tx`“${name}” is in the recycle bin`); } catch (err) { toast(tx`Not deleted: ${errText(err)}`, { bad: true }); }
    this.refresh();
  }

  /** A long copy, with its percentage in a message. */
  async busy(label, run) {
    const off = window.rl.rltd.onProgress((f) => toast(`${label} ${Math.round(f * 100)} %`, { ms: 60000, key: 'copy' }));
    try { return await run(); } finally { off(); document.querySelectorAll('.toast[data-key=copy]').forEach((t) => t.remove()); }
  }

  async exportFile(list, path) {
    const names = list.filter((p) => !p.broken && (!this.ticked.size || this.ticked.has(p.name))).map((p) => p.name);
    try {
      const r = await this.busy(tx('Exporting…'), () => window.rl.rltd.exportTo(names, path));
      if (!r) return null;
      const said = tx`Exported: ${patches(r.patches)}, ${media(r.media)} (${size(r.size)})`;
      toast(r.missing.length ? tx`${said} · ${r.missing.length} not found on this computer` : said, { bad: r.missing.length > 0, ms: 6000 });
      return r;
    } catch (err) { toast(tx`Not exported: ${errText(err)}`, { bad: true, ms: 6000 }); return null; }
  }

  /** Look in a .rltd file first, then bring in what is ticked. Answers what came in, or null. */
  async importFile(path) {
    let f;
    try { f = await window.rl.rltd.open(path); } catch (err) { toast(errText(err), { bad: true, ms: 6000 }); return null; }
    if (!f) return null;
    if (f.patch) {
      if (this.app.edit(() => this.app.api.new_patch({ patch: f.patch }), 'Import')) { this.win?.close(); toast(tx('Patch opened: Ctrl+S keeps it in your collection')); }
      return null;
    }
    const picks = new Set(f.patches.filter((p) => p.state !== 'same').map((p) => p.i));
    const note = { new: () => tx('new'), same: () => tx('already in your collection'), renamed: (p) => tx`name taken: comes in as “${p.as}”` };
    const rows = f.patches.map((p) => h(`label.prow2${p.state === 'same' ? '.off' : ''}`, {},
      h('input', { type: 'checkbox', checked: picks.has(p.i), disabled: p.state === 'same', onchange: (e) => { if (e.target.checked) picks.add(p.i); else picks.delete(p.i); } }),
      h('span.mini', {}, picture(p.thumb)), h('b', {}, p.name), h('span.spacer'), h('small', {}, note[p.state](p))));
    const here = f.media - f.mediaNew;
    const what = `${patches(f.patches.length)}, ${media(f.media)}${here > 0 ? tx` (${here} already here)` : ''} · ${size(f.size)}.`;
    return new Promise((resolve) => {
      const m = modal(tx`Import ${f.file}`, h('div', {},
        h('p.hint', {}, `${what} ${tx('Nothing in your collection is replaced.')}`),
        h('div.plist', {}, rows)), [{ label: tx('Import'), primary: true, run: async () => {
        if (!picks.size) { toast(tx('Nothing new to import')); return false; }
        m.box.classList.add('busy');
        try {
          const r = await this.busy(tx('Importing…'), () => window.rl.rltd.importFrom(f.path, [...picks]));
          this.app.engine.retry();
          toast(tx`${patches(r.added.length)} added to your collection`);
          resolve(r);
          if (this.body?.isConnected) await this.refresh(); else { m.close(); await this.open(); }
          return true;
        } catch (err) { m.box.classList.remove('busy'); toast(tx`Not imported: ${errText(err)}`, { bad: true, ms: 6000 }); return false; }
      } }], { onClose: () => resolve(null) });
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
      if (f) this.importFile(window.rl.rltd.pathOf(f)); else toast(tx('Drop a Relighted collection (.rltd) here'), { bad: true });
    });
  }
}
