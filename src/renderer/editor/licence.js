// The licence: what the pill of the top bar and the About page say, and the window shown when a key is
// needed (free beta key, end of the beta, key refused…). While it is needed the output stays black.
import { h, toast } from '../dom.js';
import { errText, locale, tx } from '../../shared/i18n.js';

export const LINKS = {
  website: 'https://reboxed.github.io/',
  releases: 'https://github.com/Reboxed/relighted/releases',
  issues: 'https://github.com/Reboxed/relighted/issues',
  refunds: 'https://reboxed.github.io/remboursement.html',
};
const open = (url) => window.rl.openExternal(url);
const betaDate = (st) => (st?.product?.betaEndsAt ? new Date(`${st.product.betaEndsAt}T00:00:00`).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' }) : '');
const left = (n) => (n === 1 ? tx('1 day left') : tx`${n ?? '?'} days left`);

/** The few words of the top bar ('' when there is nothing to say). */
export const pillText = (st) => ({ beta: tx`Free beta · ${st.daysLeft} d`, trial: tx`Trial · ${st.daysLeft} d`, expired: tx('Licence needed') }[st?.mode] ?? '');

export function statusText(st) {
  if (!st) return '';
  if (st.mode === 'dev') return tx('Developer copy (run from the source): no licence needed.');
  if (st.mode === 'licensed') return st.customer ? tx`Lifetime licence of ${st.customer} (key ${st.key}). Thank you!` : tx`Lifetime licence (key ${st.key}). Thank you!`;
  if (st.mode === 'beta') return tx`Free open beta until ${betaDate(st)}: ${left(st.daysLeft)}.`;
  if (st.mode === 'trial') return tx`Free trial: ${left(st.daysLeft)}.`;
  return {
    betaKey: tx('Relighted is free during the open beta: get your free beta key (it takes an email), then paste it below.'),
    betaOver: tx('The free beta is over. Thank you for testing Relighted!'),
    trial: tx('The free trial is over.'),
    offline: tx('Relighted could not check your licence for a while: connect to the internet once.'),
    revoked: tx('This licence key was refunded or disabled.'),
    clock: tx('The computer clock went back in time: set it right.'),
  }[st.reason] ?? tx('Relighted needs a licence.');
}

/** The key field and its button; `done(status)` once a key is accepted. */
function keyForm(done, placeholder) {
  const input = h('input.text.license-key', { type: 'text', placeholder, spellcheck: false });
  const err = h('div.error.license-error');
  const go = h('button.dbtn.primary', { type: 'button' }, tx('Activate'));
  go.onclick = async () => {
    go.disabled = true; err.textContent = '';
    try { const s = await window.rl.license.activate(input.value); toast(s.mode === 'beta' ? tx('Beta key activated: welcome to the beta!') : tx('Licence activated: thank you!')); done(s); } catch (e) { err.textContent = errText(e); }
    go.disabled = false;
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go.click(); } });
  return { el: h('div.license-form', {}, h('div.frow', {}, input, go), err), input };
}

const offer = (title, price, text, label, url, primary) => h('div.offer', {},
  h('b', {}, title), h('span.price', {}, price), h('span.hint', {}, text),
  h(`button.dbtn${primary ? '.primary' : ''}`, { disabled: !url, title: url ?? '', onclick: () => url && open(url) }, url ? label : tx('Soon')));
const offers = (p, beta) => h('div.offers', {},
  offer('Relighted', p.price ?? '5 €', tx('For life, on 3 computers'), tx('Buy'), p.buyUrl, false),
  offer('Reboxed + Relighted', p.packPrice ?? '9 €', tx('One key opens both apps'), tx('Buy'), p.packUrl, !beta));

const donate = (st) => (st.product?.donateUrl ? h('button.dbtn', { type: 'button', title: tx('Support Relighted with a donation'), onclick: () => open(st.product.donateUrl) }, tx('☕ Buy me a coffee')) : null);

/** Preferences > About: the state, a key, moving to another computer. */
export function licenceSection(app) {
  const box = h('div.license-section');
  const render = (st) => {
    app.applyLicence(st);
    const key = h('button.dbtn', { type: 'button', title: tx('Frees this computer so the key can be used on another one') }, tx('Free this computer'));
    // the first click asks, the second does it
    key.onclick = async () => {
      if (!key.classList.contains('sure')) { key.classList.add('sure'); key.textContent = tx('Free it? Click again'); setTimeout(() => { key.classList.remove('sure'); key.textContent = tx('Free this computer'); }, 3000); return; }
      try { await window.rl.license.deactivate(); toast(tx('This computer no longer uses the licence')); render(await window.rl.license.status()); } catch (err) { toast(errText(err), { bad: true }); }
    };
    const quiet = st.mode === 'licensed' || st.mode === 'dev';
    box.replaceChildren(...[
      h(`div.license-status${quiet ? '.about-ok' : ''}`, {}, `${quiet ? '✓ ' : ''}${statusText(st)}`),
      quiet ? null : keyForm(render, tx('Licence key (Relighted, or the Reboxed + Relighted pack)')).el,
      quiet ? null : offers(st.product ?? {}, true),
      h('div.frow', {}, st.key ? key : null, donate(st)),
    ].filter(Boolean));
  };
  window.rl.license.status().then(render, (err) => box.replaceChildren(h('div.error', {}, errText(err))));
  return box;
}

/** The licence window: it stays until a key works. Buy Relighted or the pack (one key for both), or type a key. */
export function openGate(app, st, onClosed) {
  const p = st.product ?? {}; const joining = st.reason === 'betaKey';
  const back = h('div.overlay.licence-gate');
  const close = () => { back.remove(); onClosed?.(); };
  const form = keyForm((s) => { close(); app.applyLicence(s); }, joining ? tx('Beta key (from the email)') : tx('Licence key (Relighted, or the Reboxed + Relighted pack)'));
  back.append(h('div.dialog', { role: 'dialog' }, h('h2', {}, joining ? tx('Join the open beta') : tx('Relighted licence')), h('div.dialog-body', {},
    h('p', {}, statusText(st)),
    joining ? h('div.offers.one', {}, offer(tx('Free beta key'), '0 €', betaDate(st) ? tx`Until ${betaDate(st)}: get it, then paste it below` : tx('Get it, then paste it below'), tx('Get my free key'), p.betaUrl, true)) : null,
    offers(p, joining),
    h('h4', {}, tx('I have a key')), form.el),
  h('div.dialog-buttons', {}, h('button', { onclick: () => window.close() }, tx('Quit')), h('button', { onclick: () => open(LINKS.refunds) }, tx('Refunds')), h('button', { onclick: () => app.panels.settings() }, tx('Preferences')))));
  back.addEventListener('keydown', (e) => e.stopPropagation());
  document.body.append(back);
  form.input.focus({ preventScroll: true });
  return { close: () => back.remove() };
}
