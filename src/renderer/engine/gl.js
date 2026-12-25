// WebGL2 engine: renders a patch node by node, each into its own texture. It lives in the engine's worker
// (worker.js) and never touches the page: the show goes on whatever the editor is doing.
// Nothing here waits: shaders compile in the background, pictures arrive a slice per frame, and a new
// patch takes the screen once everything it shows is ready (until then the one before goes on).
import { fragmentFor } from '../../shared/ops.js';
import { renderOrder } from '../../shared/patch.js';
import { Sources } from './sources.js';

const VERT = `#version 300 es
in vec2 aPos; out vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

// four taps around the middle of the pixel: the small copies (previews, monitor) do not shimmer
const COPY = `#version 300 es
precision highp float; in vec2 vUv; out vec4 outColor; uniform sampler2D uTex; uniform vec2 uTap;
void main() {
  vec3 c = texture(uTex, vUv + uTap).rgb + texture(uTex, vUv - uTap).rgb + texture(uTex, vUv + vec2(uTap.x, -uTap.y)).rgb + texture(uTex, vUv - vec2(uTap.x, -uTap.y)).rgb;
  outColor = vec4(c * 0.25, 1.0);
}`;

const HOLD = 4;            // seconds a new patch may take to get ready before it is shown as it is
const PROGRAMS = 160;      // compiled shaders kept
const PENDING = 2;         // frames the graphics card may be late before one is skipped

export class Engine {
  /**
   * @param {OffscreenCanvas} canvas
   * @param {object} ops the operator catalogue
   * @param {{width?: number, height?: number, make: Function, media: Function, url: Function}} o see Sources
   */
  constructor(canvas, ops, { width = 1280, height = 720, make, media, url }) {
    this.canvas = canvas; this.ops = ops;
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 is not available on this computer');
    this.gl = gl;
    this.now = 0; this.frame = 0;
    this.errors = new Map();    // node id -> why it shows nothing of its own
    this.last = new Map();      // node id -> the values its knobs had when it was last drawn
    this.plan = null; this.next = null; this.heldSince = null;
    this.banned = new Set();    // shader codes that stopped the graphics card
    this.sources = new Sources(this, { make, media, url });
    this.w = Math.max(64, Math.min(3840, width | 0)); this.h = Math.max(64, Math.min(2160, height | 0));
    this.setup();
  }

  /** Everything that lives on the graphics card (made again when it comes back after a loss). */
  setup() {
    const { gl } = this;
    this.programs = new Map();  // key -> program
    this.targets = new Map();   // node id -> {a: {tex, fbo}, b?: {tex, fbo}, frame}
    this.fences = []; this.bound = []; this.unit = -1;
    this.parallel = gl.getExtension('KHR_parallel_shader_compile');
    this.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2'); this.queries = []; this.timing = null; this.ms = null;
    this.maxSize = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096);
    this.canvas.width = this.w; this.canvas.height = this.h;
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.bindVertexArray(gl.createVertexArray());
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.vert = gl.createShader(gl.VERTEX_SHADER); gl.shaderSource(this.vert, VERT); gl.compileShader(this.vert);
    this.blank = this.makeTex(1, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    this.copy = this.build(COPY); this.poll(this.copy, true);
    this.tap = gl.getUniformLocation(this.copy.prog, 'uTap');
    this.plan &&= this.planOf(this.plan.patch); this.next &&= this.planOf(this.next.patch);
  }

  /** The graphics card is back: textures and shaders are made again, the patch goes on. */
  restored() { this.eyeing = this.eyeBuf = null; this.sources.lost(); this.setup(); }

  resize(w, h) {
    this.w = Math.max(64, Math.min(3840, w | 0)); this.h = Math.max(64, Math.min(2160, h | 0));
    this.canvas.width = this.w; this.canvas.height = this.h;
    for (const t of this.targets.values()) this.freeTarget(t);
    this.targets.clear();
  }

  // ------------------------------------------------------------------ textures
  bindTex(unit, tex) {
    if (this.bound[unit] === tex) return;
    const { gl } = this;
    if (this.unit !== unit) { gl.activeTexture(gl.TEXTURE0 + unit); this.unit = unit; }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    this.bound[unit] = tex;
  }

  /** Make a texture the one written to, on a unit of its own (the drawing's bindings stay as they are). */
  edit(tex) { this.bindTex(5, tex); if (this.unit !== 5) { this.gl.activeTexture(this.gl.TEXTURE5); this.unit = 5; } }

  freeTex(tex) { this.gl.deleteTexture(tex); this.bound.forEach((t, i) => { if (t === tex) this.bound[i] = null; }); }

  makeTex(w, h) {
    const { gl } = this; const t = gl.createTexture();
    this.edit(t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  makeTarget() {
    const { gl } = this; const tex = this.makeTex(this.w, this.h); const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    return { tex, fbo };
  }

  freeTarget(t) { for (const s of [t.a, t.b]) if (s) { this.freeTex(s.tex); this.gl.deleteFramebuffer(s.fbo); } }

  target(id, prev) {
    let t = this.targets.get(id);
    if (t && !!t.b !== prev) { this.freeTarget(t); t = null; }
    if (!t) { t = { a: this.makeTarget(), b: prev ? this.makeTarget() : null, frame: -1 }; this.targets.set(id, t); }
    return t;
  }

  /** The texture a node shows right now. */
  texOf(id) { return this.targets.get(id)?.a.tex ?? null; }

  // ------------------------------------------------------------------ shaders
  /** Start compiling; the driver works in the background when it can. */
  build(frag, def = null, code = '') {
    const { gl } = this;
    const fs = gl.createShader(gl.FRAGMENT_SHADER); gl.shaderSource(fs, frag); gl.compileShader(fs);
    const prog = gl.createProgram();
    gl.attachShader(prog, this.vert); gl.attachShader(prog, fs);
    gl.bindAttribLocation(prog, 0, 'aPos');
    gl.linkProgram(prog);
    return { prog, fs, def, code, ready: false, error: null, used: this.now, prev: !!def?.usesPrev || (!!def?.custom && /uPrev/.test(code)) };
  }

  /** Is it done? Asks without waiting (`wait`: does wait). */
  poll(p, wait = false) {
    if (p.ready) return true;
    const { gl } = this;
    if (gl.isContextLost()) return false;
    if (!wait && this.parallel && !gl.getProgramParameter(p.prog, this.parallel.COMPLETION_STATUS_KHR)) return false;
    if (gl.getProgramParameter(p.prog, gl.LINK_STATUS)) {
      const at = (n) => gl.getUniformLocation(p.prog, n);
      gl.useProgram(p.prog);
      // inputs 0–3 and the last frame always come from the same texture units
      for (let i = 0; i < 4; i++) { const l = at(`uIn${i}`); if (l) gl.uniform1i(l, i); }
      const prev = at('uPrev'); if (prev) gl.uniform1i(prev, 4);
      Object.assign(p, { res: at('uRes'), time: at('uTime'), fit: at('uFit'), has: [0, 1, 2, 3].map((i) => at(`uHas${i}`)), knobs: (p.def?.params ?? []).map((k) => at(`p_${k.id}`)) });
    } else {
      if (gl.isContextLost()) return false;
      p.error = cleanError(gl.getShaderInfoLog(p.fs) || gl.getProgramInfoLog(p.prog) || 'link error');
      gl.deleteProgram(p.prog); p.prog = null;
    }
    gl.deleteShader(p.fs); p.fs = null; p.ready = true;
    return true;
  }

  program(op, code) {
    const def = this.ops[op]; const src = def.custom ? String(code ?? def.template) : '';
    const key = def.custom ? `${op}:${src}` : op;
    let p = this.programs.get(key);
    if (!p) {
      p = this.build(fragmentFor(def, src), def, src);
      this.programs.set(key, p);
      if (this.programs.size > PROGRAMS) this.forget();
    }
    p.used = this.now;
    return p;
  }

  /** Let go of the shaders nobody used for the longest time. */
  forget() {
    const inUse = new Set([this.plan, this.next].flatMap((x) => [...(x?.nodes.values() ?? [])].map((s) => s.program)));
    const old = [...this.programs.entries()].filter(([, p]) => p.ready && !inUse.has(p) && this.now - p.used > 30).sort((a, b) => a[1].used - b[1].used);
    for (const [key, p] of old.slice(0, this.programs.size - PROGRAMS + 20)) { if (p.prog) this.gl.deleteProgram(p.prog); this.programs.delete(key); }
  }

  /** Does this code compile? null when it does, else the error. It stays ready to use. */
  async check(op, code) {
    const p = this.program(op, code);
    for (let i = 0; i < 1500 && !this.poll(p); i++) await new Promise((r) => setTimeout(r, 10));
    if (p.ready) return p.error;
    return this.gl.isContextLost() ? 'The graphics card is restarting: try again in a moment' : null;
  }

  // ------------------------------------------------------------------ patches
  /** What a patch needs, worked out once: its nodes with their shaders, and the order to draw them for each one. */
  planOf(patch) {
    const nodes = new Map();
    for (const n of Object.values(patch.nodes)) {
      const def = this.ops[n.op]; if (!def || def.kind === 'signal') continue;
      const source = def.source && !n.bypass ? def.source : null;
      nodes.set(n.id, { id: n.id, node: n, def, source, program: null, still: !['size', 'x', 'y'].some((k) => n.binds?.[k]), through: !!n.bypass && def.inputs > 0, values: {} });
    }
    return { patch, nodes, chains: new Map() };
  }

  chain(plan, root) {
    let c = plan.chains.get(root);
    if (!c) {
      c = renderOrder(plan.patch, root, this.ops).map((id) => plan.nodes.get(id)).filter((s) => s && !s.through);
      for (const s of c) s.program ??= this.program(s.node.op, s.node.code);
      plan.chains.set(root, c);
    }
    return c;
  }

  /** The node whose picture `id` really shows: a bypassed node, or one whose code cannot run, lets its first input through. */
  shown(id, plan = this.plan) {
    for (let i = 0; i < 64 && id; i++) {
      const s = plan?.nodes.get(id); if (!s) return null;
      if (!s.through && !s.program?.error && !this.banned.has(s.program?.code || null)) return id;
      id = s.node.inputs[0] ?? null;
    }
    return null;
  }

  /** The patch changed: it takes the screen now when it is ready, else as soon as it is. */
  setPatch(patch) { this.next = this.planOf(patch); this.heldSince ??= this.now; this.settle(); }

  settle() {
    const n = this.next; if (!n) return false;
    if (n.patch.output) {
      let ready = true;
      for (const s of this.chain(n, n.patch.output)) {
        s.program.used = this.now;
        if (!this.poll(s.program)) ready = false;
        if (s.source && !this.sources.ready(s.id, s.source, s.node.params, s.still)) ready = false;
      }
      if (!ready && this.plan && this.now - this.heldSince < HOLD) return false;
    }
    const before = this.plan;
    this.plan = n; this.next = null; this.heldSince = null;
    if (before) for (const [id, t] of this.targets) if (!n.nodes.has(id)) { this.freeTarget(t); this.targets.delete(id); }
    for (const m of [this.errors, this.last]) for (const id of m.keys()) if (!n.nodes.has(id)) m.delete(id);
    return true;
  }

  // ------------------------------------------------------------------ drawing
  /** Values of a node's knobs this frame (signals applied). */
  valuesOf(s, signals) {
    const { node, def, values } = s; const binds = node.binds ?? {};
    for (const p of def.params ?? []) {
      const base = node.params[p.id] ?? p.default; const b = binds[p.id];
      values[p.id] = b && signals ? signals.apply(`${node.id}.${p.id}`, base, b, p) : base;
    }
    return values;
  }

  begin(now) { this.now = now; this.frame++; this.sources.send(); if (this.frame % 240 === 0) { this.sources.sweep(); this.tidy(); } }

  /** Pictures of nodes nobody has looked at for a while give their memory back. */
  tidy() { for (const [id, t] of this.targets) if (this.frame - t.frame > 900) { this.freeTarget(t); this.targets.delete(id); } }

  /** Draw what `root` needs (each node once per frame). */
  render(root, signals, time) {
    if (!this.plan || !root) return;
    const { gl } = this;
    gl.viewport(0, 0, this.w, this.h);
    // a node that cannot be drawn is marked and skipped: it never stops the others
    for (const s of this.chain(this.plan, root)) { try { this.draw(s, signals, time); } catch (err) { this.errors.set(s.id, String(err?.message ?? err)); } }
  }

  draw(s, signals, time) {
    const { gl } = this; const p = s.program; const { id, def, node } = s;
    p.used = this.now;
    if (!this.poll(p)) return; // still compiling: it keeps its last picture
    if (p.error || this.banned.has(p.code || null)) { this.errors.set(id, p.error ?? 'This shader stops the graphics card: it is skipped until its code changes'); return; }
    const t = this.target(id, p.prev);
    if (t.frame === this.frame) return;
    t.frame = this.frame;
    if (t.b) { const x = t.a; t.a = t.b; t.b = x; } // the last frame becomes uPrev
    const v = this.valuesOf(s, signals);
    this.last.set(id, v);
    let pic = null;
    if (s.source) { pic = this.sources.use(id, s.source, v, s.still); if (pic?.error) this.errors.set(id, pic.error); else this.errors.delete(id); } else this.errors.delete(id);
    for (let i = 0; i < 4; i++) {
      const from = i < node.inputs.length ? this.shown(node.inputs[i]) : null;
      const tex = i === 3 && s.source ? pic?.tex ?? null : from && from !== id ? this.texOf(from) : null;
      this.bindTex(i, tex ?? this.blank);
      s[i] = tex ? 1 : 0;
    }
    this.bindTex(4, t.b ? t.b.tex : this.blank);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.a.fbo);
    gl.useProgram(p.prog);
    if (p.res) gl.uniform2f(p.res, this.w, this.h);
    if (p.time) gl.uniform1f(p.time, time);
    for (let i = 0; i < 4; i++) if (p.has[i]) gl.uniform1f(p.has[i], s[i]);
    if (p.fit) { const f = pic?.fit ?? [1, 1, 0, 0]; gl.uniform4f(p.fit, f[0], f[1], f[2], f[3]); }
    const params = def.params ?? [];
    for (let i = 0; i < params.length; i++) {
      const l = p.knobs[i]; if (!l) continue;
      const k = params[i]; const x = v[k.id];
      if (k.type === 'color') gl.uniform3f(l, x[0], x[1], x[2]);
      else if (k.type === 'choice') gl.uniform1f(l, Math.max(0, k.options.indexOf(x)));
      else gl.uniform1f(l, x);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Put a node's picture on the canvas (whole, or its bottom-left w × h corner). No node: black. */
  present(id, w = this.w, h = this.h) {
    const { gl } = this; const shown = id ? this.shown(id) : null;
    this.bindTex(0, (shown && this.texOf(shown)) || this.blank);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.copy.prog);
    gl.uniform2f(this.tap, w < this.w ? 0.25 / w : 0, h < this.h ? 0.25 / h : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // ------------------------------------------------------------------ keeping time
  /** Is the graphics card still busy with the frames before? Then this one is skipped instead of piling up. */
  late(now) {
    const { gl } = this;
    while (this.fences.length && (gl.getSyncParameter(this.fences[0].sync, gl.SYNC_STATUS) === gl.SIGNALED || now - this.fences[0].at > 1)) gl.deleteSync(this.fences.shift().sync);
    return this.fences.length >= PENDING;
  }

  /** How long the graphics card works on a frame, measured on one frame at a time. */
  clockStart() {
    const { gl, timer } = this; if (!timer || this.timing) return;
    this.timing = gl.createQuery(); gl.beginQuery(timer.TIME_ELAPSED_EXT, this.timing); this.timingOpen = true;
  }

  end() {
    const { gl, timer } = this;
    if (this.timingOpen) { gl.endQuery(timer.TIME_ELAPSED_EXT); this.timingOpen = false; } else if (this.timing && gl.getQueryParameter(this.timing, gl.QUERY_RESULT_AVAILABLE)) {
      if (!gl.getParameter(timer.GPU_DISJOINT_EXT)) { const ms = gl.getQueryParameter(this.timing, gl.QUERY_RESULT) / 1e6; this.ms = this.ms === null ? ms : this.ms * 0.8 + ms * 0.2; }
      gl.deleteQuery(this.timing); this.timing = null;
    }
    this.fences.push({ sync: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), at: this.now });
    gl.flush();
  }

  // ------------------------------------------------------------------ looking at a picture
  /** A small copy of a node's picture for the lights: it comes one or two frames later, so nothing waits for it. */
  eye(id, w, h) {
    const { gl } = this; if (this.eyeing || gl.isContextLost()) return;
    this.present(id, w, h);
    this.eyeBuf ??= gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.eyeBuf); gl.bufferData(gl.PIXEL_PACK_BUFFER, w * h * 4, gl.STREAM_READ);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, 0); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.eyeing = { sync: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), n: w * h * 4 };
  }

  /** That copy when it is there, else null. */
  eyed() {
    const { gl, eyeing: e } = this; if (!e || gl.getSyncParameter(e.sync, gl.SYNC_STATUS) !== gl.SIGNALED) return null;
    gl.deleteSync(e.sync); this.eyeing = null;
    if (this.eyePx?.length !== e.n) this.eyePx = new Uint8Array(e.n);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.eyeBuf); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.eyePx); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    return this.eyePx;
  }

  /** Average colour of a node (the self-test). */
  read(id, w = 64, h = 36) {
    const { gl } = this;
    this.present(id, w, h);
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const sum = [0, 0, 0];
    for (let i = 0; i < px.length; i += 4) { sum[0] += px[i]; sum[1] += px[i + 1]; sum[2] += px[i + 2]; }
    return { mean: sum.map((x) => x / (w * h)), px, w, h };
  }
}

/** Shader errors, short enough to read. */
export function cleanError(msg) {
  return msg.split('\n').filter(Boolean).slice(0, 6).join('\n').slice(0, 600);
}
