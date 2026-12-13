// Starting patches. Each reacts to the music out of the box (beat flash, drums, bass, bars).
export const PRESETS = [
  {
    name: 'Pulse tunnel',
    output: 'out',
    nodes: {
      tun: { op: 'tunnel', x: 40, y: 60, params: { speed: 0.6, rings: 12, color: [0.25, 0.55, 1] }, binds: { glow: { src: 'pulse', amount: 1.6, offset: 0.2, smooth: 0.3 }, speed: { src: 'drums', amount: 1.5, smooth: 0.6 } } },
      kal: { op: 'kaleido', x: 300, y: 60, inputs: ['tun'], params: { segments: 6, spin: 0.05 }, binds: { zoom: { src: 'bass', amount: 0.6, smooth: 0.7 } } },
      fb: { op: 'feedback', x: 560, y: 60, inputs: ['kal'], params: { amount: 0.82, zoom: 1.02, rotate: 0.6, hue: 0.004, mode: 'max' } },
      col: { op: 'colour', x: 820, y: 60, inputs: ['fb'], binds: { hue: { src: 'lfo.saw4', amount: 0.25 } } },
      out: { op: 'output', x: 1080, y: 60, inputs: ['col'] },
    },
  },
  {
    name: 'Neon grid',
    output: 'out',
    nodes: {
      grid: { op: 'grid', x: 40, y: 40, params: { lines: 18, color: [1, 0.15, 0.85] }, binds: { speed: { src: 'bpm', amount: 2.5, offset: -0.5 }, glow: { src: 'pulse', amount: 1.2, offset: 0.7, smooth: 0.2 } } },
      sun: { op: 'shape', x: 40, y: 300, params: { shape: 'circle', size: 0.22, y: 0.35, color: [1, 0.55, 0.1], glow: 0.6 }, binds: { size: { src: 'bass', amount: 0.12, smooth: 0.6 } } },
      mix: { op: 'mix', x: 320, y: 150, inputs: ['grid', 'sun'], params: { mode: 'screen', amount: 1 } },
      split: { op: 'rgbsplit', x: 580, y: 150, inputs: ['mix'], binds: { amount: { src: 'drums', amount: 0.03, smooth: 0.3 } } },
      out: { op: 'output', x: 840, y: 150, inputs: ['split'] },
    },
  },
  {
    name: 'Stem bars',
    output: 'out',
    nodes: {
      bars: { op: 'bars', x: 40, y: 60, params: { count: 24, from: 'centre' }, binds: { level: { src: 'level', amount: 1, smooth: 0.4 }, motion: { src: 'drums', amount: 1 } } },
      txt: { op: 'text', x: 40, y: 320, params: { text: 'RELIGHTED', size: 0.16 }, binds: { y: { src: 'lfo.sin4', amount: 0.1, offset: -0.05 } } },
      mix: { op: 'mix', x: 320, y: 180, inputs: ['bars', 'txt'], params: { mode: 'difference', amount: 1 } },
      strobe: { op: 'strobe', x: 580, y: 180, inputs: ['mix'], params: { mode: 'invert' }, binds: { flash: { src: 'barpulse', amount: 0.9, curve: 'sq' } } },
      out: { op: 'output', x: 840, y: 180, inputs: ['strobe'] },
    },
  },
];
