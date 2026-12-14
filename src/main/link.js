// Link to Reboxed: it serves its decks, levels, stems and controller events as a Server-Sent Events
// stream on 127.0.0.1 (ports 47820–47829). Relighted finds it, listens, and reconnects when Reboxed
// starts later or restarts. Nothing leaves the computer.
import http from 'node:http';

export const LINK_PORTS = Array.from({ length: 10 }, (_, i) => 47820 + i);

function get(port, path, timeout = 800) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path, timeout, headers: { Accept: 'application/json' } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { body += d; if (body.length > 4096) req.destroy(); });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

/** Parse "data: …\n\n" blocks out of a growing SSE buffer; returns [messages, rest]. */
export function parseSse(buf) {
  const out = [];
  let i;
  while ((i = buf.indexOf('\n\n')) >= 0) {
    const block = buf.slice(0, i); buf = buf.slice(i + 2);
    const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
    if (data) out.push(data);
  }
  return [out, buf];
}

export class ReboxedLink {
  /** @param {{onFrame: (f: object) => void, onState: (s: object) => void, ports?: number[]}} o */
  constructor({ onFrame, onState, ports = LINK_PORTS }) {
    Object.assign(this, { onFrame, onState, ports });
    this.state = { connected: false, port: null, version: null };
    this.req = null; this.timer = null; this.stopped = false;
  }

  start() { this.stopped = false; this.seek(); }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer); clearTimeout(this.watch);
    const req = this.req; this.req = null; req?.destroy();
    this.set({ connected: false, port: null });
  }

  set(s) { this.state = { ...this.state, ...s }; this.onState?.(this.state); }

  later(ms) { clearTimeout(this.timer); if (!this.stopped) this.timer = setTimeout(() => this.seek(), ms); }

  async seek() {
    if (this.stopped || this.req) return;
    for (const port of this.ports) {
      try {
        const r = await get(port, '/hello');
        const j = JSON.parse(r.body);
        if (r.status === 200 && j.app === 'Reboxed') { this.listen(port, j.version); return; }
      } catch { /* nothing there */ }
    }
    this.later(3000);
  }

  listen(port, version) {
    let buf = '';
    const req = http.get({ host: '127.0.0.1', port, path: '/live', headers: { Accept: 'text/event-stream' } }, (res) => {
      if (res.statusCode !== 200) { res.resume(); this.req = null; this.later(3000); return; }
      this.set({ connected: true, port, version });
      res.setEncoding('utf8');
      this.alive();
      res.on('data', (d) => {
        this.alive();
        buf += d;
        if (buf.length > 4e6) buf = '';
        const [msgs, rest] = parseSse(buf); buf = rest;
        for (const m of msgs) { try { this.onFrame(JSON.parse(m)); } catch { /* bad frame */ } }
      });
      res.on('end', () => this.drop());
      res.on('close', () => this.drop());
      res.on('error', () => this.drop());
    });
    req.on('error', () => this.drop());
    req.on('close', () => this.drop());
    this.req = req;
  }

  /** Reboxed sends ~30 frames a second: silence means it is gone (killed, updated, asleep). */
  alive() {
    clearTimeout(this.watch);
    this.watch = setTimeout(() => this.drop(), this.silenceMs ?? 4000);
  }

  drop() {
    clearTimeout(this.watch);
    if (!this.req) return;
    const req = this.req;
    this.req = null;
    req.destroy();
    this.set({ connected: false, port: null });
    this.later(1500);
  }
}
