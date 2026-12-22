// A new version: what is new, its download with a progress bar, then the installer restarts Relighted.
import { h, modal, put, toast } from '../dom.js';
import { LINKS } from './licence.js';
import { errText, tx } from '../../shared/i18n.js';

const mb = (n) => tx`${(n / 1048576).toFixed(1)} MB`;

/** @param {import('../app.js').App} app @param {{current, latest, notes, page, asset}} info */
export function openUpdate(app, info = app.update) {
  if (!info?.newer) return null;
  const body = h('div.update-body', {},
    h('p', {}, tx`You have ${info.current}. The update (${info.asset?.size ? mb(info.asset.size) : '?'}) installs itself and restarts Relighted. Your patches and settings are kept.`),
    h('pre.update-notes', {}, info.notes || tx('See the release page for the changes.')));
  const m = modal(tx`Relighted ${info.latest} is available`, body, [
    { label: tx('Release page'), run: () => { window.rl.openExternal(info.page || LINKS.releases); return false; } },
    { label: tx('Download and install'), primary: true, run: async () => {
      const bar = h('i'); const line = h('p.dim', {}, tx('Downloading…'));
      body.replaceChildren(line, h('div.progress', {}, bar));
      m.box.classList.add('busy');
      const off = window.rl.update.onProgress((got, total) => { if (total) bar.style.transform = `scaleX(${got / total})`; put(line, total ? tx`Downloading… ${mb(got)} / ${mb(total)}` : tx`Downloading… ${mb(got)}`); });
      try {
        const file = await window.rl.update.download(info.asset);
        put(line, tx('Installing… Relighted closes and opens again on the new version.'));
        await app.saveNow();
        await window.rl.update.install(file);
        return false;
      } catch (err) {
        m.box.classList.remove('busy');
        body.replaceChildren(h('p.error', {}, tx`Update failed: ${errText(err)}`));
        return false;
      } finally { off(); }
    } },
  ], { cls: 'update-dialog', closeLabel: tx('Later') });
  return m;
}

/** Preferences > About: the version, Check for updates. */
export function updateRow(app) {
  const status = h('div.about-status');
  const show = (u) => {
    if (!u) { status.replaceChildren(); return; }
    status.replaceChildren(u.error ? h('span.error', {}, tx`Could not check: ${errText(u.error)}`)
      : u.newer ? h('div.about-new', {}, h('span', {}, tx`Relighted ${u.latest} is available (you have ${u.current}).`), h('button.dbtn.primary', { type: 'button', onclick: () => openUpdate(app, u) }, tx`Install ${u.latest}…`))
        : u.dev ? h('span.dim', {}, tx('Run from the source: updates come with the installed app.'))
          : h('span.about-ok', {}, tx`✓ Relighted ${u.current} is the latest version.`));
  };
  const check = h('button.dbtn.primary', { type: 'button' }, tx('Check for updates'));
  check.onclick = async () => { check.disabled = true; status.replaceChildren(h('span.dim', {}, tx('Checking GitHub…'))); show(await app.checkUpdate(true)); check.disabled = false; };
  show(app.update);
  return h('div', {}, h('div.frow', {}, check), status);
}

/** Said once when a new version is out. */
export const sayUpdate = (u) => toast(tx`Relighted ${u.latest} is out: UPDATE in the top bar`, { ms: 8000 });
