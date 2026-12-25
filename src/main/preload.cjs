// What the editor page may ask of the main process.
const { contextBridge, ipcRenderer, webFrame, webUtils } = require('electron');

const on = (channel) => (fn) => { const h = (_e, v) => fn(v); ipcRenderer.on(channel, h); return () => ipcRenderer.removeListener(channel, h); };
const ask = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

// Reboxed's frames go straight to the engine: the page passes this port on (a port cannot cross the bridge)
ipcRenderer.on('link:port', (e) => window.postMessage('relighted:link', '*', e.ports));

contextBridge.exposeInMainWorld('rl', {
  info: ask('app:info'),
  lang: (l) => ipcRenderer.send('app:lang', l),
  setZoom: (f) => webFrame.setZoomFactor(Math.min(1.5, Math.max(0.7, Number(f) || 1))),
  reboxedLook: ask('look:reboxed'),
  onClosing: on('closing'),
  bye: (patch) => ipcRenderer.send('app:bye', patch),
  displays: ask('displays'),
  onDisplays: on('displays'),
  output: { place: ask('output:place'), full: ask('output:full'), onState: on('output:state') },
  patch: {
    list: ask('patch:list'),
    load: ask('patch:load'),
    save: ask('patch:save'),
    rename: ask('patch:rename'),
    remove: ask('patch:delete'),
    current: ask('patch:current'),
  },
  rltd: {
    exportTo: ask('rltd:export'),
    open: ask('rltd:open'),
    importFrom: ask('rltd:import'),
    onProgress: on('rltd:progress'),
    pathOf: (file) => webUtils.getPathForFile(file),
  },
  assets: { list: ask('asset:list'), importFiles: ask('asset:import'), remove: ask('asset:delete') },
  ai: { status: ask('ai:status'), configure: ask('ai:configure'), ask: ask('ai:ask'), image: ask('ai:image') },
  lights: { rig: ask('lights:rig'), status: ask('lights:status'), find: ask('lights:find'), own: ask('lights:own'), add: ask('lights:add'), remove: ask('lights:remove'), importFiles: ask('lights:import') },
  mcp: { info: ask('mcp:info') },
  onRpc: on('rpc:call'),
  rpcReply: (r) => ipcRenderer.send('rpc:reply', r),
  update: { check: ask('update:check'), download: ask('update:download'), install: ask('update:install'), onProgress: (fn) => { const h = (_e, got, total) => fn(got, total); ipcRenderer.on('update:progress', h); return () => ipcRenderer.removeListener('update:progress', h); } },
  link: { state: ask('link:state'), port: () => ipcRenderer.send('link:port'), onEvents: on('link:events'), onState: on('link:state') },
  license: { status: ask('license:status'), activate: ask('license:activate'), validate: ask('license:validate'), deactivate: ask('license:deactivate'), onChanged: on('license:changed') },
  openExternal: ask('open:external'),
  smoke: { dir: ask('smoke:dir'), image: ask('smoke:image'), reboxed: ask('smoke:reboxed'), link: ask('smoke:link'), shot: ask('smoke:shot'), done: (r) => ipcRenderer.send('smoke:done', r) },
});
