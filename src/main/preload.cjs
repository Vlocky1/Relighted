// What the editor page may ask of the main process.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const on = (channel) => (fn) => { const h = (_e, v) => fn(v); ipcRenderer.on(channel, h); return () => ipcRenderer.removeListener(channel, h); };

contextBridge.exposeInMainWorld('rl', {
  info: () => ipcRenderer.invoke('app:info'),
  displays: () => ipcRenderer.invoke('displays'),
  placeOutput: (o) => ipcRenderer.invoke('output:place', o),
  onOutputClosed: on('output:closed'),
  patch: {
    list: () => ipcRenderer.invoke('patch:list'),
    load: (n) => ipcRenderer.invoke('patch:load', n),
    save: (n, p, o) => ipcRenderer.invoke('patch:save', n, p, o),
    rename: (from, to) => ipcRenderer.invoke('patch:rename', from, to),
    remove: (n) => ipcRenderer.invoke('patch:delete', n),
    current: (p) => ipcRenderer.invoke('patch:current', p),
  },
  rltd: {
    exportTo: (names, path) => ipcRenderer.invoke('rltd:export', names, path),
    open: (path) => ipcRenderer.invoke('rltd:open', path),
    importFrom: (path, picks) => ipcRenderer.invoke('rltd:import', path, picks),
    onProgress: on('rltd:progress'),
    pathOf: (file) => webUtils.getPathForFile(file),
  },
  assets: {
    list: () => ipcRenderer.invoke('asset:list'),
    importFiles: () => ipcRenderer.invoke('asset:import'),
    remove: (n) => ipcRenderer.invoke('asset:delete', n),
  },
  ai: {
    status: () => ipcRenderer.invoke('ai:status'),
    configure: (o) => ipcRenderer.invoke('ai:configure', o),
    ask: (p) => ipcRenderer.invoke('ai:ask', p),
    image: (p, label) => ipcRenderer.invoke('ai:image', p, label),
  },
  mcp: { info: () => ipcRenderer.invoke('mcp:info') },
  onRpc: on('rpc:call'),
  rpcReply: (r) => ipcRenderer.send('rpc:reply', r),
  update: {
    check: () => ipcRenderer.invoke('update:check'),
    download: (asset) => ipcRenderer.invoke('update:download', asset),
    install: (file) => ipcRenderer.invoke('update:install', file),
  },
  link: { state: () => ipcRenderer.invoke('link:state'), onFrame: on('link:frame'), onState: on('link:state') },
  license: {
    status: () => ipcRenderer.invoke('license:status'),
    activate: (k) => ipcRenderer.invoke('license:activate', k),
    validate: () => ipcRenderer.invoke('license:validate'),
    deactivate: () => ipcRenderer.invoke('license:deactivate'),
  },
  openExternal: (u) => ipcRenderer.invoke('open:external', u),
  smokeDir: () => ipcRenderer.invoke('smoke:dir'),
  smokeImage: (url) => ipcRenderer.invoke('smoke:image', url),
  smokeDone: (r) => ipcRenderer.send('smoke:done', r),
});
