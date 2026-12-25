// Hardening of the app window. Only Relighted's own pages (app://rl/…) may run in a window, reach the
// main process (IPC) or get permissions (MIDI, audio devices). Any other page — a link dropped on the
// window, a redirect, a window.open — is never loaded, and a frame from elsewhere gets no answer.

export const APP_ORIGIN = 'app://rl';

/** Is this URL one of Relighted's own pages? */
export function isTrustedUrl(url) {
  try {
    const u = new URL(String(url ?? ''));
    return u.protocol === 'app:' && u.host === 'rl';
  } catch {
    return false;
  }
}

/** May this address open in the browser? Known https pages only: Reboxed's site, the releases, the shop (Dodo) and donations. */
export function externalOk(url) {
  const u = String(url ?? '');
  return /^https:\/\/reboxed\.github\.io\/[^\s]*$/.test(u)
    || /^https:\/\/github\.com\/(Reboxed\/relighted|Vlocky1\/Relighted)(\/|$)/.test(u)
    || /^https:\/\/([a-z0-9-]+\.)*dodopayments\.com\/[^\s]*$/.test(u)
    || /^https:\/\/(www\.)?(ko-fi\.com|buymeacoffee\.com)\/[\w.-]+\/?$/.test(u);
}

/** URL of the frame that sent an IPC message (the top page's URL as a fallback). */
const senderUrl = (event) => event?.senderFrame?.url || event?.sender?.getURL?.() || '';

/**
 * Every IPC handler / listener registered after this call answers only Relighted's own pages.
 * A call from anywhere else is refused (handle) or ignored (on / once).
 * @param {import('electron').IpcMain} ipc
 */
export function guardIpc(ipc, { log = () => {} } = {}) {
  if (ipc.__rlGuarded) return ipc;
  const wrap = (fn, refuse) => (event, ...args) => {
    if (!isTrustedUrl(senderUrl(event))) { log(`blocked IPC from ${senderUrl(event) || 'unknown'}`); return refuse(); }
    return fn(event, ...args);
  };
  const handle = ipc.handle.bind(ipc);
  const handleOnce = ipc.handleOnce?.bind(ipc);
  const on = ipc.on.bind(ipc);
  const once = ipc.once.bind(ipc);
  ipc.handle = (channel, fn) => handle(channel, wrap(fn, () => { throw new Error('Not allowed'); }));
  if (handleOnce) ipc.handleOnce = (channel, fn) => handleOnce(channel, wrap(fn, () => { throw new Error('Not allowed'); }));
  ipc.on = (channel, fn) => on(channel, wrap(fn, () => undefined));
  ipc.once = (channel, fn) => once(channel, wrap(fn, () => undefined));
  ipc.__rlGuarded = true;
  return ipc;
}

/**
 * A window's contents never leave Relighted's pages: navigations, redirects and frame navigations to
 * anything else are cancelled, new windows are refused, <webview> is refused.
 * @param {import('electron').WebContents} contents
 */
export function hardenContents(contents, { log = () => {} } = {}) {
  const block = (what) => (event, url) => {
    const target = typeof url === 'string' ? url : event?.url;
    if (isTrustedUrl(target)) return;
    event.preventDefault();
    log(`blocked ${what} to ${target}`);
  };
  contents.on('will-navigate', block('navigation'));
  contents.on('will-redirect', block('redirect'));
  contents.on('will-frame-navigate', block('frame navigation'));
  contents.on('will-attach-webview', (event) => { event.preventDefault(); log('blocked webview'); });
  contents.setWindowOpenHandler(({ url }) => { log(`blocked new window ${url}`); return { action: 'deny' }; });
}

/**
 * Permissions (MIDI, audio output devices…) only for Relighted's own pages.
 * @param {import('electron').Session} session
 */
export function hardenSession(session) {
  session.setPermissionRequestHandler((contents, _permission, callback, details) => {
    callback(isTrustedUrl(details?.requestingUrl || contents?.getURL?.()));
  });
  // USB boxes for DMX are serial ports; no other device is ever given
  session.setDevicePermissionHandler((d) => d.deviceType === 'serial' && isTrustedUrl(`${String(d.origin).replace(/\/$/, '')}/`));
  session.setPermissionCheckHandler((contents, _permission, requestingOrigin, details) => {
    const origin = details?.requestingUrl || requestingOrigin || contents?.getURL?.() || '';
    return isTrustedUrl(/^[a-z]+:\/\/[^/]+$/i.test(origin) ? `${origin}/` : origin);
  });
}
