import test from 'node:test';
import assert from 'node:assert/strict';
import { OPS } from '../src/shared/ops.js';
import { compileExpr, evalSignals } from '../src/shared/sigops.js';
import { Signals } from '../src/shared/signals.js';
import * as P from '../src/shared/patch.js';

const run = (patch, sig, store = new Map(), dt = 1 / 60) => evalSignals(patch, OPS, sig, store, { dt, t: 1, midi: sig.midi });

test('MIDI knob 0–127 → Range 0–1 and → Binary bits, published as op.<id>.<channel>', () => {
  const p = P.emptyPatch('t');
  P.addNode(p, OPS, 'midiin', { id: 'knob', params: { type: 'cc', channel: 1, number: 21 } });
  P.addNode(p, OPS, 'range', { id: 'r' }); P.connect(p, 'knob', 'r', 0, OPS);
  P.addNode(p, OPS, 'binary', { id: 'b', params: { bits: 7 } }); P.connect(p, 'knob', 'b', 0, OPS);
  const sig = new Signals(); sig.takeMidi([0xb0, 21, 100]);
  const o = run(p, sig);
  assert.deepEqual(o.knob[0], ['value', 100]);
  assert.ok(Math.abs(sig.get('op.r.value') - 100 / 127) < 1e-9);
  assert.equal(sig.get('op.b.int'), 100);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map((i) => sig.get(`op.b.bit${i}`)), [0, 0, 1, 0, 0, 1, 1]);
  assert.equal(sig.midi.log[0].key, 'midi.cc.1.21');
});

test('signal wires only go into signal nodes; a signal drives an image knob through a link', () => {
  const p = P.emptyPatch('t');
  P.addNode(p, OPS, 'constant', { id: 'k', params: { value: 0.25 } });
  P.addNode(p, OPS, 'noise', { id: 'n' }); P.addNode(p, OPS, 'blur', { id: 'bl' });
  assert.throws(() => P.connect(p, 'k', 'bl', 0, OPS), /signal/);
  assert.throws(() => P.connect(p, 'n', 'k', 0, OPS));
  P.addNode(p, OPS, 'math', { id: 'm' });
  assert.throws(() => P.connect(p, 'n', 'm', 0, OPS));
  P.connect(p, 'k', 'm', 0, OPS);
  const sig = new Signals(); run(p, sig);
  const pd = P.paramDef(OPS, p.nodes.bl, Object.keys(p.nodes.bl.params)[0]);
  P.bind(p, OPS, 'bl', pd.id, { src: 'op.k.value', amount: 1 });
  assert.equal(sig.apply('x', 0, p.nodes.bl.binds[pd.id], pd), Math.min(pd.max, 0.25));
});

test('math, compare, round, toggle, counter, smooth, trigger, select, merge', () => {
  const p = P.emptyPatch('t');
  const add = (op, id, params = {}, ins = []) => { P.addNode(p, OPS, op, { id, params }); ins.forEach((x, i) => x && P.connect(p, x, id, i, OPS)); };
  add('constant', 'a', { value: 3 }); add('constant', 'b', { value: 4 });
  add('math', 'mul', { op: 'multiply' }, ['a', 'b']);
  add('compare', 'gt', { op: '>', value: 10 }, ['mul']);
  add('round', 'q', { step: 5 }, ['mul']);
  add('merge', 'mg', {}, ['a', 'b']);
  add('select', 'sel', { name: '2:value' }, ['mg']);
  add('toggle', 'tg', {}, ['gt']);
  add('counter', 'cn', { steps: 4 }, ['gt']);
  add('smooth', 'sm', { rise: 0, fall: 1 }, ['gt']);
  add('trigger', 'tr', { fade: 0.1 }, ['gt']);
  const sig = new Signals(); const store = new Map();
  run(p, sig, store);
  assert.equal(sig.get('op.mul.value'), 12);
  assert.equal(sig.get('op.gt.value'), 1);
  assert.equal(sig.get('op.q.value'), 10);
  assert.equal(sig.get('op.sel.value'), 4);
  assert.equal(sig.get('op.tg.value'), 1);
  assert.equal(sig.get('op.cn.count'), 1);
  assert.equal(sig.get('op.tr.value'), 1);
  P.setParam(p, OPS, 'b', 'value', 1); run(p, sig, store, 0.5);
  assert.equal(sig.get('op.gt.value'), 0);
  assert.equal(sig.get('op.tg.value'), 1, 'a toggle keeps its state when the input falls');
  assert.ok(sig.get('op.sm.value') > 0 && sig.get('op.sm.value') < 1, 'smooth falls slowly');
  assert.ok(sig.get('op.tr.value') < 0.01, 'trigger faded');
});

test('expressions are safe and do the usual maths', () => {
  const f = compileExpr('round(a / 127 * 8) + bit(a, 3) * 100 + (a > 64)');
  assert.equal(f({ a: 100 }), 7);
  assert.equal(compileExpr('2 ^ 3 ^ 2')({}), 512);
  assert.equal(compileExpr('-a + clamp(b, 0, 1) * 10')({ a: 1, b: 5 }), 9);
  assert.equal(compileExpr('1 / 0')({}), 0);
  for (const bad of ['process.exit()', 'a.constructor', 'this', '(1', 'foo(1)', '"x"']) assert.throws(() => compileExpr(bad), bad);
});
