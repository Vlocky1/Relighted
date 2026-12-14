// WebGL2 engine: renders a patch node by node, each into its own texture, then the output node
// onto the canvas. Parameters that follow a signal are computed every frame.
import { fragmentFor } from '../../shared/ops.js';
import { renderOrder, resolveBypass } from '../../shared/patch.js';

const VERT = `#version 300 es
in vec2 aPos; out vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

const COPY = `#version 300 es
precision highp float; in vec2 vUv; out vec4 outColor; uniform sampler2D uTex;
void main() { outColor = vec4(texture(uTex, vUv).rgb, 1.0); }`;

const FONTS = { sans: 'Inter, Segoe UI, sans-serif', serif: 'Georgia, serif', mono: 'Consolas, monospace', display: 'Impact, Haettenschweiler, sans-serif' };

export class Engine {
  constructor(canvas, ops, { width = 1280, height = 720 } = {}) {
    this.canvas = canvas; this.ops = ops;
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error('WebGL2 is not available on this computer');
    this.gl = gl;
    this.programs = new Map(); // key -> {prog, loc: Map, error}
    this.targets = new Map();  // nodeId -> {a:{tex,fbo}, b?:{tex,fbo}, flip}
    this.sources = new Map();  // nodeId -> {tex, key, img?}
    this.errors = new Map();   // nodeId -> compile error text
    this.resolveAsset = (name) => name;
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.blank = this.makeTex(1, 1, new Uint8Array([0, 0, 0, 0]));
    this.copy = this.build(COPY).prog;
    this.resize(width, height);
  }

  resize(w, h) {
    this.w = Math.max(64, Math.min(3840, w | 0)); this.h = Math.max(64, Math.min(2160, h | 0));
    this.canvas.width = this.w; this.canvas.height = this.h;
    for (const t of this.targets.values()) this.freeTarget(t);
    this.targets.clear();
  }

  makeTex(w, h, data = null) {
    const gl = this.gl; const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  makeTarget() {
    const gl = this.gl; const tex = this.makeTex(this.w, this.h);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    return { tex, fbo };
  }

  freeTarget(t) {
    const gl = this.gl;
    for (const s of [t.a, t.b]) if (s) { gl.deleteTexture(s.tex); gl.deleteFramebuffer(s.fbo); }
  }

  /** Compile a fragment shader; returns {prog, loc, error}. */
  build(frag) {
    const gl = this.gl;
    const sh = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { const e = gl.getShaderInfoLog(s); gl.deleteShader(s); throw new Error(e || 'shader error'); }
      return s;
    };
    try {
      const prog = gl.createProgram();
      gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
      gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, frag));
      gl.bindAttribLocation(prog, 0, 'aPos');
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'link error');
      return { prog, loc: new Map(), error: null };
    } catch (err) {
      return { prog: null, loc: new Map(), error: cleanError(String(err.message ?? err)) };
    }
  }

  programFor(node) {
    const def = this.ops[node.op];
    const key = def.custom ? `${node.op}:${node.code}` : node.op;
    let p = this.programs.get(key);
    if (!p) {
      p = this.build(fragmentFor(def, node.code));
      this.programs.set(key, p);
      if (this.programs.size > 300) this.programs.delete(this.programs.keys().next().value);
    }
    if (p.error) this.errors.set(node.id, p.error); else this.errors.delete(node.id);
    return p;
  }

  /** Try a piece of shader code for a custom node: null when it compiles, else the error. */
  check(op, code) {
    const def = this.ops[op];
    const p = this.build(fragmentFor(def, code));
    if (p.prog) this.gl.deleteProgram(p.prog);
    return p.error;
  }

  uni(p, name) {
    let l = p.loc.get(name);
    if (l === undefined) { l = this.gl.getUniformLocation(p.prog, name); p.loc.set(name, l); }
    return l;
  }

  needsPrev(node) {
    return !!this.ops[node.op]?.usesPrev || (this.ops[node.op]?.custom && /uPrev/.test(node.code ?? ''));
  }

  target(node) {
    let t = this.targets.get(node.id);
    const prev = this.needsPrev(node);
    if (t && !!t.b !== prev) { this.freeTarget(t); t = null; }
    if (!t) { t = { a: this.makeTarget(), b: prev ? this.makeTarget() : null }; this.targets.set(node.id, t); }
    return t;
  }

  /** The texture a node shows right now. */
  texOf(id) { const t = this.targets.get(id); return t ? t.a.tex : null; }

  /** What a node shows in the patch (a bypassed node shows its first input). */
  shown(patch, id) { return resolveBypass(patch, id); }

  /** Stop a video / camera source and free its texture. */
  dropSource(id) {
    const s = this.sources.get(id); if (!s) return;
    if (s.video) { try { s.video.pause(); s.video.removeAttribute('src'); s.video.srcObject = null; s.video.load(); } catch { /* gone */ } }
    s.stream?.getTracks().forEach((t) => t.stop());
    this.gl.deleteTexture(s.tex);
    this.sources.delete(id);
  }

  /** A moving picture (video file or camera) drawn into the node's texture when it has a new frame. */
  movingTex(s, params) {
    const v = s.video;
    if (!v || v.readyState < 2 || !v.videoWidth) return s.tex;
    const stamp = `${v.currentTime}:${params.fit}:${this.w}`;
    if (s.stamp === stamp && !s.live) return s.tex;
    s.stamp = stamp;
    s.canvas ??= document.createElement('canvas');
    this.upload(s.tex, this.fit(v, params.fit, s.canvas, v.videoWidth, v.videoHeight));
    return s.tex;
  }

  /** Canvas-made images for Text / Image nodes. */
  sourceTex(node, params) {
    const def = this.ops[node.op];
    let s = this.sources.get(node.id);
    if (def.source === 'text') {
      const key = JSON.stringify([params.text, params.size, params.font, params.x, params.y, this.w, this.h]);
      if (s?.key === key) return s.tex;
      const c = (this.textCanvas ??= document.createElement('canvas'));
      c.width = this.w; c.height = this.h;
      const g = c.getContext('2d');
      g.clearRect(0, 0, c.width, c.height);
      g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = `700 ${Math.round(params.size * this.h)}px ${FONTS[params.font] ?? FONTS.sans}`;
      const lines = String(params.text ?? '').split('\n');
      const lh = params.size * this.h * 1.1;
      lines.forEach((l, i) => g.fillText(l, this.w * (0.5 + params.x * 0.5), this.h * (0.5 - params.y * 0.5) + (i - (lines.length - 1) / 2) * lh));
      if (!s) { s = { tex: this.makeTex(1, 1) }; this.sources.set(node.id, s); }
      this.upload(s.tex, c); s.key = key;
      return s.tex;
    }
    if (def.source === 'image') {
      const file = params.file || '';
      if (!s || s.file !== file) {
        if (!s) { s = { tex: this.makeTex(1, 1, new Uint8Array([0, 0, 0, 0])) }; this.sources.set(node.id, s); }
        s.file = file; s.ready = false;
        if (file) {
          const img = new Image();
          img.onload = () => { if (s.file === file) { this.upload(s.tex, this.fit(img, params.fit)); s.ready = true; s.fitKey = params.fit; s.img = img; } };
          img.src = this.resolveAsset(file);
        }
      } else if (s.img && s.fitKey !== params.fit) { this.upload(s.tex, this.fit(s.img, params.fit)); s.fitKey = params.fit; }
      return s.tex;
    }
    if (def.source === 'video') {
      const file = params.file || '';
      if (s && s.file !== file) { this.dropSource(node.id); s = null; }
      if (!s) {
        s = { tex: this.makeTex(1, 1, new Uint8Array([0, 0, 0, 0])), file };
        this.sources.set(node.id, s);
        if (file) {
          const v = document.createElement('video');
          Object.assign(v, { muted: true, loop: true, playsInline: true, crossOrigin: 'anonymous', src: this.resolveAsset(file) });
          v.play().catch(() => {});
          s.video = v;
        }
      }
      if (s.video) {
        const sp = Math.max(0, Math.min(4, params.speed ?? 1));
        if (sp < 0.05) { if (!s.video.paused) s.video.pause(); }
        else { if (Math.abs(s.video.playbackRate - sp) > 0.01) s.video.playbackRate = sp; if (s.video.paused) s.video.play().catch(() => {}); }
      }
      return this.movingTex(s, params);
    }
    if (def.source === 'camera') {
      const dev = params.device || '';
      if (s && s.device !== dev) { this.dropSource(node.id); s = null; }
      if (!s) {
        s = { tex: this.makeTex(1, 1, new Uint8Array([0, 0, 0, 0])), device: dev, live: true };
        this.sources.set(node.id, s);
        navigator.mediaDevices?.getUserMedia({ video: dev ? { deviceId: { exact: dev } } : { width: 1280, height: 720 }, audio: false }).then((stream) => {
          if (this.sources.get(node.id) !== s) { stream.getTracks().forEach((t) => t.stop()); return; }
          const v = document.createElement('video');
          Object.assign(v, { muted: true, playsInline: true, srcObject: stream });
          v.play().catch(() => {});
          s.video = v; s.stream = stream;
        }).catch((err) => { s.error = String(err.message ?? err); this.errors.set(node.id, `Camera: ${s.error}`); });
      }
      return this.movingTex(s, params);
    }
    return null;
  }

  fit(img, mode, c = document.createElement('canvas'), iw = img.width, ih = img.height) {
    if (c.width !== this.w) c.width = this.w;
    if (c.height !== this.h) c.height = this.h;
    const g = c.getContext('2d');
    g.clearRect(0, 0, this.w, this.h);
    const r = mode === 'stretch' ? null : (mode === 'contain' ? Math.min : Math.max)(this.w / iw, this.h / ih);
    if (!r) g.drawImage(img, 0, 0, this.w, this.h);
    else { const w = iw * r; const h = ih * r; g.drawImage(img, (this.w - w) / 2, (this.h - h) / 2, w, h); }
    return c;
  }

  upload(tex, canvas) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  }

  /** Values of a node's params this frame (signals applied). */
  valuesOf(node, signals) {
    const def = this.ops[node.op]; const out = {};
    for (const p of def.params ?? []) {
      const base = node.params[p.id] ?? p.default;
      const b = node.binds?.[p.id];
      out[p.id] = b && signals ? signals.apply(`${node.id}.${p.id}`, base, b, p) : base;
    }
    return out;
  }

  /** Draw every node the output needs (plus `extra` nodes, e.g. selected previews). */
  render(patch, signals, time, extra = []) {
    const gl = this.gl;
    const order = renderOrder(patch, patch.output, this.ops);
    for (const id of extra) for (const x of renderOrder(patch, id, this.ops)) if (!order.includes(x)) order.push(x);
    for (const id of [...this.targets.keys()]) if (!patch.nodes[id]) { this.freeTarget(this.targets.get(id)); this.targets.delete(id); this.errors.delete(id); }
    for (const id of [...this.sources.keys()]) if (!patch.nodes[id] || !this.ops[patch.nodes[id].op]?.source) this.dropSource(id);
    gl.bindVertexArray(this.vao);
    gl.viewport(0, 0, this.w, this.h);
    this.last = {};
    for (const id of order) {
      const node = patch.nodes[id];
      const def = this.ops[node.op];
      if (def.kind === 'signal') continue; // numbers, evaluated by the app
      if (node.bypass && def.inputs) continue; // shows its first input instead
      const p = this.programFor(node);
      const t = this.target(node);
      if (!p.prog) { gl.bindFramebuffer(gl.FRAMEBUFFER, t.a.fbo); gl.clearColor(0.25, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); continue; }
      if (t.b) { const x = t.a; t.a = t.b; t.b = x; } // last frame becomes uPrev
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.a.fbo);
      gl.useProgram(p.prog);
      gl.uniform2f(this.uni(p, 'uRes'), this.w, this.h);
      gl.uniform1f(this.uni(p, 'uTime'), time);
      const vals = this.valuesOf(node, signals);
      this.last[id] = vals;
      for (const pd of def.params ?? []) {
        const l = this.uni(p, `p_${pd.id}`); if (l === null) continue;
        const v = vals[pd.id];
        if (pd.type === 'color') gl.uniform3f(l, v[0], v[1], v[2]);
        else if (pd.type === 'choice') gl.uniform1f(l, Math.max(0, pd.options.indexOf(v)));
        else if (pd.type !== 'text') gl.uniform1f(l, v);
      }
      for (let i = 0; i < 4; i++) {
        let tex = null;
        if (i === 3 && def.source) { tex = this.sourceTex(node, vals); if (def.source !== 'camera' || !this.sources.get(id)?.error) this.errors.delete(id); if (this.sources.get(id)?.error) this.errors.set(id, `Camera: ${this.sources.get(id).error}`); }
        else { const src = resolveBypass(patch, node.inputs[i]); tex = src && src !== id ? this.texOf(src) : null; }
        gl.activeTexture(gl.TEXTURE0 + i);
        gl.bindTexture(gl.TEXTURE_2D, tex ?? this.blank);
        gl.uniform1i(this.uni(p, `uIn${i}`), i);
        gl.uniform1f(this.uni(p, `uHas${i}`), tex ? 1 : 0);
      }
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, t.b ? t.b.tex : this.blank);
      gl.uniform1i(this.uni(p, 'uPrev'), 4);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    return order;
  }

  /** Show a node's image on the canvas (whole canvas, or the bottom-left w×h corner). */
  present(id, w = this.w, h = this.h) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.copy);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, (id && this.texOf(id)) || this.blank);
    gl.uniform1i(gl.getUniformLocation(this.copy, 'uTex'), 0);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Copy a node's image into a small 2D canvas (node previews). */
  preview(id, ctx) {
    const w = ctx.canvas.width; const h = ctx.canvas.height;
    this.present(id, w, h);
    ctx.drawImage(this.canvas, 0, this.h - h, w, h, 0, 0, w, h);
  }

  /** Average colour + pixels of a node (tests, screenshots). */
  read(id, w = 64, h = 36) {
    const gl = this.gl;
    this.present(id, w, h);
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    let r = 0; let g = 0; let b = 0;
    for (let i = 0; i < px.length; i += 4) { r += px[i]; g += px[i + 1]; b += px[i + 2]; }
    const n = w * h;
    return { mean: [r / n, g / n, b / n], px, w, h };
  }

  /** PNG of a node at the engine size (for the AI agent). */
  snapshot(id, maxW = 640) {
    const w = Math.min(maxW, this.w); const h = Math.round(w * this.h / this.w);
    this.present(id, w, h);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    c.getContext('2d').drawImage(this.canvas, 0, this.h - h, w, h, 0, 0, w, h);
    return c.toDataURL('image/png');
  }
}

/** Shader errors with line numbers of the user's own code (the header is hidden). */
export function cleanError(msg) {
  return msg.split('\n').filter(Boolean).slice(0, 6).join('\n').slice(0, 600);
}
