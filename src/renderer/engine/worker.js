// The engine's worker: it holds the show. Signals, drawing and the output screen run here, on their own
// thread and with their own frames: a busy, frozen or restarted editor never stops the picture.
// The page (host.js) sends what changes (the patch, MIDI, sound, films) and receives what it shows
// (values, errors, speed) about 30 times a second, one message at a time.
import { OPS } from '../../shared/ops.js';
import { Signals } from '../../shared/signals.js';
import { evalSignals, signalOrder } from '../../shared/sigops.js';
import { Engine } from './gl.js';
import { EYE, Lights } from '../../shared/dmx/render.js';

const STATE_EVERY = 1 / 30;   // seconds between two messages to the page
const PREVIEW_FPS = 15;       // pictures a second of each node on screen
const DMX_EVERY = 1 / 41;     // seconds between two DMX frames (the cable carries 44 at most)
const BEHIND_FPS = 4;         // the same while the graphics card has trouble keeping up
const FROZEN = 0.15;          // seconds without an animation frame before a timer takes over

let zero = performance.timeOrigin; // the page's clock, so that a restarted engine goes on where it was
const clock = () => (performance.timeOrigin + performance.now() - zero) / 1000;
const post = (m, move) => postMessage(m, move ?? []);
const told = new Map();
/** Say a problem once every 5 s at most, and go on. */
const problem = (where, err) => { const t = performance.now(); if (t - (told.get(where) ?? -1e9) < 5000) return; told.set(where, t); post({ k: 'problem', where, error: String(err?.stack ?? err) }); };

let canvas = null; let engine = null; let pictures = null; let assets = '';
const signals = new Signals(); const store = new Map();
let outs = {}; let order = null; let orderOf = null;
const screens = new Map();    // 'output' | 'monitor' | 'card:<node>' -> {ctx, w, h, fresh}
const look = { cards: [], cardW: 194, cardH: 109, viewer: null, selected: null, dark: false, limit: 0, keys: [], lights: false, light: null };
const lights = new Lights(); let lineOut = null; let serial = null; let dmxAt = 0; let seenPx = null; let spot = null;
let lost = false; let lostAt = 0; let losses = [];
let tickAt = 0; let drawnAt = 0; let frames = 0; let behind = 0; let credit = 0; let next = 0; let testing = 0;
let stateAt = 0; let stateFree = true; let sayErrors = '';
let since = 0; let count = 0; let skipped = 0; let fps = 0; let worst = 0; let log = null; let hz = 60; let raf = 0;

function start({ width, height }) {
  canvas = new OffscreenCanvas(width, height);
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault(); // or it never comes back
    lost = true; lostAt = clock();
    losses = [...losses.filter((t) => lostAt - t < 60), lostAt];
    // twice in a minute: the patch's own shader code is the first suspect, it is skipped until it changes
    if (losses.length > 1) for (const s of engine.plan?.nodes.values() ?? []) if (s.def.custom && s.program?.code) engine.banned.add(s.program.code);
    post({ k: 'lost', times: losses.length });
  });
  canvas.addEventListener('webglcontextrestored', () => { try { engine.restored(); lost = false; post({ k: 'restored' }); } catch (err) { problem('restore', err); post({ k: 'dead', why: String(err) }); } });
  pictures = new Worker(new URL('./pictures.js', import.meta.url), { type: 'module' });
  pictures.onmessage = (e) => { if (!lost) engine.sources.made(e.data); };
  engine = new Engine(canvas, OPS, {
    width, height,
    make: (job) => pictures.postMessage(job),
    media: (m) => post({ k: 'media', ...m }),
    url: (file) => `${assets}${encodeURIComponent(file)}`,
  });
}

// ------------------------------------------------------------------ one frame
function frame() {
  const t = clock(); const dt = tickAt ? Math.max(0, t - tickAt) : 0; tickAt = t;
  signals.step = Math.max(1, Math.min(12, Math.round(dt * hz)));
  try { signals.tick(t); } catch (err) { problem('signals', err); }
  const patch = engine?.plan?.patch;
  if (patch) {
    if (orderOf !== patch) { orderOf = patch; order = signalOrder(patch, OPS); signals.custom = patch.signals ?? []; }
    try { outs = evalSignals(patch, OPS, signals, store, { dt, t, midi: signals.midi, order }); } catch (err) { problem('signal nodes', err); }
  }
  if (engine && !lost && !testing) {
    if (engine.late(t)) { behind = 30; skipped++; } else {
      try { draw(t); } catch (err) { if (!engine.gl.isContextLost()) problem('drawing', err); }
      if (log) log.push(performance.timeOrigin + performance.now());
      if (drawnAt && t - drawnAt > worst) worst = t - drawnAt;
      drawnAt = t; frames++; count++;
    }
  } else if (lost && t - lostAt > 3) { lostAt = t; post({ k: 'dead', why: 'The graphics card did not come back' }); }
  try { light(t); } catch (err) { problem('lights', err); }
  if (t - since >= 1) { fps = count / (t - since); since = t; count = 0; }
  tell(t);
}

function draw(t) {
  engine.begin(t);
  engine.settle();
  const plan = engine.plan; if (!plan) return;
  const output = plan.patch.output;
  engine.clockStart();
  engine.render(output, signals, t);
  // a few previews, those that waited the longest; fewer when the graphics card is behind
  const cards = look.cards;
  if (cards.length) {
    credit = Math.min(behind ? 1 : 6, credit + cards.length * (behind ? BEHIND_FPS : PREVIEW_FPS) / Math.max(20, fps || 60));
    while (credit >= 1) { credit--; preview(cards[next++ % cards.length], t); }
  }
  if (behind) behind--;
  const shown = look.dark ? null : output;
  const out = screens.get('output');
  if ((lights.rig?.on || look.lights) && t - dmxAt >= DMX_EVERY) engine.eye(shown, ...EYE);
  if (screens.has('lights') && frames % 2 === 0) show('lights', shown);
  if (screens.has('monitor') && frames % (hz > 90 ? 2 : 1) === 0) {
    if (look.viewer && plan.nodes.has(look.viewer)) { engine.render(look.viewer, signals, t); show('monitor', look.viewer); } else show('monitor', shown);
  }
  if (out) { engine.present(shown); give('output', out, canvas.transferToImageBitmap()); }
  engine.end();
}

/** The picture as DMX, about 40 times a second: to the network (main process) and to the USB boxes. */
function light(t) {
  if (!lights.rig || !(lights.rig.on || look.lights)) { seenPx = null; return; }
  seenPx = (engine && !lost && engine.eyed()) || seenPx;
  if (t - dmxAt < DMX_EVERY || testing) return;
  dmxAt = t;
  if (spot && t > spot.until) spot = null;
  const list = lights.frame(look.dark ? null : seenPx, t, spot?.id);
  if (!lights.rig.on) return;
  const copy = [...list].map(([u, d]) => [u, d.slice()]);
  lineOut?.postMessage({ dmx: copy }); serial?.postMessage({ k: 'frame', list: copy });
}

/** The USB boxes have their own thread, started when one is used (or looked for). */
function usb() {
  if (serial) return serial;
  serial = new Worker(new URL('./serial.js', import.meta.url), { type: 'module' });
  serial.onmessage = (e) => { if (e.data.k === 'ports') { portsAsked?.(e.data); portsAsked = null; } else post(e.data); };
  serial.onerror = (e) => { e.preventDefault?.(); problem('serial', e.message); };
  return serial;
}
let portsAsked = null;

const preview = (id, t) => { if (!screens.has(`card:${id}`)) return; engine.render(id, signals, t); show(`card:${id}`, id); };

/** A small copy of a node's picture for one of the editor's screens. */
function show(key, id) {
  const s = screens.get(key); if (!s) return;
  const card = key.startsWith('card:'); const w = Math.min(engine.w, card ? look.cardW : s.w); const h = Math.min(engine.h, card ? look.cardH : s.h);
  engine.present(id, w, h);
  createImageBitmap(canvas, 0, engine.h - h, w, h).then((b) => give(key, s, b), (err) => problem('preview', err));
}

function give(key, s, bitmap) {
  if (screens.get(key) !== s) { bitmap.close(); return; }
  s.ctx.transferFromImageBitmap(bitmap);
  if (!s.fresh) { s.fresh = true; post({ k: 'shown', key }); }
}

/** What the page shows. The next message waits for the page to have read this one. */
function tell(t) {
  if (!stateFree || t - stateAt < STATE_EVERY) return;
  stateAt = t; stateFree = false;
  const errors = engine ? [...engine.errors] : [];
  for (const [id, s] of store) if (s.err) errors.push([id, s.err]);
  const sum = JSON.stringify(errors);
  const m = { k: 'state', t, outs, fps, ms: engine?.ms ?? null, worst: worst * 1000, skipped, behind: behind > 0, pulse: signals.get('pulse'), bpm: signals.get('bpm') * 200, linked: signals.linked(t), of: look.selected, values: (look.selected && engine?.last.get(look.selected)) || null, frames };
  if (sum !== sayErrors) { sayErrors = sum; m.errors = errors; }
  if (look.keys.length) m.keys = Object.fromEntries(look.keys.map((k) => [k, signals.get(k)]));
  if (look.lights) {
    m.lights = [...lights.shown].map(([id, c]) => [id, ...c]);
    const l = lights.rig?.lights.find((x) => x.id === look.light); if (l) m.dmx = { id: l.id, v: [...(lights.universes.get(l.universe)?.subarray(l.address - 1, l.address - 1 + l.profile.modes[l.mode].c.length) ?? [])] };
  }
  worst = 0; skipped = 0;
  post(m);
}

// ------------------------------------------------------------------ the beat of the frames
let n = 0; let lastRaf = performance.now();
function loop() {
  const now = performance.now();
  requestAnimationFrame(loop);
  const d = now - lastRaf; lastRaf = now;
  if (d > 1 && d < 60) hz += (1000 / d - hz) * 0.02;
  raf = now;
  // a limit draws every second (third…) frame of the screen: steady, whatever the screen's own rate
  if (++n % (look.limit ? Math.max(1, Math.round(hz / look.limit)) : 1) === 0) safely();
}
const safely = () => { try { frame(); } catch (err) { problem('frame', err); } };
// no animation frames (the system hides the window): a timer keeps the show going
setInterval(() => { if (engine && performance.now() - raf > FROZEN * 1000) safely(); }, 16);

// ------------------------------------------------------------------ the self-test's eyes
/** Draw a patch that is not on screen, `frames` times, and say what its nodes show. */
async function probe({ patch, ids, frames: many = 1, time = 1, step = 0, live = null, wait = 0, size = [64, 36], pixels = false }) {
  const keep = engine.plan; const sig = live ?? signals;
  testing++;
  engine.plan = engine.planOf(patch);
  try {
    for (const root of ids) for (const s of engine.chain(engine.plan, root)) while (!engine.poll(s.program)) await new Promise((r) => setTimeout(r, 5));
    const once = (t) => { engine.begin(clock()); for (const root of ids) engine.render(root, sig, t); };
    // pictures and films take a moment to come: up to `wait` ms for them, the time standing still
    for (const until = performance.now() + wait; performance.now() < until;) { once(time); await new Promise((r) => setTimeout(r, 30)); }
    for (let i = 0; i < many; i++) once(time + i * step);
    return ids.map((id) => { const r = engine.read(id, ...size); return { id, shown: engine.shown(id), mean: r.mean, error: engine.errors.get(id) ?? null, ...(pixels ? { px: r.px } : {}) }; });
  } finally { engine.plan = keep; testing--; }
}

async function picture({ id, width, type = 'image/png', quality }) {
  for (let i = 0; engine.next && i < 90; i++) await new Promise((r) => setTimeout(r, 50)); // the last changes are on their way
  if (lost) throw new Error('The graphics card is restarting: try again in a moment');
  const patch = engine.plan?.patch;
  const node = id ?? patch?.output;
  if (!node || !engine.plan?.nodes.has(node)) throw new Error('No such node');
  engine.begin(clock()); engine.render(node, signals, clock());
  const w = Math.min(width, engine.w); const h = Math.round(w * engine.h / engine.w);
  engine.present(node, w, h);
  const b = await createImageBitmap(canvas, 0, engine.h - h, w, h);
  const c = new OffscreenCanvas(w, h); c.getContext('2d').drawImage(b, 0, 0); b.close();
  return { bytes: await (await c.convertToBlob({ type, quality })).arrayBuffer(), type, width: w, height: h };
}

const answers = {
  check: ({ op, code }) => engine.check(op, code),
  picture,
  probe: async (o) => {
    if (!o.frame) return probe(o);
    // a test with its own music: one frame from Reboxed, then the times asked for
    const sig = new Signals(); sig.takeFrame(o.frame, 0); sig.tick(0); const out = [];
    for (const t of o.times) { sig.tick(t); out.push((await probe({ ...o, live: sig }))[0]); }
    return out;
  },
  serial: () => new Promise((r) => { portsAsked = r; usb().postMessage({ k: 'ports' }); }),
  /** The self-test: what a rig sends for the picture of a node. */
  dmx: async ({ id, rig }) => { const l = new Lights(); l.setRig(rig); engine.begin(clock()); engine.render(id, signals, clock()); const { px } = engine.read(id, ...EYE); return [...l.frame(px, 1)]; },
  values: ({ keys } = {}) => (keys ? Object.fromEntries(keys.map((k) => [k, signals.get(k)])) : { ...signals.v }),
  log: ({ on }) => { if (on) { log = []; return null; } const l = log ?? []; log = null; return l; },
  lose: ({ back = true }) => { const x = engine.gl.getExtension('WEBGL_lose_context'); x.loseContext(); if (back) setTimeout(() => x.restoreContext(), 300); return true; },
  hang: ({ ms }) => { const until = performance.now() + ms; while (performance.now() < until); return true; },
};

// ------------------------------------------------------------------ messages from the page
const on = {
  start(m) { zero = m.zero; assets = m.assets; start(m); since = clock(); post({ k: 'ready' }); loop(); },
  patch(m) { engine.setPatch(m.patch); },
  size(m) { engine.resize(m.width, m.height); },
  look(m) { Object.assign(look, m.look); },
  screen(m) { screens.set(m.key, { ctx: m.canvas.getContext('bitmaprenderer'), w: m.w, h: m.h, fresh: false }); },
  gone(m) { screens.delete(m.key); },
  midi(m) { signals.takeMidi(m.data, m.device); },
  audio(m) { signals.takeAudio(m.values); },
  film(m) { if (lost || !engine) m.frame.close(); else engine.sources.filmed(m.key, m.frame); post({ k: 'filmed', key: m.key }); },
  filmFailed(m) { engine.sources.filmFailed(m.key, m.error); },
  retry() { engine.sources.retry(); },
  // a frame is as old as its trip was long: the beat falls where the DJ hears it
  link(m) { lineOut = m.port; m.port.onmessage = (e) => { const trip = (Date.now() - e.data?.t) / 1000; signals.takeFrame(e.data, clock() - (trip > 0 && trip < 0.5 ? trip : 0)); }; },
  sound(m) { m.port.onmessage = (e) => signals.takeAudio(e.data); },
  rig(m) { lights.setRig(m.rig); const u = m.rig.on ? m.rig.outputs.filter((o) => (o.kind === 'enttec' || o.kind === 'opendmx') && o.port) : []; if (u.length || serial) usb().postMessage({ k: 'set', outputs: u }); },
  spot(m) { spot = { id: m.id, until: clock() + 3 }; },
  read() { stateFree = true; },
  async ask(m) { try { post({ k: 'answer', id: m.id, value: await answers[m.what](m.with ?? {}) }); } catch (err) { post({ k: 'answer', id: m.id, error: String(err?.message ?? err) }); } },
};
onmessage = (e) => { try { on[e.data.k]?.(e.data); } catch (err) { problem(e.data.k, err); if (e.data.k === 'start') post({ k: 'dead', why: String(err?.message ?? err) }); } };
