// A small XML reader for fixture files (.qxf, GDTF): elements, attributes and text. No entity beyond
// the five standard ones, no external file is ever read.
const plain = (s) => s.replace(/&(#x?[0-9a-f]+|lt|gt|amp|quot|apos);/gi, (m, e) => {
  const named = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[e.toLowerCase()];
  if (named) return named;
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
});

/** @returns {{tag: string, at: Record<string, string>, kids: any[], text: string}} the root element */
export function readXml(src) {
  const root = { tag: '', at: {}, kids: [], text: '' }; const open = [root];
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<[?!][^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=>/]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  for (let m; (m = re.exec(src));) {
    const top = open.at(-1);
    if (m[1] !== undefined) top.text += m[1];
    else if (m[2]) { if (open.length > 1 && top.tag === m[2]) open.pop(); else throw new Error('This file is damaged'); } else if (m[3]) {
      const el = { tag: m[3], at: {}, kids: [], text: '' };
      for (const a of m[4].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) el.at[a[1]] = plain(a[2] ?? a[3]);
      top.kids.push(el);
      if (!m[5]) { if (open.length > 200) throw new Error('This file is damaged'); open.push(el); }
    } else if (m[6]) top.text += plain(m[6]);
  }
  if (open.length !== 1 || !root.kids.length) throw new Error('This file is damaged');
  return root.kids[0];
}

export const kids = (el, tag) => el?.kids.filter((k) => k.tag === tag) ?? [];
export const kid = (el, tag) => el?.kids.find((k) => k.tag === tag);
export const textOf = (el, tag) => kid(el, tag)?.text.trim() ?? '';
/** Every descendant with this tag. */
export const deep = (el, tag, out = []) => { for (const k of el?.kids ?? []) { if (k.tag === tag) out.push(k); deep(k, tag, out); } return out; };
