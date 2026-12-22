// Small files written so that a power cut or a full disk never leaves half of one: the new text goes
// next to the file, then takes its place in one move. `backup` keeps the version before as <file>.bak,
// read when the file itself cannot be.
import { copyFile, readFile, rename, rm, writeFile } from 'node:fs/promises';

const line = new Map(); // file -> the write under way (two writes of the same file never cross)
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** @param {string} file @param {string | Buffer} data @param {{backup?: boolean}} [o] */
export function writeSafe(file, data, { backup = false } = {}) {
  const run = async () => {
    const part = `${file}.part`;
    try {
      await writeFile(part, data);
      if (backup) await copyFile(file, `${file}.bak`).catch(() => {}); // the first time there is nothing to keep
      // an antivirus or a backup program may hold the file for a moment
      for (let i = 0; ; i++) { try { await rename(part, file); return; } catch (err) { if (i >= 5) throw err; await pause(40 * (i + 1)); } }
    } catch (err) { await rm(part, { force: true }).catch(() => {}); throw err; }
  };
  const next = (line.get(file) ?? Promise.resolve()).catch(() => {}).then(run);
  line.set(file, next);
  next.catch(() => {}).finally(() => { if (line.get(file) === next) line.delete(file); });
  return next;
}

/** What a JSON file holds; when it is missing or damaged, what its .bak holds; else null. */
export async function readJson(file, ok = (x) => x !== null && typeof x === 'object') {
  for (const f of [file, `${file}.bak`]) {
    try { const x = JSON.parse(await readFile(f, 'utf8')); if (ok(x)) return x; } catch { /* the next one */ }
  }
  return null;
}
