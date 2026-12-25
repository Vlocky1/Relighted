// Lights: fixture files, the picture turned into DMX, the packets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { readdir, readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { bestMode, cleanProfile, layout, ownProfile } from '../src/shared/dmx/profile.js';
import { fromGdtf, fromQxf } from '../src/shared/dmx/convert.js';
import { cleanRig, freeAddress, overlaps } from '../src/shared/dmx/rig.js';
import { EYE, lamps, Lights, slotOf } from '../src/shared/dmx/render.js';
import { artDmx, enttec, readArtReply, sacn, sacnHost } from '../src/shared/dmx/wire.js';
import { DmxOut, networks } from '../src/main/dmx.js';
import { readFixture } from '../src/main/fixtures.js';
import { writeFrame } from '../src/renderer/engine/serial.js';

const [W, H] = EYE;
/** A picture, bottom row first: paint(x, y) with the top at 0. */
const picture = (paint) => { const px = new Uint8Array(W * H * 4); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) px.set([...paint(x / W, y / H).map((v) => v * 255), 255], ((H - 1 - y) * W + x) * 4); return px; };
const own = (...roles) => ownProfile({ model: 'T', channels: roles.map((r) => (typeof r === 'string' ? { r } : r)) });
const send = (profile, px, extra = {}, rig = {}) => { const l = new Lights(); l.setRig(cleanRig({ gamma: 1, ...rig, lights: [{ profile, x: 0, y: 0, w: 1, h: 1, smooth: 0, ...extra }] })); return [...l.frame(px, 0).get(1)]; };

test('the library: every light can be laid out, sampled and has valid addresses', async () => {
  const dir = new URL('../src/data/fixtures/', import.meta.url); const index = JSON.parse(await readFile(new URL('index.json', dir), 'utf8')); let n = 0;
  assert.equal((await readdir(dir)).filter((f) => f.endsWith('.json')).length, index.length + 1);
  const px = picture(() => [1, 0.5, 0]);
  for (const [, file, list] of index) {
    const all = JSON.parse(await readFile(new URL(`${file}.json`, dir), 'utf8')); assert.equal(all.length, list.length, file);
    for (const p of all) {
      assert.deepEqual(cleanProfile(p), p, `${p.brand} ${p.model}`); n++;
      p.modes.forEach((m, mode) => { const { slots, grid } = layout(p, mode); assert.equal(slots.length, m.c.length); assert.ok(slots.every((s) => s.p < grid[0] * grid[1]), `${p.model} ${m.n}`); });
      const v = send(p, px); assert.ok(v.every((x) => x >= 0 && x <= 255));
    }
  }
  assert.ok(n > 2200, `${n} lights`);
});

test('qxf: roles, fine channels, shutter open, dimming part, heads', () => {
  const x = fromQxf(`<?xml version="1.0"?><!DOCTYPE F><FixtureDefinition xmlns="q"><Manufacturer>A &amp; B</Manufacturer><Model>Bar</Model><Type>LED Bar (Pixels)</Type>
    <Channel Name="Master"><Group Byte="0">Intensity</Group><Capability Min="0" Max="7">Off</Capability><Capability Min="8" Max="134">Dimmer 0-100%</Capability><Capability Min="135" Max="255">Strobe</Capability></Channel>
    <Channel Name="Shutter"><Group Byte="0">Shutter</Group><Capability Min="0" Max="9" Preset="ShutterClose">Closed</Capability><Capability Min="10" Max="20" Preset="ShutterOpen">Open</Capability></Channel>
    <Channel Name="Reset"><Group Byte="0">Maintenance</Group><Capability Min="0" Max="99">Reset all</Capability><Capability Min="100" Max="255">No function</Capability></Channel>
    <Channel Name="R1" Preset="IntensityRed"/><Channel Name="R2" Preset="IntensityRed"/><Channel Name="Pan" Preset="PositionPan"/><Channel Name="Pan f" Preset="PositionPanFine"/>
    <Mode Name="M"><Channel Number="0">Master</Channel><Channel Number="1">Shutter</Channel><Channel Number="2">Reset</Channel><Channel Number="3">R1</Channel><Channel Number="4">R2</Channel><Channel Number="5">Pan</Channel><Channel Number="6">Pan f</Channel><Head><Channel>3</Channel></Head><Head><Channel>4</Channel></Head></Mode></FixtureDefinition>`);
  assert.equal(x.brand, 'A & B');
  const v = send(x, picture((a) => (a < 0.5 ? [1, 0, 0] : [0, 0, 0])), { move: 'still', pan: 0.5 });
  assert.deepEqual(v.slice(0, 7), [134, 15, 100, 255, 0, 128, 0]);
  assert.throws(() => fromQxf('<a><b></a>'), /damaged/); assert.throws(() => fromQxf('<html></html>'), /QLC/);
});

test('a head that turns without end is left still', () => {
  const x = fromQxf('<FixtureDefinition><Model>H</Model><Channel Name="Pan endless"><Group Byte="0">Pan</Group><Capability Min="0" Max="127">Clockwise fast to slow</Capability><Capability Min="128" Max="131">Stop</Capability><Capability Min="132" Max="255">Counter-clockwise</Capability></Channel><Channel Name="Pan" Preset="PositionPan"/><Mode Name="M"><Channel Number="0">Pan endless</Channel><Channel Number="1">Pan</Channel></Mode></FixtureDefinition>');
  assert.deepEqual(send(x, picture((a) => (a > 0.8 ? [1, 1, 1] : [0, 0, 0])), { move: 'still', pan: 0.25 }).slice(0, 2), [130, 64]);
});

test('gdtf: channels, 16 bits, defaults; read out of its zip', async () => {
  const xml = `<GDTF DataVersion="1.1"><FixtureType Name="Spot" Manufacturer="M"><Geometries><Geometry Name="Base"/></Geometries><DMXModes><DMXMode Name="Basic"><DMXChannels>
    <DMXChannel DMXBreak="1" Offset="1,2" Geometry="Base"><LogicalChannel Attribute="Pan"><ChannelFunction Name="Pan 1" Default="32768/2"/></LogicalChannel></DMXChannel>
    <DMXChannel DMXBreak="1" Offset="3" Geometry="Base"><LogicalChannel Attribute="Dimmer"><ChannelFunction Default="0/1"/></LogicalChannel></DMXChannel>
    <DMXChannel DMXBreak="1" Offset="4" Geometry="Base"><LogicalChannel Attribute="Shutter1"><ChannelFunction Default="0/1"><ChannelSet Name="Closed" DMXFrom="0/1"/><ChannelSet Name="Open" DMXFrom="30/1"/></ChannelFunction></LogicalChannel></DMXChannel>
    <DMXChannel DMXBreak="1" Offset="5" Geometry="Base"><LogicalChannel Attribute="ColorAdd_R"/></DMXChannel></DMXChannels></DMXMode></DMXModes></FixtureType></GDTF>`;
  const dir = await mkdtemp(join(tmpdir(), 'rl-')); const file = join(dir, 'a.gdtf'); const z = deflateRawSync(Buffer.from(xml)); const name = Buffer.from('description.xml');
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(z.length, 18); local.writeUInt16LE(name.length, 26);
  const cen = Buffer.alloc(46); cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(8, 10); cen.writeUInt32LE(z.length, 20); cen.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 10); end.writeUInt32LE(30 + name.length + z.length, 16);
  await writeFile(file, Buffer.concat([local, name, z, cen, name, end]));
  const p = await readFixture(file); await rm(dir, { recursive: true });
  assert.deepEqual(p, fromGdtf(xml));
  assert.deepEqual(send(p, picture(() => [0.5, 0, 0]), { move: 'still' }).slice(0, 5), [128, 0, 127, 30, 255]);
});

test('colours: the lamps a light has share the colour; black is black', () => {
  const px = picture(() => [1, 0.5, 0.25]);
  assert.deepEqual(send(own('red', 'green', 'blue'), px).slice(0, 3).map((v) => Math.round(v / 10)), [26, 13, 6]);
  assert.deepEqual(send(own('red', 'green', 'blue', 'white'), px).slice(0, 4).map((v) => Math.round(v / 10)), [19, 6, 0, 6]);
  const dim = send(own('dim', 'red', 'green', 'blue'), picture(() => [0.2, 0, 0])); assert.equal(dim[1], 255); assert.ok(Math.abs(dim[0] - 51) < 3);
  assert.deepEqual(send(own('red', 'dim', { r: 'shutter', d: 40 }), picture(() => [0, 0, 0])).slice(0, 3), [0, 0, 40]);
  assert.equal(send(own('subc', { r: 'shutter', d: 40 }), null)[1], 0, 'filters cannot dim: the shutter closes');
  const v = lamps([1, 0.55, 0], new Set(['red', 'green', 'blue', 'amber'])); assert.ok(v.amber > 0.99 && v.red < 0.01);
  assert.equal(slotOf([[0, 'ffffff'], [20, 'ff0000'], [40, '0000ff']], [0.4, 0.02, 0]), 20);
});

test('a bar gives each pixel its own part, in the other direction when mirrored', () => {
  const bar = own('red', 'red', 'red', 'red'); const px = picture((x) => [Math.floor(x * 4) / 3, 0, 0]);
  const v = send(bar, px).slice(0, 4); assert.ok(v[0] < 2 && v[1] > 80 && v[1] < 90 && v[3] > 250); assert.deepEqual(send(bar, px, { flip: true }).slice(0, 4), v.reverse());
});

test('levels, a channel by hand, lasers wait, smoothing, the head follows the light', () => {
  const white = picture(() => [1, 1, 1]);
  assert.ok(Math.abs(send(own('dim'), white, { level: 0.5 }, { master: 0.5 })[0] - 64) < 2);
  assert.equal(send(own('red', 'green'), white, { set: { 1: 77 } })[1], 77);
  assert.deepEqual(send(cleanProfile({ ...own('dim', { r: 'shutter', d: 200 }), type: 'Laser' }), white).slice(0, 2), [0, 0]);
  const l = new Lights(); l.setRig(cleanRig({ gamma: 1, lights: [{ profile: own('dim', 'pan', 'tilt'), x: 0, y: 0, w: 1, h: 1, smooth: 0.9, span: 0.5 }] }));
  const right = picture((x, y) => (x > 0.9 && y < 0.1 ? [1, 1, 1] : [0, 0, 0])); const a = l.frame(white, 0).get(1)[0]; let v; for (let i = 1; i < 400; i++) v = l.frame(right, i / 40).get(1);
  assert.ok(a > 5 && a < 60, 'it rises softly'); assert.ok(v[1] > 180 && v[2] < 75, `pan ${v[1]} tilt ${v[2]}`);
});

test('the rig: a damaged one is repaired, free addresses, addresses used twice', () => {
  const r = cleanRig({ on: 1, outputs: [{ kind: 'x', host: 'evil.example' }, { kind: 'sacn', host: '10.0.0.7', first: 0 }], lights: [null, { profile: {} }, { profile: own('red'), address: 900, x: 5, w: 0.5 }] });
  assert.deepEqual([r.outputs[0].kind, r.outputs[0].host, r.outputs[1].host, r.outputs[1].first], ['artnet', '', '10.0.0.7', 1]);
  assert.equal(r.lights.length, 1); assert.deepEqual([r.lights[0].address, r.lights[0].x], [512, 0.5]);
  const L = (address, k = ['red', 'green', 'blue']) => ({ profile: own(...k), address, universe: 1 }); const lights = cleanRig({ lights: [L(1), L(10), L(11, ['dim'])] }).lights;
  assert.deepEqual(freeAddress(lights, 3), { universe: 1, address: 4 }); assert.deepEqual(freeAddress(lights, 510), { universe: 2, address: 1 });
  assert.deepEqual([...overlaps(lights)], [lights[1].id, lights[2].id]); assert.equal(overlaps(cleanRig({ lights: [L(1), L(1)] }).lights).size, 0, 'twins');
});

test('the first mode offered mixes colours when the light can', () => {
  const p = cleanProfile({ ch: [{ r: 'dim' }, { r: 'red' }, { r: 'other' }], modes: [{ c: [0] }, { c: [0, 1, 2] }, { c: [0, 1] }] }); assert.equal(bestMode(p), 2); assert.equal(bestMode(own('dim')), 0);
});

test('packets: Art-Net, sACN, Enttec', () => {
  const d = new Uint8Array(512).fill(9); d[0] = 1;
  const a = artDmx(0x123, d, 7); assert.equal(Buffer.from(a.subarray(0, 8)).toString(), 'Art-Net\0'); assert.deepEqual([...a.subarray(8, 19)], [0, 0x50, 0, 14, 7, 0, 0x23, 1, 2, 0, 1]); assert.equal(a.length, 530);
  const s = sacn(300, d, 5, { cid: new Uint8Array(16).fill(3) }); assert.equal(s.length, 638); assert.deepEqual([...s.subarray(0, 4)], [0, 16, 0, 0]);
  assert.deepEqual([s[16], s[17], s[38], s[39], s[115], s[116]], [0x72, 0x6e, 0x72, 0x58, 0x72, 0x0b]); assert.deepEqual([s[111], s[113], s[114], s[125], s[126]], [5, 1, 44, 0, 1]); assert.equal(sacnHost(300), '239.255.1.44');
  const e = enttec(d); assert.deepEqual([...e.subarray(0, 6), e[517], e.length], [0x7e, 6, 1, 2, 0, 1, 0xe7, 518]);
  const r = new Uint8Array(239); r.set(Buffer.from('Art-Net\0')); r[9] = 0x21; r.set([10, 0, 0, 9], 10); r.set(Buffer.from('Node'), 26); r[18] = 1; r[19] = 2; r[173] = 2; r[174] = r[175] = 0x80; r[190] = 3; r[191] = 4;
  assert.deepEqual(readArtReply(r), { host: '10.0.0.9', name: 'Node', outs: [0x123, 0x124] }); assert.equal(readArtReply(new Uint8Array(300)), null);
});

test('USB: a break then the start code on an Open DMX cable, one message for the Enttec protocol', async () => {
  const log = []; const port = { setSignals: async (s) => log.push(s) }; const writer = { write: async (b) => log.push(b) }; const d = new Uint8Array(512).fill(4);
  await writeFrame('opendmx', port, writer, d); assert.deepEqual(log.slice(0, 2), [{ break: true }, { break: false }]); assert.deepEqual([log[2].length, log[2][0], log[2][1]], [513, 0, 4]);
  log.length = 0; await writeFrame('enttec', port, writer, d); assert.equal(log.length, 1); assert.equal(log[0][0], 0x7e);
});

test('the network: received as sent, repeated when nothing changes, dark at the end', async () => {
  const heard = []; const box = dgram.createSocket('udp4'); box.on('message', (b) => heard.push(b)); await new Promise((r) => box.bind(0, '127.0.0.1', r));
  const out = new DmxOut({ nets: () => [{ address: '127.0.0.1', all: '127.0.0.1' }], ports: { artnet: box.address().port, sacn: 1 } }); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const rig = cleanRig({ on: true, outputs: [{ kind: 'artnet', universe: 2, count: 1, first: 5 }] }); out.setRig(rig); const d = new Uint8Array(512).fill(200);
  out.frame([[1, d], [2, d]]); out.frame([[2, d.slice()]]); await wait(120); assert.equal(heard.length, 1, 'only its universe, and the same values once'); assert.deepEqual([heard[0][14], heard[0][18]], [5, 200]);
  await wait(1000); assert.ok(heard.length >= 2, 'said again');
  out.setRig({ ...rig, on: false }); await wait(80); assert.equal(heard.at(-1)[18], 0); await out.stop(); box.close();
  assert.deepEqual(networks({ a: [{ family: 'IPv4', address: '192.168.1.20', netmask: '255.255.252.0', internal: false }, { family: 'IPv4', address: '127.0.0.1', netmask: '255.0.0.0', internal: true }] }), [{ address: '192.168.1.20', all: '192.168.3.255' }]);
});
