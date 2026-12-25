// Relighted main process: windows (editor + output), Reboxed link, AI (Gemini), the local door for
// AI agents (MCP), patches and images on disk, licence. When a part gives way (the page, the graphics
// card, a screen), it is opened again where it was.
import { app, BrowserWindow, dialog, ipcMain, MessageChannelMain, net, powerSaveBlocker, protocol, safeStorage, screen, session, shell } from 'electron';
import { Updater } from './updater.js';
import { PRODUCT } from '../shared/product.js';
import { join, normalize, sep, extname, dirname, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFile, writeFile, mkdir, readdir, copyFile, unlink, appendFile, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { constants as osConstants, hostname, setPriority } from 'node:os';
import { externalOk, guardIpc, hardenContents, hardenSession, isTrustedUrl } from './security.js';
import { Collection } from './collection.js';
import { safeName } from '../shared/collection.js';
import { translator } from '../shared/i18n.js';
import { FR } from '../shared/lang/fr.js';
import { ReboxedLink } from './link.js';
import { ReboxedLook } from './reboxed-look.js';
import { OutputPlace } from './output-place.js';
import { RpcServer } from './rpc.js';
import { AiClient } from './ai.js';
import { LicenseManager } from './license.js';
import { readJson, writeSafe } from './store.js';
import { DmxOut } from './dmx.js';
import { OwnFixtures, readFixture } from './fixtures.js';
import { cleanRig } from '../shared/dmx/rig.js';

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = normalize(join(here, '..'));
const smoke = process.argv.includes('--smoke');
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) || null;
// RELIGHTED_QUIET=1 (self-test only): no window at all, no graphics card, lowest priority. The test can
// run while the computer is used for something else; what it measures in time says nothing then.
const quiet = smoke && process.env.RELIGHTED_QUIET === '1';
if (quiet) {
  try { setPriority(osConstants.priority.PRIORITY_LOW); } catch { /* not allowed */ }
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('enable-unsafe-swiftshader'); // WebGL drawn by the processor
}
// a graphics driver that stops several times in a row must not lose the right to draw
app.disableDomainBlockingFor3DAPIs();
// Only when run from the source (tests by hand): --data-dir=<folder>, a throw-away app folder;
// --link-ports=1234,1235, where to look for Reboxed.
const devDir = app.isPackaged ? null : arg('data-dir');
const devPorts = app.isPackaged ? null : arg('link-ports')?.split(',').map(Number).filter(Boolean) ?? null;
const appDir = devDir ?? join(app.getPath('appData'), smoke ? 'Relighted-smoke' : 'Relighted');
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
const current = join(dirs.patches, '_current.json');
// the page's rules do not reach its workers: they get the same ones with their own file
const WORKER_RULES = "default-src 'self'; connect-src 'self' asset:";

async function serveApp(request) {
  const url = new URL(request.url);
  const file = normalize(join(srcRoot, decodeURIComponent(url.pathname)));
  if (!file.startsWith(srcRoot + sep)) return new Response('Forbidden', { status: 403 });
  const type = MIME[extname(file)] ?? 'application/octet-stream';
  try { return new Response(await readFile(file), { headers: { 'Content-Type': type, ...(type === MIME['.js'] ? { 'Content-Security-Policy': WORKER_RULES } : {}) } }); } catch { return new Response('Not found', { status: 404 }); }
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
  try { return new Response(await readFile(file), { headers: { 'Content-Type': MIME[extname(name).toLowerCase()], ...cors } }); } catch { return new Response('Not found', { status: 404, headers: cors }); }
}

let win = null;
let output = null;
let link = null;
let dmx = null;                  // the lights on the network
let rpc = null;
let engine = null;               // the port straight to the engine's worker (Reboxed's frames)
const pending = new Map();
let rpcSeq = 0;
let tx = translator(/^fr\b/i.test(app.getLocale()) ? FR : null); // the page says its language when it opens
const securityLog = (m) => console.warn('[security]', m);
const say = (channel, ...args) => { if (win && !win.isDestroyed() && !win.webContents.isCrashed()) win.webContents.send(channel, ...args); };

/** What gave way, in <app folder>/relighted.log (short, no names, no files). */
async function log(text) {
  console.warn('[relighted]', text);
  const file = join(appDir, 'relighted.log');
  const big = (await stat(file).catch(() => null))?.size > 200000;
  await (big ? writeFile : appendFile)(file, `${new Date().toISOString()} ${app.getVersion()} ${text}\n`).catch(() => {});
}

// ------------------------------------------------------------------ the output window
const place = new OutputPlace();
let old = null;                  // the output of a page that died: it stays (black) until the new one shows
let reopen = null;               // that new one is wanted: {display, full}
let awake = null;                // the screens do not go to sleep while the output is open
const editorScreen = () => (win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()).id : null);
const outputState = () => ({ open: !!output, full: place.full, waiting: place.waiting, display: place.on });

/** Move the output on a screen, full screen or as a window that can be moved. */
function putOutput(d) {
  if (!output || output.isDestroyed()) return;
  if (!smoke) {
    output.setFullScreen(false);
    const b = d.bounds;
    if (place.full) { output.setBounds(b); output.setFullScreen(true); } else {
      const w = Math.min(960, Math.round(b.width * 0.6)); const h = Math.round(w * 9 / 16);
      output.setBounds({ x: b.x + Math.round((b.width - w) / 2), y: b.y + Math.round((b.height - h) / 2), width: w, height: h });
    }
    // the editor keeps the keyboard, unless the output covers it (Esc must work there)
    if (d.id === editorScreen()) output.show(); else output.showInactive();
  }
  if (old) { const o = old; old = null; setTimeout(() => { if (!o.isDestroyed()) o.destroy(); }, 600); }
  say('output:state', outputState());
}

function screensChanged() {
  const r = place.changed(screen.getAllDisplays(), { editor: editorScreen() });
  say('displays');
  if (!output || output.isDestroyed()) return;
  if (r.do === 'hide') { log('the screen of the output is gone'); output.setFullScreen(false); output.hide(); say('output:state', outputState()); }
  if (r.do === 'show') putOutput(r.display);
}

// ------------------------------------------------------------------ the editor window
let falls = [];                  // when the page stopped
let leaving = false;
const address = () => {
  const q = new URLSearchParams();
  if (smoke) q.set('smoke', '1');
  if (quiet) q.set('quiet', '1');
  if (process.argv.includes('--menu')) q.set('menu', '1');
  for (const k of ['collection', 'lang', 'scene']) if (arg(k)) q.set(k, arg(k));
  return `app://rl/renderer/index.html${q.size ? `?${q}` : ''}`;
};

function createWindow() {
  win = new BrowserWindow({
    width: 1560, height: 940, minWidth: 1100, minHeight: 700, backgroundColor: '#0e0e0f', title: `Relighted ${app.getVersion()}`, icon: join(srcRoot, 'renderer', 'assets', 'icon.png'),
    show: !quiet,
    webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, backgroundThrottling: false, offscreen: quiet },
  });
  win.removeMenu();
  win.on('page-title-updated', (e) => e.preventDefault()); // the version stays in the title bar
  if (!smoke) win.maximize(); // full screen in a window, like Reboxed
  hardenContents(win.webContents, { log: securityLog });
  // the output window: opened by the editor page itself (its engine draws into it)
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!isTrustedUrl(url) || !new URL(url).pathname.endsWith('/renderer/output.html')) { securityLog(`blocked window ${url}`); return { action: 'deny' }; }
    return { action: 'allow', overrideBrowserWindowOptions: { title: 'Relighted output', backgroundColor: '#000000', autoHideMenuBar: true, width: 960, height: 540, show: false, webPreferences: { backgroundThrottling: false, offscreen: quiet } } };
  });
  win.webContents.on('did-create-window', (child) => {
    output = child;
    child.removeMenu();
    hardenContents(child.webContents, { log: securityLog });
    if (awake === null && !smoke) awake = powerSaveBlocker.start('prevent-display-sleep');
    child.on('closed', () => {
      if (output !== child) return;
      output = null; place.clear();
      if (awake !== null) { powerSaveBlocker.stop(awake); awake = null; }
      say('output:state', outputState());
    });
  });
  win.webContents.on('did-finish-load', () => {
    // Windows slows down a program that is not in front: the show is often behind another window
    if (!quiet) try { setPriority(win.webContents.getOSProcessId(), osConstants.priority.PRIORITY_ABOVE_NORMAL); } catch { /* not allowed: normal priority */ }
  });
  watchPage();
  // the page hands over the patch on screen, then everything closes together
  win.on('close', (e) => {
    if (leaving || smoke || win.webContents.isCrashed()) return;
    e.preventDefault();
    win.webContents.send('closing');
    setTimeout(leave, 1500); // it does not answer: its last save is less than a second old
  });
  win.on('closed', () => { win = null; for (const w of [output, old]) if (w && !w.isDestroyed()) w.destroy(); });
  win.loadURL(address());
}

function leave() { leaving = true; if (win && !win.isDestroyed()) win.close(); }

/** The page dies or hangs: it is opened again, with its patch and its output screen. */
function watchPage() {
  win.webContents.on('render-process-gone', async (_e, d) => {
    if (leaving || !win || win.isDestroyed() || d.reason === 'clean-exit') return;
    log(`page: ${d.reason} (${d.exitCode})`);
    const t = Date.now(); falls = [...falls.filter((x) => t - x < 60000), t];
    if (output) { reopen = { display: place.on, full: place.full }; old = output; output = null; }
    if (falls.length > 3 && !smoke) {
      const r = await dialog.showMessageBox(win, { type: 'warning', title: 'Relighted', noLink: true, defaultId: 0, cancelId: 0, message: tx('Relighted keeps stopping.'), detail: tx('The patch on screen may ask too much of this computer. It can start again with an empty one: yours stays in the collection if you saved it.'), buttons: [tx('Try again'), tx('Start with an empty patch'), tx('Quit')] });
      if (r.response === 2) { app.exit(1); return; }
      if (r.response === 1) await writeSafe(current, 'null', { backup: true }).catch(() => {});
      falls = [];
    }
    if (win && !win.isDestroyed()) await win.loadURL(address()).catch((err) => log(`page: ${err.message}`));
  });
  if (smoke) return;
  let asking = false;
  win.on('unresponsive', async () => {
    if (asking || leaving) return;
    asking = true; log('page: does not answer');
    const r = await dialog.showMessageBox(win, { type: 'warning', title: 'Relighted', noLink: true, defaultId: 0, cancelId: 0, message: tx('The editor no longer answers.'), detail: tx('The show goes on without it. Starting the editor again puts the output in black for about two seconds, then the patch comes back.'), buttons: [tx('Wait'), tx('Start the editor again')] });
    asking = false;
    if (r.response === 1 && win && !win.isDestroyed()) win.webContents.forcefullyCrashRenderer();
  });
}

const RLTD = () => [{ name: tx('Relighted collection'), extensions: ['rltd'] }];

function registerIpc() {
  guardIpc(ipcMain, { log: securityLog });
  const updater = new Updater({ version: app.getVersion(), fetch: (url, opts) => net.fetch(url, opts), tempDir: app.getPath('temp'), send: say, quit: () => app.quit() });
  ipcMain.handle('update:check', () => (smoke || !app.isPackaged ? { current: app.getVersion(), latest: null, newer: false, dev: true } : updater.check()));
  ipcMain.handle('update:download', (_e, asset) => updater.download(asset));
  ipcMain.handle('update:install', (_e, file) => { if (smoke) return false; updater.install(file); return true; });
  ipcMain.handle('app:info', () => { const back = reopen; reopen = null; return { version: app.getVersion(), smoke, quiet, packaged: app.isPackaged, output: back }; });
  ipcMain.on('app:lang', (_e, lang) => { tx = translator(lang === 'fr' ? FR : null); });
  ipcMain.on('app:bye', async (_e, patch) => { await writeSafe(current, JSON.stringify(patch ?? null), { backup: true }).catch(() => {}); leave(); });
  // the appearance chosen in Reboxed (the self-test has its own stand-in)
  const look = new ReboxedLook(smoke ? join(appDir, 'reboxed') : join(app.getPath('appData'), 'Reboxed'));
  ipcMain.handle('look:reboxed', () => look.read());
  // screens
  ipcMain.handle('displays', () => screen.getAllDisplays().map((d, i) => ({ id: d.id, n: i + 1, w: Math.round(d.size.width * d.scaleFactor), h: Math.round(d.size.height * d.scaleFactor), hz: Math.round(d.displayFrequency || 0), main: d.id === screen.getPrimaryDisplay().id, editor: d.id === editorScreen() })));
  ipcMain.handle('output:place', (_e, { display = null, full = true } = {}) => {
    if (!output) return null;
    const d = place.place(screen.getAllDisplays(), { wanted: display, editor: editorScreen(), full });
    if (d) putOutput(d);
    return outputState();
  });
  ipcMain.handle('output:full', (_e, full) => {
    const d = output && screen.getAllDisplays().find((x) => x.id === place.on); if (!d) return outputState();
    place.full = !!full; putOutput(d);
    return outputState();
  });
  for (const [ev, ms] of [['display-removed', 0], ['display-added', 700], ['display-metrics-changed', 700]]) screen.on(ev, () => setTimeout(screensChanged, ms));
  // patches
  const coll = new Collection({ ...dirs, trash: smoke ? unlink : (f) => shell.trashItem(f) });
  ipcMain.handle('patch:list', () => coll.list());
  ipcMain.handle('patch:load', (_e, name) => coll.read(String(name)));
  ipcMain.handle('patch:save', (_e, name, patch, o) => coll.save(name, patch, o));
  ipcMain.handle('patch:rename', (_e, from, to) => coll.rename(String(from), to));
  ipcMain.handle('patch:delete', (_e, name) => coll.remove(String(name)));
  ipcMain.handle('patch:current', async (_e, patch) => {
    if (patch === undefined) return readJson(current, (p) => !!p?.nodes);
    await writeSafe(current, JSON.stringify(patch), { backup: true }); return true;
  });
  // the collection as one .rltd file, to and from another Relighted (the smoke gives its own path)
  const progress = (f) => say('rltd:progress', f);
  ipcMain.handle('rltd:export', async (_e, names, to) => {
    let path = smoke ? to : null;
    if (!path) {
      const r = await dialog.showSaveDialog(win, { title: tx('Export to a Relighted collection'), defaultPath: `${names.length === 1 ? safeName(names[0]) : tx('My Relighted collection')}.rltd`, filters: RLTD() });
      if (r.canceled || !r.filePath) return null;
      path = r.filePath.toLowerCase().endsWith('.rltd') ? r.filePath : `${r.filePath}.rltd`;
    }
    return { path, ...(await coll.exportTo(path, names.map(String), { app: app.getVersion(), onProgress: progress })) };
  });
  ipcMain.handle('rltd:open', async (_e, from) => {
    let path = typeof from === 'string' && from ? from : null;
    if (!path) {
      const r = await dialog.showOpenDialog(win, { title: tx('Import a Relighted collection'), filters: [{ name: tx('Relighted collection or patch'), extensions: ['rltd', 'json'] }], properties: ['openFile'] });
      if (r.canceled || !r.filePaths[0]) return null;
      path = r.filePaths[0];
    }
    // a single patch exported by Relighted 0.4 or older
    if (extname(path).toLowerCase() === '.json') { try { return { patch: JSON.parse(await readFile(path, 'utf8')) }; } catch { throw new Error('This file cannot be read as a patch'); } }
    if (extname(path).toLowerCase() !== '.rltd') throw new Error('This is not a Relighted collection (.rltd)');
    return coll.peek(path);
  });
  ipcMain.handle('rltd:import', (_e, path, picks) => {
    if (extname(String(path)).toLowerCase() !== '.rltd') throw new Error('This is not a Relighted collection (.rltd)');
    return coll.importFrom(String(path), picks, { onProgress: progress });
  });
  // lights: the rig, the network, the fixtures somebody added
  const rigFile = join(appDir, 'lights.json'); const own = new OwnFixtures(join(appDir, 'fixtures.json'));
  dmx = new DmxOut({ log, ...(smoke ? { nets: () => [{ address: '127.0.0.1', all: '127.0.0.1' }], ports: { artnet: 46454, sacn: 45568 } } : {}) });
  ipcMain.handle('lights:rig', async (_e, rig) => {
    if (rig === undefined) { const r = cleanRig(smoke ? null : await readJson(rigFile, (x) => Array.isArray(x?.lights))); dmx.setRig(r); return r; }
    const r = cleanRig(rig); dmx.setRig(r); await writeSafe(rigFile, JSON.stringify(r), { backup: true }); return true;
  });
  ipcMain.handle('lights:status', () => dmx.status());
  ipcMain.handle('lights:find', () => dmx.find());
  ipcMain.handle('lights:own', () => own.list());
  ipcMain.handle('lights:add', (_e, p) => own.add([p]));
  ipcMain.handle('lights:remove', (_e, brand, model) => own.remove(String(brand), String(model)));
  ipcMain.handle('lights:import', async () => {
    const r = await dialog.showOpenDialog(win, { title: tx('Add lights from a file'), filters: [{ name: tx('Lights (GDTF, QLC+)'), extensions: ['gdtf', 'qxf'] }], properties: ['openFile', 'multiSelections'] });
    const got = []; const bad = [];
    for (const f of r.filePaths ?? []) { try { got.push(await readFixture(f)); } catch (err) { bad.push(`${basename(f)}: ${err.message}`); } }
    if (got.length) await own.add(got);
    return { got, bad };
  });
  // images
  ipcMain.handle('asset:list', async () => (await readdir(dirs.assets).catch(() => [])).filter((f) => ASSET_EXT.has(extname(f).toLowerCase())));
  ipcMain.handle('asset:import', async () => {
    const ext = (s) => [...s].map((x) => x.slice(1));
    const r = await dialog.showOpenDialog(win, { filters: [{ name: tx('Images and videos'), extensions: ext(ASSET_EXT) }, { name: tx('Images'), extensions: ext(IMAGE_EXT) }, { name: tx('Videos'), extensions: ext(VIDEO_EXT) }], properties: ['openFile', 'multiSelections'] });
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
  // Reboxed link: its frames go straight to the engine (a busy editor never holds them back)
  ipcMain.handle('link:state', () => link?.state ?? { connected: false });
  ipcMain.on('link:port', (e) => {
    const { port1, port2 } = new MessageChannelMain();
    engine?.close(); engine = port1; port1.on('message', (m) => { if (Array.isArray(m.data?.dmx)) dmx?.frame(m.data.dmx); }); port1.start();
    e.sender.postMessage('link:port', null, [port2]);
  });
  if (smoke) {
    ipcMain.handle('smoke:dir', () => appDir);
    ipcMain.handle('smoke:image', async (_e, url) => { const n = `${Date.now().toString(36)}-smoke.png`; await writeFile(join(dirs.assets, n), Buffer.from(String(url).split(',')[1], 'base64')); return n; });
    ipcMain.handle('smoke:reboxed', async (_e, settings) => { await mkdir(join(appDir, 'reboxed'), { recursive: true }); await writeFile(join(appDir, 'reboxed', 'library.json'), JSON.stringify({ settings })); return true; });
    ipcMain.handle('smoke:link', (_e, on) => standIn[on ? 'open' : 'close']());
    ipcMain.handle('smoke:shot', async (_e, name) => { const to = arg('shots'); if (!to) return false; await mkdir(to, { recursive: true }); await writeFile(join(to, `${basename(String(name))}.png`), (await win.webContents.capturePage()).toPNG()); return true; });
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
  if (!win || win.isDestroyed()) return Promise.reject(new Error('Relighted has no window'));
  if (win.webContents.isCrashed()) return Promise.reject(new Error('Relighted is starting again: try once more in a moment'));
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
  const shot = arg('shot');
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
    const t = setTimeout(() => done(false, `timeout · ${out.slice(0, 300)}`), 40000);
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

/** Smoke only: a stand-in Reboxed serving one playing deck and a channel fader at 70 %. It can be closed and opened again. */
class StandIn {
  constructor() { this.port = null; this.server = null; this.open_ = new Set(); }

  open() {
    return new Promise((resolve) => {
      const s = this.server = http.createServer((req, res) => {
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
      s.on('connection', (c) => { this.open_.add(c); c.on('close', () => this.open_.delete(c)); });
      s.listen(this.port ?? 0, '127.0.0.1', () => { this.port = s.address().port; resolve(this.port); });
    });
  }

  close() { for (const c of this.open_) c.destroy(); return new Promise((r) => { this.server.close(() => r(true)); }); }
}
const standIn = smoke ? new StandIn() : null;

if (!smoke && !app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('child-process-gone', (_e, d) => { if (d.reason !== 'clean-exit' && d.reason !== 'killed') log(`${d.type} process: ${d.reason} (${d.exitCode})`); });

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
  const changed = () => say('license:changed');
  // a key is checked again online now and then (it goes on without the internet for a while)
  const recheck = () => { if (license.status().needsCheck) license.validate().then(changed, () => {}); };
  if (!smoke) { license.loadRemoteConfig().then(changed, () => {}); recheck(); setInterval(recheck, 6 * 3600 * 1000).unref(); }
  ipcMain.handle('license:status', () => license.status());
  ipcMain.handle('license:activate', (_e, key) => license.activate(key));
  ipcMain.handle('license:validate', () => license.validate());
  ipcMain.handle('license:deactivate', () => license.deactivate());
  rpc = new RpcServer({ file: join(appDir, 'mcp.json'), call: callPage });
  await rpc.start().catch((err) => console.warn('rpc', err.message));
  createWindow();
  link = new ReboxedLink({
    ports: smoke ? [await standIn.open()] : devPorts ?? undefined,
    // the page only needs what the DJ touches (Learn, the list of controls)
    onFrame: (f) => { engine?.postMessage(f); if (f.events?.length) say('link:events', f.events); },
    onState: (s) => say('link:state', s),
  });
  link.start();
  if (smoke) smokeTimer = setTimeout(() => { process.stdout.write(`${JSON.stringify({ ok: false, error: 'smoke timeout' })}\n`); app.exit(1); }, quiet ? 600000 : 240000);
});

app.on('window-all-closed', async () => { link?.stop(); rpc?.stop(); await dmx?.stop().catch(() => {}); app.quit(); });
