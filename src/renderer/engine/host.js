// The page's side of the engine. It starts the worker that holds the show, tells it what changes, and
// starts another one by itself if it ever stops: same patch, same screens, and the last picture stays on
// the output until the new one draws.
import { Media } from './media.js';

const SILENCE = 5000;                   // ms without news before the worker is taken for dead
const PAUSE = [0, 0, 1000, 3000, 8000]; // ms before starting again, when it keeps stopping

export class EngineHost {
  /**
   * @param {{width: number, height: number, assets: string, onState?: Function, onNews?: Function, onStart?: Function}} o
   *   assets: where pictures and videos are served; onState: ~30 times a second; onNews({k, …}): lost, back, restart, dead;
   *   onStart: a new worker runs (give it its ports again)
   */
  constructor({ width, height, assets, onState = () => {}, onNews = () => {}, onStart = () => {} }) {
    Object.assign(this, { assets, onState, onNews, onStart });
    this.size = { width, height };
    this.look = {}; this.now = null; this.soon = false;
    this.places = new Map();   // 'output' | 'monitor' | 'card:<node>' -> {holder, w, h, canvas}
    this.asked = new Map(); this.seq = 0;
    this.errors = new Map();   // node id -> why it shows nothing
    this.state = { outs: {}, values: null, fps: 0, ms: null, worst: 0, pulse: 0, bpm: 120, linked: false, keys: {} };
    this.stops = []; this.starts = 0; this.checked = performance.now();
    this.media = new Media({ send: (m, move) => this.send(m, move), url: (f) => `${assets}${encodeURIComponent(f)}` });
    this.start();
    setInterval(() => this.watch(), 1000);
  }

  send(m, move = []) { try { this.worker?.postMessage(m, move); } catch (err) { console.error('engine', err); } }

  start() {
    const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    this.worker = w; this.seen = performance.now(); this.starts++;
    w.onmessage = (e) => { if (this.worker === w) this.heard(e.data); };
    w.onerror = (e) => { e.preventDefault?.(); if (this.worker === w) this.restart(e.message || 'the engine stopped'); };
    this.send({ k: 'start', zero: performance.timeOrigin, assets: this.assets, ...this.size });
    this.send({ k: 'look', look: this.look });
    if (this.now) this.send({ k: 'patch', patch: this.now });
    if (this.rig) this.send({ k: 'rig', rig: this.rig });
    for (const key of this.places.keys()) this.open(key);
    this.onStart();
  }

  /** The worker stopped (or says nothing any more): another one takes over. */
  restart(why) {
    const old = this.worker; if (!old) return;
    this.worker = null;
    this.freeze();
    old.terminate(); this.media.closeAll();
    for (const a of this.asked.values()) a.reject(new Error('The engine started again: try once more'));
    this.asked.clear();
    const t = performance.now();
    this.stops = [...this.stops.filter((x) => t - x < 60000), t];
    this.onNews({ k: 'restart', why, times: this.stops.length });
    setTimeout(() => this.start(), PAUSE[Math.min(this.stops.length - 1, PAUSE.length - 1)]);
  }

  /** Keep the output's last picture while the engine starts again. */
  freeze() {
    const p = this.places.get('output'); const c = p?.canvas; if (!c?.isConnected || !c.width) return;
    try {
      const still = p.holder.ownerDocument.createElement('canvas'); still.width = c.width; still.height = c.height;
      still.getContext('2d').drawImage(c, 0, 0);
      p.holder.replaceChildren(still);
    } catch { /* the window is closing */ }
  }

  watch() {
    const t = performance.now(); const late = t - this.checked; this.checked = t;
    if (late > 2500) { this.seen = t; return; } // the page itself (or the computer) was asleep
    if (this.worker && t - this.seen > SILENCE) this.restart('no answer from the engine');
  }

  heard(m) {
    this.seen = performance.now();
    if (m.k === 'state') {
      this.send({ k: 'read' });
      if (m.errors) this.errors = new Map(m.errors);
      Object.assign(this.state, m);
      this.onState(this.state);
    } else if (m.k === 'media') this.media.do(m);
    else if (m.k === 'filmed') this.media.given(m.key);
    else if (m.k === 'shown') { const p = this.places.get(m.key); if (p?.canvas) for (const c of [...p.holder.children]) if (c !== p.canvas) c.remove(); }
    else if (m.k === 'answer') { const a = this.asked.get(m.id); this.asked.delete(m.id); clearTimeout(a?.timer); if (m.error !== undefined) a?.reject(new Error(m.error)); else a?.resolve(m.value); }
    else if (m.k === 'serial') this.serialStates = m.states;
    else if (m.k === 'problem') console.error(`engine: ${m.where}`, m.error);
    else if (m.k === 'dead') { this.onNews(m); this.restart(m.why); }
    else if (m.k === 'lost' || m.k === 'restored') this.onNews(m);
  }

  // ------------------------------------------------------------------ what the editor says
  /** The patch changed (as often as you like: it leaves once per event). */
  setPatch(patch) {
    this.now = patch;
    if (this.soon) return;
    this.soon = true;
    queueMicrotask(() => { this.soon = false; this.send({ k: 'patch', patch: this.now }); });
  }

  /** The lights of the place (see shared/dmx/rig.js). */
  setRig(rig) { this.rig = rig; this.send({ k: 'rig', rig }); }

  /** Show one light at full for three seconds, to find it. */
  spot(id) { this.send({ k: 'spot', id }); }

  resize(width, height) { this.size = { width, height }; this.send({ k: 'size', width, height }); }

  /** {cards, cardW, cardH, viewer, selected, dark, limit, keys}: only what changed is sent. */
  show(o) {
    const diff = {};
    for (const [k, v] of Object.entries(o)) if (JSON.stringify(this.look[k]) !== JSON.stringify(v)) diff[k] = this.look[k] = v;
    if (Object.keys(diff).length) this.send({ k: 'look', look: diff });
  }

  midi(data, device) { this.send({ k: 'midi', data: [...data], device }); }

  /** Files of the library changed: what was missing may be there now. */
  retry() { this.send({ k: 'retry' }); this.media.retry(); }

  /** A port the worker listens to by itself: 'link' (Reboxed's frames) or 'sound' (the sound card's levels). */
  port(k, port) { this.send({ k, port }, [port]); }

  ask(what, arg = {}, ms = 20000) {
    if (!this.worker) return Promise.reject(new Error('The engine is starting again: try once more'));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.asked.delete(id); reject(new Error('The engine did not answer')); }, ms);
      this.asked.set(id, { resolve, reject, timer });
      this.send({ k: 'ask', id, what, with: arg });
    });
  }

  /** null when the code compiles, else why not. */
  check(op, code) { return this.ask('check', { op, code }); }

  /** The picture of a node (the output when none is named) as a data: address. */
  async picture({ id, width = 640, type = 'image/png', quality } = {}) {
    const r = await this.ask('picture', { id, width, type, quality });
    const bytes = new Uint8Array(r.bytes); let s = '';
    for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return { url: `data:${r.type};base64,${btoa(s)}`, width: r.width, height: r.height };
  }

  /** Tests: note the moment of each frame drawn; `false` answers the list (ms). */
  frameLog(on) { return this.ask('log', { on }); }

  // ------------------------------------------------------------------ screens
  /** Show something in an element of the page or of the output window. */
  place(key, holder, w = 640, h = 360) { this.places.set(key, { holder, w, h, canvas: null }); if (this.worker) this.open(key); }

  open(key) {
    const p = this.places.get(key); if (!p) return;
    const c = p.holder.ownerDocument.createElement('canvas');
    c.width = p.w; c.height = p.h;
    const off = c.transferControlToOffscreen();
    // under the picture that is there: it goes once this one has something to show
    p.holder.prepend(c); p.canvas = c;
    this.send({ k: 'screen', key, canvas: off, w: p.w, h: p.h }, [off]);
  }

  remove(key) { const p = this.places.get(key); if (!p) return; this.places.delete(key); this.send({ k: 'gone', key }); p.holder.replaceChildren(); }
}
