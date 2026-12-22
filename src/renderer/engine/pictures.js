// The picture maker, a worker of its own next to the engine: it decodes images and draws texts, so that a
// big photo or a long text never costs the show a frame. It answers with plain pixels, bottom row first.
import { cutOf } from '../../shared/place.js';

const FONTS = { sans: 'Inter, Segoe UI, sans-serif', serif: 'Georgia, serif', mono: 'Consolas, monospace', display: 'Impact, Haettenschweiler, sans-serif' };
const MAX_TEXT = 8192; // pixels a side

async function image({ url, fit, w, h, max }) {
  const res = await fetch(url).catch(() => null);
  if (!res?.ok) throw new Error('This picture is not on this computer any more');
  let full;
  try { full = await createImageBitmap(await res.blob(), { premultiplyAlpha: 'none' }); } catch { throw new Error('This picture cannot be read'); }
  const cut = cutOf(fit, full.width, full.height, w, h, max);
  const g = new OffscreenCanvas(cut.tw, cut.th).getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.translate(0, cut.th); g.scale(1, -1);
  g.drawImage(full, cut.x, cut.y, cut.w, cut.h, 0, 0, cut.tw, cut.th);
  full.close();
  return { w: cut.tw, h: cut.th, data: g.getImageData(0, 0, cut.tw, cut.th).data.buffer };
}

let ruler = null;
function text({ text: words, font, px }) {
  const lines = String(words ?? '').split('\n');
  ruler ??= new OffscreenCanvas(8, 8).getContext('2d');
  const style = (g, size) => { g.font = `700 ${size}px ${FONTS[font] ?? FONTS.sans}`; g.textAlign = 'center'; g.textBaseline = 'middle'; };
  const rowOf = (i, size) => (i - (lines.length - 1) / 2) * size * 1.1;
  // the smallest picture that holds it, its middle in the middle
  const measure = (size) => {
    style(ruler, size);
    let side = 1; let tall = 1;
    lines.forEach((l, i) => {
      const m = ruler.measureText(l); const y = rowOf(i, size);
      side = Math.max(side, m.actualBoundingBoxLeft, m.actualBoundingBoxRight);
      tall = Math.max(tall, m.actualBoundingBoxAscent - y, m.actualBoundingBoxDescent + y);
    });
    return { w: 2 * Math.ceil(side + 2), h: 2 * Math.ceil(tall + 2) };
  };
  let size = px; let box = measure(size);
  if (Math.max(box.w, box.h) > MAX_TEXT) { size = Math.max(4, Math.floor(size * (MAX_TEXT - 8) / Math.max(box.w, box.h))); box = measure(size); }
  const w = Math.min(MAX_TEXT, box.w); const h = Math.min(MAX_TEXT, box.h);
  const g = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
  style(g, size); g.fillStyle = '#fff';
  lines.forEach((l, i) => g.fillText(l, w / 2, h / 2 + rowOf(i, size)));
  const rgba = g.getImageData(0, 0, w, h).data;
  const alpha = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let from = ((h - 1 - y) * w) * 4 + 3, to = y * w, x = 0; x < w; x++) alpha[to + x] = rgba[from + x * 4];
  return { w, h, px: size, data: alpha.buffer };
}

// one at a time, and only the last wish for each key (a slider asks for many in a row)
const todo = new Map(); let busy = false;
async function work() {
  if (busy) return;
  busy = true;
  while (todo.size) {
    const [key, job] = todo.entries().next().value; todo.delete(key);
    try {
      const made = job.kind === 'text' ? text(job) : await image(job);
      postMessage({ key, ...made }, [made.data]);
    } catch (err) { postMessage({ key, error: String(err?.message ?? err) }); }
    await new Promise((r) => setTimeout(r));
  }
  busy = false;
}
onmessage = (e) => { todo.set(e.data.key, e.data); work(); };
