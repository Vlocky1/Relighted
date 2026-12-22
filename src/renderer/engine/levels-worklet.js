// The sound input measured in the audio thread, sent straight to the engine.
import { Levels } from '../../shared/levels.js';

registerProcessor('relighted-levels', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.levels = new Levels(sampleRate); this.to = null; this.mix = new Float32Array(128);
    this.port.onmessage = (e) => { this.to = e.data.port; };
  }

  process([input]) {
    if (!input?.length) return true;
    const n = input[0].length; const m = this.mix.length === n ? this.mix : (this.mix = new Float32Array(n));
    m.fill(0);
    for (const ch of input) for (let i = 0; i < n; i++) m[i] += ch[i] / input.length;
    const out = this.levels.push(m);
    if (out) this.to?.postMessage(out);
    return true;
  }
});
