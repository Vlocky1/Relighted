// What moves for as long as Relighted is open must cost the graphics card alone: `transform` and `opacity`
// on their own layer. Anything else (a shadow, a gradient, a width) paints the interface again at every
// frame, and the show jerks on a computer that has no room to spare.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync('src/renderer/styles.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** name -> the properties an animation changes. */
function keyframes(text) {
  const out = new Map();
  for (const m of text.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)) {
    out.set(m[1], new Set([...m[2].matchAll(/([\w-]+)\s*:/g)].map((p) => p[1])));
  }
  return out;
}

test('an animation without an end only changes transform and opacity', () => {
  const frames = keyframes(css);
  const endless = [...css.matchAll(/animation:\s*([^;}]*\binfinite\b[^;}]*)/g)].flatMap((m) => m[1].split(',').filter((a) => /\binfinite\b/.test(a)).map((a) => a.trim().split(/\s+/)[0]));
  assert.ok(endless.length >= 3, `${endless.length} found`);
  for (const name of endless) {
    assert.ok(frames.has(name), `no @keyframes ${name}`);
    const heavy = [...frames.get(name)].filter((p) => !['transform', 'opacity', 'animation-timing-function'].includes(p));
    assert.deepEqual(heavy, [], `${name} paints again at every frame`);
  }
});

test('no blur of what is behind, no colour driven by the beat', () => {
  assert.equal(/backdrop-filter\s*:/.test(css), false);
  assert.equal(/var\(--beat\b/.test(css), false);
});

test('nothing the show can write sixty times a second lays the page out: bars are scaled, never widened', () => {
  for (const f of ['app.js', 'dom.js', 'editor/graph.js', 'editor/inspector.js', 'editor/panels.js', 'editor/updates.js', 'editor/collection.js']) {
    const js = readFileSync(`src/renderer/${f}`, 'utf8');
    assert.equal(/\.style\.(width|height|left|top)\s*=\s*`\$\{[^}]*\}%/.test(js), false, f);
  }
  for (const m of css.matchAll(/transition:\s*([^;}]*)/g)) assert.equal(/\b(all|width|height|left|top|filter)\b/.test(m[1]), false, m[0]);
});

test('the window of the public has nothing of the interface: black, no theme, no text', () => {
  const html = readFileSync('src/renderer/output.html', 'utf8');
  assert.equal(/<link|<script|var\(--/.test(html), false);
  assert.match(html, /background: #000/);
  assert.equal(html.slice(html.indexOf('<body>')).replace(/<[^>]*>/g, '').trim(), '');
});
