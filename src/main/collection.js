// The patch collection on disk (one JSON file per patch) and the .rltd file that carries it to another
// Relighted: "RLTD0001", u32 manifest length, manifest (gzipped JSON: the patches with their pictures,
// the list of media), then every image / video used, one after the other. Media are streamed (videos can
// be large), checked by SHA-256, and only land in the library once the whole file is good.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readFile, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { gunzip, gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { writeSafe } from './store.js';
import { cleanThumb, contentKey, freeName, MEDIA_EXT, mediaOf, patchFields, renameMedia, safeName } from '../shared/collection.js';

const MAGIC = 'RLTD0001';
const MAX_MANIFEST = 256 * 1024 * 1024;
const pack = promisify(gzip); const unpack = promisify(gunzip);
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const baseOf = (n) => n.replace(/ \(\d+\)$/, '').toLowerCase();
const okMedia = (n) => typeof n === 'string' && n.length < 200 && n === basename(n) && MEDIA_EXT.test(n) && !/[<>:"/\\|?*\x00-\x1f]/.test(n);

async function sha(file) { const h = createHash('sha256'); await pipeline(createReadStream(file), h); return h.digest('hex'); }

export class Collection {
  /** @param {{patches: string, assets: string, trash?: (file: string) => Promise<void>}} o folders, and how a patch is thrown away */
  constructor({ patches, assets, trash = unlink }) { this.dir = patches; this.assets = assets; this.trash = trash; this.hashes = new Map(); }

  file(name) { return join(this.dir, `${safeName(name)}.json`); }

  async names() { return (await readdir(this.dir).catch(() => [])).filter((f) => f.endsWith('.json') && f !== '_current.json').map((f) => f.slice(0, -5)); }

  async read(name) {
    if ((await this.names()).includes(name)) return JSON.parse(await readFile(join(this.dir, `${name}.json`), 'utf8'));
    throw new Error(`No patch “${name}” in the collection`);
  }

  /** Every patch, the last saved first. An unreadable file is shown as such. */
  async list() {
    const out = await Promise.all((await this.names()).map(async (name) => {
      const at = await stat(join(this.dir, `${name}.json`)).then((s) => s.mtimeMs).catch(() => 0);
      try {
        const p = await this.read(name);
        return { name, at: Number.isFinite(Date.parse(p.saved)) ? Date.parse(p.saved) : at, nodes: Object.keys(p.nodes ?? {}).length, thumb: cleanThumb(p.thumb) };
      } catch { return { name, at, broken: true }; }
    }));
    return out.sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));
  }

  async write(name, patch, { thumb, saved = new Date().toISOString() } = {}) {
    const f = join(this.dir, `${name}.json`); const tmp = join(this.dir, `${randomUUID()}.part`);
    await writeFile(tmp, JSON.stringify({ ...patchFields(patch, name), saved, ...(cleanThumb(thumb) ? { thumb } : {}) }, null, 1));
    await rename(tmp, f);
  }

  /** Save under `name`. Another patch already has it: {exists: true}, nothing written, unless `replace`. */
  async save(name, patch, { thumb, replace = false } = {}) {
    const n = safeName(name);
    const there = (await this.names()).find((x) => same(x, n));
    if (there && !replace) return { exists: true, name: there, free: freeName(n, await this.names()) };
    await this.write(there ?? n, patch, { thumb });
    return { name: there ?? n };
  }

  async rename(from, to) {
    const n = safeName(to); const p = await this.read(from);
    if (n === from) return n;
    if ((await this.names()).some((x) => same(x, n) && !same(x, from))) throw new Error(`“${n}” is already in the collection`);
    await writeSafe(join(this.dir, `${from}.json`), JSON.stringify({ ...p, name: n }, null, 1));
    await rename(join(this.dir, `${from}.json`), join(this.dir, `${n}.json`));
    return n;
  }

  async remove(name) {
    if ((await this.names()).includes(name)) await this.trash(join(this.dir, `${name}.json`));
    return true;
  }

  // ---- .rltd
  /** Write the patches `names` and the media they use. @returns {{patches, media, size, missing: string[]}} */
  async exportTo(path, names, { app = '', onProgress = () => {} } = {}) {
    const patches = [];
    for (const name of names) { const p = await this.read(name); patches.push({ ...patchFields(p, name), saved: p.saved, thumb: cleanThumb(p.thumb) }); }
    if (!patches.length) throw new Error('No patch to export');
    const media = []; const missing = [];
    for (const name of new Set(patches.flatMap(mediaOf))) {
      const f = join(this.assets, basename(name));
      const s = okMedia(name) ? await stat(f).catch(() => null) : null;
      if (s?.isFile()) media.push({ name, size: s.size, sha256: await sha(f) }); else missing.push(name);
    }
    const manifest = await pack(JSON.stringify({ format: 'rltd', v: 1, app, made: new Date().toISOString(), patches, media }));
    const head = Buffer.alloc(12); head.write(MAGIC, 'latin1'); head.writeUInt32LE(manifest.length, 8);
    const total = media.reduce((a, m) => a + m.size, 0); let done = 0;
    const tmp = `${path}.part`;
    try {
      await writeFile(tmp, Buffer.concat([head, manifest]));
      for (const m of media) {
        const src = createReadStream(join(this.assets, m.name));
        src.on('data', (b) => { done += b.length; onProgress(done / total); });
        await pipeline(src, createWriteStream(tmp, { flags: 'a' }));
      }
      const size = (await stat(tmp)).size;
      if (size !== 12 + manifest.length + total) throw new Error('An image or a video changed during the export: try again');
      await rename(tmp, path);
      return { patches: patches.length, media: media.length, size, missing };
    } catch (err) { await rm(tmp, { force: true }); throw err; }
  }

  async manifest(path) {
    const fh = await open(path, 'r');
    try {
      const size = (await fh.stat()).size;
      const head = Buffer.alloc(12); await fh.read(head, 0, 12, 0);
      if (head.toString('latin1', 0, 8) !== MAGIC) throw new Error(head.toString('latin1', 0, 4) === 'RLTD' ? 'This file was made by a newer Relighted: update this one first' : 'This is not a Relighted collection (.rltd)');
      const len = head.readUInt32LE(8);
      if (12 + len > size) throw new Error('This file is incomplete: copy or export it again');
      const z = Buffer.alloc(len); await fh.read(z, 0, len, 12);
      let m;
      try { m = JSON.parse((await unpack(z, { maxOutputLength: MAX_MANIFEST })).toString('utf8')); } catch { throw new Error('This file is damaged: copy or export it again'); }
      if (m?.v > 1) throw new Error('This file was made by a newer Relighted: update this one first');
      if (m?.format !== 'rltd' || !Array.isArray(m.patches) || !Array.isArray(m.media)) throw new Error('This is not a Relighted collection (.rltd)');
      let at = 12 + len;
      for (const x of m.media) {
        if (!okMedia(x?.name) || !Number.isSafeInteger(x.size) || x.size < 0 || !/^[0-9a-f]{64}$/.test(x.sha256)) throw new Error('This file is damaged: copy or export it again');
        x.at = at; at += x.size;
      }
      if (at !== size) throw new Error('This file is incomplete: copy or export it again');
      m.patches = m.patches.map((p) => ({ ...patchFields(p, safeName(p?.name)), saved: Number.isFinite(Date.parse(p?.saved)) ? p.saved : undefined, thumb: cleanThumb(p?.thumb) }));
      return { ...m, size };
    } finally { await fh.close(); }
  }

  async localHash(name) {
    const f = join(this.assets, name); const s = await stat(f); const key = `${name}|${s.size}|${s.mtimeMs}`;
    if (!this.hashes.has(key)) this.hashes.set(key, await sha(f));
    return this.hashes.get(key);
  }

  /** Where each media of the file is (or will be) here: the same picture is never copied twice. */
  async placeMedia(media) {
    const here = (await readdir(this.assets).catch(() => [])).filter((n) => MEDIA_EXT.test(n));
    const sizes = new Map(); for (const n of here) sizes.set(n, (await stat(join(this.assets, n)).catch(() => null))?.size);
    const taken = new Set(here); const map = new Map(); const copy = [];
    for (const m of media) {
      let found = null;
      for (const n of here.filter((x) => sizes.get(x) === m.size).sort((a, b) => (b === m.name) - (a === m.name))) if ((await this.localHash(n)) === m.sha256) { found = n; break; }
      if (!found) {
        const dot = m.name.lastIndexOf('.'); const ext = m.name.slice(dot);
        found = m.name;
        for (let i = 2; [...taken].some((t) => same(t, found)); i++) found = `${m.name.slice(0, dot)}-${i}${ext}`;
        taken.add(found); copy.push({ ...m, to: found });
      }
      map.set(m.name, found);
    }
    return { map, copy };
  }

  /** Compare the patches of a file with the collection: 'new', 'same' (already here) or 'renamed' (name taken by another patch). */
  async compare(m) {
    const { map, copy } = await this.placeMedia(m.media);
    const mine = [];
    for (const name of await this.names()) { try { mine.push({ name, key: contentKey(await this.read(name)) }); } catch { mine.push({ name, key: null }); } }
    const taken = mine.map((x) => x.name);
    const patches = m.patches.map((p) => {
      const patch = renameMedia(p, map);
      const twin = mine.find((x) => baseOf(x.name) === baseOf(p.name) && x.key === contentKey(patch));
      if (twin) return { patch, state: 'same', name: twin.name };
      const name = freeName(p.name, taken); taken.push(name);
      return { patch, state: name === p.name ? 'new' : 'renamed', name };
    });
    return { patches, copy };
  }

  /** What is in a .rltd file, for the import window. */
  async peek(path) {
    const m = await this.manifest(path); const c = await this.compare(m);
    return {
      path, file: basename(path), made: m.made, size: m.size, media: m.media.length, mediaNew: c.copy.length,
      patches: c.patches.map((x, i) => ({ i, name: m.patches[i].name, as: x.name, state: x.state, nodes: Object.keys(x.patch.nodes).length, thumb: m.patches[i].thumb })),
    };
  }

  /** Bring the chosen patches (indexes) and their media in. Nothing here is replaced. */
  async importFrom(path, picks, { onProgress = () => {} } = {}) {
    const all = await this.manifest(path);
    const chosen = new Set(picks);
    const patches = all.patches.filter((_p, i) => chosen.has(i));
    const used = new Set(patches.flatMap(mediaOf));
    const c = await this.compare({ patches, media: all.media.filter((x) => used.has(x.name)) });
    const stage = join(this.assets, `.import-${randomUUID()}`);
    const total = c.copy.reduce((a, x) => a + x.size, 0); let done = 0;
    try {
      if (c.copy.length) await mkdir(stage, { recursive: true });
      for (const x of c.copy) {
        const out = join(stage, x.to); const h = createHash('sha256');
        if (x.size) {
          const src = createReadStream(path, { start: x.at, end: x.at + x.size - 1 });
          src.on('data', (b) => { h.update(b); done += b.length; onProgress(done / total); });
          await pipeline(src, createWriteStream(out));
        } else await writeFile(out, '');
        if (h.digest('hex') !== x.sha256) throw new Error('This file is damaged: copy or export it again. Nothing was imported');
      }
      for (const x of c.copy) await rename(join(stage, x.to), join(this.assets, x.to));
    } finally { await rm(stage, { recursive: true, force: true }); }
    const added = [];
    for (const x of c.patches) if (x.state !== 'same') { await this.write(x.name, x.patch, { thumb: x.patch.thumb ?? patches[c.patches.indexOf(x)].thumb, saved: patches[c.patches.indexOf(x)].saved }); added.push(x.name); }
    return { added, already: c.patches.length - added.length, media: c.copy.length };
  }
}
