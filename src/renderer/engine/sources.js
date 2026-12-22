// The pictures from outside the shaders: images and texts (made by pictures.js), videos and cameras (played
// by the page, whose frames arrive here). Each one becomes a texture and its place in the frame.
// A picture goes to the graphics card a slice per frame, so the show never waits for a big one.
import { fitOf, textPlace, textStep } from '../../shared/place.js';

const SLICE = 4 * 1024 * 1024; // bytes sent to the graphics card per frame
const WHOLE = [1, 1, 0, 0];
const KEEP = { image: 12, text: 12, video: 12, camera: 40 }; // seconds a picture nobody shows is kept
const RETRY = 15; // seconds before an image that could not be read is asked for again

export class Sources {
  /**
   * @param {object} engine
   * @param {{make: (job: object) => void, media: (m: object) => void, url: (file: string) => string}} o
   *   make: ask pictures.js; media: ask the page to open / close / speed a video or a camera
   */
  constructor(engine, { make, media, url }) {
    Object.assign(this, { engine, make, media, url });
    this.all = new Map();  // key -> entry
    this.sending = [];     // pictures on their way to the graphics card
    this.shown = new Map(); // image and fit -> the last entry that was shown
  }

  entry(key, kind) {
    let e = this.all.get(key);
    if (!e) { e = { key, kind, tex: null, w: 0, h: 0, fit: WHOLE, error: null, at: this.engine.now, asked: null }; this.all.set(key, e); }
    e.at = this.engine.now;
    return e;
  }

  /** What a node shows this frame: {tex, fit, error} (tex null: nothing yet). */
  use(id, op, params, still = true) {
    const { w, h } = this.engine;
    if (op === 'text') return this.text(id, params, w, h, still);
    if (op === 'image') return this.image(params, w, h);
    return this.film(id, op, params, w, h);
  }

  image({ file, fit }, w, h) {
    if (!file) return null;
    const key = `image|${file}|${fit}|${w}x${h}`;
    const e = this.entry(key, 'image');
    if (!e.asked || (e.error && this.engine.now - e.asked > RETRY)) {
      e.asked = this.engine.now;
      this.make({ key, kind: 'image', url: this.url(file), fit, w, h, max: this.engine.maxSize });
    }
    // a new size or fit is on its way: the picture made before stays until then
    const name = `${file}|${fit}`; const before = this.shown.get(name);
    if (!e.tex && !e.error && before?.tex) { before.at = this.engine.now; return before; }
    if (e.tex) this.shown.set(name, e);
    e.fit = fit === 'contain' && e.w ? fitOf('contain', e.w, e.h, w, h) : WHOLE;
    return e;
  }

  text(id, { text, size, font, x, y }, w, h, still) {
    const e = this.entry(`text|${id}|${font}|${text}`, 'text');
    const need = Math.max(4, Math.round(size * h));
    // a text that breathes with the music is drawn once per step of size, then scaled by the graphics card
    const px = still ? need : need <= (e.asked ?? 0) ? e.asked : textStep(need);
    if (e.asked !== px) { e.asked = px; this.make({ key: e.key, kind: 'text', text, font, px }); }
    if (e.tex) e.fit = textPlace({ size, x, y }, e.w, e.h, e.px, w, h, still);
    return e;
  }

  film(id, op, params, w, h) {
    const what = op === 'camera' ? params.device ?? '' : params.file ?? '';
    if (op === 'video' && !what) return null;
    const key = `${op}|${id}|${what}`;
    const e = this.entry(key, op);
    const rate = op === 'video' ? Math.max(0, Math.min(4, params.speed ?? 1)) : 1;
    if (!e.asked) { e.asked = true; e.rate = rate; e.rateAt = this.engine.now; this.media({ do: 'open', key, kind: op, what, rate }); }
    else if (Math.abs(e.rate - rate) > 0.02 && this.engine.now - e.rateAt > 0.08) { e.rate = rate; e.rateAt = this.engine.now; this.media({ do: 'rate', key, rate }); }
    if (e.frame) this.takeFilm(e);
    if (e.tex) e.fit = fitOf(params.fit, e.w, e.h, w, h);
    return e;
  }

  /** Has this node its picture (or no hope of one)? Asks for it when nobody did yet. */
  ready(id, op, params, still) {
    const e = this.use(id, op, params, still);
    return !e || !!e.error || !!e.tex;
  }

  // ---- what arrives
  /** Pixels from pictures.js. */
  made({ key, w, h, px, data, error }) {
    const e = this.all.get(key); if (!e) return;
    if (error) { e.error = error; e.asked = this.engine.now; return; }
    e.error = null;
    const { gl } = this.engine;
    const grey = e.kind === 'text';
    const tex = gl.createTexture();
    this.engine.edit(tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1 + Math.floor(Math.log2(Math.max(w, h))), grey ? gl.R8 : gl.RGBA8, w, h);
    this.smooth(gl.LINEAR_MIPMAP_LINEAR);
    this.sending = this.sending.filter((s) => { if (s.e !== e) return true; this.engine.freeTex(s.tex); return false; });
    this.sending.push({ e, tex, w, h, px, y: 0, grey, bytes: grey ? 1 : 4, data: new Uint8Array(data) });
  }

  /** A slice of what is waiting. Called once per frame. */
  send() {
    const { gl } = this.engine; let left = SLICE;
    while (this.sending.length && left > 0) {
      const s = this.sending[0]; const row = s.w * s.bytes;
      const rows = Math.min(s.h - s.y, Math.max(1, Math.floor(left / row)));
      this.engine.edit(s.tex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, s.y, s.w, rows, s.grey ? gl.RED : gl.RGBA, gl.UNSIGNED_BYTE, s.data, s.y * row);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      s.y += rows; left -= rows * row;
      if (s.y < s.h) return;
      gl.generateMipmap(gl.TEXTURE_2D);
      this.sending.shift();
      if (s.e.tex) this.engine.freeTex(s.e.tex);
      Object.assign(s.e, { tex: s.tex, w: s.w, h: s.h, px: s.px });
    }
  }

  /** A frame of a video or a camera (the last one wins). Answers true when it is kept. */
  filmed(key, frame) {
    const e = this.all.get(key);
    if (!e) { frame.close(); return false; }
    e.frame?.close(); e.frame = frame; e.error = null;
    return true;
  }

  filmFailed(key, error) { const e = this.all.get(key); if (e) e.error = error; }

  takeFilm(e) {
    const { gl } = this.engine; const f = e.frame; e.frame = null;
    const w = f.displayWidth; const h = f.displayHeight;
    if (!e.tex) { e.tex = gl.createTexture(); this.engine.edit(e.tex); this.smooth(gl.LINEAR); } else this.engine.edit(e.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, f); e.w = w; e.h = h; } finally { gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); f.close(); }
  }

  smooth(min) {
    const { gl } = this.engine;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  // ---- life
  drop(e) {
    this.all.delete(e.key);
    for (const [name, x] of this.shown) if (x === e) this.shown.delete(name);
    e.frame?.close();
    if (e.tex) this.engine.freeTex(e.tex);
    this.sending = this.sending.filter((s) => { if (s.e !== e) return true; this.engine.freeTex(s.tex); return false; });
    if (e.kind === 'video' || e.kind === 'camera') this.media({ do: 'close', key: e.key });
  }

  /** Let go of what nobody has shown for a while. */
  sweep() { for (const e of [...this.all.values()]) if (this.engine.now - e.at > KEEP[e.kind]) this.drop(e); }

  /** Images or videos came in or went: what was missing is looked for again. */
  retry() { for (const e of this.all.values()) if (e.error && e.kind === 'image') e.asked = null; }

  /** The graphics card lost everything: textures are made again from their files. */
  lost() {
    this.sending = [];
    for (const e of this.all.values()) {
      e.tex = null; e.w = 0;
      if (e.kind === 'image' || e.kind === 'text') { e.asked = null; e.px = undefined; } else this.media({ do: 'again', key: e.key });
    }
  }
}
