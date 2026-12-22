// Operator catalogue: every visual node is a fragment shader (GLSL ES 3.00) that draws one image.
// The engine wraps `frag` with HEADER: it defines `vec4 fx(vec2 uv)` and can use
//   uRes (px), uTime (s), uIn0..uIn3 (input images), uPrev (its own last frame), tex(i, uv),
//   p_<param> uniforms (float; color = vec3; choice = float index), and the helpers below.
// Inputs not wired read as transparent black.
// Signal nodes (numbers, not images) come from ./sigops.js and are merged in at the end (kind 'signal').
import { SIGOPS } from './sigops.js';

export const HEADER = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform vec2 uRes;
uniform float uTime;
uniform sampler2D uIn0, uIn1, uIn2, uIn3, uPrev;
uniform float uHas0, uHas1, uHas2, uHas3;
#define PI 3.14159265
#define TAU 6.2831853
vec4 tex(int i, vec2 uv) {
  if (i == 0) return uHas0 > 0.5 ? texture(uIn0, uv) : vec4(0.0);
  if (i == 1) return uHas1 > 0.5 ? texture(uIn1, uv) : vec4(0.0);
  if (i == 2) return uHas2 > 0.5 ? texture(uIn2, uv) : vec4(0.0);
  return uHas3 > 0.5 ? texture(uIn3, uv) : vec4(0.0);
}
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p, int oct) { float a = 0.5, s = 0.0; for (int i = 0; i < 8; i++) { if (i >= oct) break; s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
vec3 hsv(vec3 c) { vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0); return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y); }
vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y); return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + 1e-10)), d / (q.x + 1e-10), q.x);
}
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
vec2 aspect(vec2 uv) { return (uv - 0.5) * vec2(uRes.x / uRes.y, 1.0); }
float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
`;

/** Nodes that show a picture (text, image, video, camera): `src(uv)` is that picture, placed in the frame by the engine. */
const SOURCE_HEADER = `uniform vec4 uFit;
vec4 src(vec2 uv) {
  vec2 q = uv * uFit.xy + uFit.zw;
  if (q.x < -1e-4 || q.y < -1e-4 || q.x > 1.0001 || q.y > 1.0001) return vec4(0.0);
  return texture(uIn3, q);
}`;

const f = (id, label, min, max, def, extra = {}) => ({ id, label, type: 'float', min, max, default: def, ...extra });
const color = (id, label, def) => ({ id, label, type: 'color', default: def });
const choice = (id, label, options, def = options[0]) => ({ id, label, type: 'choice', options, default: def });

export const OPS = {
  // ------------------------------------------------------------------ generators
  solid: { label: 'Solid', group: 'Make', inputs: 0, params: [color('color', 'Colour', [1, 1, 1]), f('alpha', 'Opacity', 0, 1, 1)],
    frag: 'vec4 fx(vec2 uv) { return vec4(p_color * p_alpha, p_alpha); }' },
  gradient: { label: 'Gradient', group: 'Make', inputs: 0,
    params: [color('a', 'Colour A', [0.05, 0.0, 0.2]), color('b', 'Colour B', [1.0, 0.2, 0.6]), f('angle', 'Angle', 0, 360, 90), f('shift', 'Shift', -1, 1, 0), choice('kind', 'Kind', ['linear', 'radial'])],
    frag: `vec4 fx(vec2 uv) {
  vec2 q = aspect(uv); float t;
  if (p_kind < 0.5) { vec2 d = vec2(cos(radians(p_angle)), sin(radians(p_angle))); t = dot(q, d) + 0.5; }
  else t = length(q) * 1.4;
  t = fract(clamp(t + p_shift, -4.0, 4.0) * 0.999);
  return vec4(mix(p_a, p_b, smoothstep(0.0, 1.0, t)), 1.0);
}` },
  noise: { label: 'Noise', group: 'Make', inputs: 0,
    params: [f('scale', 'Scale', 0.5, 30, 4), f('speed', 'Speed', 0, 3, 0.3), { id: 'detail', label: 'Detail', type: 'int', min: 1, max: 8, default: 4 }, f('contrast', 'Contrast', 0.2, 4, 1.2), color('a', 'Dark', [0, 0, 0]), color('b', 'Light', [1, 1, 1])],
    frag: `vec4 fx(vec2 uv) {
  vec2 q = aspect(uv) * p_scale;
  float n = fbm(q + vec2(uTime * p_speed, -uTime * p_speed * 0.7), int(p_detail));
  n = clamp((n - 0.5) * p_contrast + 0.5, 0.0, 1.0);
  return vec4(mix(p_a, p_b, n), 1.0);
}` },
  plasma: { label: 'Plasma', group: 'Make', inputs: 0,
    params: [f('scale', 'Scale', 0.5, 20, 3), f('speed', 'Speed', 0, 4, 0.6), f('hue', 'Hue', 0, 1, 0.6), f('spread', 'Colour spread', 0, 1, 0.35), f('sat', 'Saturation', 0, 1, 0.85), f('bright', 'Brightness', 0, 2, 1)],
    frag: `vec4 fx(vec2 uv) {
  vec2 q = aspect(uv) * p_scale; float t = uTime * p_speed;
  float v = sin(q.x + t) + sin(q.y * 1.3 - t * 0.8) + sin((q.x + q.y) * 0.7 + t * 1.3) + sin(length(q) * 1.5 - t);
  v = v * 0.125 + 0.5;
  return vec4(hsv(vec3(fract(p_hue + v * p_spread), p_sat, p_bright * (0.55 + 0.45 * sin(v * TAU * 2.0)))), 1.0);
}` },
  shape: { label: 'Shape', group: 'Make', inputs: 0,
    params: [choice('shape', 'Shape', ['circle', 'ring', 'polygon', 'star', 'square', 'line']), f('size', 'Size', 0, 1.5, 0.3), { id: 'sides', label: 'Sides', type: 'int', min: 3, max: 12, default: 6 },
      f('thick', 'Thickness', 0.002, 0.5, 0.04), f('rotate', 'Rotate', -360, 360, 0), f('soft', 'Softness', 0, 0.3, 0.01), f('x', 'X', -1, 1, 0), f('y', 'Y', -1, 1, 0), color('color', 'Colour', [1, 1, 1]), f('glow', 'Glow', 0, 1, 0.2)],
    frag: `float sdPoly(vec2 p, float r, float n) { float a = atan(p.x, p.y) + PI; float s = TAU / n; return cos(floor(0.5 + a / s) * s - a) * length(p) - r * cos(PI / n); }
vec4 fx(vec2 uv) {
  vec2 p = rot(radians(p_rotate)) * (aspect(uv) - vec2(p_x, p_y) * 0.5);
  float d; float k = p_shape;
  if (k < 0.5) d = length(p) - p_size;
  else if (k < 1.5) d = abs(length(p) - p_size) - p_thick;
  else if (k < 2.5) d = sdPoly(p, p_size, p_sides);
  else if (k < 3.5) { float a = atan(p.y, p.x); float r = p_size * (0.6 + 0.4 * cos(a * p_sides)); d = length(p) - r; }
  else if (k < 4.5) { vec2 q = abs(p) - vec2(p_size); d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0); }
  else d = max(abs(p.y) - p_thick, abs(p.x) - p_size);
  float a = 1.0 - smoothstep(-p_soft - 0.002, p_soft + 0.002, d);
  a = max(a, p_glow * exp(-max(d, 0.0) * 14.0));
  return vec4(p_color * a, a);
}` },
  tunnel: { label: 'Tunnel', group: 'Make', inputs: 1,
    params: [f('speed', 'Speed', -4, 4, 0.8), f('twist', 'Twist', -3, 3, 0.4), f('rings', 'Rings', 1, 40, 10), f('glow', 'Glow', 0, 2, 0.8), color('color', 'Colour', [0.2, 0.7, 1]), f('useIn', 'Wrap the input', 0, 1, 0)],
    frag: `vec4 fx(vec2 uv) {
  vec2 p = aspect(uv); float r = length(p) + 1e-4; float a = atan(p.y, p.x) / TAU;
  float z = 0.35 / r + uTime * p_speed; vec2 tuv = vec2(a + z * p_twist * 0.1, z);
  float rings = pow(abs(sin(z * p_rings * 0.5)), 12.0);
  vec3 c = p_color * rings * p_glow + p_color * 0.15 * (1.0 - r);
  if (p_useIn > 0.0) c = mix(c, tex(0, fract(tuv)).rgb, p_useIn);
  c *= smoothstep(0.0, 0.25, r);
  return vec4(c, 1.0);
}` },
  grid: { label: 'Grid floor', group: 'Make', inputs: 0,
    params: [f('lines', 'Lines', 2, 60, 16), f('thick', 'Thickness', 0.005, 0.2, 0.03), f('speed', 'Speed', -3, 3, 0.5), f('horizon', 'Horizon', 0, 1, 0.55), color('color', 'Colour', [1, 0.1, 0.8]), f('glow', 'Glow', 0, 2, 1)],
    frag: `vec4 fx(vec2 uv) {
  float h = p_horizon; if (uv.y > h) return vec4(p_color * p_glow * 0.25 * exp(-(uv.y - h) * 12.0), 1.0);
  float y = h - uv.y + 1e-3; float z = 1.0 / y; float x = (uv.x - 0.5) * z;
  vec2 g = vec2(x, z + uTime * p_speed) * p_lines * 0.1;
  vec2 w = abs(fract(g) - 0.5); float l = 1.0 - smoothstep(0.0, p_thick * z * 0.6, min(w.x, w.y));
  float fade = smoothstep(0.0, 0.3, y);
  return vec4(p_color * l * p_glow * fade, 1.0);
}` },
  stars: { label: 'Stars', group: 'Make', inputs: 0,
    params: [f('density', 'Density', 0.05, 1, 0.4), f('speed', 'Speed', -4, 4, 1), f('size', 'Size', 0.2, 3, 1), f('twinkle', 'Twinkle', 0, 1, 0.5), color('color', 'Colour', [1, 1, 1])],
    frag: `vec4 fx(vec2 uv) {
  vec2 p = aspect(uv); vec3 c = vec3(0.0);
  for (int l = 0; l < 4; l++) {
    float depth = fract(float(l) * 0.25 + uTime * p_speed * 0.05);
    float sc = mix(18.0, 1.5, depth); vec2 q = p * sc + float(l) * 7.3; vec2 id = floor(q);
    float h = hash(id); if (h > p_density) continue;
    vec2 cen = id + 0.5 + 0.35 * vec2(hash(id + 3.1) - 0.5, hash(id + 5.7) - 0.5);
    float d = length(q - cen); float tw = 1.0 - p_twinkle * 0.5 * (1.0 + sin(uTime * 6.0 + h * 40.0));
    c += p_color * smoothstep(0.08 * p_size, 0.0, d) * depth * tw;
  }
  return vec4(c, 1.0);
}` },
  bars: { label: 'Bars', group: 'Make', inputs: 0,
    params: [{ id: 'count', label: 'Bars', type: 'int', min: 2, max: 64, default: 16 }, f('level', 'Height', 0, 1, 0.6), f('motion', 'Motion', 0, 1, 0.6), f('gap', 'Gap', 0, 0.9, 0.3), color('a', 'Bottom', [0, 1, 0.6]), color('b', 'Top', [1, 0.2, 0.3]), choice('from', 'From', ['bottom', 'centre'])],
    frag: `vec4 fx(vec2 uv) {
  float n = p_count; float i = floor(uv.x * n); float fx0 = fract(uv.x * n);
  if (fx0 < p_gap * 0.5 || fx0 > 1.0 - p_gap * 0.5) return vec4(0.0, 0.0, 0.0, 1.0);
  float h = p_level * mix(1.0, 0.35 + 0.65 * vnoise(vec2(i * 1.7, uTime * 3.0)), p_motion);
  float y = p_from < 0.5 ? uv.y : abs(uv.y - 0.5) * 2.0;
  float on = step(y, h);
  return vec4(mix(p_a, p_b, y) * on, 1.0);
}` },
  text: { label: 'Text', group: 'Make', inputs: 0, source: 'text',
    params: [{ id: 'text', label: 'Text', type: 'text', default: 'RELIGHTED' }, f('size', 'Size', 0.05, 1, 0.22), choice('font', 'Font', ['sans', 'serif', 'mono', 'display']), color('color', 'Colour', [1, 1, 1]), f('x', 'X', -1, 1, 0), f('y', 'Y', -1, 1, 0)],
    frag: 'vec4 fx(vec2 uv) { float a = src(uv).r; return vec4(p_color * a, a); }' },
  image: { label: 'Image', group: 'Make', inputs: 0, source: 'image',
    params: [{ id: 'file', label: 'Image', type: 'text', default: '' }, choice('fit', 'Fit', ['cover', 'contain', 'stretch']), f('zoom', 'Zoom', 0.1, 4, 1)],
    frag: `vec4 fx(vec2 uv) {
  vec2 q = (uv - 0.5) / p_zoom + 0.5;
  if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) return vec4(0.0);
  return src(q);
}` },
  pattern: { label: 'Pattern', group: 'Make', inputs: 0,
    params: [choice('kind', 'Pattern', ['stripes', 'checker', 'dots', 'zigzag']), f('scale', 'Scale', 1, 60, 10), f('angle', 'Angle', -180, 180, 0), f('speed', 'Speed', -4, 4, 0.3), f('width', 'Width', 0.02, 0.98, 0.5), f('soft', 'Softness', 0, 0.5, 0.02), color('a', 'Colour A', [0, 0, 0]), color('b', 'Colour B', [1, 1, 1])],
    frag: `vec4 fx(vec2 uv) {
  vec2 q = rot(radians(p_angle)) * aspect(uv) * p_scale; q.x += uTime * p_speed; float k = p_kind; float v;
  if (k < 0.5) v = fract(q.x);
  else if (k < 1.5) { vec2 c = floor(q); v = mod(c.x + c.y, 2.0) < 1.0 ? 0.25 : 0.75; }
  else if (k < 2.5) v = length(fract(q) - 0.5) * 1.4;
  else v = fract(q.x + abs(fract(q.y) - 0.5));
  float m = smoothstep(p_width - p_soft - 1e-3, p_width + p_soft + 1e-3, v);
  if (k > 0.5 && k < 1.5) m = step(0.5, v);
  return vec4(mix(p_b, p_a, m), 1.0);
}` },
  waves: { label: 'Waves', group: 'Make', inputs: 0,
    params: [choice('kind', 'Kind', ['rings', 'lines', 'scope']), f('freq', 'Frequency', 1, 60, 12), f('speed', 'Speed', -6, 6, 1.5), f('amp', 'Amplitude', 0, 1, 0.3), f('thick', 'Thickness', 0.002, 0.2, 0.02), { id: 'count', label: 'Lines', type: 'int', min: 1, max: 12, default: 3 }, color('color', 'Colour', [0.3, 0.8, 1]), f('glow', 'Glow', 0, 2, 0.8)],
    frag: `vec4 fx(vec2 uv) {
  vec2 p = aspect(uv); float k = p_kind; float a = 0.0;
  if (k < 0.5) { float w = sin(length(p) * p_freq - uTime * p_speed); a = smoothstep(1.0 - p_thick * 20.0, 1.0, w * 0.5 + 0.5); }
  else if (k < 1.5) { float w = sin(p.y * p_freq + sin(p.x * 3.0 + uTime * p_speed) * p_amp * 6.0); a = smoothstep(1.0 - p_thick * 20.0, 1.0, w * 0.5 + 0.5); }
  else {
    for (int i = 0; i < 12; i++) {
      if (i >= int(p_count)) break;
      float fi = float(i);
      float y = sin(p.x * p_freq * (1.0 + fi * 0.37) + uTime * p_speed * (1.0 + fi * 0.21) + fi) * p_amp * 0.5;
      a = max(a, smoothstep(p_thick, 0.0, abs(p.y - y)));
    }
  }
  vec3 c = p_color * a * (0.4 + p_glow);
  return vec4(c, 1.0);
}` },
  cells: { label: 'Cells', group: 'Make', inputs: 0,
    params: [f('scale', 'Scale', 1, 30, 6), f('speed', 'Speed', 0, 3, 0.4), choice('look', 'Look', ['distance', 'edges', 'flat colours']), f('hue', 'Hue', 0, 1, 0.55), f('spread', 'Colour spread', 0, 1, 0.3), f('bright', 'Brightness', 0, 2, 1)],
    frag: `vec4 fx(vec2 uv) {
  vec2 q = aspect(uv) * p_scale; vec2 i = floor(q); vec2 fq = fract(q);
  float d1 = 9.0, d2 = 9.0; vec2 best = vec2(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(float(x), float(y)); vec2 id = i + g;
    vec2 o = 0.5 + 0.45 * sin(uTime * p_speed + TAU * vec2(hash(id), hash(id + 7.7)));
    float d = length(g + o - fq);
    if (d < d1) { d2 = d1; d1 = d; best = id; } else if (d < d2) d2 = d;
  }
  float k = p_look; vec3 c;
  if (k < 0.5) c = vec3(1.0 - d1);
  else if (k < 1.5) c = vec3(1.0 - smoothstep(0.0, 0.08, d2 - d1));
  else c = hsv(vec3(fract(p_hue + hash(best) * p_spread), 0.75, 1.0));
  if (k < 1.5) c *= hsv(vec3(p_hue, 0.5, 1.0));
  return vec4(c * p_bright, 1.0);
}` },
  sparks: { label: 'Sparks', group: 'Make', inputs: 0,
    binds: { burst: { src: 'pulse', amount: 0.8, offset: 0, smooth: 0, curve: 'lin' } },
    params: [f('burst', 'Burst (link to pulse)', 0, 1, 0.2), { id: 'count', label: 'Sparks', type: 'int', min: 8, max: 64, default: 40 }, f('speed', 'Speed', 0, 3, 1), f('size', 'Size', 0.2, 4, 1), f('spin', 'Spin', -2, 2, 0.2), color('color', 'Colour', [1, 0.6, 0.2])],
    frag: `vec4 fx(vec2 uv) {
  vec2 p = aspect(uv); vec3 c = vec3(0.0);
  for (int i = 0; i < 64; i++) {
    if (i >= int(p_count)) break;
    float fi = float(i); float h = hash(vec2(fi, 3.7));
    float life = fract(uTime * p_speed * (0.25 + 0.5 * h) + hash(vec2(fi, 9.1)));
    float a = TAU * hash(vec2(fi, 1.3)) + uTime * p_spin;
    vec2 pos = vec2(cos(a), sin(a)) * life * (0.25 + 0.75 * p_burst);
    float d = length(p - pos);
    float r = 0.014 * p_size; float glow = r / (d + r);
    c += p_color * (smoothstep(r, 0.0, d) + 0.35 * glow * glow) * (1.0 - life) * (0.3 + p_burst);
  }
  return vec4(c, 1.0);
}` },
  video: { label: 'Video', group: 'Make', inputs: 0, source: 'video',
    params: [{ id: 'file', label: 'Video', type: 'text', default: '' }, choice('fit', 'Fit', ['cover', 'contain', 'stretch']), f('speed', 'Speed', 0, 4, 1), f('zoom', 'Zoom', 0.1, 4, 1)],
    frag: `vec4 fx(vec2 uv) {
  vec2 q = (uv - 0.5) / p_zoom + 0.5;
  if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) return vec4(0.0);
  return src(q);
}` },
  camera: { label: 'Camera', group: 'Make', inputs: 0, source: 'camera',
    params: [{ id: 'device', label: 'Camera', type: 'text', default: '' }, choice('fit', 'Fit', ['cover', 'contain', 'stretch']), f('mirror', 'Mirror', 0, 1, 1)],
    frag: `vec4 fx(vec2 uv) { vec2 q = uv; if (p_mirror > 0.5) q.x = 1.0 - q.x; return src(q); }` },
  shader: { label: 'Shader (code)', group: 'Make', inputs: 2, custom: true,
    params: [f('a', 'A', 0, 1, 0.5), f('b', 'B', 0, 1, 0.5), f('c', 'C', 0, 1, 0.5), f('d', 'D', 0, 1, 0.5), color('color', 'Colour', [0.3, 0.6, 1])],
    template: `// p_a … p_d and p_color are the knobs; tex(0, uv) / tex(1, uv) the inputs.
vec4 fx(vec2 uv) {
  vec2 p = aspect(uv);
  float r = length(p);
  float w = sin(r * (10.0 + 30.0 * p_a) - uTime * (1.0 + 4.0 * p_b));
  vec3 c = p_color * smoothstep(0.0, 1.0, w) * (1.0 - r * p_c);
  return vec4(c + tex(0, uv).rgb * p_d, 1.0);
}`, frag: '' },

  // ------------------------------------------------------------------ effects (one input)
  transform: { label: 'Transform', group: 'Change', inputs: 1,
    params: [f('x', 'X', -2, 2, 0), f('y', 'Y', -2, 2, 0), f('zoom', 'Zoom', 0.05, 8, 1), f('rotate', 'Rotate', -720, 720, 0), choice('edge', 'Edges', ['clear', 'repeat', 'mirror'])],
    frag: `vec4 fx(vec2 uv) {
  vec2 p = rot(-radians(p_rotate)) * (aspect(uv) - vec2(p_x, p_y) * 0.5) / p_zoom;
  vec2 q = p / vec2(uRes.x / uRes.y, 1.0) + 0.5;
  if (p_edge < 0.5) { if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) return vec4(0.0); }
  else if (p_edge < 1.5) q = fract(q);
  else q = 1.0 - abs(1.0 - mod(q, 2.0));
  return tex(0, q);
}` },
  feedback: { label: 'Feedback', group: 'Change', inputs: 1, usesPrev: true,
    params: [f('amount', 'Trail', 0, 0.99, 0.85), f('zoom', 'Zoom', 0.9, 1.1, 1.01), f('rotate', 'Rotate', -10, 10, 0.5), f('hue', 'Hue drift', -0.1, 0.1, 0.01), f('x', 'Drift X', -0.02, 0.02, 0), f('y', 'Drift Y', -0.02, 0.02, 0), choice('mode', 'Blend', ['over', 'add', 'max'])],
    frag: `vec4 fx(vec2 uv) {
  vec2 p = rot(-radians(p_rotate)) * (aspect(uv) / p_zoom) - vec2(p_x, p_y);
  vec2 q = p / vec2(uRes.x / uRes.y, 1.0) + 0.5;
  vec4 prev = texture(uPrev, q) * p_amount;
  if (p_hue != 0.0) { vec3 h = rgb2hsv(prev.rgb); h.x = fract(h.x + p_hue); prev.rgb = hsv(h); }
  vec4 cur = tex(0, uv);
  if (p_mode < 0.5) return vec4(mix(prev.rgb, cur.rgb, cur.a), max(prev.a, cur.a));
  if (p_mode < 1.5) return min(prev + cur, vec4(1.0));
  return max(prev, cur);
}` },
  blur: { label: 'Blur', group: 'Change', inputs: 1, params: [f('radius', 'Radius', 0, 40, 6), choice('dir', 'Direction', ['both', 'horizontal', 'vertical', 'zoom'])],
    frag: `vec4 fx(vec2 uv) {
  vec4 s = vec4(0.0); float w = 0.0; vec2 px = 1.0 / uRes;
  if (p_dir < 0.5) {
    for (int i = -4; i <= 4; i++) for (int j = -4; j <= 4; j++) {
      vec2 o = vec2(float(i), float(j)) / 4.0; float k = exp(-dot(o, o) * 2.0);
      s += tex(0, uv + o * p_radius * px) * k; w += k;
    }
  } else {
    for (int i = -12; i <= 12; i++) {
      float t = float(i) / 12.0; float k = exp(-t * t * 2.0);
      vec2 d = p_dir < 1.5 ? vec2(t * p_radius * px.x, 0.0) : p_dir < 2.5 ? vec2(0.0, t * p_radius * px.y) : (uv - 0.5) * (t * 0.5 + 0.5) * p_radius * 0.01;
      s += tex(0, uv + d) * k; w += k;
    }
  }
  return s / w;
}` },
  kaleido: { label: 'Kaleidoscope', group: 'Change', inputs: 1, params: [{ id: 'segments', label: 'Segments', type: 'int', min: 2, max: 24, default: 6 }, f('rotate', 'Rotate', -360, 360, 0), f('zoom', 'Zoom', 0.2, 4, 1), f('spin', 'Spin', -2, 2, 0.1)],
    frag: `vec4 fx(vec2 uv) {
  vec2 p = aspect(uv) / p_zoom; float r = length(p); float a = atan(p.y, p.x) + radians(p_rotate) + uTime * p_spin;
  float s = TAU / p_segments; a = mod(a, s); a = abs(a - s * 0.5);
  vec2 q = vec2(cos(a), sin(a)) * r; q = q / vec2(uRes.x / uRes.y, 1.0) + 0.5;
  return tex(0, 1.0 - abs(1.0 - mod(q, 2.0)));
}` },
  mirror: { label: 'Mirror', group: 'Change', inputs: 1, params: [choice('mode', 'Mirror', ['left → right', 'right → left', 'top → bottom', 'bottom → top', 'four'])],
    frag: `vec4 fx(vec2 uv) {
  vec2 q = uv; float m = p_mode;
  if (m < 0.5) q.x = q.x > 0.5 ? 1.0 - q.x : q.x; else if (m < 1.5) q.x = q.x < 0.5 ? 1.0 - q.x : q.x;
  else if (m < 2.5) q.y = q.y < 0.5 ? 1.0 - q.y : q.y; else if (m < 3.5) q.y = q.y > 0.5 ? 1.0 - q.y : q.y;
  else q = 0.5 - abs(q - 0.5);
  return tex(0, q);
}` },
  colour: { label: 'Colour', group: 'Change', inputs: 1,
    params: [f('hue', 'Hue', -1, 1, 0), f('sat', 'Saturation', 0, 3, 1), f('bright', 'Brightness', 0, 4, 1), f('contrast', 'Contrast', 0, 4, 1), f('gamma', 'Gamma', 0.2, 3, 1), f('invert', 'Invert', 0, 1, 0), color('tint', 'Tint', [1, 1, 1])],
    frag: `vec4 fx(vec2 uv) {
  vec4 c = tex(0, uv); vec3 h = rgb2hsv(c.rgb); h.x = fract(h.x + p_hue); h.y = clamp(h.y * p_sat, 0.0, 1.0);
  vec3 r = hsv(h) * p_bright; r = (r - 0.5) * p_contrast + 0.5; r = pow(max(r, 0.0), vec3(1.0 / p_gamma));
  r = mix(r, 1.0 - r, p_invert) * p_tint;
  return vec4(clamp(r, 0.0, 1.0), c.a);
}` },
  pixelate: { label: 'Pixelate', group: 'Change', inputs: 1, params: [f('size', 'Pixel size', 1, 120, 12), f('round', 'Round dots', 0, 1, 0)],
    frag: `vec4 fx(vec2 uv) {
  vec2 cell = vec2(p_size) / uRes; vec2 c = (floor(uv / cell) + 0.5) * cell; vec4 col = tex(0, c);
  if (p_round > 0.0) { float d = length((uv - c) / cell); col *= mix(1.0, 1.0 - smoothstep(0.4, 0.5, d), p_round); }
  return col;
}` },
  rgbsplit: { label: 'RGB split', group: 'Change', inputs: 1, params: [f('amount', 'Amount', 0, 0.1, 0.01), f('angle', 'Angle', 0, 360, 0), f('radial', 'From the centre', 0, 1, 0)],
    frag: `vec4 fx(vec2 uv) {
  vec2 d = vec2(cos(radians(p_angle)), sin(radians(p_angle))) * p_amount; d = mix(d, (uv - 0.5) * p_amount * 4.0, p_radial);
  vec4 g = tex(0, uv); return vec4(tex(0, uv + d).r, g.g, tex(0, uv - d).b, g.a);
}` },
  edges: { label: 'Edges', group: 'Change', inputs: 1, params: [f('strength', 'Strength', 0, 8, 2), f('keep', 'Keep image', 0, 1, 0), color('color', 'Colour', [1, 1, 1])],
    frag: `vec4 fx(vec2 uv) {
  vec2 px = 1.0 / uRes; float tl = luma(tex(0, uv + px * vec2(-1, 1)).rgb), t = luma(tex(0, uv + px * vec2(0, 1)).rgb), tr = luma(tex(0, uv + px * vec2(1, 1)).rgb);
  float l = luma(tex(0, uv + px * vec2(-1, 0)).rgb), r = luma(tex(0, uv + px * vec2(1, 0)).rgb);
  float bl = luma(tex(0, uv + px * vec2(-1, -1)).rgb), b = luma(tex(0, uv + px * vec2(0, -1)).rgb), br = luma(tex(0, uv + px * vec2(1, -1)).rgb);
  float gx = tr + 2.0 * r + br - tl - 2.0 * l - bl, gy = tl + 2.0 * t + tr - bl - 2.0 * b - br;
  float e = clamp(length(vec2(gx, gy)) * p_strength, 0.0, 1.0);
  return vec4(p_color * e + tex(0, uv).rgb * p_keep, 1.0);
}` },
  warp: { label: 'Warp', group: 'Change', inputs: 1, params: [f('amount', 'Amount', 0, 0.3, 0.04), f('scale', 'Scale', 0.5, 20, 4), f('speed', 'Speed', 0, 4, 0.5)],
    frag: `vec4 fx(vec2 uv) {
  vec2 n = vec2(fbm(uv * p_scale + uTime * p_speed, 3), fbm(uv * p_scale - uTime * p_speed + 9.1, 3)) - 0.5;
  return tex(0, uv + n * p_amount);
}` },
  glitch: { label: 'Glitch', group: 'Change', inputs: 1, params: [f('amount', 'Amount', 0, 1, 0.3), f('rate', 'Changes / s', 0, 30, 8), f('blocks', 'Blocks', 2, 60, 18)],
    frag: `vec4 fx(vec2 uv) {
  float t = floor(uTime * p_rate); float row = floor(uv.y * p_blocks);
  float h = hash(vec2(row, t)); vec2 q = uv;
  if (h < p_amount) q.x += (hash(vec2(t, row + 3.0)) - 0.5) * 0.3 * p_amount;
  vec4 c = tex(0, q);
  if (hash(vec2(t * 1.3, row)) < p_amount * 0.3) c.rgb = c.gbr;
  return c;
}` },
  strobe: { label: 'Strobe', group: 'Change', inputs: 1, params: [f('flash', 'Flash', 0, 1, 0), color('color', 'Colour', [1, 1, 1]), choice('mode', 'Mode', ['flash colour', 'black out', 'invert'])],
    frag: `vec4 fx(vec2 uv) {
  vec4 c = tex(0, uv); float k = clamp(p_flash, 0.0, 1.0);
  if (p_mode < 0.5) return vec4(mix(c.rgb, p_color, k), max(c.a, k));
  if (p_mode < 1.5) return vec4(c.rgb * (1.0 - k), c.a);
  return vec4(mix(c.rgb, 1.0 - c.rgb, k), c.a);
}` },
  posterize: { label: 'Posterize', group: 'Change', inputs: 1, params: [f('levels', 'Levels', 2, 16, 4), f('dither', 'Dither', 0, 1, 0)],
    frag: `vec4 fx(vec2 uv) { vec4 c = tex(0, uv); float d = (hash(uv * uRes) - 0.5) * p_dither / p_levels; return vec4(floor((c.rgb + d) * p_levels + 0.5) / p_levels, c.a); }` },
  vignette: { label: 'Vignette', group: 'Change', inputs: 1, params: [f('amount', 'Amount', 0, 2, 0.8), f('size', 'Size', 0.1, 1.5, 0.75)],
    frag: `vec4 fx(vec2 uv) { vec4 c = tex(0, uv); float d = length(aspect(uv)); return vec4(c.rgb * (1.0 - p_amount * smoothstep(p_size * 0.5, p_size, d)), c.a); }` },

  level: { label: 'Level', group: 'Change', inputs: 1,
    params: [f('opacity', 'Opacity', 0, 1, 1), f('bright', 'Brightness', 0, 4, 1), f('contrast', 'Contrast', 0, 4, 1), f('gamma', 'Gamma', 0.2, 3, 1), f('black', 'Black level', 0, 0.9, 0), f('white', 'White level', 0.1, 1, 1)],
    frag: `vec4 fx(vec2 uv) {
  vec4 c = tex(0, uv); vec3 r = clamp((c.rgb - p_black) / max(p_white - p_black, 1e-3), 0.0, 1.0);
  r = (r * p_bright - 0.5) * p_contrast + 0.5; r = pow(max(r, 0.0), vec3(1.0 / p_gamma));
  return vec4(clamp(r, 0.0, 1.0) * p_opacity, c.a * p_opacity);
}` },
  threshold: { label: 'Threshold', group: 'Change', inputs: 1,
    params: [f('level', 'Level', 0, 1, 0.35), f('soft', 'Softness', 0, 0.5, 0.05), color('a', 'Below', [0, 0, 0]), color('b', 'Above', [1, 1, 1]), f('keep', 'Keep colours', 0, 1, 0)],
    frag: `vec4 fx(vec2 uv) {
  vec4 c = tex(0, uv); float m = smoothstep(p_level - p_soft - 1e-3, p_level + p_soft + 1e-3, luma(c.rgb));
  return vec4(mix(mix(p_a, p_b, m), c.rgb * m, p_keep), 1.0);
}` },
  key: { label: 'Key (chroma / luma)', group: 'Change', inputs: 1,
    params: [choice('mode', 'Key out', ['colour', 'dark', 'bright']), color('color', 'Colour', [0, 1, 0]), f('tolerance', 'Tolerance', 0, 1, 0.3), f('soft', 'Softness', 0, 0.5, 0.1), f('invert', 'Invert', 0, 1, 0)],
    frag: `vec4 fx(vec2 uv) {
  vec4 c = tex(0, uv); float d;
  if (p_mode < 0.5) d = length(c.rgb - p_color) / 1.732; else if (p_mode < 1.5) d = luma(c.rgb); else d = 1.0 - luma(c.rgb);
  float a = smoothstep(p_tolerance, p_tolerance + p_soft + 1e-3, d); a = mix(a, 1.0 - a, p_invert);
  return vec4(c.rgb * a, c.a * a);
}` },
  tile: { label: 'Tile / flip', group: 'Change', inputs: 1,
    params: [{ id: 'nx', label: 'Across', type: 'int', min: 1, max: 16, default: 2 }, { id: 'ny', label: 'Down', type: 'int', min: 1, max: 16, default: 2 }, choice('flip', 'Flip', ['none', 'mirror tiles', 'horizontal', 'vertical', 'both']), f('scroll', 'Scroll', -2, 2, 0)],
    frag: `vec4 fx(vec2 uv) {
  vec2 q = uv * vec2(p_nx, p_ny); q.x += uTime * p_scroll; vec2 cell = floor(q); q = fract(q); float k = p_flip;
  if (k > 0.5 && k < 1.5) { if (mod(cell.x, 2.0) > 0.5) q.x = 1.0 - q.x; if (mod(cell.y, 2.0) > 0.5) q.y = 1.0 - q.y; }
  if (k > 1.5 && k < 2.5 || k > 3.5) q.x = 1.0 - q.x;
  if (k > 2.5) q.y = 1.0 - q.y;
  return tex(0, q);
}` },
  crop: { label: 'Crop', group: 'Change', inputs: 1,
    params: [f('left', 'Left', 0, 1, 0), f('right', 'Right', 0, 1, 1), f('bottom', 'Bottom', 0, 1, 0), f('top', 'Top', 0, 1, 1), choice('fill', 'Then', ['keep in place', 'stretch to fill'])],
    frag: `vec4 fx(vec2 uv) {
  vec2 lo = vec2(min(p_left, p_right), min(p_bottom, p_top)), hi = vec2(max(p_left, p_right), max(p_bottom, p_top));
  if (p_fill > 0.5) return tex(0, mix(lo, hi, uv));
  if (uv.x < lo.x || uv.y < lo.y || uv.x > hi.x || uv.y > hi.y) return vec4(0.0);
  return tex(0, uv);
}` },
  bloom: { label: 'Bloom / glow', group: 'Change', inputs: 1,
    params: [f('threshold', 'From brightness', 0, 1, 0.55), f('radius', 'Radius', 1, 40, 12), f('strength', 'Strength', 0, 4, 1.2), color('tint', 'Tint', [1, 1, 1])],
    frag: `vec4 fx(vec2 uv) {
  vec4 c = tex(0, uv); vec3 g = vec3(0.0); float w = 0.0; vec2 px = 1.0 / uRes;
  for (int i = 0; i < 24; i++) {
    float a = float(i) * 2.39996; float r = sqrt(float(i) / 24.0);
    vec2 o = vec2(cos(a), sin(a)) * r * p_radius * px * 2.0;
    vec3 s = tex(0, uv + o).rgb; float k = 1.0 - r * 0.7;
    g += max(s - p_threshold, 0.0) * k; w += k;
  }
  return vec4(c.rgb + g / w * p_strength * 3.0 * p_tint, max(c.a, luma(g)));
}` },
  gradmap: { label: 'Gradient map', group: 'Change', inputs: 1,
    params: [color('a', 'Shadows', [0.05, 0, 0.25]), color('b', 'Middle', [1, 0.1, 0.5]), color('c', 'Highlights', [1, 0.9, 0.4]), f('shift', 'Shift', -1, 1, 0), f('cycle', 'Cycle speed', 0, 2, 0), f('amount', 'Amount', 0, 1, 1)],
    frag: `vec4 fx(vec2 uv) {
  vec4 c = tex(0, uv); float t = fract(luma(c.rgb) + p_shift + uTime * p_cycle);
  if (p_cycle == 0.0 && p_shift == 0.0) t = clamp(luma(c.rgb), 0.0, 1.0);
  vec3 g = t < 0.5 ? mix(p_a, p_b, t * 2.0) : mix(p_b, p_c, t * 2.0 - 1.0);
  return vec4(mix(c.rgb, g, p_amount), c.a);
}` },
  polar: { label: 'Polar', group: 'Change', inputs: 1,
    params: [choice('dir', 'Direction', ['to polar (circle)', 'from polar (unroll)']), f('turns', 'Turns', 0.25, 8, 1), f('spin', 'Spin', -2, 2, 0)],
    frag: `vec4 fx(vec2 uv) {
  vec2 p = aspect(uv);
  if (p_dir < 0.5) { float a = atan(p.y, p.x) / TAU + 0.5 + uTime * p_spin * 0.1; float r = length(p) * 2.0; return tex(0, vec2(fract(a * p_turns), clamp(r, 0.0, 1.0))); }
  float a = (uv.x - 0.5) * TAU / p_turns + uTime * p_spin; float r = uv.y * 0.5;
  vec2 q = vec2(cos(a), sin(a)) * r / vec2(uRes.x / uRes.y, 1.0) + 0.5; return tex(0, q);
}` },
  ripple: { label: 'Ripple', group: 'Change', inputs: 1,
    params: [f('amount', 'Amount', 0, 0.1, 0.02), f('freq', 'Rings', 1, 80, 25), f('speed', 'Speed', -10, 10, 3), f('x', 'Centre X', -1, 1, 0), f('y', 'Centre Y', -1, 1, 0), f('fade', 'Fade out', 0, 4, 1)],
    frag: `vec4 fx(vec2 uv) {
  vec2 p = aspect(uv) - vec2(p_x, p_y) * 0.5; float r = length(p) + 1e-4;
  float w = sin(r * p_freq - uTime * p_speed) * p_amount * exp(-r * p_fade);
  return tex(0, uv + p / r * w);
}` },
  halftone: { label: 'Halftone', group: 'Change', inputs: 1,
    params: [f('size', 'Dot size', 3, 60, 10), f('angle', 'Angle', 0, 90, 30), choice('look', 'Look', ['black dots', 'colour dots', 'lines']), color('ink', 'Ink', [0, 0, 0]), color('paper', 'Paper', [1, 1, 1])],
    frag: `vec4 fx(vec2 uv) {
  vec2 px = uv * uRes; vec2 q = rot(radians(p_angle)) * px / p_size; vec2 cell = floor(q) + 0.5;
  vec2 cuv = (rot(-radians(p_angle)) * cell * p_size) / uRes; vec4 c = tex(0, clamp(cuv, 0.0, 1.0));
  float l = luma(c.rgb);
  if (p_look > 1.5) { float ink = 1.0 - smoothstep(-0.05, 0.05, abs(fract(q.y) - 0.5) - (1.0 - l) * 0.5); return vec4(mix(p_paper, p_ink, ink), 1.0); }
  if (p_look > 0.5) { float dot1 = 1.0 - smoothstep(-0.05, 0.05, length(fract(q) - 0.5) - sqrt(l) * 0.55); return vec4(c.rgb * dot1, 1.0); }
  float ink = 1.0 - smoothstep(-0.05, 0.05, length(fract(q) - 0.5) - sqrt(1.0 - l) * 0.6);
  return vec4(mix(p_paper, p_ink, ink), 1.0);
}` },
  retro: { label: 'Retro TV', group: 'Change', inputs: 1,
    params: [f('lines', 'Scan lines', 0, 1, 0.5), f('curve', 'Curve', 0, 0.5, 0.15), f('noise', 'Noise', 0, 1, 0.15), f('shift', 'Colour fringe', 0, 0.01, 0.002), f('roll', 'Roll', 0, 1, 0)],
    frag: `vec4 fx(vec2 uv) {
  vec2 q = uv * 2.0 - 1.0; q *= 1.0 + p_curve * dot(q, q) * 0.5; q = q * 0.5 + 0.5;
  q.y = fract(q.y + uTime * p_roll * 0.2);
  if (q.x < 0.0 || q.x > 1.0) return vec4(0.0, 0.0, 0.0, 1.0);
  vec3 c = vec3(tex(0, q + vec2(p_shift, 0.0)).r, tex(0, q).g, tex(0, q - vec2(p_shift, 0.0)).b);
  c *= 1.0 - p_lines * 0.5 * (0.5 + 0.5 * sin(q.y * uRes.y * PI));
  c += (hash(q * uRes + uTime * 61.0) - 0.5) * p_noise * 0.4;
  float v = smoothstep(0.0, 0.05, q.x) * smoothstep(1.0, 0.95, q.x) * smoothstep(0.0, 0.05, q.y) * smoothstep(1.0, 0.95, q.y);
  return vec4(clamp(c * v, 0.0, 1.0), 1.0);
}` },
  scroll: { label: 'Scroll', group: 'Change', inputs: 1,
    params: [f('x', 'Speed X', -2, 2, 0.2), f('y', 'Speed Y', -2, 2, 0), f('ox', 'Offset X', -1, 1, 0), f('oy', 'Offset Y', -1, 1, 0)],
    frag: `vec4 fx(vec2 uv) { return tex(0, fract(uv + vec2(p_ox, p_oy) + uTime * vec2(p_x, p_y))); }` },
  freeze: { label: 'Freeze', group: 'Change', inputs: 1, usesPrev: true,
    params: [f('hold', 'Hold (link to a pad or lfo.sq2)', 0, 1, 0)],
    frag: `vec4 fx(vec2 uv) { return p_hold > 0.5 ? texture(uPrev, uv) : tex(0, uv); }` },
  sharpen: { label: 'Sharpen / emboss', group: 'Change', inputs: 1,
    params: [choice('mode', 'Mode', ['sharpen', 'emboss']), f('amount', 'Amount', 0, 4, 1), f('angle', 'Light angle', 0, 360, 45)],
    frag: `vec4 fx(vec2 uv) {
  vec2 px = 1.0 / uRes; vec4 c = tex(0, uv);
  if (p_mode < 0.5) { vec4 b = (tex(0, uv + vec2(px.x, 0.0)) + tex(0, uv - vec2(px.x, 0.0)) + tex(0, uv + vec2(0.0, px.y)) + tex(0, uv - vec2(0.0, px.y))) * 0.25; return vec4(clamp(c.rgb + (c.rgb - b.rgb) * p_amount * 2.0, 0.0, 1.0), c.a); }
  vec2 d = vec2(cos(radians(p_angle)), sin(radians(p_angle))) * px * 1.5;
  float e = luma(tex(0, uv + d).rgb) - luma(tex(0, uv - d).rgb);
  return vec4(vec3(0.5 + e * p_amount * 2.0), 1.0);
}` },
  null: { label: 'Null (pass)', group: 'Change', inputs: 1, params: [], frag: 'vec4 fx(vec2 uv) { return tex(0, uv); }' },

  // ------------------------------------------------------------------ combine (two inputs)
  mix: { label: 'Mix', group: 'Combine', inputs: 2, params: [choice('mode', 'Mode', ['crossfade', 'over', 'add', 'multiply', 'screen', 'difference', 'lighten']), f('amount', 'Amount', 0, 1, 0.5)],
    frag: `vec4 fx(vec2 uv) {
  vec4 a = tex(0, uv), b = tex(1, uv); float k = p_amount; float m = p_mode; vec3 r;
  if (m < 0.5) return mix(a, b, k);
  if (m < 1.5) r = mix(a.rgb, b.rgb, b.a * k);
  else if (m < 2.5) r = a.rgb + b.rgb * k;
  else if (m < 3.5) r = mix(a.rgb, a.rgb * b.rgb, k);
  else if (m < 4.5) r = mix(a.rgb, 1.0 - (1.0 - a.rgb) * (1.0 - b.rgb), k);
  else if (m < 5.5) r = mix(a.rgb, abs(a.rgb - b.rgb), k);
  else r = mix(a.rgb, max(a.rgb, b.rgb), k);
  return vec4(clamp(r, 0.0, 1.0), max(a.a, b.a * k));
}` },
  mask: { label: 'Mask', group: 'Combine', inputs: 2, params: [f('threshold', 'Threshold', 0, 1, 0.5), f('soft', 'Softness', 0, 0.5, 0.1), f('invert', 'Invert', 0, 1, 0)],
    frag: `vec4 fx(vec2 uv) { vec4 a = tex(0, uv); float m = smoothstep(p_threshold - p_soft, p_threshold + p_soft + 1e-4, luma(tex(1, uv).rgb)); m = mix(m, 1.0 - m, p_invert); return a * m; }` },
  displace: { label: 'Displace', group: 'Combine', inputs: 2, params: [f('amount', 'Amount', 0, 0.5, 0.05), f('angle', 'Angle', 0, 360, 45)],
    frag: `vec4 fx(vec2 uv) { float l = luma(tex(1, uv).rgb) - 0.5; vec2 d = vec2(cos(radians(p_angle)), sin(radians(p_angle))) * l * p_amount; return tex(0, uv + d); }` },
  composite: { label: 'Composite (4)', group: 'Combine', inputs: 4,
    params: [choice('mode', 'Mode', ['over', 'add', 'screen', 'lighten', 'multiply']), f('a', 'Input 1', 0, 1, 1), f('b', 'Input 2', 0, 1, 1), f('c', 'Input 3', 0, 1, 1), f('d', 'Input 4', 0, 1, 1)],
    frag: `vec4 fx(vec2 uv) {
  vec4 L[4]; L[0] = tex(0, uv) * p_a; L[1] = tex(1, uv) * p_b; L[2] = tex(2, uv) * p_c; L[3] = tex(3, uv) * p_d;
  vec3 r = p_mode > 3.5 ? vec3(1.0) : vec3(0.0); float a = 0.0;
  for (int i = 0; i < 4; i++) {
    vec4 c = L[i]; float m = p_mode;
    if (m < 0.5) r = mix(r, c.rgb, c.a > 0.0 ? clamp(c.a, 0.0, 1.0) : 0.0);
    else if (m < 1.5) r += c.rgb;
    else if (m < 2.5) r = 1.0 - (1.0 - r) * (1.0 - c.rgb);
    else if (m < 3.5) r = max(r, c.rgb);
    else if (c.a > 0.0) r *= mix(vec3(1.0), c.rgb, clamp(c.a, 0.0, 1.0));
    a = max(a, c.a);
  }
  return vec4(clamp(r, 0.0, 1.0), a);
}` },
  switcher: { label: 'Switch', group: 'Combine', inputs: 4, params: [f('pick', 'Show input (0–3)', 0, 3, 0), f('fade', 'Blend between', 0, 1, 1)],
    frag: `vec4 fx(vec2 uv) {
  float k = clamp(p_pick, 0.0, 3.0); int i = int(floor(k)); float t = fract(k) * p_fade;
  vec4 a = tex(i, uv), b = tex(min(i + 1, 3), uv); return mix(a, b, t);
}` },

  // ------------------------------------------------------------------ output
  output: { label: 'Output', group: 'Output', inputs: 1, params: [f('bright', 'Brightness', 0, 2, 1), f('blackout', 'Black out', 0, 1, 0)],
    frag: 'vec4 fx(vec2 uv) { vec4 c = tex(0, uv); return vec4(c.rgb * p_bright * (1.0 - p_blackout), 1.0); }' },
};
Object.assign(OPS, SIGOPS);

/** The families of the Add menu (Tab), in order, with their colour. */
export const FAMILIES = [
  { id: 'Make', label: 'Image · Make', hint: 'Generators, pictures, video, camera', color: '#33b4c8' },
  { id: 'Change', label: 'Image · Change', hint: 'Effects on one image', color: '#f29b26' },
  { id: 'Combine', label: 'Image · Mix', hint: 'Two images or more into one', color: '#b06bff' },
  { id: 'Signal In', label: 'Signal · In', hint: 'MIDI, Reboxed, beat, sound, LFO, numbers', color: '#3ecf6e' },
  { id: 'Math', label: 'Signal · Math', hint: 'Remap, binary, logic, smooth, formulas', color: '#e8d44d' },
  { id: 'Output', label: 'Output', hint: 'What goes on screen', color: '#ff5f7a' },
];
export const isSignal = (def) => def?.kind === 'signal';

/** Uniform declarations for one operator's params. */
export function paramUniforms(def) {
  return (def.params ?? []).filter((p) => p.type !== 'text').map((p) => `uniform ${p.type === 'color' ? 'vec3' : 'float'} p_${p.id};`).join('\n');
}

/** Full fragment source for a node (custom code replaces the operator's own). */
export function fragmentFor(def, code = null) {
  return `${HEADER}\n${def.source ? `${SOURCE_HEADER}\n` : ''}${paramUniforms(def)}\n${def.custom ? (code ?? def.template) : def.frag}\nvoid main() { outColor = fx(vUv); }\n`;
}
