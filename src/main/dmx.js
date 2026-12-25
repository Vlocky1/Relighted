// DMX over the network. The engine makes the values; this sends them (Art-Net, sACN), repeats the last
// ones when nothing new comes, and puts the lights out when the show stops.
import dgram from 'node:dgram';
import { networkInterfaces } from 'node:os';
import { randomBytes } from 'node:crypto';
import { ARTNET_PORT, artDmx, artPoll, readArtReply, SACN_PORT, sacn, sacnHost } from '../shared/dmx/wire.js';

const AGAIN = 800;               // ms after which the same values are sent again
const same = (a, b) => { for (let i = 0; i < 512; i++) if (a[i] !== b[i]) return false; return true; };

/** This computer's networks: its address on each, and the address that reaches everybody there. */
export function networks(list = networkInterfaces()) {
  return Object.values(list).flat().filter((n) => n && (n.family === 'IPv4' || n.family === 4) && !n.internal && n.netmask !== '255.255.255.255')
    .map((n) => { const m = n.netmask.split('.').map(Number); return { address: n.address, all: n.address.split('.').map((x, i) => (Number(x) | (~m[i] & 255))).join('.') }; });
}

export class DmxOut {
  /** @param {{nets?: () => {address: string, all: string}[], ports?: {artnet: number, sacn: number}, log?: Function}} [o] */
  constructor({ nets = networks, ports = { artnet: ARTNET_PORT, sacn: SACN_PORT }, log = () => {} } = {}) {
    Object.assign(this, { nets, ports, log }); this.outputs = []; this.on = false; this.cid = randomBytes(16);
    this.last = new Map();       // universe of the rig -> {data, at}
    this.seq = new Map(); this.sockets = new Map(); this.errors = new Map(); this.sent = 0; this.netsAt = 0;
    this.timer = setInterval(() => this.keep(), 200); this.timer.unref?.();
  }

  setRig(rig) {
    const before = this.outputs; const next = rig.outputs.filter((o) => o.kind === 'artnet' || o.kind === 'sacn');
    // an output that goes away, or that points elsewhere, leaves its lights off
    if (this.on) { const kept = rig.on ? next.map((o) => JSON.stringify(o)) : []; for (const o of before) if (!kept.includes(JSON.stringify(o))) this.dark(o); }
    this.outputs = next; this.on = rig.on; if (!rig.on) this.last.clear();
    for (const id of this.errors.keys()) if (!next.some((o) => o.id === id)) this.errors.delete(id);
  }

  /** @param {[number, Uint8Array][]} list */
  frame(list) {
    if (!this.on) return;
    const t = Date.now();
    for (const [u, data] of list) {
      if (!(data?.length === 512)) continue;
      const was = this.last.get(u); if (was && t - was.at < AGAIN && same(was.data, data)) continue;
      this.last.set(u, { data, at: t }); this.send(u, data);
    }
  }

  keep() { if (!this.on) return; const t = Date.now(); for (const [u, x] of this.last) if (t - x.at >= AGAIN) { x.at = t; this.send(u, x.data); } }

  send(u, data, outputs = this.outputs, end = false) {
    for (const o of outputs) {
      const n = u - o.universe; if (n < 0 || n >= o.count) continue;
      const wire = o.first + n; const key = `${o.id}/${wire}`; const seq = ((this.seq.get(key) ?? 0) % 255) + 1; this.seq.set(key, seq);
      if (o.kind === 'artnet') { const p = artDmx(wire, data, seq); for (const to of o.host ? [o.host] : this.near().map((x) => x.all)) this.out(o, '', p, this.ports.artnet, to); } else {
        const p = sacn(wire, data, seq, { cid: this.cid, end });
        if (o.host) this.out(o, '', p, this.ports.sacn, o.host); else for (const x of this.near()) this.out(o, x.address, p, this.ports.sacn, sacnHost(wire));
      }
    }
  }

  dark(o) { const zero = new Uint8Array(512); for (let i = 0; i < o.count; i++) for (let k = 0; k < 3; k++) this.send(o.universe + i, zero, [o], k === 2); }

  near() { const t = Date.now(); if (!this.netList || t - this.netsAt > 5000) { this.netsAt = t; this.netList = this.nets(); } return this.netList; }

  /** One socket for everything, and one per network for multicast. */
  socket(via) {
    let s = this.sockets.get(via); if (s) return s;
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true }); s = { sock, ready: false, wait: [] }; this.sockets.set(via, s);
    sock.on('error', (err) => { this.log(`dmx socket: ${err.code ?? err.message}`); this.sockets.delete(via); try { sock.close(); } catch { /* closed */ } });
    sock.bind(0, () => { try { sock.setBroadcast(true); if (via) { sock.setMulticastInterface(via); sock.setMulticastTTL(8); } } catch (err) { this.log(`dmx network ${err.code ?? ''}`); } s.ready = true; for (const go of s.wait.splice(0)) go(); });
    return s;
  }

  out(o, via, packet, port, host) {
    const s = this.socket(via);
    const go = () => { try { s.sock.send(packet, port, host, (err) => { if (err) this.errors.set(o.id, err.code ?? err.message); else { this.sent++; this.errors.delete(o.id); } }); } catch (err) { this.errors.set(o.id, err.code ?? err.message); } };
    if (s.ready) go(); else if (s.wait.length < 64) s.wait.push(go);
  }

  status() { return { on: this.on, sent: this.sent, errors: Object.fromEntries(this.errors), networks: this.near().length }; }

  /** Ask every Art-Net box of the network who it is. */
  find(ms = 1500) {
    return new Promise((resolve) => {
      const got = new Map(); const s = dgram.createSocket({ type: 'udp4', reuseAddr: true }); let over = false;
      const end = () => { if (over) return; over = true; try { s.close(); } catch { /* closed */ } resolve([...got.values()]); };
      s.on('error', end);
      s.on('message', (b, from) => { const r = readArtReply(b); if (r && got.size < 256) { const host = r.host === '0.0.0.0' ? from.address : r.host; const was = got.get(host); got.set(host, { ...r, host, outs: [...new Set([...(was?.outs ?? []), ...r.outs])] }); } });
      s.bind(this.ports.artnet, () => { try { s.setBroadcast(true); for (const n of this.near()) s.send(artPoll(), this.ports.artnet, n.all, () => {}); } catch { /* no network */ } });
      setTimeout(end, ms);
    });
  }

  async stop() {
    clearInterval(this.timer);
    if (this.on) { for (const o of this.outputs) this.dark(o); await new Promise((r) => setTimeout(r, 60)); }
    this.on = false; for (const { sock } of this.sockets.values()) try { sock.close(); } catch { /* closed */ }
    this.sockets.clear();
  }
}
