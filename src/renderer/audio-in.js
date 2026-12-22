// The sound card input chosen in the settings. It is measured in the audio thread (engine/levels-worklet.js)
// and goes straight to the engine. Unplugged, its values fall to zero; plugged in again, it is taken back.
import { SILENT } from '../shared/levels.js';

export class AudioIn {
  /** @param {{port: (p: MessagePort) => void, silent: (v: object) => void, onState?: (s: {on: boolean, lost: boolean}) => void}} o */
  constructor({ port, silent, onState = () => {} }) {
    Object.assign(this, { port, silent, onState });
    this.ctx = null; this.node = null; this.stream = null; this.want = ''; this.lost = false; this.turn = 0;
    navigator.mediaDevices?.addEventListener('devicechange', () => { if (this.lost) this.take().catch(() => {}); });
  }

  get on() { return !!this.stream; }

  /** Listen to a device ('' = nothing). */
  async start(deviceId) { this.want = deviceId || ''; this.lost = false; await this.take(); return this.on; }

  async take() {
    const turn = ++this.turn;
    this.drop();
    if (!this.want) { this.say(); return; }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: this.want }, echoCancellation: false, noiseSuppression: false, autoGainControl: false } }); } catch (err) { if (turn === this.turn) { this.lost = true; this.say(); } throw err; }
    if (turn !== this.turn) { stream.getTracks().forEach((t) => t.stop()); return; }
    this.stream = stream;
    // no speaker needed: unplugging the headphones does not stop the visuals
    try { this.ctx = new AudioContext({ sinkId: { type: 'none' } }); } catch { this.ctx = new AudioContext(); }
    const ctx = this.ctx;
    await ctx.audioWorklet.addModule('engine/levels-worklet.js');
    if (turn !== this.turn) return;
    this.node = new AudioWorkletNode(ctx, 'relighted-levels', { numberOfInputs: 1, numberOfOutputs: 1 });
    const mute = ctx.createGain(); mute.gain.value = 0;
    ctx.createMediaStreamSource(stream).connect(this.node).connect(mute).connect(ctx.destination);
    ctx.onstatechange = () => { if (ctx.state === 'suspended') ctx.resume().catch(() => {}); };
    stream.getAudioTracks()[0].onended = () => { if (turn !== this.turn) return; this.lost = true; this.drop(); this.say(); };
    this.lost = false;
    this.wire(); this.say();
  }

  /** (Again) a direct line to the engine: at the start, and each time the engine starts again. */
  wire() {
    if (!this.node) return;
    const { port1, port2 } = new MessageChannel();
    this.node.port.postMessage({ port: port1 }, [port1]);
    this.port(port2);
  }

  drop() {
    this.stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
    if (this.ctx) { this.ctx.onstatechange = null; this.ctx.close().catch(() => {}); }
    this.ctx = null; this.node = null; this.stream = null;
    this.silent(SILENT);
  }

  say() { this.onState({ on: this.on, lost: this.lost }); }
}
