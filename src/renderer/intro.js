// The launch intro, the same as Reboxed's: the logo draws itself (an animated WebP: Chromium plays it off
// the main thread, so it stays smooth while Relighted loads; the rest only moves with transform / opacity).
// It stays until the app is ready (at least 1.75 s), then the interface slides into place. A click skips
// it. Preferences > Appearance > Launch animation turns it off.
import { h } from './dom.js';

export function playIntro({ ready = Promise.resolve(), minMs = 1750 } = {}) {
  if (document.querySelector('.intro')) return null;
  const el = h('div.intro', { 'aria-hidden': 'true' },
    h('div.intro-glow'),
    h('div.intro-stage', {},
      h('div.intro-ring'), h('div.intro-ring.r2'),
      h('img.intro-logo', { src: 'assets/logo-anim.webp', alt: '' })),
    h('div.intro-word', {}, 're', h('b', {}, 'light'), 'ed'),
    h('div.intro-bar', {}, h('i')));
  const timers = [];
  let done = false;
  const end = () => {
    if (done) return;
    done = true;
    timers.forEach(clearTimeout);
    el.classList.add('out');
    document.body.classList.add('intro-reveal');
    setTimeout(() => el.remove(), 450);
    setTimeout(() => document.body.classList.remove('intro-reveal'), 1300);
  };
  el.addEventListener('pointerdown', end, { once: true });
  document.body.append(el);
  const min = new Promise((r) => { timers.push(setTimeout(r, minMs)); });
  timers.push(setTimeout(() => el.classList.add('wait'), minMs + 400)); // still loading: the bar breathes
  Promise.all([min, Promise.resolve(ready).catch(() => {})]).then(end);
  return el;
}
