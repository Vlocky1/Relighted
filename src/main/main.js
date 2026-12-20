// Relighted main process: windows (editor + output), Reboxed link, AI (Gemini), the local door for
// AI agents (MCP), patches and images on disk, licence.
import { app, BrowserWindow, dialog, ipcMain, net, protocol, safeStorage, screen, session, shell } from 'electron';
import { Updater } from './updater.js';
import { PRODUCT } from '../shared/product.js';
import { join, normalize, sep, extname, dirname, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFile, writeFile, mkdir, readdir, copyFile, unlink } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { hostname } from 'node:os';
import { externalOk, guardIpc, hardenContents, hardenSession, isTrustedUrl } from './security.js';
import { Collection } from './collection.js';
import { safeName } from '../shared/collection.js';
import { ReboxedLink } from './link.js';
import { RpcServer } from './rpc.js';
import { AiClient } from './ai.js';
import { LicenseManager } from './license.js';

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = normalize(join(here, '..'));
const smoke = process.argv.includes('--smoke');
const appDir = join(app.getPath('appData'), smoke ? 'Relighted-smoke' : 'Relighted');
app.setPath('userData', appDir);
if (process.platform === 'win32') app.setAppUserModelId('com.relighted.app');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  { scheme: 'asset', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const VIDEO_EXT = new Set(['.mp4', '.webm', '.mov', '.m4v', '.ogv']);
const ASSET_EXT = new Set([...IMAGE_EXT, ...VIDEO_EXT]);
const dirs = { patches: join(appDir, 'patches'), assets: join(appDir, 'assets') };

async function serveApp(request) {
  const url = new URL(request.url);
  const file = normalize(join(srcRoot, decodeURIComponent(url.pathname)));
  if (!file.startsWith(srcRoot + sep)) return new Response('Forbidden', { status: 403 });
  try { return new Response(await readFile(file), { headers: { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' } }); } catch { return new Response('Not found', { status: 404 }); }
}

/** asset://local/<file name> -> an image of the asset library. */
async function serveAsset(request) {
  const name = basename(decodeURIComponent(new URL(request.url).pathname));
  const file = join(dirs.assets, name);
  if (!ASSET_EXT.has(extname(name).toLowerCase())) return new Response('Forbidden', { status: 403 });
  // videos: streamed by the file loader (byte ranges, no whole-file read)
  const cors = { 'Access-Control-Allow-Origin': 'app://rl' };
  if (VIDEO_EXT.has(extname(name).toLowerCase())) {
    const r = await net.fetch(pathToFileURL(file).toString(), { headers: request.headers }).catch(() => null);
    if (!r) return new Response('Not found', { status: 404 });
    const headers = new Headers(r.headers); headers.set('Access-Control-Allow-Origin', 'app://rl');
    return new Response(r.body, { status: r.status, statusText: r.statusText, headers });
  }
  try { return new Response(await readFile(file), { headers: { 'Content-Type': MIME[extname(name).toLowerCase()], ...cors } }); } catch { return new Response('Not found', { status: 404 }); }
}

const RLTD = [{ name: 'Relighted collection', extensions: ['rltd'] }];

let win = null;
let output = null;
let link = null;
let rpc = null;
const pending = new Map();
let rpcSeq = 0;
const securityLog = (m) => console.warn('[security]', m);

function createWindow() {
  win = new BrowserWindow({
    width: 1560, height: 940, minWidth: 1100, minHeight: 700, backgroundColor: '#0e0e0f', title: 'Relighted', icon: join(srcRoot, 'renderer', 'assets', 'icon.png'),
    show: true, // the smoke too: a hidden window gets no animation frames
    webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  win.removeMenu();
  if (!smoke) win.maximize(); // full screen in a window, like Reboxed
  hardenContents(win.webContents, { log: securityLog });
  // the output window: opened by the editor page itself (it draws into it)
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!isTrustedUrl(url) || !new URL(url).pathname.endsWith('/renderer/output.html')) { securityLog(`blocked window ${url}`); return { action: 'deny' }; }
    return { action: 'allow', overrideBrowserWindowOptions: { title: 'Relighted output', backgroundColor: '#000000', autoHideMenuBar: true, width: 960, height: 540, show: !smoke, webPreferences: { backgroundThrottling: false } } };
  });
  win.webContents.on('did-create-window', (child) => {
    output = child;
    child.removeMenu();
    hardenContents(child.webContents, { log: securityLog });
    child.on('closed', () => { output = null; win?.webContents.send('output:closed'); });
  });
  win.on('closed', () => { win = null; });
  win.loadURL(`app://rl/renderer/index.html${smoke ? `?smoke=1${process.argv.includes('--menu') ? '&menu=1' : ''}${process.argv.filter((x) => x.startsWith('--collection=')).map((x) => `&${x.slice(2)}`).join('')}` : ''}`);
}

function registerIpc() {
  guardIpc(ipcMain, { log: securityLog });
  const updater = new Updater({
    version: app.getVersion(), fetch: (url, opts) => net.fetch(url, opts), tempDir: app.getPath('temp'),
    send: (ch, ...args) => { if (win && !win.isDestroyed()) win.webContents.send(ch, ...args); },
    quit: () => app.quit(),
  });
  ipcMain.handle('update:check', () => (smoke || !app.isPackaged ? { current: app.getVersion(), latest: null, newer: false, dev: true } : updater.check()));
  ipcMain.handle('update:download', (_e, asset) => updater.download(asset));
  ipcMain.handle('update:install', (_e, file) => { if (smoke) return false; updater.install(file); return true; });
  ipcMain.handle('app:info', () => ({ version: app.getVersion(), smoke, packaged: app.isPackaged }));
  ipcMain.handle('displays', () => screen.getAllDisplays().map((d, i) => ({ id: d.id, label: `${i + 1}: ${d.size.width}×${d.size.height}${d.id === screen.getPrimaryDisplay().id ? ' (main)' : ''}` })));
  ipcMain.handle('output:place', (_e, { display, full }) => {
    if (!output) return false;
    const d = screen.getAllDisplays().find((x) => x.id === display) ?? screen.getPrimaryDisplay();
    output.setFullScreen(false);
    output.setBounds(d.bounds);
    if (full) output.setFullScreen(true);
    output.show();
    return true;
  });
  // patches
  const coll = new Collection({ ...dirs, trash: smoke ? unlink : (f) => shell.trashItem(f) });
  ipcMain.handle('patch:list', () => coll.list());
  ipcMain.handle('patch:load', (_e, name) => coll.read(String(name)));
  ipcMain.handle('patch:save', (_e, name, patch, o) => coll.save(name, patch, o));
  ipcMain.handle('patch:rename', (_e, from, to) => coll.rename(String(from), to));
  ipcMain.handle('patch:delete', (_e, name) => coll.remove(String(name)));
  ipcMain.handle('patch:current', async (_e, patch) => {
    const f = join(dirs.patches, '_current.json');
    if (patch === undefined) return JSON.parse(await readFile(f, 'utf8').catch(() => 'null'));
    await writeFile(f, JSON.stringify(patch)); return true;
  });
  // the collection as one .rltd file, to and from another Relighted (the smoke gives its own path)
  const progress = (f) => win?.webContents.send('rltd:progress', f);
  ipcMain.handle('rltd:export', async (_e, names, to) => {
    let path = smoke ? to : null;
    if (!path) {
      const r = await dialog.showSaveDialog(win, { title: 'Export to a Relighted collection', defaultPath: `${names.length === 1 ? safeName(names[0]) : 'My Relighted collection'}.rltd`, filters: RLTD });
      if (r.canceled || !r.filePath) return null;
      path = r.filePath.toLowerCase().endsWith('.rltd') ? r.filePath : `${r.filePath}.rltd`;
    }
    return { path, ...(await coll.exportTo(path, names.map(String), { app: app.getVersion(), onProgress: progress })) };
  });
  ipcMain.handle('rltd:open', async (_e, from) => {
    let path = typeof from === 'string' && from ? from : null;
    if (!path) {
      const r = await dialog.showOpenDialog(win, { title: 'Import a Relighted collection', filters: [{ name: 'Relighted collection or patch', extensions: ['rltd', 'json'] }], properties: ['openFile'] });
      if (r.canceled || !r.filePaths[0]) return null;
      path = r.filePaths[0];
    }
    // a single patch exported by Relighted 0.4 or older
    if (extname(path).toLowerCase() === '.json') return { patch: JSON.parse(await readFile(path, 'utf8')) };
    if (extname(path).toLowerCase() !== '.rltd') throw new Error('This is not a Relighted collection (.rltd)');
    return coll.peek(path);
  });
  ipcMain.handle('rltd:import', (_e, path, picks) => {
    if (extname(String(path)).toLowerCase() !== '.rltd') throw new Error('This is not a Relighted collection (.rltd)');
    return coll.importFrom(String(path), picks, { onProgress: progress });
  });
  // images
  ipcMain.handle('asset:list', async () => (await readdir(dirs.assets).catch(() => [])).filter((f) => ASSET_EXT.has(extname(f).toLowerCase())));
  ipcMain.handle('asset:import', async () => {
    const r = await dialog.showOpenDialog(win, { filters: [{ name: 'Images and videos', extensions: [...ASSET_EXT].map((x) => x.slice(1)) }, { name: 'Images', extensions: [...IMAGE_EXT].map((x) => x.slice(1)) }, { name: 'Videos', extensions: [...VIDEO_EXT].map((x) => x.slice(1)) }], properties: ['openFile', 'multiSelections'] });
    const out = [];
    for (const f of r.filePaths ?? []) { const n = `${Date.now().toString(36)}-${safeName(basename(f, extname(f)))}${extname(f).toLowerCase()}`; await copyFile(f, join(dirs.assets, n)); out.push(n); }
    return out;
  });
  ipcMain.handle('asset:delete', async (_e, name) => { await unlink(join(dirs.assets, basename(String(name)))).catch(() => {}); return true; });
  // AI
  const ai = new AiClient(join(appDir, 'ai.json'), (url, opts) => net.fetch(url, opts), {
    encrypt: (text) => (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text).toString('base64') : null),
    decrypt: (b64) => safeStorage.decryptString(Buffer.from(b64, 'base64')),
  });
  ipcMain.handle('ai:status', () => ai.status());
  ipcMain.handle('ai:configure', (_e, o) => ai.configure(o));
  ipcMain.handle('ai:ask', (_e, prompt) => ai.ask(prompt, { timeoutMs: 60000 }));
  ipcMain.handle('ai:image', async (_e, prompt, label) => {
    const img = await ai.image(prompt);
    const ext = img.mime.includes('jpeg') ? '.jpg' : img.mime.includes('webp') ? '.webp' : '.png';
    const name = `${Date.now().toString(36)}-${safeName(label || prompt).replace(/[^\w .()-]/g, '').slice(0, 30).replace(/\s+/g, '-')}${ext}`;
    await writeFile(join(dirs.assets, name), Buffer.from(img.data, 'base64'));
    return name;
  });
  // AI agents (MCP)
  ipcMain.on('rpc:reply', (_e, { id, result, error }) => {
    const p = pending.get(id); if (!p) return;
    pending.delete(id); clearTimeout(p.timer);
    if (error) p.reject(new Error(error)); else p.resolve(result);
  });
  ipcMain.handle('mcp:info', () => mcpInfo());
  ipcMain.handle('open:external', (_e, url) => { const ok = externalOk(url); if (ok) shell.openExternal(String(url)); return ok; });
  // Reboxed link
  ipcMain.handle('link:state', () => link?.state ?? { connected: false });
  if (smoke) {
    ipcMain.handle('smoke:dir', () => appDir);
    ipcMain.handle('smoke:image', async (_e, url) => { const n = `${Date.now().toString(36)}-smoke.png`; await writeFile(join(dirs.assets, n), Buffer.from(String(url).split(',')[1], 'base64')); return n; });
  }
  ipcMain.on('smoke:done', (_e, report) => finishSmoke(report));
}

/** The command that adds Relighted to Claude Code. */
function mcpInfo() {
  const script = join(srcRoot, 'mcp', 'server.mjs').replace(`app.asar${sep}`, `app.asar.unpacked${sep}`);
  const exe = process.execPath;
  return { exe, script, command: `claude mcp add relighted -s user -e ELECTRON_RUN_AS_NODE=1 -- "${exe}" "${script}"${app.isPackaged ? '' : ` "${srcRoot}"`}`, port: rpc?.port ?? null };
}

/** Ask the editor page (it holds the patch and the engine). */
function callPage(method, params) {
  if (!win) return Promise.reject(new Error('Relighted has no window'));
  const id = ++rpcSeq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Relighted did not answer in 20 s')); }, 20000);
    pending.set(id, { resolve, reject, timer });
    win.webContents.send('rpc:call', { id, method, params });
  });
}

// ---- smoke: the page runs its checks; then the MCP server is started like Claude Code would
let smokeTimer = null;
async function finishSmoke(report) {
  clearTimeout(smokeTimer);
  try {
    report.steps.push(await mcpSmoke());
  } catch (err) { report.steps.push({ name: 'MCP server answers like for Claude Code', ok: false, info: String(err.message ?? err) }); }
  report.ok = report.steps.every((s) => s.ok);
  const shot = process.argv.find((x) => x.startsWith('--shot='))?.slice(7);
  if (shot && win) { await new Promise((r) => setTimeout(r, 600)); await writeFile(shot, (await win.webContents.capturePage()).toPNG()); }
  process.stdout.write(`${JSON.stringify(report)}\n`);
  app.exit(report.ok ? 0 : 1);
}

function mcpSmoke() {
  const { exe, script } = mcpInfo();
  return new Promise((resolve) => {
    const p = spawn(exe, [script, ...(app.isPackaged ? [] : [srcRoot])], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', RELIGHTED_DIR: appDir }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; const got = [];
    const done = (ok, info) => { try { p.kill(); } catch { /* gone */ } resolve({ name: 'MCP server answers like for Claude Code (initialize, tools/list, add a node, screenshot)', ok, info }); };
    const t = setTimeout(() => done(false, `timeout · ${out.slice(0, 300)}`), 20000);
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => {
      out += d; let i;
      while ((i = out.indexOf('\n')) >= 0) {
        const line = out.slice(0, i); out = out.slice(i + 1);
        try { got.push(JSON.parse(line)); } catch { continue; }
        if (got.length === 4) {
          clearTimeout(t);
          const tools = got[1]?.result?.tools?.map((x) => x.name) ?? [];
          const added = got[2]?.result?.content?.[0]?.text ?? '';
          const shot = got[3]?.result?.content?.find((c) => c.type === 'image');
          done(got[0]?.result?.serverInfo?.name === 'relighted' && tools.includes('add_node') && /noise/.test(added) && !!shot?.data, `${tools.length} tools · ${added.slice(0, 80)} · image ${shot ? `${shot.data.length} b64` : 'none'}`);
        }
      }
    });
    p.stderr.on('data', (d) => { out += String(d); });
    const send = (o) => p.stdin.write(`${JSON.stringify(o)}\n`);
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'add_node', arguments: { op: 'noise', id: 'mcpnoise' } } });
    send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'screenshot', arguments: {} } });
  });
}

/** Smoke only: a stand-in Reboxed serving one playing deck and a channel fader at 70 %. */
function fakeReboxed() {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      if (req.url === '/hello') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ app: 'Reboxed', version: '1.51.0' })); return; }
      if (req.url !== '/live') { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      let phase = 0; let n = 0;
      const t = setInterval(() => {
        phase = (phase + 0.12) % 1;
        const f = { t: Date.now(), master: 0, level: 0.8, decks: [{ loaded: true, playing: true, bpm: 128, phase, beat: 1, bar: 1, level: 0.8, stems: { drums: 0.9, bass: 0.6, other: 0.3, vocals: 0.2 } }], events: n++ % 10 === 0 ? [{ name: 'ChannelFader', deck: 0, value01: 0.7 }] : [] };
        res.write(`data: ${JSON.stringify(f)}\n\n`);
      }, 33);
      req.on('close', () => clearInterval(t));
    });
    s.listen(0, '127.0.0.1', () => resolve(s.address().port));
  });
}

if (!smoke && !app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

app.whenReady().then(async () => {
  await mkdir(dirs.patches, { recursive: true });
  await mkdir(dirs.assets, { recursive: true });
  protocol.handle('app', serveApp);
  protocol.handle('asset', serveAsset);
  hardenSession(session.defaultSession);
  registerIpc();
  const license = new LicenseManager({ file: join(appDir, 'license.json'), fetch: (url, opts) => net.fetch(url, opts), instanceName: `${hostname()} (Relighted)`, dev: !app.isPackaged && !smoke,
    // the smoke runs as an open beta; its own step checks the licence window
    ...(smoke ? { product: { ...PRODUCT, betaKeyRequired: false } } : {}) });
  await license.load();
  if (!smoke) license.loadRemoteConfig();
  ipcMain.handle('license:status', () => license.status());
  ipcMain.handle('license:activate', (_e, key) => license.activate(key));
  ipcMain.handle('license:validate', () => license.validate());
  ipcMain.handle('license:deactivate', () => license.deactivate());
  rpc = new RpcServer({ file: join(appDir, 'mcp.json'), call: callPage });
  await rpc.start().catch((err) => console.warn('rpc', err.message));
  createWindow();
  let ports;
  if (smoke) ports = [await fakeReboxed()];
  link = new ReboxedLink({
    ports,
    onFrame: (f) => win?.webContents.send('link:frame', f),
    onState: (s) => win?.webContents.send('link:state', s),
  });
  link.start();
  if (smoke) smokeTimer = setTimeout(() => { process.stdout.write(`${JSON.stringify({ ok: false, error: 'smoke timeout' })}\n`); app.exit(1); }, 240000);
});

app.on('window-all-closed', () => { link?.stop(); rpc?.stop(); app.quit(); });
