import test from 'node:test';
import assert from 'node:assert/strict';
import { OutputPlace, screenFor } from '../src/main/output-place.js';

const D = (id, x = 0, width = 1920, height = 1080) => ({ id, bounds: { x, y: 0, width, height } });
const laptop = D(1); const beamer = D(2, 1920); const other = D(3, 3840);

test('the output goes to the chosen screen, else away from the editor', () => {
  assert.equal(screenFor([laptop, beamer], { wanted: 1, editor: 1 }).id, 1, 'chosen on purpose');
  assert.equal(screenFor([laptop, beamer], { editor: 1 }).id, 2);
  assert.equal(screenFor([laptop, beamer], { wanted: 9, editor: 1 }).id, 2, 'the chosen one is not plugged in');
  assert.equal(screenFor([laptop], { editor: 1 }).id, 1, 'only one screen');
  assert.equal(screenFor([], {}), null);
});

test('projector unplugged: the output hides, then comes back with it', () => {
  const p = new OutputPlace();
  assert.equal(p.place([laptop, beamer], { editor: 1 }).id, 2);
  assert.deepEqual(p.changed([laptop, beamer], { editor: 1 }), { do: 'nothing' });
  assert.deepEqual(p.changed([laptop], { editor: 1 }), { do: 'hide' }, 'never over the editor');
  assert.deepEqual(p.changed([laptop], { editor: 1 }), { do: 'nothing' });
  assert.deepEqual(p.changed([laptop, beamer], { editor: 1 }), { do: 'show', display: beamer });
  assert.deepEqual(p.changed([laptop, beamer], { editor: 1 }), { do: 'nothing' });
});

test('another screen plugged in instead, a new resolution, a window the user placed', () => {
  const p = new OutputPlace();
  p.place([laptop, beamer, other], { wanted: 2, editor: 1 });
  assert.equal(p.changed([laptop, other], { editor: 1 }).do, 'hide');
  assert.equal(p.changed([laptop, other], { editor: 1 }).do, 'nothing', 'the third screen had its own use: left alone');
  const plugged = D(7, 1920, 3840, 2160);
  assert.deepEqual(p.changed([laptop, other, plugged], { editor: 1 }), { do: 'show', display: plugged }, 'the same projector under another number');
  const smaller = D(7, 1920, 1280, 720);
  assert.deepEqual(p.changed([laptop, other, smaller], { editor: 1 }), { do: 'show', display: smaller }, 'its size changed');
  p.full = false;
  assert.equal(p.changed([laptop], { editor: 1 }).do, 'nothing', 'a normal window is the business of Windows');
});
