// Where the output window goes, and what happens to it when a screen or a projector is unplugged,
// plugged in again or changes size. No Electron in here: main.js moves the window.

/** The screen to use: the chosen one, else the first without the editor, else the only one. */
export function screenFor(displays, { wanted = null, editor = null } = {}) {
  return displays.find((d) => d.id === wanted) ?? displays.find((d) => d.id !== editor) ?? displays[0] ?? null;
}

const same = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

export class OutputPlace {
  constructor() { this.clear(); }

  clear() { this.on = null; this.bounds = null; this.full = false; this.waiting = false; this.known = []; }

  /** The output opens (or moves) on a screen. @returns {object | null} that screen */
  place(displays, { wanted = null, editor = null, full = true } = {}) {
    const d = screenFor(displays, { wanted, editor });
    if (!d) return null;
    Object.assign(this, { on: d.id, bounds: d.bounds, full, waiting: false, known: displays.map((x) => x.id) });
    return d;
  }

  /**
   * The screens changed. An output whose screen is gone hides (Windows would throw it over the editor)
   * and waits; it comes back with that screen, or on the first new one plugged in.
   * @returns {{do: 'nothing' | 'hide' | 'show', display?: object}}
   */
  changed(displays, { editor = null } = {}) {
    if (this.on === null || !this.full) return { do: 'nothing' };
    const here = displays.find((d) => d.id === this.on);
    if (this.waiting) {
      const back = here ?? displays.find((d) => !this.known.includes(d.id) && d.id !== editor);
      if (!back) { this.known = this.known.filter((id) => displays.some((d) => d.id === id)); return { do: 'nothing' }; }
      Object.assign(this, { on: back.id, bounds: back.bounds, waiting: false, known: displays.map((d) => d.id) });
      return { do: 'show', display: back };
    }
    if (!here) { this.waiting = true; this.known = displays.map((d) => d.id); return { do: 'hide' }; }
    this.known = displays.map((d) => d.id);
    if (same(here.bounds, this.bounds)) return { do: 'nothing' };
    this.bounds = here.bounds; // another resolution or scale
    return { do: 'show', display: here };
  }
}
