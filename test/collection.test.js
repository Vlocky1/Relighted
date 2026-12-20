import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { Collection } from '../src/main/collection.js';
import { freeName, safeName } from '../src/shared/collection.js';

const patch = (file, x = 1) => ({
  v: 1, name: 'n', output: 'out',
  nodes: {
    pic: { id: 'pic', op: file?.endsWith('.mp4') ? 'video' : 'image', x, y: 0, params: { file: file ?? '' }, inputs: [], binds: {} },
    out: { id: 'out', op: 'output', x: 9, y: 0, params: {}, inputs: ['pic'], binds: {} },
  },
  signals: [{ name: 'k', kind: 'slider', value: 0.4 }],
});
const THUMB = 'data:image/jpeg;base64,AAAA';

/** Two computers (a, b) and the file going from one to the other. */
async function box(t) {
  const root = await mkdtemp(join(tmpdir(), 'rltd-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pc = async (n) => {
    const d = { patches: join(root, n, 'patches'), assets: join(root, n, 'assets') };
    await mkdir(d.patches, { recursive: true }); await mkdir(d.assets, { recursive: true });
    return Object.assign(new Collection(d), { d });
  };
  return { a: await pc('a'), b: await pc('b'), file: join(root, 'x.rltd') };
}

test('names: accents kept, what Windows refuses removed, free names', () => {
  assert.equal(safeName(' Été: néon/🔥. '), 'Été néon🔥');
  assert.equal(safeName('..\\..\\evil'), '....evil');
  assert.equal(safeName('CON'), 'Patch CON');
  assert.equal(safeName('_current'), 'Patch _current');
  assert.equal(safeName('///'), 'Untitled');
  assert.equal(freeName('A', ['a', 'A (2)']), 'A (3)');
  assert.equal(freeName('B', ['a']), 'B');
});

test('save never writes over another patch unless told; rename, delete, autosave hidden', async (t) => {
  const { a } = await box(t);
  await writeFile(join(a.d.patches, '_current.json'), '{}');
  assert.deepEqual(await a.save('Neon', patch(), { thumb: THUMB }), { name: 'Neon' });
  assert.deepEqual(await a.save('neon', patch(null, 5)), { exists: true, name: 'Neon', free: 'neon (2)' });
  assert.equal((await a.read('Neon')).nodes.pic.x, 1);
  await a.save('neon', patch(null, 5), { replace: true });
  assert.equal((await a.read('Neon')).nodes.pic.x, 5);
  await a.save('Other', patch());
  await assert.rejects(a.rename('Other', 'NEON'), /already/);
  assert.equal(await a.rename('Neon', 'NEON'), 'NEON');
  await a.remove('Other');
  await writeFile(join(a.d.patches, 'bad.json'), '{oops');
  const l = await a.list();
  assert.deepEqual(l.map((p) => [p.name, !!p.broken]).sort(), [['NEON', false], ['bad', true]]);
  await assert.rejects(a.read('../../x'), /No patch/);
});

test('.rltd to another Relighted: patches, signals, pictures, media; a second import adds nothing', async (t) => {
  const { a, b, file } = await box(t);
  const loop = Buffer.alloc(300000, 7);
  await writeFile(join(a.d.assets, 'k-loop.mp4'), loop);
  await writeFile(join(a.d.assets, 'k-sun.png'), 'sun');
  await writeFile(join(a.d.assets, 'unused.png'), 'no');
  await a.save('One', patch('k-loop.mp4'), { thumb: THUMB });
  await a.save('Two', patch('k-sun.png'));
  await a.save('Gone', patch('lost.png'));
  const r = await a.exportTo(file, ['One', 'Two', 'Gone']);
  assert.deepEqual([r.patches, r.media, r.missing], [3, 2, ['lost.png']]);
  // the other computer: the same picture under another name, something else under the video's name, its own "Two"
  await writeFile(join(b.d.assets, 'my-sun.png'), 'sun');
  await writeFile(join(b.d.assets, 'K-LOOP.mp4'), 'different');
  await b.save('Two', patch('my-sun.png', 77));
  const peek = await b.peek(file);
  assert.deepEqual(peek.patches.map((p) => [p.name, p.state, p.as]), [['One', 'new', 'One'], ['Two', 'renamed', 'Two (2)'], ['Gone', 'new', 'Gone']]);
  assert.equal(peek.mediaNew, 1);
  const got = await b.importFrom(file, [0, 1, 2]);
  assert.deepEqual([got.added, got.media], [['One', 'Two (2)', 'Gone'], 1]);
  const one = await b.read('One');
  assert.equal(one.nodes.pic.params.file, 'k-loop-2.mp4');
  assert.equal(one.thumb, THUMB);
  assert.deepEqual(one.signals, patch().signals);
  assert.equal(one.saved, (await a.read('One')).saved);
  assert.ok((await readFile(join(b.d.assets, 'k-loop-2.mp4'))).equals(loop));
  assert.equal(await readFile(join(b.d.assets, 'K-LOOP.mp4'), 'utf8'), 'different');
  assert.equal((await b.read('Two (2)')).nodes.pic.params.file, 'my-sun.png');
  assert.equal((await b.read('Two')).nodes.pic.x, 77);
  const again = await b.importFrom(file, [0, 1, 2]);
  assert.deepEqual([again.added, again.already, again.media], [[], 3, 0]);
  assert.equal((await readdir(b.d.assets)).length, 3);
});

test('only the chosen patches and their media come in', async (t) => {
  const { a, b, file } = await box(t);
  await writeFile(join(a.d.assets, '1.png'), 'one');
  await writeFile(join(a.d.assets, '2.png'), 'two');
  await a.save('A', patch('1.png'));
  await a.save('B', patch('2.png'));
  await a.exportTo(file, ['A', 'B']);
  await b.importFrom(file, [1]);
  assert.deepEqual([await b.names(), await readdir(b.d.assets)], [['B'], ['2.png']]);
});

test('damaged, cut, foreign or hostile files are refused and nothing is written', async (t) => {
  const { a, b, file } = await box(t);
  await writeFile(join(a.d.assets, '1.png'), 'hello');
  await a.save('A', patch('1.png'));
  const { size } = await a.exportTo(file, ['A']);
  const good = await readFile(file);
  const bent = Buffer.from(good); bent[size - 1] ^= 1;
  await writeFile(file, bent);
  await assert.rejects(b.importFrom(file, [0]), /damaged/);
  await writeFile(file, good); await truncate(file, size - 2);
  await assert.rejects(b.peek(file), /incomplete/);
  await writeFile(file, 'hello there, not a collection');
  await assert.rejects(b.peek(file), /not a Relighted/);
  await writeFile(file, 'RLTD0002 something newer');
  await assert.rejects(b.peek(file), /newer/);
  const evil = (name) => {
    const m = gzipSync(JSON.stringify({ format: 'rltd', v: 1, patches: [], media: [{ name, size: 0, sha256: '0'.repeat(64) }] }));
    const h = Buffer.alloc(12); h.write('RLTD0001'); h.writeUInt32LE(m.length, 8);
    return Buffer.concat([h, m]);
  };
  for (const n of ['..\\x.png', '../x.png', 'C:x.png', 'x.exe', 'x.png:ads.png']) {
    await writeFile(file, evil(n));
    await assert.rejects(b.peek(file), /damaged/, n);
  }
  assert.deepEqual([await readdir(b.d.assets), await readdir(b.d.patches)], [[], []]);
});
