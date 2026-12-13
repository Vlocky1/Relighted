// Live signals that visuals follow: Reboxed decks (beat, bar, level, stems), the controller (jog,
// faders, knobs, pads, brakes), the sound card input, beat-synced LFOs. Every value is a number,
// mostly 0..1, under a flat key like "deck1.pulse" or "ctl.ChannelFader.2".
//
// Reboxed frame (from its live link):
// { t, master: deckIndex|null, level, decks: [{ loaded, playing, bpm, phase, beat, bar, level,
//   stems: {drums,bass,other,vocals}|null, title, artist }], events: [{ name, deck, value01?, delta?, press? }] }

export const STEMS = ['drums', 'bass', 'other', 'vocals'];

/** Keys offered in the link menu (controller keys appear as they are used). */
export function signalCatalogue(deckCount = 4) {
  const k = [
    ['time', 'Seconds since start (slow ramps)'],
    ['beat', 'Beat phase of the master deck, 0 → 1 each beat'],
    ['pulse', 'Flash on each beat of the master deck, fades in a beat'],
    ['bar', 'Bar phase of the master deck, 0 → 1 each bar'],
    ['barpulse', 'Flash on each downbeat'],
    ['bpm', 'Master BPM / 200'],
    ['level', 'Master level'],
    ['drums', 'Drums of all playing decks'], ['bass', 'Bass of all playing decks'],
    ['other', 'Instruments of all playing decks'], ['vocals', 'Vocals of all playing decks'],
    ['lfo.sin1', 'Sine, one cycle per beat'], ['lfo.sin4', 'Sine, one cycle per bar'],
    ['lfo.saw4', 'Ramp, one per bar'], ['lfo.sq2', 'Square, every 2 beats'],
    ['audio.level', 'Sound card input level'], ['audio.low', 'Input bass'], ['audio.mid', 'Input mids'], ['audio.high', 'Input highs'],
    ['audio.kick', 'Kick detected on the input'],
    ['ctl.CrossFader', 'Crossfader (controller)'],
    ['mix.crossfader', 'Crossfader in Reboxed (mouse or controller)'],
  ];
  for (let d = 1; d <= deckCount; d++) {
    k.push([`deck${d}.phase`, `Deck ${d} beat phase`], [`deck${d}.pulse`, `Deck ${d} beat flash`], [`deck${d}.bar`, `Deck ${d} bar phase`],
      [`deck${d}.level`, `Deck ${d} level`], [`deck${d}.playing`, `Deck ${d} playing (0/1)`],
      ...STEMS.map((s) => [`deck${d}.${s}`, `Deck ${d} ${s}`]),
      [`ctl.ChannelFader.${d}`, `Channel ${d} fader`], [`mix.ch${d}.fader`, `Channel ${d} fader in Reboxed`], [`ctl.jog.${d}`, `Jog ${d} speed (−1…1)`], [`ctl.jogabs.${d}`, `Jog ${d} speed, either way`]);
  }
  return k.map(([key, label]) => ({ key, label }));
}

const curveFn = { lin: (x) => x, sq: (x) => x * x * Math.sign(x), sqrt: (x) => Math.sqrt(Math.abs(x)) * Math.sign(x) };

export class Signals {
  constructor() {
    this.v = Object.create(null);   // current values
    this.smoothed = Object.create(null); // per bind (node.param) smoothed outputs
    this.t0 = null; this.last = null;
    this.prevBeat = []; this.prevBar = [];
    this.pulses = Object.create(null); // decaying flashes
    this.jog = Object.create(null);
    this.frame = null; this.frameAt = -1e9;
    this.seenCtl = new Set();
  }

  /** A frame from Reboxed (decks + controller events since the last frame). */
  takeFrame(f, now) {
    this.frame = f; this.frameAt = now;
    for (const e of f?.events ?? []) this.takeEvent(e);
  }

  takeEvent(e) {
    if (!e || typeof e.name !== 'string') return;
    const name = e.name.replace(/[^A-Za-z0-9_]/g, '').slice(0, 40);
    const key = `ctl.${name}${Number.isInteger(e.deck) ? `.${e.deck + 1}` : ''}`;
    if (Number.isFinite(e.delta) && /jog/i.test(name)) {
      const d = Number.isInteger(e.deck) ? e.deck + 1 : 1;
      this.jog[d] = Math.max(-1, Math.min(1, (this.jog[d] ?? 0) + e.delta / 40));
      return;
    }
    if (Number.isFinite(e.value01)) this.v[key] = e.value01;
    else if (typeof e.press === 'boolean') { this.v[key] = e.press ? 1 : 0; if (e.press) this.pulses[`hit.${key.slice(4)}`] = 1; }
    this.seenCtl.add(key);
  }

  /** Sound card analysis {level, low, mid, high, kick}. */
  takeAudio(a) { for (const k of ['level', 'low', 'mid', 'high', 'kick']) if (Number.isFinite(a?.[k])) this.v[`audio.${k}`] = a[k]; }

  /** Advance to time `now` (seconds): derive beat flashes, LFOs, decays. */
  tick(now) {
    if (this.t0 === null) this.t0 = now;
    const dt = this.last === null ? 0 : Math.min(0.2, Math.max(0, now - this.last));
    this.last = now;
    const v = this.v;
    v.time = now - this.t0;
    const decay = (k, per) => { this.pulses[k] = (this.pulses[k] ?? 0) * Math.exp(-dt / per); };
    const f = this.frame && now - this.frameAt < 2 ? this.frame : null; // a silent link for 2 s = Reboxed gone
    const decks = f?.decks ?? [];
    const stems = { drums: 0, bass: 0, other: 0, vocals: 0 };
    decks.forEach((d, i) => {
      const n = i + 1;
      // the deck's phase moves on between frames at its tempo
      const age = Math.max(0, now - this.frameAt);
      const beatLen = d.bpm > 0 ? 60 / d.bpm : 0;
      const ph = d.playing && beatLen ? (d.phase + age / beatLen) : (d.phase ?? 0);
      const beatNo = Math.floor((d.beat ?? 1) - 1 + ph) ;
      v[`deck${n}.phase`] = ((ph % 1) + 1) % 1;
      const barPh = (((d.beat ?? 1) - 1 + ph) / 4) % 1;
      v[`deck${n}.bar`] = barPh;
      if (d.playing && this.prevBeat[n] !== undefined && beatNo !== this.prevBeat[n]) {
        this.pulses[`deck${n}.pulse`] = 1;
        if (barPh < 0.25 && this.prevBar[n] > 0.75) this.pulses[`deck${n}.barpulse`] = 1;
      }
      this.prevBeat[n] = beatNo; this.prevBar[n] = barPh;
      decay(`deck${n}.pulse`, Math.max(0.08, beatLen * 0.45 || 0.2));
      decay(`deck${n}.barpulse`, Math.max(0.15, beatLen || 0.3));
      v[`deck${n}.pulse`] = this.pulses[`deck${n}.pulse`] ?? 0;
      v[`deck${n}.level`] = d.level ?? 0;
      v[`deck${n}.playing`] = d.playing ? 1 : 0;
      for (const s of STEMS) {
        const x = d.stems?.[s] ?? (d.stems ? 0 : (d.level ?? 0) * (s === 'drums' ? 1 : 0.5));
        v[`deck${n}.${s}`] = x;
        if (d.playing) stems[s] = Math.max(stems[s], x);
      }
    });
    for (const [k, x] of Object.entries(f?.mixer ?? {})) if (Number.isFinite(x) && /^[\w.]{1,40}$/.test(k)) v[`mix.${k}`] = x;
    const m = Number.isInteger(f?.master) && decks[f.master] ? f.master + 1 : (decks.findIndex((d) => d.playing) + 1 || 0);
    const md = m ? decks[m - 1] : null;
    v.beat = m ? v[`deck${m}.phase`] : (v.time * 2) % 1; // no Reboxed: a steady 120 BPM
    v.bar = m ? v[`deck${m}.bar`] : (v.time / 2) % 1;
    if (!m) {
      const b = Math.floor(v.time * 2);
      if (this.prevBeat[0] !== undefined && b !== this.prevBeat[0]) { this.pulses.free = 1; if (b % 4 === 0) this.pulses.freebar = 1; }
      this.prevBeat[0] = b; decay('free', 0.22); decay('freebar', 0.45);
    }
    v.pulse = m ? v[`deck${m}.pulse`] : this.pulses.free ?? 0;
    v.barpulse = m ? this.pulses[`deck${m}.barpulse`] ?? 0 : this.pulses.freebar ?? 0;
    v.bpm = (md?.bpm ?? 120) / 200;
    v.level = f ? (f.level ?? 0) : (v['audio.level'] ?? 0);
    for (const s of STEMS) v[s] = f ? stems[s] : (s === 'drums' ? v['audio.low'] ?? 0 : s === 'bass' ? v['audio.low'] ?? 0 : v['audio.mid'] ?? 0);
    const TAU = Math.PI * 2;
    v['lfo.sin1'] = 0.5 + 0.5 * Math.sin(TAU * v.beat);
    v['lfo.sin4'] = 0.5 + 0.5 * Math.sin(TAU * v.bar);
    v['lfo.saw4'] = v.bar;
    const two = m ? (((md.beat ?? 1) - 1 + v.beat) % 2) : (v.time * 2) % 2;
    v['lfo.sq2'] = two < 1 ? 1 : 0;
    for (const d of Object.keys(this.jog)) {
      this.jog[d] *= Math.exp(-dt / 0.25);
      v[`ctl.jog.${d}`] = this.jog[d];
      v[`ctl.jogabs.${d}`] = Math.abs(this.jog[d]);
    }
    for (const k of Object.keys(this.pulses)) if (k.startsWith('hit.')) { decay(k, 0.3); v[k] = this.pulses[k]; }
    return v;
  }

  get(key) { return this.v[key] ?? 0; }

  /** Value of a parameter that follows a signal. `slot` keeps its smoothing state (e.g. "node1.size"). */
  apply(slot, base, b, p) {
    if (!b) return base;
    let x = this.get(b.src);
    x = (curveFn[b.curve] ?? curveFn.lin)(x);
    if (b.smooth > 0) {
      const prev = this.smoothed[slot];
      x = prev === undefined ? x : prev * b.smooth + x * (1 - b.smooth);
      this.smoothed[slot] = x;
    }
    const out = base + (b.offset ?? 0) + (b.amount ?? 1) * x;
    return Math.max(p?.min ?? -1e6, Math.min(p?.max ?? 1e6, out));
  }

  /** Is Reboxed connected (a frame in the last 2 s)? */
  linked(now) { return !!this.frame && now - this.frameAt < 2; }
}
