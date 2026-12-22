// Live signals that visuals follow: Reboxed decks (beat, bar, level, stems), the controller (jog,
// faders, knobs, pads, brakes), the sound card input, beat-synced LFOs. Every value is a number,
// mostly 0..1, under a flat key like "deck1.pulse" or "ctl.ChannelFader.2".
//
// Reboxed frame (from its live link):
// { t, master: deckIndex|null, level, decks: [{ loaded, playing, bpm, phase, beat, bar, level,
//   stems: {drums,bass,other,vocals}|null, title, artist }], events: [{ name, deck, value01?, delta?, press? }] }

export const STEMS = ['drums', 'bass', 'other', 'vocals'];

/** Keys offered in the link menu (controller keys appear as they are used). `custom`: the patch's own signals. */
export function signalCatalogue(deckCount = 4, custom = []) {
  const k = [
    ...custom.map((c) => [`my.${c.name}`, `Your signal: ${c.kind}`]),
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
    ['beats', 'Beats counted since the start of the track (for loops of N beats)'],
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
    this.midi = { raw: Object.create(null), log: [] }; // MIDI on this computer: raw 0–127 values, recent controls
    this.smoothed = Object.create(null); // per bind (node.param) smoothed outputs
    this.t0 = null; this.last = null;
    this.prevBeat = []; this.prevBar = [];
    this.pulses = Object.create(null); // decaying flashes
    this.jog = Object.create(null);
    this.frame = null; this.frameAt = -1e9;
    this.step = 1; // how many frames of the screen the last one took (smoothing keeps its speed when some are skipped)
    this.decks = 0; // how many decks spoke at the last frame
    this.seenCtl = new Set();
    this.custom = []; // the patch's own signals (set by the app)
    this.cs = Object.create(null); // their state
  }

  /** A MIDI message from a controller plugged straight into this computer. */
  takeMidi(data, device = '') {
    const [st, a = 0, b = 0] = data ?? [];
    const type = st & 0xf0; const ch = (st & 0x0f) + 1;
    let key = null; let raw = 0;
    if (type === 0xb0) { key = `midi.cc.${ch}.${a}`; raw = b; this.v[key] = b / 127; }
    else if (type === 0x90 && b > 0) { key = `midi.note.${ch}.${a}`; raw = b; this.v[key] = b / 127; this.pulses[`hit.${key}`] = 1; }
    else if (type === 0x80 || type === 0x90) { key = `midi.note.${ch}.${a}`; raw = 0; this.v[key] = 0; }
    else if (type === 0xe0) { key = `midi.pitch.${ch}`; raw = (b << 7) | a; this.v[key] = raw / 16383; }
    if (key) {
      this.seenCtl.add(key);
      this.midi.raw[key] = raw;
      const i = this.midi.log.findIndex((x) => x.key === key);
      const row = { key, type: key.split('.')[1], channel: ch, number: type === 0xe0 ? 0 : a, raw, device, at: Date.now() };
      if (i >= 0) this.midi.log.splice(i, 1);
      this.midi.log.unshift(row);
      if (this.midi.log.length > 32) this.midi.log.length = 32;
    }
    return key;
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
    if (this.frame && !f) { this.frame = null; this.prevBeat = []; this.prevBar = []; } // its return is not a beat
    const decks = f?.decks ?? [];
    // a deck that is not there any more goes quiet (the faders stay where the DJ left them)
    for (let n = decks.length + 1; n <= this.decks; n++) for (const k of ['pulse', 'barpulse', 'level', 'playing', ...STEMS]) { v[`deck${n}.${k}`] = 0; this.pulses[`deck${n}.${k}`] = 0; }
    this.decks = decks.length;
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
      v[`deck${n}.beats`] = (d.bar ?? 0) * 4 + (d.beat ?? 1) - 1 + ph;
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
    v.beats = m ? v[`deck${m}.beats`] : v.time * 2;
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
    this.tickCustom(dt);
    return v;
  }

  /** The patch's own signals (my.<name>), in list order (one can use the ones before it). */
  tickCustom(dt) {
    const v = this.v; const live = new Set();
    for (const c of this.custom ?? []) {
      const key = `my.${c.name}`; live.add(c.name);
      const st = (this.cs[c.name] ??= { val: 0, prev: 0, idx: null, target: 0, on: false });
      let out = 0;
      switch (c.kind) {
        case 'slider': out = c.value ?? 0; break;
        case 'lfo': {
          const t = ((v.beats / (c.beats || 4) + (c.phase ?? 0)) % 1 + 1) % 1;
          const idx = Math.floor(v.beats / (c.beats || 4));
          if (c.shape === 'random' && st.idx !== idx) { st.idx = idx; st.target = Math.random(); }
          out = { sine: 0.5 - 0.5 * Math.cos(t * Math.PI * 2), triangle: 1 - Math.abs(t * 2 - 1), saw: t, square: t < 0.5 ? 1 : 0, random: st.target }[c.shape] ?? t;
          break;
        }
        case 'random': {
          const idx = Math.floor(v.beats / (c.beats || 1));
          if (st.idx !== idx) { st.idx = idx; st.target = Math.random(); }
          const k = c.smooth > 0 ? 1 - Math.pow(c.smooth, dt * 60) : 1;
          st.val += (st.target - st.val) * k; out = st.val; break;
        }
        case 'counter': {
          const n = Math.max(2, c.steps || 4);
          const step = ((Math.floor(v.beats / (c.beats || 1)) % n) + n) % n;
          out = step / (n - 1); break;
        }
        case 'envelope': {
          const x = this.get(c.src) * (c.gain ?? 1);
          const tc = x > st.val ? c.attack : c.release;
          st.val += (x - st.val) * (tc > 0 ? 1 - Math.exp(-dt / tc) : 1); out = st.val; break;
        }
        case 'trigger': {
          const x = this.get(c.src);
          if (x >= c.threshold && st.prev < c.threshold) st.val = 1;
          else st.val *= Math.exp(-dt / Math.max(0.01, c.release));
          st.prev = x; out = st.val; break;
        }
        case 'toggle': {
          const x = this.get(c.src);
          if (x > 0.5 && st.prev <= 0.5) st.on = !st.on;
          st.prev = x; out = st.on ? 1 : 0; break;
        }
        case 'math': {
          const a = this.get(c.a); const b = this.get(c.b);
          out = ({ add: a + b, subtract: a - b, multiply: a * b, max: Math.max(a, b), min: Math.min(a, b), average: (a + b) / 2, difference: Math.abs(a - b) }[c.op] ?? a) * (c.gain ?? 1);
          break;
        }
        default: break;
      }
      v[key] = Number.isFinite(out) ? out : 0;
    }
    for (const name of Object.keys(this.cs)) if (!live.has(name)) { delete this.cs[name]; delete v[`my.${name}`]; }
  }

  get(key) { return this.v[key] ?? 0; }

  /** Value of a parameter that follows a signal. `slot` keeps its smoothing state (e.g. "node1.size"). */
  apply(slot, base, b, p) {
    if (!b) return base;
    let x = this.get(b.src);
    x = (curveFn[b.curve] ?? curveFn.lin)(x);
    if (b.smooth > 0) {
      const prev = this.smoothed[slot];
      const s = this.step === 1 ? b.smooth : b.smooth ** this.step;
      x = prev === undefined ? x : prev * s + x * (1 - s);
      this.smoothed[slot] = x;
    }
    const out = base + (b.offset ?? 0) + (b.amount ?? 1) * x;
    return Math.max(p?.min ?? -1e6, Math.min(p?.max ?? 1e6, out));
  }

  /** Is Reboxed connected (a frame in the last 2 s)? */
  linked(now) { return !!this.frame && now - this.frameAt < 2; }
}
