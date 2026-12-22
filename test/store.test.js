import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJson, writeSafe } from '../src/main/store.js';

test('files are written whole, the version before is kept, a damaged one is read from it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'relighted-store-'));
  try {
    const f = join(dir, 'patch.json');
    assert.equal(await readJson(f), null, 'nothing yet');
    await writeSafe(f, '{"n":1}', { backup: true });
    await writeSafe(f, '{"n":2}', { backup: true });
    assert.deepEqual(await readJson(f), { n: 2 });
    assert.equal(await readFile(`${f}.bak`, 'utf8'), '{"n":1}');
    await writeFile(f, '{"n":2'); // half written by something else
    assert.deepEqual(await readJson(f), { n: 1 });
    await writeFile(f, 'null'); // readable, but nothing in it
    assert.deepEqual(await readJson(f), { n: 1 });
    // many at once: the last one stays, no leftovers
    await Promise.all(Array.from({ length: 20 }, (_, i) => writeSafe(f, JSON.stringify({ n: i }))));
    assert.deepEqual(await readJson(f), { n: 19 });
    assert.deepEqual((await readdir(dir)).sort(), ['patch.json', 'patch.json.bak']);
    // a write that fails says so and leaves the file as it was
    await assert.rejects(writeSafe(join(dir, 'no', 'where.json'), 'x'));
    await assert.rejects(writeSafe(f, 5n));
    assert.deepEqual(await readJson(f), { n: 19 });
  } finally { await rm(dir, { recursive: true, force: true }); }
});
