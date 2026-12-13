// A sound card input analysed for the visuals: level, low / mid / high bands, kick detection.
export class AudioIn {
  constructor() { this.ctx = null; this.an = null; this.stream = null; this.avg = 0; this.kick = 0; }

  async start(deviceId) {
    this.stop();
    if (!deviceId) return false;
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    this.ctx = new AudioContext();
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.an = this.ctx.createAnalyser(); this.an.fftSize = 2048; this.an.smoothingTimeConstant = 0.6;
    src.connect(this.an);
    this.bins = new Float32Array(this.an.frequencyBinCount);
    this.wave = new Float32Array(this.an.fftSize);
    return true;
  }

  stop() { this.stream?.getTracks().forEach((t) => t.stop()); this.ctx?.close().catch(() => {}); this.ctx = null; this.an = null; this.stream = null; }

  /** {level, low, mid, high, kick} 0..1, or null when off. */
  read(dt) {
    if (!this.an) return null;
    this.an.getFloatFrequencyData(this.bins);
    this.an.getFloatTimeDomainData(this.wave);
    let peak = 0; for (const x of this.wave) peak = Math.max(peak, Math.abs(x));
    const hz = this.ctx.sampleRate / this.an.fftSize;
    const band = (a, b) => { let s = 0; let n = 0; for (let i = Math.floor(a / hz); i <= Math.ceil(b / hz) && i < this.bins.length; i++) { s += 10 ** (this.bins[i] / 20); n++; } return n ? s / n : 0; };
    const norm = (x) => Math.max(0, Math.min(1, (20 * Math.log10(x + 1e-9) + 70) / 60));
    const low = norm(band(30, 150)); const mid = norm(band(300, 2500)); const high = norm(band(5000, 14000));
    this.avg = this.avg * 0.96 + low * 0.04;
    this.kick = low > this.avg * 1.35 && low > 0.35 ? 1 : this.kick * Math.exp(-dt / 0.12);
    return { level: Math.min(1, peak), low, mid, high, kick: this.kick };
  }
}
