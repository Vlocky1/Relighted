import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { ReboxedLink } from '../src/main/link.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function fakeReboxed(port, { silent = false } = {}) {
  const sockets = new Set();
  const srv = http.createServer((q, r) => {
    if (q.url === '/hello') return r.end(JSON.stringify({ app: 'Reboxed', version: 't' }));
    r.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (silent) return r.write(': hi\n\n');
    const t = setInterval(() => r.write('data: {"t":1}\n\n'), 20); r.on('close', () => clearInterval(t));
  });
  srv.on('connection', (c) => { sockets.add(c); c.on('close', () => sockets.delete(c)); });
  srv.kill = () => { for (const c of sockets) c.destroy(); srv.close(); };
  return new Promise((res) => srv.listen(port, '127.0.0.1', () => res(srv)));
}

test('the link comes back after Reboxed is killed and restarted', async () => {
  let srv = await fakeReboxed(47931); let frames = 0; const states = [];
  const l = new ReboxedLink({ ports: [47931], onFrame: () => frames++, onState: (s) => states.push(s.connected) });
  l.start(); await wait(400);
  assert.equal(l.state.connected, true);
  srv.kill(); await wait(300);
  assert.equal(l.state.connected, false, 'a killed Reboxed is noticed');
  srv = await fakeReboxed(47931); await wait(2500);
  const f = frames; await wait(300);
  assert.ok(l.state.connected && frames > f, 'reconnected and receiving');
  l.stop(); srv.kill();
});

test('a silent stream is dropped (Reboxed frozen or asleep)', async () => {
  const srv = await fakeReboxed(47932, { silent: true });
  const l = new ReboxedLink({ ports: [47932], onFrame: () => {}, onState: () => {} });
  l.silenceMs = 300;
  l.start(); await wait(200);
  assert.equal(l.state.connected, true);
  await wait(500);
  assert.equal(l.state.connected, false);
  l.stop(); srv.kill();
});
