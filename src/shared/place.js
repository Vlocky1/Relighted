// Where pictures and texts sit in the frame: plain numbers, shared by the engine, its picture maker and the tests.
// The engine draws a picture with `uv in the picture = uv in the frame × [sx, sy] + [ox, oy]`.

/** A picture of iw × ih in a frame of w × h: 'cover' fills it, 'contain' shows all of it, 'stretch' ignores its shape. */
export function fitOf(mode, iw, ih, w, h) {
  if (mode === 'stretch' || !(iw > 0 && ih > 0 && w > 0 && h > 0)) return [1, 1, 0, 0];
  const r = (mode === 'contain' ? Math.min : Math.max)(w / iw, h / ih);
  const sx = w / (iw * r); const sy = h / (ih * r);
  return [sx, sy, 0.5 - sx / 2, 0.5 - sy / 2];
}

/**
 * The part of a picture worth keeping for a frame, and the size to keep it at: exactly the size it is
 * shown at, or twice that when the picture has it (a knob may zoom in), never more than `max` pixels a side.
 * @returns {{x: number, y: number, w: number, h: number, tw: number, th: number}} the part (picture pixels), its size once kept
 */
export function cutOf(mode, iw, ih, w, h, max = 4096) {
  let cw = iw; let ch = ih; // the part shown
  let fw = w; let fh = h;   // the size it is shown at
  if (mode === 'cover') { const r = Math.max(w / iw, h / ih); cw = Math.min(iw, w / r); ch = Math.min(ih, h / r); }
  else if (mode === 'contain') { const r = Math.min(w / iw, h / ih); fw = iw * r; fh = ih * r; }
  const keep = (part, shown) => (part >= shown * 2 ? shown * 2 : part > shown ? shown : part);
  let tw = keep(cw, fw); let th = keep(ch, fh);
  const k = Math.min(1, max / Math.max(tw, th));
  tw = Math.max(1, Math.round(tw * k)); th = Math.max(1, Math.round(th * k));
  return { x: (iw - cw) / 2, y: (ih - ch) / 2, w: cw, h: ch, tw, th };
}

/** Sizes a text that breathes with the music is drawn at: a few steps, then the graphics card scales it. */
export function textStep(px) { let s = 16; while (s < px) s *= 1.25; return Math.ceil(s); }

/**
 * A text drawn in a tw × th picture with letters of `px` pixels, shown with letters of `size` × the frame's
 * height, its middle at x, y (−1 … 1). `still`: nothing moves it, it is put on whole pixels (sharper).
 */
export function textPlace({ size, x = 0, y = 0 }, tw, th, px, w, h, still = false) {
  const k = (size * h) / px;
  const sx = w / (tw * k); const sy = h / (th * k);
  let cx = (0.5 + x / 2) * w; let cy = (0.5 + y / 2) * h;
  if (still) { cx = Math.round(cx); cy = Math.round(cy); }
  return [sx, sy, 0.5 - (cx / w) * sx, 0.5 - (cy / h) * sy];
}
