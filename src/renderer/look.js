// The appearance: the one chosen in Reboxed ("Same as Reboxed", the default), or Relighted's own.
// Reboxed's is looked at again each time the window comes to the front.
import { applyTheme } from './themes.js';

export const LOOK_KEYS = ['theme', 'themeAccent', 'uiScale', 'topbarLabels', 'animations'];
const only = (o) => Object.fromEntries(LOOK_KEYS.map((k) => [k, o?.[k] ?? null]));

/** The settings in force. @param {object} cfg the app's settings @param {object | null} reboxed what Reboxed says */
export function lookInForce(cfg, reboxed) {
  if (cfg.look === 'own') return only(cfg);
  return reboxed ? only(reboxed) : only({});
}

export class Look {
  /** @param {import('./app.js').App} app */
  constructor(app) {
    this.app = app;
    this.reboxed = app.cfg.lastLook ?? null; // what it was the last time: the window opens in the right colours
    this.shown = null;
    this.apply();
  }

  get settings() { return lookInForce(this.app.cfg, this.reboxed); }

  /** Write the look on the page (only when it changed: it lays everything out again). */
  apply() {
    const s = this.settings; const key = JSON.stringify(s);
    if (key === this.shown) return false;
    this.shown = key; applyTheme(s);
    return true;
  }

  /** Ask Reboxed again. @returns {Promise<object | null>} its look, null when it was never used here */
  async refresh() {
    const r = await window.rl.reboxedLook().catch(() => null);
    this.known = true;
    if (JSON.stringify(r) !== JSON.stringify(this.reboxed)) { this.reboxed = r; this.app.setCfg({ lastLook: r }); }
    this.apply();
    return r;
  }

  /** One setting changed by hand: the look becomes Relighted's own, starting from the one on screen. */
  set(key, value) {
    const own = this.app.cfg.look === 'own' ? {} : { ...this.settings, look: 'own' };
    this.app.setCfg({ ...own, [key]: value });
    this.apply();
  }

  follow(on) { this.app.setCfg({ look: on ? 'reboxed' : 'own', ...(on ? {} : this.settings) }); this.apply(); }

  start() { this.refresh(); window.addEventListener('focus', () => { if (this.app.cfg.look !== 'own') this.refresh(); }); }
}
