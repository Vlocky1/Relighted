// DMX as it travels: Art-Net 4, sACN (ANSI E1.31), and the USB boxes that speak Enttec's published protocol.
const text = (b, at, s, n) => { for (let i = 0; i < Math.min(n, s.length); i++) b[at + i] = s.charCodeAt(i) & 127; };
const be16 = (b, at, v) => { b[at] = (v >> 8) & 255; b[at + 1] = v & 255; };

export const ARTNET_PORT = 6454;
/** ArtDmx. universe: 0–32767 (net, sub-net and universe in one number); seq 1–255. */
export function artDmx(universe, data, seq) {
  const b = new Uint8Array(18 + 512); text(b, 0, 'Art-Net', 8);
  b[8] = 0x00; b[9] = 0x50; b[11] = 14; b[12] = seq; b[14] = universe & 255; b[15] = (universe >> 8) & 127; be16(b, 16, 512); b.set(data, 18);
  return b;
}

/** ArtPoll: "who is there?" */
export function artPoll() { const b = new Uint8Array(14); text(b, 0, 'Art-Net', 8); b[9] = 0x20; b[11] = 14; b[12] = 0; return b; }

/** What a box answers, or null. */
export function readArtReply(b) {
  if (b.length < 194 || String.fromCharCode(...b.subarray(0, 7)) !== 'Art-Net' || b[8] !== 0x00 || b[9] !== 0x21) return null;
  const say = (at, n) => { let s = ''; for (let i = at; i < at + n && b[i]; i++) if (b[i] > 31 && b[i] < 127) s += String.fromCharCode(b[i]); return s.trim(); };
  const ports = Math.min(4, b[173]); const outs = [];
  for (let i = 0; i < ports; i++) if (b[174 + i] & 0x80) outs.push(((b[18] & 127) << 8) | ((b[19] & 15) << 4) | (b[190 + i] & 15));
  return { host: `${b[10]}.${b[11]}.${b[12]}.${b[13]}`, name: say(26, 18) || say(44, 64) || 'Art-Net', outs };
}

export const SACN_PORT = 5568;
export const sacnHost = (u) => `239.255.${(u >> 8) & 255}.${u & 255}`;
/** An E1.31 data packet. cid: 16 bytes that name this sender; end: the last word of a stream. */
export function sacn(universe, data, seq, { cid, name = 'Relighted', priority = 100, end = false }) {
  const b = new Uint8Array(638); const len = (at, n) => be16(b, at, 0x7000 | n);
  be16(b, 0, 0x10); text(b, 4, 'ASC-E1.17', 12); len(16, 622); b[21] = 4; b.set(cid, 22);
  len(38, 600); b[43] = 2; text(b, 44, name, 63); b[108] = priority; b[111] = seq; b[112] = end ? 0x40 : 0; be16(b, 113, universe);
  len(115, 523); b[117] = 2; b[118] = 0xa1; be16(b, 121, 1); be16(b, 123, 513); b.set(data, 126);
  return b;
}

/** Enttec DMX USB Pro: "Output Only Send DMX" (label 6), start code first. */
export function enttec(data) { const b = new Uint8Array(518); b[0] = 0x7e; b[1] = 6; b[2] = 513 & 255; b[3] = 513 >> 8; b.set(data, 5); b[517] = 0xe7; return b; }
