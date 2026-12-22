import test from 'node:test';
import assert from 'node:assert/strict';
import { Levels } from '../src/shared/levels.js';

const RATE = 48000;
const feed = (l, fn, seconds, from = 0) => { let out = null; const all = []; for (let n = 0; n < seconds * RATE; n += 128) { const x = Float32Array.from({ length: 128 }, (_, i) => fn((from * RATE + n + i) / RATE)); const r = l.push(x); if (r) { out = r; all.push(r); } } return { out, all }; };
const sine = (hz, a) => (t) => a * Math.sin(2 * Math.PI * hz * t);

test('each band hears its own notes, silence is silence', () => {
  assert.equal(new Levels(RATE).push(new Float32Array(128)), null, 'nothing before 512 samples');
  const quiet = feed(new Levels(RATE), () => 0, 0.3).out;
  assert.deepEqual([quiet.level, quiet.low, quiet.mid, quiet.high], [0, 0, 0, 0]);
  const low = feed(new Levels(RATE), sine(70, 0.7), 0.5).out;
  assert.ok(low.low > 0.7 && low.low > low.mid + 0.3 && low.high < 0.1, JSON.stringify(low));
  const mid = feed(new Levels(RATE), sine(1000, 0.7), 0.5).out;
  assert.ok(mid.mid > mid.low + 0.2 && mid.mid > mid.high + 0.2, JSON.stringify(mid));
  const high = feed(new Levels(RATE), sine(9000, 0.7), 0.5).out;
  assert.ok(high.high > high.low + 0.1 && high.high > high.mid + 0.1, JSON.stringify(high));
  assert.ok(Math.abs(low.level - 0.7) < 0.01, 'the level is the peak');
});

test('the same numbers as the analyser of a browser', () => {
  // Web Audio: a full-scale tone on the middle of a bin reads 0.42 / 2 (Blackman window), −13.56 dB
  const l = new Levels(RATE); const bin = 40; feed(l, sine((bin * RATE) / 2048, 1), 0.6);
  const db = 20 * Math.log10(l.mag[bin]);
  assert.ok(Math.abs(db - 20 * Math.log10(0.42 / 2)) < 0.1, `${db}`);
});

test('kicks at 120 BPM are caught one by one', () => {
  const kick = (t) => { const x = t % 0.5; return x < 0.15 ? Math.sin(2 * Math.PI * (45 + 60 * Math.exp(-x * 30)) * x) * Math.exp(-x * 22) : 0; };
  const { all } = feed(new Levels(RATE), kick, 4);
  let hits = 0; for (let i = 1; i < all.length; i++) if (all[i].kick === 1 && all[i - 1].kick < 0.6) hits++;
  assert.ok(hits >= 7 && hits <= 9, `${hits} kicks in 4 s`);
  assert.ok(feed(new Levels(RATE), (t) => 0.02 * Math.sin(2 * Math.PI * 60 * t), 1).all.every((x) => x.kick < 0.01), 'a hum is no kick');
  const nan = new Levels(RATE); nan.push(new Float32Array(2048).fill(NaN));
  assert.equal(feed(nan, () => 0, 0.2).out.level, 0, 'a broken driver does not poison it');
});
