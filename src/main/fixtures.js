// The lights somebody brought in or described (own.json in the app folder), and the files they come from.
import { readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { fromGdtf, fromQxf } from '../shared/dmx/convert.js';
import { cleanProfile } from '../shared/dmx/profile.js';
import { readJson, writeSafe } from './store.js';

const MAX = 64 * 1024 * 1024; const MAX_XML = 32 * 1024 * 1024;

/** One file out of a zip (a .gdtf is one). */
export function unzip(b, name) {
  let e = -1; for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (b.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('This file is damaged');
  let at = b.readUInt32LE(e + 16);
  for (let i = b.readUInt16LE(e + 10); i > 0 && at + 46 <= b.length && b.readUInt32LE(at) === 0x02014b50; i--) {
    const n = b.readUInt16LE(at + 28); const label = b.toString('utf8', at + 46, at + 46 + n);
    if (label.toLowerCase() === name) {
      const how = b.readUInt16LE(at + 10); const size = b.readUInt32LE(at + 20); const head = b.readUInt32LE(at + 42);
      const from = head + 30 + b.readUInt16LE(head + 26) + b.readUInt16LE(head + 28); const raw = b.subarray(from, from + size);
      if (how === 0) return raw; if (how === 8) return inflateRawSync(raw, { maxOutputLength: MAX_XML });
      throw new Error('This file is damaged');
    }
    at += 46 + n + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
  }
  throw new Error('This is not a GDTF fixture');
}

export async function readFixture(file) {
  if ((await stat(file)).size > MAX) throw new Error('This file is too large');
  const b = await readFile(file); const ext = extname(file).toLowerCase();
  if (ext === '.gdtf') return fromGdtf(unzip(b, 'description.xml').toString('utf8'));
  if (ext === '.qxf') return fromQxf(b.toString('utf8'));
  throw new Error('Relighted reads .qxf and .gdtf fixtures');
}

export class OwnFixtures {
  constructor(file) { this.file = file; }

  async list() { const l = await readJson(this.file, Array.isArray); return (Array.isArray(l) ? l : []).flatMap((p) => { try { return [cleanProfile(p)]; } catch { return []; } }); }

  /** Add lights; one with the same brand and model takes the place of the old one. */
  async add(list) {
    const now = await this.list(); const id = (p) => `${p.brand}/${p.model}`.toLowerCase();
    for (const p of list.map(cleanProfile)) { const i = now.findIndex((x) => id(x) === id(p)); if (i >= 0) now[i] = p; else now.push(p); }
    await writeSafe(this.file, JSON.stringify(now)); return now;
  }

  async remove(brand, model) { const now = (await this.list()).filter((p) => p.brand !== brand || p.model !== model); await writeSafe(this.file, JSON.stringify(now)); return now; }
}
