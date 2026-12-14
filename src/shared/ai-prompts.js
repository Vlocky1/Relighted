// What Gemini is told when it writes a shader or a whole patch. The answer is JSON, checked and
// repaired by the app (sanitize, shader compile) before it touches the show.
import { OPS } from './ops.js';

export const SHADER_CONTRACT = `GLSL ES 3.00 fragment body. Define exactly: vec4 fx(vec2 uv)   (uv 0..1, origin bottom-left).
Available: uniform vec2 uRes; uniform float uTime; tex(0, uv) / tex(1, uv) = the two input images (transparent black if not wired);
uPrev = this node's last frame (sampler2D, for trails); knobs p_a, p_b, p_c, p_d (float 0..1) and p_color (vec3).
Helpers: hash(vec2), vnoise(vec2), fbm(vec2, int octaves), hsv(vec3 h,s,v)->rgb, rgb2hsv, rot(angle)->mat2, aspect(uv) (centred, aspect-correct), luma(vec3), PI, TAU.
Do not declare uniforms, #version, precision or main. Keep loops bounded (constant limits, at most 64 steps). Return alpha 1 unless the image should be see-through.`;

export function catalogueText(ops = OPS) {
  return Object.entries(ops).map(([id, d]) => `${id}${d.kind === 'signal' ? ' [signal node: numbers, wires only to/from signal nodes]' : ''} (${d.inputs} in): ${(d.params ?? []).map((p) => (p.type === 'choice' ? `${p.id}=${p.options.join('|')}` : p.type === 'color' ? `${p.id}=[r,g,b]` : p.type === 'text' ? `${p.id}="text"` : `${p.id} ${p.min}..${p.max}`)).join(', ')}`).join('\n');
}

const SIGNALS = 'beat (0→1 each beat), pulse (flash on each beat), bar, barpulse (flash each bar), bpm, level, drums, bass, other, vocals (stem levels 0..1), lfo.sin1, lfo.sin4, lfo.saw4, lfo.sq2, audio.low, audio.mid, audio.high, deck1.pulse … deck4.*, ctl.CrossFader, mix.crossfader, mix.ch1.fader-mix.ch4.fader, ctl.ChannelFader.1-4, ctl.jog.1-4 (−1..1), ctl.jogabs.1-4, beats (beats counted, for loops), midi.cc.<ch>.<n> / midi.note.<ch>.<n> (MIDI controllers on this computer), op.<node id>.<channel> (a signal node of the patch: midiin → value/on, range/math/… → the channels of their input, binary → int/bit0…, beat → beat/bar/pulse/bpm…), my.<name> (the patch\'s own signals: patch.signals = [{name, kind: slider|lfo|random|counter|envelope|trigger|toggle|math, …}])';

export function shaderPrompt(description, { previous = null, error = null } = {}) {
  return `You write GPU shaders for Relighted, a VJ app for DJs. The shader is one node; its knobs (p_a…p_d, p_color) can be linked to the music by the user.
${SHADER_CONTRACT}
Make it beautiful, smooth at 60 fps on a laptop GPU, and expressive through the knobs (say in "knobs" what each does).
${previous ? `Previous code:\n${previous}\n` : ''}${error ? `It failed to compile with:\n${error}\nFix it.\n` : ''}
Request: ${description}
Answer JSON only: {"name": "short title", "code": "the GLSL", "knobs": {"a": "what p_a does", "b": "...", "c": "...", "d": "..."}, "links": [{"param": "a|b|c|d", "src": "signal", "amount": number}]}
Signals for links: ${SIGNALS}`;
}

export function patchPrompt(description, current = null) {
  return `You design patches for Relighted, a VJ app for DJs. A patch is a graph of GPU image nodes; one "output" node goes to the screen.
Operators (id (inputs): params):
${catalogueText()}
Number params can follow live signals with binds: {param: {src, amount, offset, smooth 0..0.95, curve lin|sq|sqrt}} → value = base + offset + amount × signal.
Signals: ${SIGNALS}
Rules: ids a-z0-9_; inputs is an array of node ids per input slot; lay nodes out left to right (x += 260, y in 0..600); end with an output node; 4 to 12 nodes; make the beat and the stems visibly drive it.
${current ? `Current patch (change it as asked):\n${JSON.stringify(current)}\n` : ''}Request: ${description}
Answer JSON only: {"name": "...", "output": "id", "nodes": {"id": {"op": "...", "x": 0, "y": 0, "params": {}, "inputs": [], "binds": {}}}}`;
}

/** Pull JSON out of a model answer (it may wrap it in ```json fences). */
export function parseJsonAnswer(text) {
  const t = String(text ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch { /* look for the outer object */ }
  const a = t.indexOf('{'); const b = t.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
  throw new Error('The AI answer was not JSON');
}
