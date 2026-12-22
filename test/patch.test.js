import test from 'node:test';
import assert from 'node:assert/strict';
import { OPS } from '../src/shared/ops.js';
import * as P from '../src/shared/patch.js';
import { PRESETS } from '../src/shared/presets.js';

test('add, connect, order, remove', () => {
  const p = P.emptyPatch();
  P.addNode(p, OPS, 'noise', { id: 'n' });
  P.addNode(p, OPS, 'blur', { id: 'b' });
  P.addNode(p, OPS, 'output', { id: 'o' });
  P.connect(p, 'n', 'b', 0, OPS); P.connect(p, 'b', 'o', 0, OPS);
  assert.equal(p.output, 'o');
  assert.deepEqual(P.renderOrder(p, 'o', OPS), ['n', 'b', 'o']);
  assert.throws(() => P.connect(p, 'o', 'b', 0, OPS), /loop/);
  P.removeNode(p, 'b');
  assert.deepEqual(p.nodes.o.inputs, [null]);
});

test('params are clamped and typed', () => {
  const p = P.emptyPatch();
  P.addNode(p, OPS, 'shape', { id: 's' });
  assert.equal(P.setParam(p, OPS, 's', 'size', 99), 1.5);
  assert.equal(P.setParam(p, OPS, 's', 'sides', 4.6), 5);
  assert.equal(P.setParam(p, OPS, 's', 'shape', 'nope'), 'circle');
  assert.deepEqual(P.setParam(p, OPS, 's', 'color', [2, -1, 0.5]), [1, 0, 0.5]);
  assert.throws(() => P.setParam(p, OPS, 's', 'zzz', 1), /no parameter/);
});

test('links to signals: only number params, removable', () => {
  const p = P.emptyPatch();
  P.addNode(p, OPS, 'shape', { id: 's' });
  const b = P.bind(p, OPS, 's', 'size', { src: 'pulse', amount: 0.2, smooth: 5 });
  assert.equal(b.smooth, 0.99);
  assert.throws(() => P.bind(p, OPS, 's', 'color', { src: 'pulse' }), /cannot follow/);
  P.bind(p, OPS, 's', 'size', null);
  assert.deepEqual(p.nodes.s.binds, {});
});

test('sanitize drops what is broken and keeps the rest', () => {
  const p = P.sanitize({ name: 'x', output: 'o', nodes: {
    a: { op: 'noise', params: { scale: 1e9, bogus: 1 } },
    bad: { op: 'no-such-op' },
    'Bad Id': { op: 'solid' },
    o: { op: 'output', inputs: ['a', 'ghost'], binds: { bright: { src: 'drums', amount: 1 } } },
  } }, OPS);
  assert.deepEqual(Object.keys(p.nodes).sort(), ['a', 'o']);
  assert.equal(p.nodes.a.params.scale, 30);
  assert.deepEqual(p.nodes.o.inputs, ['a']);
  assert.equal(p.nodes.o.binds.bright.src, 'drums');
});

test('presets are valid patches with an output', () => {
  for (const pr of PRESETS) {
    const p = P.sanitize(pr, OPS);
    assert.ok(p.output, pr.name);
    assert.equal(Object.keys(p.nodes).length, Object.keys(pr.nodes).length, pr.name);
    assert.ok(P.renderOrder(p, p.output, OPS).length >= 3, pr.name);
  }
});

test('whatever a file holds, a patch comes out of it', () => {
  for (const raw of [null, 5, 'x', [], { nodes: null }, { nodes: [] }, { nodes: { a: null } }, { nodes: { a: { op: 'blur', inputs: 'zz', binds: 3, params: 'q', x: 'NaN', y: 1e99 } }, output: {}, signals: 7 }, { nodes: { a: { op: 'constructor' } } }]) {
    const p = P.sanitize(raw, OPS);
    assert.ok(p && typeof p.nodes === 'object');
    for (const n of Object.values(p.nodes)) assert.ok(Number.isFinite(n.x) && Math.abs(n.y) <= 1e6 && Array.isArray(n.inputs));
  }
});
