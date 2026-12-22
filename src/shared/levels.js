// What the visuals hear on a sound card input: level, low / mid / high bands, kicks. The same picture of
// the sound as a browser's own analyser (2048 samples, Blackman window, smoothing 0.6), taken every
// 512 samples in the audio thread, so a busy editor never makes the visuals miss a beat.
const N = 2048; const HOP = 512; const SMOOTH = 0.6;

export class Levels {
  constructor(sampleRate) {
    this.rate = sampleRate;
    this.ring = new Float32Array(N); this.at = 0; this.since = 0;
    this.re = new Float32Array(N); this.im = new Float32Array(N);
    this.mag = new Float32Array(N / 2);
    this.window = Float32Array.from({ length: N }, (_, i) => 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / N) + 0.08 * Math.cos((4 * Math.PI * i) / N));
    this.cos = Float32Array.from({ length: N / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / N));
    this.sin = Float32Array.from({ length: N / 2 }, (_, i) => Math.sin((2 * Math.PI * i) / N));
    this.rev = new Uint16Array(N);
    for (let i = 0, bits = Math.log2(N); i < N; i++) { let r = 0; for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b); this.rev[i] = r; }
    this.avg = 0; this.kick = 0;
  }

  /** Feed mono samples; answers {level, low, mid, high, kick} (0..1) each 512 samples, else null. */
  push(x) {
    let out = null;
    for (let i = 0; i < x.length; i++) {
      this.ring[this.at] = Number.isFinite(x[i]) ? x[i] : 0; this.at = (this.at + 1) % N;
      if (++this.since === HOP) { this.since = 0; out = this.measure(); }
    }
    return out;
  }

  measure() {
    const { re, im, ring, rev, mag, cos, sin } = this;
    let peak = 0;
    for (let i = 0; i < N; i++) { const s = ring[(this.at + i) % N]; const a = Math.abs(s); if (a > peak) peak = a; re[rev[i]] = s * this.window[i]; }
    im.fill(0);
    for (let size = 2; size <= N; size *= 2) {
      const half = size / 2; const jump = N / size;
      for (let from = 0; from < N; from += size) for (let k = 0; k < half; k++) {
        const c = cos[k * jump]; const s = -sin[k * jump]; const a = from + k; const b = a + half;
        const tr = re[b] * c - im[b] * s; const ti = re[b] * s + im[b] * c;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
    for (let i = 0; i < N / 2; i++) mag[i] = SMOOTH * mag[i] + (1 - SMOOTH) * (Math.hypot(re[i], im[i]) / N);
    const hz = this.rate / N;
    const band = (a, b) => { let s = 0; let n = 0; for (let i = Math.floor(a / hz); i <= Math.ceil(b / hz) && i < N / 2; i++) { s += mag[i]; n++; } return n ? s / n : 0; };
    const norm = (v) => Math.max(0, Math.min(1, (20 * Math.log10(v + 1e-9) + 70) / 60));
    const low = norm(band(30, 150)); const mid = norm(band(300, 2500)); const high = norm(band(5000, 14000));
    this.avg = this.avg * 0.96 + low * 0.04;
    this.kick = low > this.avg * 1.35 && low > 0.35 ? 1 : this.kick * Math.exp(-(HOP / this.rate) / 0.12);
    return { level: Math.min(1, peak), low, mid, high, kick: this.kick };
  }
}

export const SILENT = { level: 0, low: 0, mid: 0, high: 0, kick: 0 };
