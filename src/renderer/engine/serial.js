// DMX over USB, on its own thread: boxes that speak Enttec's protocol (they keep the beat themselves)
// and plain Open DMX cables (every frame is written here, break included). A box that is unplugged is
// found again when it comes back.
import { enttec } from '../../shared/dmx/wire.js';

const boxes = new Map();         // output id -> {o, port, writer, state}
const latest = new Map();        // universe -> 512 values
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const say = () => postMessage({ k: 'serial', states: Object.fromEntries([...boxes].map(([id, b]) => [id, b.state])) });
const hex = (n) => (n ?? 0).toString(16).padStart(4, '0');

/** Every USB serial port, named by its chip and its rank: "0403:6001#1". */
export async function ports(serial = globalThis.navigator?.serial) {
  const seen = new Map();
  return (await serial?.getPorts() ?? []).map((port) => ({ port, i: port.getInfo() })).filter(({ i }) => i.usbVendorId !== undefined).map(({ port, i }) => {
    const chip = `${hex(i.usbVendorId)}:${hex(i.usbProductId)}`; const n = (seen.get(chip) ?? 0) + 1; seen.set(chip, n);
    return { port, key: `${chip}#${n}`, vendor: i.usbVendorId };
  });
}

export const setup = (kind) => (kind === 'opendmx' ? { baudRate: 250000, dataBits: 8, stopBits: 2, parity: 'none', bufferSize: 1024 } : { baudRate: 57600, dataBits: 8, stopBits: 1, parity: 'none', bufferSize: 2048 });

/** One frame on the cable. */
export async function writeFrame(kind, port, writer, data) {
  if (kind === 'enttec') { await writer.write(enttec(data)); return; }
  await port.setSignals({ break: true }); await port.setSignals({ break: false });
  const b = new Uint8Array(513); b.set(data, 1); await writer.write(b);
}

async function run(b) {
  while (boxes.get(b.o.id) === b) {
    try {
      const found = (await ports()).find((p) => p.key === b.o.port);
      if (!found) { if (b.state !== 'missing') { b.state = 'missing'; say(); } await wait(1500); continue; }
      const { port } = found; await port.open(setup(b.o.kind));
      const writer = port.writable.getWriter(); b.state = 'on'; say();
      try {
        if (b.o.kind === 'opendmx') await port.setSignals({ requestToSend: false });
        const zero = new Uint8Array(512);
        while (boxes.get(b.o.id) === b) { const t = performance.now(); await writeFrame(b.o.kind, port, writer, latest.get(b.o.universe) ?? zero); await wait(Math.max(b.o.kind === 'opendmx' ? 24 : 1, 25 - (performance.now() - t))); }
        await writeFrame(b.o.kind, port, writer, zero); await wait(40); // the lights go out with it
      } finally { try { writer.releaseLock(); await port.close(); } catch { /* unplugged */ } }
    } catch (err) { b.state = /open/i.test(String(err?.name + err?.message)) ? 'busy' : 'missing'; say(); await wait(1500); }
  }
}

if (typeof postMessage === 'function' && typeof window === 'undefined') globalThis.onmessage = async ({ data: m }) => {
  if (m.k === 'set') {
    for (const [id, b] of boxes) if (!m.outputs.some((o) => JSON.stringify(o) === JSON.stringify(b.o))) boxes.delete(id);
    for (const o of m.outputs) if (!boxes.has(o.id)) { const b = { o, state: 'missing' }; boxes.set(o.id, b); run(b); }
    say();
  }
  if (m.k === 'frame') for (const [u, d] of m.list) latest.set(u, d);
  if (m.k === 'ports') { let list = []; try { list = (await ports()).map(({ key, vendor }) => ({ key, vendor })); } catch (err) { postMessage({ k: 'ports', list, error: String(err?.message ?? err) }); return; } postMessage({ k: 'ports', list }); }
};
