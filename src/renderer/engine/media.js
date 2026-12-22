// Videos and cameras are played by the page (only it can), and their frames go to the engine's worker as
// they come. Whatever breaks is tried again by itself: a file that was not there yet, a camera unplugged.
const WAIT = [2000, 4000, 8000, 15000]; // ms before each new try
const FLYING = 3;                       // frames on their way at most (a video has few to give)

export class Media {
  /** @param {{send: (m: object, move?: object[]) => void, url: (file: string) => string}} o */
  constructor({ send, url }) {
    Object.assign(this, { send, url });
    this.all = new Map(); // key -> player
    navigator.mediaDevices?.addEventListener('devicechange', () => { for (const m of this.all.values()) if (m.kind === 'camera' && m.failed) this.play(m); });
  }

  /** What the engine asks: {do: 'open' | 'close' | 'rate' | 'again', key, kind, what, rate}. */
  do(o) {
    if (o.do === 'open') { this.close(o.key); const m = { key: o.key, kind: o.kind, what: o.what, rate: o.rate, tries: 0, flying: 0 }; this.all.set(o.key, m); this.play(m); return; }
    const m = this.all.get(o.key); if (!m) return;
    if (o.do === 'close') this.close(o.key);
    else if (o.do === 'rate') { m.rate = o.rate; this.speed(m); } else if (o.do === 'again') this.give(m);
  }

  stop(m) {
    clearTimeout(m.timer); clearInterval(m.watch);
    m.stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); }); m.stream = null;
    const v = m.video; m.video = null;
    if (v) { v.onerror = null; try { v.pause(); v.srcObject = null; v.removeAttribute('src'); v.load(); } catch { /* gone */ } }
  }

  close(key) { const m = this.all.get(key); if (!m) return; m.closed = true; this.stop(m); this.all.delete(key); }

  closeAll() { for (const key of [...this.all.keys()]) this.close(key); }

  async play(m) {
    this.stop(m);
    m.failed = false; m.flying = 0;
    const v = m.video = document.createElement('video');
    v.muted = true; v.playsInline = true;
    if (m.kind === 'camera') {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: m.what ? { deviceId: { exact: m.what } } : { width: 1280, height: 720 }, audio: false });
        if (m.video !== v) { stream.getTracks().forEach((t) => t.stop()); return; }
        m.stream = stream; stream.getVideoTracks()[0].onended = () => this.fail(m, 'The camera was unplugged');
        v.srcObject = stream;
      } catch (err) { if (m.video === v) this.fail(m, 'This camera is not available'); void err; return; }
    } else { v.crossOrigin = 'anonymous'; v.loop = true; v.src = this.url(m.what); }
    v.onerror = () => { if (m.video === v) this.fail(m, 'This video is missing or cannot be played'); };
    const each = () => { if (m.video !== v) return; m.beat = performance.now(); this.give(m); v.requestVideoFrameCallback(each); };
    v.requestVideoFrameCallback(each);
    this.speed(m);
    // no frame for a while though it plays (the page is not being painted): frames are taken by the clock
    m.watch = setInterval(() => { if (m.video === v && !v.paused && v.readyState >= 2 && performance.now() - (m.beat ?? 0) > 200) this.give(m); }, 40);
  }

  speed(m) {
    const v = m.video; if (!v) return;
    if (m.rate < 0.05) { if (!v.paused) v.pause(); return; }
    if (Math.abs(v.playbackRate - m.rate) > 0.01) v.playbackRate = Math.max(0.0625, m.rate);
    if (v.paused) v.play().catch(() => {});
  }

  /** The frame on show now, to the engine. */
  give(m) {
    const v = m.video; if (!v || v.readyState < 2 || !v.videoWidth || m.flying >= FLYING) return;
    let frame;
    try { frame = new VideoFrame(v); } catch { return; }
    m.tries = 0; m.flying++;
    this.send({ k: 'film', key: m.key, frame }, [frame]);
  }

  /** The engine has read a frame. */
  given(key) { const m = this.all.get(key); if (m) m.flying = Math.max(0, m.flying - 1); }

  fail(m, why) {
    if (m.closed) return;
    this.stop(m); m.failed = true;
    this.send({ k: 'filmFailed', key: m.key, error: why });
    m.timer = setTimeout(() => this.play(m), WAIT[Math.min(m.tries++, WAIT.length - 1)]);
  }

  /** Files came in: what was missing is tried again now. */
  retry() { for (const m of this.all.values()) if (m.failed && m.kind === 'video') this.play(m); }
}
