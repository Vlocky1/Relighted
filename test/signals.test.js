import test from 'node:test';
import assert from 'node:assert/strict';
import { Signals } from '../src/shared/signals.js';

/** Advance like the app does, 60 frames a second. */
const run = (s, from, to) => { for (let t = from; t <= to + 1e-9; t += 1 / 60) s.tick(t); };
const deck = (o) => ({ loaded: true, playing: true, bpm: 120, phase: 0, beat: 1, level: 0.5, stems: { drums: 0.8, bass: 0.4, other: 0.2, vocals: 0.1 }, ...o });

test('beat flash on each beat of the master deck, fading', () => {
  const s = new Signals();
  s.takeFrame({ master: 0, level: 0.5, decks: [deck({ phase: 0.9 })], events: [] }, 0);
  s.tick(0); assert.equal(s.get('pulse'), 0);
  s.tick(0.06); // phase passes 1
  assert.ok(s.get('pulse') > 0.7);
  run(s, 0.07, 0.4);
  assert.ok(s.get('pulse') < 0.3);
  assert.equal(Math.round(s.get('bpm') * 200), 120);
});

test('stems of playing decks, controller faders and jog', () => {
  const s = new Signals();
  s.takeFrame({ master: 0, level: 0.5, decks: [deck(), deck({ playing: false, stems: { drums: 1, bass: 1, other: 1, vocals: 1 } })], events: [
    { name: 'ChannelFader', deck: 1, value01: 0.25 }, { name: 'JogScratch', deck: 0, delta: 20 }, { name: 'Play', deck: 0, press: true },
  ] }, 0);
  s.tick(0);
  assert.equal(s.get('drums'), 0.8); // the stopped deck does not count
  assert.equal(s.get('ctl.ChannelFader.2'), 0.25);
  assert.ok(s.get('ctl.jog.1') > 0.4);
  assert.equal(s.get('ctl.Play.1'), 1);
  s.takeFrame({ master: 0, level: 0.5, decks: [deck()], mixer: { crossfader: 0.25, 'ch1.fader': 0.9 }, events: [] }, 0.01);
  s.tick(0.01);
  assert.equal(s.get('mix.crossfader'), 0.25);
  assert.equal(s.get('mix.ch1.fader'), 0.9);
  run(s, 0, 1);
  assert.ok(s.get('ctl.jog.1') < 0.05, 'the jog speed fades');
});

test('without Reboxed: a steady 120 BPM and sound input', () => {
  const s = new Signals();
  s.takeAudio({ level: 0.6, low: 0.7, mid: 0.3, high: 0.1, kick: 1 });
  s.tick(0); s.tick(0.49); s.tick(0.51);
  assert.ok(s.get('pulse') > 0.5);
  assert.equal(s.get('level'), 0.6);
  assert.equal(s.get('drums'), 0.7);
  assert.equal(s.linked(1), false);
});

test('a linked knob: amount, offset, curve, smoothing, range', () => {
  const s = new Signals();
  s.v.drums = 0.5;
  const p = { min: 0, max: 2 };
  assert.equal(s.apply('a', 0.2, { src: 'drums', amount: 1, offset: 0 }, p), 0.7);
  assert.equal(s.apply('b', 0, { src: 'drums', amount: 1, curve: 'sq' }, p), 0.25);
  assert.equal(s.apply('c', 1.9, { src: 'drums', amount: 1 }, p), 2);
  s.apply('d', 0, { src: 'drums', amount: 1, smooth: 0.9 }, p);
  s.v.drums = 1;
  const v = s.apply('d', 0, { src: 'drums', amount: 1, smooth: 0.9 }, p);
  assert.ok(v > 0.5 && v < 0.6);
});

test('Reboxed closed in the middle of a track: its decks go quiet, the faders stay, its return is not a beat', () => {
  const s = new Signals();
  const frame = (phase) => ({ master: 0, level: 0.8, decks: [{ playing: true, bpm: 120, phase, beat: 1, bar: 1, level: 0.8, stems: { drums: 0.9, bass: 0.5, other: 0.2, vocals: 0.1 } }], events: [{ name: 'ChannelFader', deck: 0, value01: 0.7 }], mixer: { crossfader: 0.25 } });
  s.takeFrame(frame(0.9), 0); s.tick(0.01); s.tick(0.1);
  assert.ok(s.get('deck1.level') > 0.7 && s.get('deck1.drums') > 0.8 && s.get('deck1.playing') === 1);
  for (let t = 0.2; t < 3; t += 0.1) s.tick(t);
  for (const k of ['level', 'playing', 'drums', 'bass', 'pulse']) assert.equal(s.get(`deck1.${k}`), 0, k);
  assert.equal(s.linked(3), false);
  assert.equal(s.get('ctl.ChannelFader.1'), 0.7);
  assert.equal(s.get('mix.crossfader'), 0.25);
  s.takeFrame(frame(0.2), 5); s.tick(5);
  assert.equal(s.get('deck1.pulse'), 0);
  assert.ok(s.linked(5) && s.get('deck1.drums') > 0.8);
});

test('smoothing keeps its speed when frames are skipped', () => {
  const a = new Signals(); const b = new Signals(); const k = { src: 'x', amount: 1, smooth: 0.8 };
  for (const s of [a, b]) { s.v.x = 0; s.apply('n.p', 0, k, {}); s.v.x = 1; }
  let one; for (let i = 0; i < 6; i++) one = a.apply('n.p', 0, k, {});
  b.step = 3; b.apply('n.p', 0, k, {}); const two = b.apply('n.p', 0, k, {});
  assert.ok(Math.abs(one - two) < 1e-12, `${one} ${two}`);
});
