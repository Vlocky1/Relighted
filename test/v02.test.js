import test from 'node:test';
import assert from 'node:assert/strict';
import { OPS } from '../src/shared/ops.js';
import * as P from '../src/shared/patch.js';
import { Signals } from '../src/shared/signals.js';

test('own signals: cleaned, saved with the patch, computed', () => {
  const p = P.emptyPatch('t');
  P.setSignal(p, { name: 'Wob', kind: 'lfo', shape: 'square', beats: 2 });
  P.setSignal(p, { name: 'cnt', kind: 'counter', beats: 1, steps: 4 });
  P.setSignal(p, { name: 'sum', kind: 'math', a: 'my.cnt', b: 'my.wob', op: 'add' });
  assert.throws(() => P.setSignal(p, { name: '9bad', kind: 'lfo' }));
  assert.throws(() => P.setSignal(p, { name: 'x', kind: 'nope' }));
  const back = P.sanitize(JSON.parse(JSON.stringify(p)), OPS);
  assert.deepEqual(back.signals.map((s) => s.name), ['wob', 'cnt', 'sum']);
  const sig = new Signals(); sig.custom = back.signals;
  sig.takeFrame({ master: 0, decks: [{ playing: true, bpm: 120, phase: 0.5, beat: 3, bar: 0, level: 0.5, stems: {} }], events: [] }, 0);
  sig.tick(0.01);
  assert.ok(Math.abs(sig.get('beats') - 2.5) < 0.05, `beats ${sig.get('beats')}`);
  assert.equal(sig.get('my.cnt'), 2 / 3);
  assert.equal(sig.get('my.wob'), 1); // 2.5 beats into a 2-beat square: first half of the 2nd cycle
  assert.equal(sig.get('my.sum'), 2 / 3 + 1);
  P.removeSignal(back, 'sum'); sig.custom = back.signals; sig.tick(0.02);
  assert.equal(sig.get('my.sum'), 0);
});

test('trigger and toggle react to edges', () => {
  const sig = new Signals();
  sig.custom = P.sanitizeSignals([{ name: 'hit', kind: 'trigger', src: 'midi.cc.1.1', threshold: 0.5, release: 0.1 }, { name: 'tg', kind: 'toggle', src: 'midi.cc.1.1' }]);
  sig.takeMidi([0xb0, 1, 127]); sig.tick(0);
  assert.equal(sig.get('my.hit'), 1); assert.equal(sig.get('my.tg'), 1);
  sig.tick(0.2); sig.tick(0.4); sig.tick(0.6); assert.ok(sig.get('my.hit') < 0.05);
  sig.takeMidi([0xb0, 1, 0]); sig.tick(0.7); sig.takeMidi([0xb0, 1, 127]); sig.tick(0.8);
  assert.equal(sig.get('my.tg'), 0);
});

test('copy / paste keeps links inside the clip, fresh ids', () => {
  const p = P.emptyPatch('t');
  P.addNode(p, OPS, 'noise', { id: 'a' }); P.addNode(p, OPS, 'blur', { id: 'b' }); P.addNode(p, OPS, 'output', { id: 'o' });
  P.connect(p, 'a', 'b', 0, OPS); P.connect(p, 'b', 'o', 0, OPS);
  P.bind(p, OPS, 'b', Object.keys(p.nodes.b.params)[0], { src: 'pulse', amount: 1 });
  const clip = P.copyNodes(p, ['a', 'b', 'o']);
  const made = P.pasteNodes(p, OPS, JSON.parse(JSON.stringify(clip)));
  assert.equal(made.length, 2, 'a second output is not pasted');
  const [na, nb] = made.map((id) => p.nodes[id]);
  assert.equal(nb.inputs[0], na.id);
  assert.ok(Object.keys(nb.binds).length === 1);
});

test('bypass resolves through, sparks get a default link', () => {
  const p = P.emptyPatch('t');
  P.addNode(p, OPS, 'noise', { id: 'a' }); P.addNode(p, OPS, 'blur', { id: 'b' }); P.addNode(p, OPS, 'kaleido', { id: 'c' });
  P.connect(p, 'a', 'b', 0, OPS); P.connect(p, 'b', 'c', 0, OPS);
  p.nodes.b.bypass = true; p.nodes.c.bypass = true;
  assert.equal(P.resolveBypass(p, 'c'), 'a');
  assert.equal(P.sanitize(p, OPS).nodes.b.bypass, true);
  const s = P.addNode(p, OPS, 'sparks', {});
  assert.equal(s.binds.burst?.src, 'pulse');
  delete s.binds.burst;
  assert.equal(P.sanitize(JSON.parse(JSON.stringify(p)), OPS).nodes[s.id].binds.burst, undefined, 'a removed default link stays removed');
});

test('MIDI: cc, note on/off, pitch', () => {
  const sig = new Signals();
  assert.equal(sig.takeMidi([0xb2, 7, 64]), 'midi.cc.3.7');
  assert.ok(Math.abs(sig.get('midi.cc.3.7') - 64 / 127) < 1e-9);
  sig.takeMidi([0x90, 40, 127]); assert.equal(sig.get('midi.note.1.40'), 1);
  sig.takeMidi([0x90, 40, 0]); assert.equal(sig.get('midi.note.1.40'), 0);
  assert.equal(sig.takeMidi([0xe0, 0x7f, 0x7f]), 'midi.pitch.1');
});
