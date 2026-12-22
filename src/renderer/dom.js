// Tiny DOM helpers and shared widgets (menus, windows, messages), the same as in Reboxed.
import { errText, tx } from '../shared/i18n.js';
import { icon } from './icons.js';

/**
 * h('div.cls#id', {attrs/props/on*}, ...children)
 * @returns {HTMLElement}
 */
export function h(tag, props = {}, ...children) {
  const [name, ...parts] = tag.split(/(?=[.#])/);
  const el = document.createElement(name || 'div');
  for (const p of parts) if (p[0] === '.') el.classList.add(p.slice(1)); else el.id = p.slice(1);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className += ` ${v}`;
    // CSS variables (--x) only take setProperty; the rest as properties
    else if (k === 'style' && typeof v === 'object') for (const [p, x] of Object.entries(v)) { if (p.startsWith('--')) el.style.setProperty(p, String(x)); else el.style[p] = x; }
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && !(typeof v === 'string' && typeof el[k] === 'boolean')) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

/** Text of an element, written only when it changes: writing the same one again lays the page out for nothing. */
export function put(el, text) { if (el.shownText !== text) { el.shownText = text; el.textContent = text; } }

/** A 0–1 bar, by scaling it: the graphics card moves it alone. */
export function fill(el, v) { const x = Math.round(Math.max(0, Math.min(1, v)) * 200) / 200; if (el.shownFill !== x) { el.shownFill = x; el.style.transform = `scaleX(${x})`; } }

/** A horizontal slider. */
export const slider = (props, cls = '') => h(`input.fader${cls}`, { type: 'range', ...props });

// ------------------------------------------------------------------ menus
let openMenu = null;
export function closeMenu() { openMenu?.remove(); openMenu = null; }
document.addEventListener('pointerdown', (e) => { if (openMenu && !openMenu.contains(e.target)) closeMenu(); }, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && openMenu) { closeMenu(); e.stopPropagation(); } }, true);
window.addEventListener('blur', () => closeMenu());

/** @param {({label: string, action?: () => void, submenu?: any[], disabled?: boolean, checked?: boolean, icon?: string, hint?: string, keys?: string} | '-' | null | false)[]} items */
export function contextMenu(x, y, items) {
  closeMenu();
  const build = (list) => { const icons = list.some((it) => it?.icon); return h('ul.menu', {}, list.filter(Boolean).map((it) => {
    if (it === '-') return h('li.sep');
    const li = h(`li${it.disabled ? '.disabled' : ''}${it.submenu ? '.has-sub' : ''}`, {},
      h('span.check', {}, it.checked ? '✓' : ''), it.icon ? icon(it.icon, 'menu-ico') : icons ? h('span.menu-ico') : null, h('span', {}, it.label), it.keys ? h('kbd', {}, it.keys) : null);
    if (it.hint) li.title = it.hint;
    if (it.submenu) li.append(build(it.submenu));
    else if (!it.disabled) li.addEventListener('click', () => { closeMenu(); it.action?.(); });
    return li;
  })); };
  openMenu = build(items);
  openMenu.classList.add('root');
  document.body.append(openMenu);
  const r = openMenu.getBoundingClientRect();
  openMenu.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
  openMenu.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;
  return openMenu;
}

// ------------------------------------------------------------------ windows
/**
 * A window over the editor. Esc or a click outside closes it, Enter presses the main button.
 * @param {{label: string, primary?: boolean, run?: (close: () => void) => any}[]} actions `run` answering false keeps the window open
 * @param {{cls?: string, onClose?: () => void, closeLabel?: string}} [o]
 * @returns {{close: () => void, box: HTMLElement}}
 */
export function modal(title, body, actions = [], { cls = '', onClose = null, closeLabel = tx('Close') } = {}) {
  const before = document.activeElement;
  const back = h('div.overlay');
  let open = true;
  const close = () => { if (!open) return; open = false; back.remove(); onClose?.(); if (before?.isConnected) before.focus?.({ preventScroll: true }); };
  let busy = false; // one press at a time: a second Enter while it works does nothing
  const press = async (a) => {
    if (busy) return;
    busy = true;
    try { if ((await a.run?.(close)) !== false) close(); } catch (err) { toast(errText(err), { bad: true }); } finally { busy = false; }
  };
  const box = h('div.dialog', { role: 'dialog', tabIndex: -1, class: cls }, h('h2', {}, title), h('div.dialog-body', {}, body),
    h('div.dialog-buttons', {}, h('button', { onclick: close }, closeLabel), actions.map((a) => h(`button${a.primary ? '.primary' : ''}`, { onclick: () => press(a) }, a.label))));
  back.append(box);
  back.addEventListener('pointerdown', (e) => { if (e.target === back) close(); });
  back.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    if (e.key === 'Enter' && !e.defaultPrevented && !/^(TEXTAREA|BUTTON|SELECT|SUMMARY)$/.test(e.target.tagName)) { const main = actions.find((a) => a.primary); if (main) press(main); }
  });
  document.body.append(back);
  (box.querySelector('[data-focus]') ?? box.querySelector('.dialog-body :is(input:not([type=checkbox], [type=range]), textarea)') ?? box).focus({ preventScroll: true });
  return { close, box };
}

/**
 * Help that stays out of the way: one short line, and a "?" that unfolds the details.
 * @param {string} short @param {string | string[]} [more]
 */
export function help(short, more = null, { tag = 'p' } = {}) {
  const line = h(`${tag}.hint`, {}, short);
  if (!more) return line;
  const body = h('div.help-more', { hidden: true }, [more].flat().map((m) => h('p', {}, m)));
  const btn = h('button.help-btn', { type: 'button', title: tx('More details'), 'aria-expanded': 'false', onclick: () => {
    body.hidden = !body.hidden; btn.classList.toggle('on', !body.hidden); btn.setAttribute('aria-expanded', String(!body.hidden));
  } }, '?');
  line.append(' ', btn);
  return h('div.help', {}, line, body);
}

// ------------------------------------------------------------------ messages
/** A message in the corner. `key`: the next one with the same key takes its place (a percentage). */
export function toast(text, { bad = false, ms = 3200, key = null } = {}) {
  let host = document.querySelector('.toasts');
  if (!host) { host = h('div.toasts', { role: 'status' }); document.body.append(host); }
  const same = key && [...host.children].find((t) => t.dataset.key === key && !t.classList.contains('out'));
  const t = same || h('div.toast', { dataset: key ? { key } : {} });
  t.classList.toggle('bad', bad);
  put(t, text);
  if (!same) host.append(t);
  while (host.children.length > 4) host.firstChild.remove();
  clearTimeout(t.leave); clearTimeout(t.gone);
  if (document.body.classList.contains('anim')) t.leave = setTimeout(() => t.classList.add('out'), Math.max(0, ms - 220));
  t.gone = setTimeout(() => t.remove(), ms);
  return t;
}
