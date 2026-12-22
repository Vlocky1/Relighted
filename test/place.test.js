import test from 'node:test';
import assert from 'node:assert/strict';
import { cutOf, fitOf, textPlace, textStep } from '../src/shared/place.js';

const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);
const at = (f, u, v) => [u * f[0] + f[2], v * f[1] + f[3]];

test('a picture fills, fits or stretches, always centred', () => {
  // a square in a 16:9 frame
  const cover = fitOf('cover', 100, 100, 1600, 900);
  near(at(cover, 0, 0.5)[0], 0); near(at(cover, 1, 0.5)[0], 1); // full width
  near(at(cover, 0.5, 0)[1], 0.21875); near(at(cover, 0.5, 0.5)[1], 0.5); // top and bottom cut
  const contain = fitOf('contain', 100, 100, 1600, 900);
  near(at(contain, 0.5, 0)[1], 0); near(at(contain, 0.5, 1)[1], 1); // full height
  assert.ok(at(contain, 0, 0.5)[0] < 0 && at(contain, 1, 0.5)[0] > 1, 'empty on both sides');
  assert.deepEqual(fitOf('stretch', 100, 100, 1600, 900), [1, 1, 0, 0]);
  assert.deepEqual(fitOf('cover', 0, 0, 1600, 900), [1, 1, 0, 0], 'a picture without a size yet');
});

test('what is kept of a picture: sharp, never more than needed', () => {
  assert.deepEqual(cutOf('cover', 4000, 3000, 1280, 720), { x: 0, y: 375, w: 4000, h: 2250, tw: 2560, th: 1440 }, 'twice the frame: room to zoom');
  const small = cutOf('cover', 640, 360, 1280, 720);
  assert.deepEqual([small.tw, small.th], [640, 360], 'a small one is not blown up');
  const mid = cutOf('contain', 1600, 900, 1280, 720);
  assert.deepEqual([mid.tw, mid.th], [1280, 720], 'a little bigger than the frame: exactly the frame');
  const wide = cutOf('contain', 20000, 1000, 1920, 1080);
  assert.ok(wide.tw <= 4096 && wide.th >= 1);
  const huge = cutOf('stretch', 9000, 9000, 3840, 2160);
  assert.deepEqual([huge.tw, huge.th], [4096, 2304], '4096 at most, same shape');
});

test('a text keeps its size and place whatever size it was drawn at', () => {
  // letters of 100 px drawn in a 400 × 160 picture, shown at 0.2 × 1000 = 200 px: 800 × 320 on screen
  const f = textPlace({ size: 0.2, x: 0, y: 0 }, 400, 160, 100, 2000, 1000);
  near(at(f, 0.5, 0.5)[0], 0.5); near(at(f, 0.5, 0.5)[1], 0.5);
  near(at(f, 0.5 - 400 / 2000, 0.5)[0], 0); near(at(f, 0.5, 0.5 + 160 / 1000)[1], 1);
  // the same text drawn twice as big gives the same place
  const g = textPlace({ size: 0.2, x: 0.3, y: -0.4 }, 800, 320, 200, 2000, 1000);
  const e = textPlace({ size: 0.2, x: 0.3, y: -0.4 }, 400, 160, 100, 2000, 1000);
  g.forEach((v, i) => near(v, e[i]));
  near(at(e, 0.65, 0.3)[0], 0.5); near(at(e, 0.65, 0.3)[1], 0.5); // x 0.3 → 65 % across, y −0.4 → 30 % up
  let last = 0;
  for (let px = 5; px < 2000; px += 7) { const s = textStep(px); assert.ok(s >= px && s >= last && (px < 16 || s <= px * 1.25 + 1)); last = s; }
});
