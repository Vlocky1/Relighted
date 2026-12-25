// Reboxed's icon set (simple geometric SVGs, 16x16 grid, currentColor), with the few Relighted adds.
const svg = (body, vb = 16) => `<svg viewBox="0 0 ${vb} ${vb}" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const ICONS = {
  play: svg('<path d="M5 3.5v9l7-4.5z" fill="currentColor" stroke="none"/>'),
  keyboard: svg('<rect x="1.5" y="4" width="13" height="8" rx="1.5"/><path d="M4 6.5h.01M6.5 6.5h.01M9 6.5h.01M11.5 6.5h.01M4 9.5h8"/>'),
  info: svg('<circle cx="8" cy="8" r="6"/><path d="M8 7.2v4"/><circle cx="8" cy="4.9" r=".8" fill="currentColor" stroke="none"/>'),
  plug: svg('<path d="M6 2v3M10 2v3M4.5 5h7v2.5a3.5 3.5 0 0 1-7 0zM8 11v3"/>'),
  wave: svg('<path d="M1.5 8h1.5M4.5 5v6M7 3v10M9.5 5.5v5M12 7v2M14.5 8h0"/>'),
  palette: svg('<path d="M8 2a6 6 0 1 0 0 12c1 0 1.4-.7 1.1-1.5-.3-.9.2-1.8 1.2-1.8H12a2.2 2.2 0 0 0 2-2.2A6 6 0 0 0 8 2z"/><circle cx="5" cy="7" r=".9" fill="currentColor" stroke="none"/><circle cx="7.5" cy="4.6" r=".9" fill="currentColor" stroke="none"/><circle cx="10.6" cy="5.6" r=".9" fill="currentColor" stroke="none"/>'),
  gear: svg('<path d="M6.69 3.28L6.87 1.40L9.13 1.40L9.31 3.28L10.42 3.74L11.87 2.53L13.47 4.13L12.26 5.58L12.72 6.69L14.60 6.87L14.60 9.13L12.72 9.31L12.26 10.42L13.47 11.87L11.87 13.47L10.42 12.26L9.31 12.72L9.13 14.60L6.87 14.60L6.69 12.72L5.58 12.26L4.13 13.47L2.53 11.87L3.74 10.42L3.28 9.31L1.40 9.13L1.40 6.87L3.28 6.69L3.74 5.58L2.53 4.13L4.13 2.53L5.58 3.74Z" stroke-width="1.3"/><circle cx="8" cy="8" r="2" stroke-width="1.3"/>'),
  trash: svg('<path d="M2.5 4.5h11M6 4.5V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5"/><path d="M4 4.5l.7 8.6a1 1 0 0 0 1 .9h4.6a1 1 0 0 0 1-.9l.7-8.6M6.8 7v4.5M9.2 7v4.5"/>'),
  download: svg('<path d="M8 2v8M4.5 6.5L8 10l3.5-3.5"/><path d="M2.5 11.5v1.5a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-1.5"/>'),
  upload: svg('<path d="M8 10V2M4.5 5.5L8 2l3.5 3.5"/><path d="M2.5 11.5v1.5a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-1.5"/>'),
  paste: svg('<rect x="3" y="2.5" width="10" height="12" rx="1.2"/><path d="M6 2.5V2a.5.5 0 0 1 .5-.5h3a.5.5 0 0 1 .5.5v.5"/><rect x="5.5" y="1.5" width="5" height="2.2" rx=".6" fill="currentColor"/><path d="M5.5 7.5h5M5.5 10h3.5"/>'),
  link: svg('<path d="M6.5 9.5l3-3"/><path d="M7 4.5l1.2-1.2a2.6 2.6 0 0 1 3.7 3.7L10.7 8.2"/><path d="M9 11.5l-1.2 1.2a2.6 2.6 0 0 1-3.7-3.7L5.3 7.8"/>'),
  search: svg('<circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2l3.6 3.6"/>'),
  image: svg('<rect x="2" y="2.5" width="12" height="11" rx="1.2"/><circle cx="5.6" cy="6" r="1.1"/><path d="M2.5 12l3.5-3.5 2.5 2.5 2-2 3 3"/>'),
  copy: svg('<rect x="5.5" y="5.5" width="8.5" height="8.5" rx="1"/><path d="M10.5 5.5V3a1 1 0 0 0-1-1H3a1 1 0 0 0-1 1v6.5a1 1 0 0 0 1 1h2.5"/>'),
  collection: svg('<rect x="2" y="2" width="5" height="5" rx="1"/><rect x="9" y="2" width="5" height="5" rx="1"/><rect x="2" y="9" width="5" height="5" rx="1"/><rect x="9" y="9" width="5" height="5" rx="1" fill="currentColor"/>'),
  midi: svg('<circle cx="8" cy="8" r="6"/><circle cx="5" cy="7" r=".9" fill="currentColor"/><circle cx="8" cy="5" r=".9" fill="currentColor"/><circle cx="11" cy="7" r=".9" fill="currentColor"/><circle cx="6" cy="10" r=".9" fill="currentColor"/><circle cx="10" cy="10" r=".9" fill="currentColor"/>'),
  plus: svg('<path d="M8 3v10M3 8h10"/>'),
  sparkle: svg('<path d="M8 1.5v4M8 10.5v4M1.5 8h4M10.5 8h4M3.5 3.5l2.2 2.2M10.3 10.3l2.2 2.2M12.5 3.5l-2.2 2.2M5.7 10.3l-2.2 2.2"/>'),
  // Relighted's own
  undo: svg('<path d="M5.5 3L2.5 6l3 3"/><path d="M2.5 6h6.8a4 4 0 0 1 0 8H6"/>'),
  redo: svg('<path d="M10.5 3l3 3-3 3"/><path d="M13.5 6H6.7a4 4 0 0 0 0 8H10"/>'),
  screen: svg('<rect x="1.5" y="2.5" width="13" height="8.5" rx="1.2"/><path d="M8 11v2.5M5 13.5h6"/>'),
  spot: svg('<path d="M5.5 2h5l1 4.5h-7z"/><path d="M4.5 9l-2 5M8 9v5M11.5 9l2 5"/>'),
  bolt: svg('<path d="M9 1.5L3.5 9H8l-1 5.5L12.5 7H8z" fill="currentColor" stroke-width="1"/>'),
  film: svg('<rect x="2" y="2.5" width="12" height="11" rx="1.2"/><path d="M5 2.5v11M11 2.5v11M2 6h3M2 10h3M11 6h3M11 10h3"/>'),
  eye: svg('<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="1.9"/>'),
  pencil: svg('<path d="M10.8 2.6l2.6 2.6L6 12.6l-3.4.8.8-3.4z"/>'),
  frame: svg('<path d="M2.5 5.5v-2a1 1 0 0 1 1-1h2M10.5 2.5h2a1 1 0 0 1 1 1v2M13.5 10.5v2a1 1 0 0 1-1 1h-2M5.5 13.5h-2a1 1 0 0 1-1-1v-2"/>'),
  skip: svg('<path d="M1.5 11h3c3 0 2-6 7-6h2.5M11.5 2.5L14 5l-2.5 2.5"/>'),
};

/** <span class="ico"> containing an icon. */
export function icon(name, cls = '') {
  const el = document.createElement('span');
  el.className = `ico${cls ? ` ${cls}` : ''}`;
  el.innerHTML = ICONS[name] ?? '';
  return el;
}
