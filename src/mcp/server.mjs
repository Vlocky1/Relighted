// Relighted MCP server: lets an AI agent (Claude Code…) build visuals in the running Relighted.
// Claude Code starts it (stdio, one JSON-RPC message per line); it forwards each tool call to the
// Relighted app through its local door (127.0.0.1, port + secret token in <userData>/mcp.json).
// Run with Relighted's own executable: ELECTRON_RUN_AS_NODE=1 Relighted.exe server.mjs
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import http from 'node:http';

const VERSION = '0.1.0';
const dir = process.env.RELIGHTED_DIR || join(process.env.APPDATA || join(process.env.HOME || '', '.config'), 'Relighted');

const str = (description) => ({ type: 'string', description });
const num = (description) => ({ type: 'number', description });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

const TOOLS = [
  { name: 'get_patch', description: 'The current patch: nodes (operator, params, inputs, signal links, custom code), the output node, and shader compile errors. Start here.', inputSchema: obj({}) },
  { name: 'list_operators', description: 'Every operator (node type): inputs, params (type, range, default), and the GLSL contract for custom shader nodes.', inputSchema: obj({}) },
  { name: 'list_signals', description: 'Live signals params can follow (Reboxed decks beat/bar/level/stems, controller jog/faders/pads/brakes, sound input, LFOs) with their current values.', inputSchema: obj({}) },
  { name: 'add_node', description: 'Add a node. Returns its id. Place it with x/y (editor pixels, ~220 px apart).', inputSchema: obj({ op: str('operator id, e.g. noise, shape, feedback, mix, output'), id: str('optional id (a-z0-9_)'), x: num('x'), y: num('y'), params: { type: 'object', description: 'param values' }, code: str('GLSL for a shader node') }, ['op']) },
  { name: 'set_params', description: 'Set parameter values of a node (colours are [r,g,b] 0..1, choices are option strings).', inputSchema: obj({ id: str('node id'), params: { type: 'object' } }, ['id', 'params']) },
  { name: 'connect', description: 'Wire the image of node `from` into input `slot` (0-based) of node `to`.', inputSchema: obj({ from: str('source node'), to: str('target node'), slot: num('input index, default 0') }, ['from', 'to']) },
  { name: 'disconnect', description: 'Clear input `slot` of node `to`.', inputSchema: obj({ to: str('node'), slot: num('input index') }, ['to']) },
  { name: 'remove_node', description: 'Delete a node (its links go too).', inputSchema: obj({ id: str('node id') }, ['id']) },
  { name: 'bind', description: 'Make a number param follow a live signal: value = base + offset + amount × curve(signal), smoothed. src null removes the link.', inputSchema: obj({ id: str('node'), param: str('param id'), src: { type: ['string', 'null'], description: 'signal key from list_signals' }, amount: num('gain'), offset: num('added'), smooth: num('0..0.99'), curve: { type: 'string', enum: ['lin', 'sq', 'sqrt'] } }, ['id', 'param', 'src']) },
  { name: 'set_bypass', description: 'Bypass a node (it lets its first input through unchanged) or turn the bypass off.', inputSchema: obj({ id: str('node id'), on: { type: 'boolean', description: 'true = bypassed' } }, ['id']) },
  { name: 'set_signal', description: 'Create or update one of the patch\'s own signals, readable as my.<name> in bind. Kinds: slider {value}, lfo {shape sine|triangle|saw|square|random, beats, phase}, random {beats, smooth}, counter {beats, steps}, envelope {src, attack, release, gain}, trigger {src, threshold, release}, toggle {src}, math {a, b, op add|subtract|multiply|max|min|average|difference, gain}. beats follow the playing deck\'s beat grid.', inputSchema: obj({ name: str('a-z0-9_'), kind: { type: 'string', enum: ['slider', 'lfo', 'random', 'counter', 'envelope', 'trigger', 'toggle', 'math'] }, value: num('slider 0..1'), shape: str('lfo shape'), beats: num('beats per cycle / step'), phase: num('0..1'), smooth: num('0..0.99'), steps: num('counter steps'), src: str('signal key'), attack: num('s'), release: num('s'), gain: num('x'), threshold: num('0..1'), a: str('signal key'), b: str('signal key'), op: str('math op') }, ['name', 'kind']) },
  { name: 'remove_signal', description: 'Remove one of the patch\'s own signals.', inputSchema: obj({ name: str('signal name without my.') }, ['name']) },
  { name: 'write_shader', description: 'Create or update a custom shader node with GLSL ES 3.00 code defining `vec4 fx(vec2 uv)`. The code is compiled first: on error nothing changes and the error is returned. See list_operators for the uniforms and helpers.', inputSchema: obj({ id: str('existing shader node to update, or new id'), code: str('GLSL'), x: num('x'), y: num('y') }, ['code']) },
  { name: 'set_output', description: 'Which node is shown on the output screen (usually an `output` node).', inputSchema: obj({ id: str('node id') }, ['id']) },
  { name: 'new_patch', description: 'Replace the whole patch: {name, output, nodes:{id:{op,x,y,params,inputs:[ids],binds:{param:{src,amount}},code}}}. Invalid parts are dropped. The old patch can be restored with Undo in the app.', inputSchema: obj({ patch: { type: 'object' } }, ['patch']) },
  { name: 'screenshot', description: 'See the image of a node (default: the output) as a PNG, to check your work.', inputSchema: obj({ id: str('node id (optional)') }) },
  { name: 'list_assets', description: 'Images and videos in the asset library (image operator / video operator, param `file`).', inputSchema: obj({}) },
  { name: 'generate_image', description: "Draw an image with the user's Gemini key and add it to the asset library. Returns its file name.", inputSchema: obj({ prompt: str('what to draw') }, ['prompt']) },
];

async function door() {
  const cfg = JSON.parse(await readFile(join(dir, 'mcp.json'), 'utf8').catch(() => 'null'));
  if (!cfg?.port || !cfg?.token) throw new Error('Relighted is not running: start it, then try again.');
  return cfg;
}

async function call(method, params) {
  const { port, token } = await door();
  const body = JSON.stringify({ method, params });
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/rpc', method: 'POST', headers: { 'Content-Type': 'application/json', 'x-relighted-token': token, 'Content-Length': Buffer.byteLength(body) }, timeout: 120000 }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { data += d; });
      res.on('end', () => {
        try { const j = JSON.parse(data); if (j.error) reject(new Error(j.error)); else resolve(j.result); } catch { reject(new Error(`Relighted answered ${res.statusCode}`)); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Relighted did not answer')));
    req.on('error', (e) => reject(e.code === 'ECONNREFUSED' ? new Error('Relighted is not running: start it, then try again.') : e));
    req.end(body);
  });
}

async function runTool(name, args) {
  if (!TOOLS.some((t) => t.name === name)) throw new Error(`Unknown tool ${name}`);
  const result = await call(name, args ?? {});
  if (name === 'screenshot' && typeof result?.png === 'string') {
    return { content: [{ type: 'image', data: result.png.replace(/^data:image\/png;base64,/, ''), mimeType: 'image/png' }, { type: 'text', text: `node ${result.id} · ${result.width}×${result.height}` }] };
  }
  return { content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result, null, 1) }] };
}

const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);

async function onMessage(m) {
  const reply = (result) => m.id !== undefined && send({ jsonrpc: '2.0', id: m.id, result });
  const fail = (code, message) => m.id !== undefined && send({ jsonrpc: '2.0', id: m.id, error: { code, message } });
  switch (m.method) {
    case 'initialize':
      return reply({
        protocolVersion: m.params?.protocolVersion || '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'relighted', version: VERSION },
        instructions: 'Relighted is a VJ app: a patch of GPU image nodes shown on an output screen, reacting to Reboxed (DJ decks, stems, controller) and to sound. Read get_patch and list_operators first, build with add_node/connect/bind/write_shader, and check with screenshot.',
      });
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: TOOLS });
    case 'tools/call':
      try { return reply(await runTool(m.params?.name, m.params?.arguments)); } catch (err) { return reply({ content: [{ type: 'text', text: String(err.message ?? err) }], isError: true }); }
    default:
      if (m.method?.startsWith('notifications/')) return undefined;
      return fail(-32601, `Method not found: ${m.method}`);
  }
}

let buf = '';
let chain = Promise.resolve();
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d; let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let m; try { m = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    chain = chain.then(() => onMessage(m)).catch(() => {}); // answers in order
  }
});
process.stdin.on('end', () => chain.then(() => process.exit(0)));
