// The patch collection: pure helpers shared by the main process and the tests.

/** Names kept as the user writes them (accents, emoji), minus what Windows refuses in a file name. */
export function safeName(s) {
  const n = [...String(s ?? '').normalize('NFC').replace(/[^\p{L}\p{M}\p{N}\p{Extended_Pictographic} _.()&+,'-]/gu, '').trim()].slice(0, 60).join('').replace(/[. ]+$/, '');
  if (!n) return 'Untitled';
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n) || n.toLowerCase() === '_current') return `Patch ${n}`;
  return n;
}

/** `name`, or "name (2)", "name (3)"… when taken (Windows: capitals do not count). */
export function freeName(name, taken) {
  const low = new Set([...taken].map((x) => x.toLowerCase()));
  if (!low.has(name.toLowerCase())) return name;
  const base = name.replace(/ \(\d+\)$/, '');
  for (let i = 2; ; i++) { const n = `${base} (${i})`; if (!low.has(n.toLowerCase())) return n; }
}

export const MEDIA_EXT = /\.(png|jpe?g|webp|gif|mp4|webm|mov|m4v|ogv)$/i;
const mediaNodes = (patch) => Object.values(patch?.nodes ?? {}).filter((n) => (n?.op === 'image' || n?.op === 'video') && typeof n.params?.file === 'string' && n.params.file);

/** The pictures and videos a patch uses. */
export const mediaOf = (patch) => [...new Set(mediaNodes(patch).map((n) => n.params.file))];

/** The same patch with its media files renamed (map: old name -> new name). */
export function renameMedia(patch, map) {
  const p = structuredClone(patch);
  for (const n of mediaNodes(p)) if (map.has(n.params.file)) n.params.file = map.get(n.params.file);
  return p;
}

/** What makes a patch itself, without its name, picture and date. */
export const contentKey = (p) => JSON.stringify([p?.output ?? null, p?.nodes ?? {}, p?.signals ?? []]);

/** Only a patch's own fields (nothing else from a file is kept). */
export const patchFields = (p, name) => ({ v: 1, name, output: typeof p?.output === 'string' ? p.output : null, nodes: p?.nodes && typeof p.nodes === 'object' && !Array.isArray(p.nodes) ? p.nodes : {}, signals: Array.isArray(p?.signals) ? p.signals : [] });

/** A small JPEG made by Relighted, or nothing. */
export const cleanThumb = (t) => (typeof t === 'string' && t.length < 200000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(t) ? t : undefined);
