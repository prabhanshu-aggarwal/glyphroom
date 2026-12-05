// WebGL2 instanced glyph renderer + the camera / reveal logic for one portrait.
import { buildAtlas, GLYPHS, SCRAMBLE_COUNT, TILE_INSET_X, TILE_INSET_Y, TILE_W, TILE_H } from './glyphs.js';
import { CELL_ASPECT, STRIDE } from './portrait.js';
import { EyeController } from './eyes.js';

const MAX_IMPACTS = 16;
export const STAGE_COLOR = [0.016, 0.016, 0.02];
export const REVEAL_ZOOM = 3.3;

const VERT = `#version 300 es
precision highp float;
in vec2 aCorner;
in vec2 aHome;
in vec4 aInfo;   // alpha, rand, dist, hair
in vec2 aMotion; // shoulder weight
in vec4 aDyn;    // glyph, r, g, b

uniform vec2 uRes;
uniform vec3 uCam;      // px per world unit, cam x, cam y
uniform vec2 uCell;
uniform float uReveal;
uniform float uNow;
uniform float uMotion;
uniform float uScramble;
uniform float uSpeed;
uniform float uGlow;    // 1 = soft glow pass, 0 = crisp pass
uniform vec4 uImpacts[${MAX_IMPACTS}];
uniform vec4 uAtlas;    // cols, rows, tileW, tileH
uniform vec4 uInset;    // inset x, inset y (px)

out vec2 vUV;
out vec4 vColor;

float hash(float n) { return fract(sin(n * 127.1) * 43758.5453); }

void main() {
  float rnd = aInfo.y;
  float alpha = aInfo.x;
  float glyph = aDyn.x;
  vec3 col = aDyn.yzw;
  float size = 1.0;

  // ---- reveal: scramble -> settle, starting at the eyes ----
  float tStart = (0.10 + aInfo.z * 2.35 + rnd * 0.30) / uSpeed;
  float dur = 0.78 / uSpeed;
  float p = (uReveal - tStart) / dur;
  if (p < 0.0) {
    float near = 1.0 - smoothstep(0.0, 0.3, aInfo.z);
    float slot = floor(uReveal * 15.0 / uSpeed);
    float on = step(0.84, hash(rnd * 91.7 + slot)) * near * step(0.0, uReveal);
    alpha *= on;
    glyph = floor(hash(rnd * 53.1 + slot) * uScramble);
    col = mix(col, vec3(1.0), 0.75);
    size = 0.9;
  } else if (p < 1.0) {
    float slot = floor((uReveal * 14.0 + rnd * 5.0) / uSpeed);
    float settled = step(hash(rnd * 17.3 + slot * 0.37), smoothstep(0.45, 1.0, p));
    float rg = floor(hash(rnd * 53.1 + slot) * uScramble);
    glyph = mix(rg, glyph, settled);
    float bright = (1.0 - smoothstep(0.2, 1.0, p));
    col = mix(col, vec3(1.0), 0.5 * bright * (1.0 - settled * 0.6));
    size = 1.0 + 0.12 * (1.0 - p);
  }

  vec2 pos = aHome;
  vec2 disp = vec2(0.0);

  // ---- ambient life: outer hair sways, shoulders breathe ----
  float hair = aInfo.w;
  float sh = aMotion.x;
  float ph = uNow * 1.05 + aHome.x * 0.11 + aHome.y * 0.045 + rnd * 0.9;
  disp.x += sin(ph) * 0.6 * hair * uMotion;
  disp.y += sin(ph * 1.3 + 1.7) * 0.45 * hair * uMotion;
  disp.y += sin(uNow * 1.5) * 0.85 * sh * uMotion;

  // ---- touch: scatter then spring back ----
  float lift = 0.0;
  for (int i = 0; i < ${MAX_IMPACTS}; i++) {
    vec4 im = uImpacts[i];
    float age = uNow - im.z;
    if (age < 0.0 || age > 2.2 || im.w <= 0.0) continue;
    vec2 dv = pos - im.xy;
    float dd = length(dv);
    float R = 17.0;
    if (dd > R) continue;
    float fall = 1.0 - dd / R;
    fall *= fall;
    float g = (age / 0.16) * exp(1.0 - age / 0.16);
    float ang = (rnd - 0.5) * 3.4;
    vec2 dir = dv / (dd + 0.001);
    dir = vec2(dir.x * cos(ang) - dir.y * sin(ang), dir.x * sin(ang) + dir.y * cos(ang));
    float amp = im.w * (3.0 + fract(rnd * 7.3) * 11.0);
    disp += dir * fall * g * amp;
    lift += fall * g * im.w;
  }
  col = mix(col, vec3(1.0), clamp(lift * 0.4, 0.0, 0.55));

  size *= 1.0 + 1.2 * uGlow;
  alpha *= mix(1.0, 0.2, uGlow);
  vec2 world = pos + disp + (aCorner - 0.5) * uCell * size * 1.03;
  vec2 px = (world - uCam.yz) * uCam.x;
  gl_Position = vec4(px.x / (uRes.x * 0.5), -px.y / (uRes.y * 0.5), 0.0, 1.0);

  float gi = clamp(floor(glyph + 0.5), 0.0, 255.0);
  vec2 tile = vec2(mod(gi, uAtlas.x), floor(gi / uAtlas.x));
  vec2 tpx = tile * uAtlas.zw + uInset.xy + aCorner * (uAtlas.zw - 2.0 * uInset.xy);
  vUV = tpx / (uAtlas.xy * uAtlas.zw);
  vColor = vec4(col, alpha);
}
`;

const FRAG = `#version 300 es
precision mediump float;
in vec2 vUV;
in vec4 vColor;
uniform sampler2D uTex;
uniform float uBias;
out vec4 outColor;
void main() {
  float a = texture(uTex, vUV, uBias).a;
  a = clamp(a * 1.25, 0.0, 1.0) * vColor.a;
  outColor = vec4(vColor.rgb * a, a);
}
`;

// Ambient character field that fills the whole page around the person: tinted with the
// photo's own hair / skin / clothing colours, brightest near the silhouette, and it
// scatters when touched. It is hidden behind the person so the portrait stays clean.
const VERT_BG = `#version 300 es
precision highp float;
in vec2 aCorner;

uniform vec2 uRes;
uniform vec3 uCam;
uniform vec2 uGrid;
uniform vec2 uCellPx;
uniform vec2 uWorld;
uniform float uReveal;
uniform float uNow;
uniform float uMotion;
uniform float uScramble;
uniform vec3 uPal[3];
uniform vec4 uImpacts[${MAX_IMPACTS}];
uniform vec4 uAtlas;
uniform vec4 uInset;
uniform sampler2D uMask;

out vec2 vUV;
out vec4 vColor;

float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

void main() {
  float id = float(gl_InstanceID);
  vec2 cell = vec2(mod(id, uGrid.x), floor(id / uGrid.x));
  float rnd = h2(cell);
  vec2 pos = (cell + 0.5) * uCellPx;

  // Where is this cell relative to the person? (silhouette mask, blurred via mip levels)
  vec2 wp = (pos - uRes * 0.5) / uCam.x + uCam.yz;
  vec2 uv = wp / uWorld;
  vec2 uvc = clamp(uv, 0.0, 1.0);
  float outd = length((uv - uvc) * vec2(1.0, 0.6));
  float near = textureLod(uMask, uvc, 4.5).r * exp(-outd * 5.0);
  float inside = textureLod(uMask, uvc, 1.5).r * step(outd, 0.004);

  float dens = 0.3 + 0.55 * near;
  float show = step(h2(cell + 7.7), dens);
  float slot = floor(uNow * (0.35 + rnd * 0.8) * uMotion + rnd * 10.0);
  float glyph = floor(h2(cell + slot * 0.173) * uScramble);
  float tw = pow(h2(cell * 1.7 + floor(uNow * 1.6 * uMotion + rnd * 7.0)), 6.0);

  float alpha = (0.2 + 0.6 * near + 0.7 * tw) * show * (1.0 - 0.96 * smoothstep(0.1, 0.6, inside));
  alpha *= smoothstep(0.8, 3.2, uReveal);
  alpha = min(alpha, 0.9);

  float pick = h2(cell + 3.3);
  vec3 col = pick < 0.45 ? uPal[0] : (pick < 0.75 ? uPal[1] : uPal[2]);
  col = clamp(col * (0.55 + 0.6 * near + 0.5 * tw), 0.0, 1.0);

  // Touch: the field scatters and springs back like the portrait does.
  vec2 disp = vec2(0.0);
  for (int i = 0; i < ${MAX_IMPACTS}; i++) {
    vec4 im = uImpacts[i];
    float age = uNow - im.z;
    if (age < 0.0 || age > 2.2 || im.w <= 0.0) continue;
    vec2 dv = wp - im.xy;
    float dd = length(dv);
    float R = 26.0;
    if (dd > R) continue;
    float f = 1.0 - dd / R;
    f *= f;
    float g = (age / 0.16) * exp(1.0 - age / 0.16);
    float ang = (rnd - 0.5) * 3.0;
    vec2 dir = dv / (dd + 0.001);
    dir = vec2(dir.x * cos(ang) - dir.y * sin(ang), dir.x * sin(ang) + dir.y * cos(ang));
    disp += dir * f * g * im.w * (4.0 + fract(rnd * 7.3) * 9.0);
    col = mix(col, vec3(1.0), clamp(f * g * 0.4, 0.0, 0.5));
  }

  vec2 px = pos + disp * uCam.x + (aCorner - 0.5) * uCellPx * 0.9;
  gl_Position = vec4(px.x / (uRes.x * 0.5) - 1.0, 1.0 - px.y / (uRes.y * 0.5), 0.0, 1.0);

  float gi = clamp(floor(glyph + 0.5), 0.0, 255.0);
  vec2 tile = vec2(mod(gi, uAtlas.x), floor(gi / uAtlas.x));
  vec2 tpx = tile * uAtlas.zw + uInset.xy + aCorner * (uAtlas.zw - 2.0 * uInset.xy);
  vUV = tpx / (uAtlas.xy * uAtlas.zw);
  vColor = vec4(col, alpha);
}
`;

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error('Shader compile failed: ' + log);
  }
  return sh;
}

let sharedAtlas = null;
function getAtlas() {
  if (!sharedAtlas) sharedAtlas = buildAtlas();
  return sharedAtlas;
}

const ease = (t) => t * t * (3 - 2 * t);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

export class LivePortrait {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} portrait from buildPortrait()
   * @param {{transparent?: boolean, preserve?: boolean, reducedMotion?: boolean}} opts
   */
  constructor(canvas, portrait, opts = {}) {
    this.canvas = canvas;
    this.portrait = portrait;
    this.opts = opts;
    this.dyn = portrait.dyn.slice();
    this.eyes = new EyeController(portrait, this.dyn);
    this.impacts = new Float32Array(MAX_IMPACTS * 4);
    this.impactHead = 0;
    this.cam = { scale: 1, x: 0, y: 0 };
    this.insets = { top: 0, bottom: 0 }; // device px covered by overlays
    this.dpr = 1;
    this.width = 1; // device px
    this.height = 1;
    this.lost = false;

    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: !!opts.preserve,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('webgl2-unavailable');
    this.gl = gl;
    this.onLost = (e) => {
      e.preventDefault();
      this.lost = true;
    };
    canvas.addEventListener('webglcontextlost', this.onLost);
    this.init();
  }

  init() {
    const gl = this.gl;
    const p = this.portrait;
    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('Program link failed: ' + gl.getProgramInfoLog(prog));
    this.prog = prog;
    gl.useProgram(prog);

    this.u = {};
    for (const name of ['uRes', 'uCam', 'uCell', 'uReveal', 'uNow', 'uMotion', 'uScramble', 'uSpeed', 'uGlow', 'uBias', 'uImpacts', 'uAtlas', 'uInset', 'uTex']) {
      this.u[name] = gl.getUniformLocation(prog, name);
    }

    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);

    // Unit quad (instanced triangle strip).
    this.quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    const aCorner = gl.getAttribLocation(prog, 'aCorner');
    gl.enableVertexAttribArray(aCorner);
    gl.vertexAttribPointer(aCorner, 2, gl.FLOAT, false, 0, 0);

    // Static per-glyph data.
    this.statBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.statBuf);
    gl.bufferData(gl.ARRAY_BUFFER, p.stat, gl.STATIC_DRAW);
    const bytes = STRIDE * 4;
    const bind = (name, size, offset) => {
      const loc = gl.getAttribLocation(prog, name);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, bytes, offset * 4);
      gl.vertexAttribDivisor(loc, 1);
    };
    bind('aHome', 2, 0);
    bind('aInfo', 4, 2);
    bind('aMotion', 2, 6);

    // Dynamic glyph + colour data.
    this.dynBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dynBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.dyn, gl.DYNAMIC_DRAW);
    const aDyn = gl.getAttribLocation(prog, 'aDyn');
    gl.enableVertexAttribArray(aDyn);
    gl.vertexAttribPointer(aDyn, 4, gl.FLOAT, false, 16, 0);
    gl.vertexAttribDivisor(aDyn, 1);

    // Glyph atlas.
    const atlas = getAtlas();
    this.atlas = atlas;
    this.tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas.canvas);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.uniform1i(this.u.uTex, 0);
    gl.uniform2f(this.u.uCell, 1, CELL_ASPECT);
    gl.uniform4f(this.u.uAtlas, atlas.cols, atlas.rows, TILE_W, TILE_H);
    gl.uniform4f(this.u.uInset, TILE_INSET_X, TILE_INSET_Y, 0, 0);
    gl.uniform1f(this.u.uScramble, Math.min(SCRAMBLE_COUNT, GLYPHS.length));

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);

    this.initBackground();
  }

  /** Ambient character field + silhouette mask used to keep it behind the person. */
  initBackground() {
    const gl = this.gl;
    const p = this.portrait;
    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT_BG));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('BG link failed: ' + gl.getProgramInfoLog(prog));
    this.bgProg = prog;
    gl.useProgram(prog);
    this.bu = {};
    for (const name of ['uRes', 'uCam', 'uGrid', 'uCellPx', 'uWorld', 'uReveal', 'uNow', 'uMotion', 'uScramble', 'uPal', 'uImpacts', 'uAtlas', 'uInset', 'uMask', 'uTex', 'uBias']) {
      this.bu[name] = gl.getUniformLocation(prog, name);
    }

    this.bgVao = gl.createVertexArray();
    gl.bindVertexArray(this.bgVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    const aCorner = gl.getAttribLocation(prog, 'aCorner');
    gl.enableVertexAttribArray(aCorner);
    gl.vertexAttribPointer(aCorner, 2, gl.FLOAT, false, 0, 0);

    // Silhouette mask (one texel per glyph cell), mipmapped so we can sample blurred versions.
    this.maskTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, p.cols, p.rows, 0, gl.RED, gl.UNSIGNED_BYTE, p.alphaMask);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.activeTexture(gl.TEXTURE0);

    gl.uniform1i(this.bu.uTex, 0);
    gl.uniform1i(this.bu.uMask, 1);
    gl.uniform1f(this.bu.uBias, 0);
    gl.uniform2f(this.bu.uWorld, p.world.w, p.world.h);
    gl.uniform4f(this.bu.uAtlas, this.atlas.cols, this.atlas.rows, TILE_W, TILE_H);
    gl.uniform4f(this.bu.uInset, TILE_INSET_X, TILE_INSET_Y, 0, 0);
    gl.uniform1f(this.bu.uScramble, Math.min(SCRAMBLE_COUNT, GLYPHS.length));
    gl.uniform3fv(this.bu.uPal, p.palette);
  }

  drawBackground(reveal, now, motion, settledScale) {
    const gl = this.gl;
    const cellW = Math.max(6 * this.dpr, settledScale * 2.3);
    const cellH = cellW * CELL_ASPECT;
    const cols = Math.ceil(this.width / cellW) + 1;
    const rows = Math.ceil(this.height / cellH) + 1;
    gl.useProgram(this.bgProg);
    gl.bindVertexArray(this.bgVao);
    gl.uniform2f(this.bu.uRes, this.width, this.height);
    gl.uniform3f(this.bu.uCam, this.cam.scale, this.cam.x, this.cam.y);
    gl.uniform2f(this.bu.uGrid, cols, rows);
    gl.uniform2f(this.bu.uCellPx, cellW, cellH);
    gl.uniform1f(this.bu.uReveal, reveal);
    gl.uniform1f(this.bu.uNow, now);
    gl.uniform1f(this.bu.uMotion, motion);
    gl.uniform4fv(this.bu.uImpacts, this.impacts);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, cols * rows);
  }

  /** Set the drawing-buffer size in device pixels. */
  setSize(width, height, dpr = 1) {
    this.width = Math.max(1, Math.round(width));
    this.height = Math.max(1, Math.round(height));
    this.dpr = dpr;
    if (this.canvas.width !== this.width) this.canvas.width = this.width;
    if (this.canvas.height !== this.height) this.canvas.height = this.height;
  }

  addImpact(wx, wy, now, strength = 1) {
    const o = this.impactHead * 4;
    this.impacts[o] = wx;
    this.impacts[o + 1] = wy;
    this.impacts[o + 2] = now;
    this.impacts[o + 3] = strength;
    this.impactHead = (this.impactHead + 1) % MAX_IMPACTS;
  }

  clearImpacts() {
    this.impacts.fill(0);
  }

  /** Convert a point in CSS px (relative to the canvas) to world coordinates. */
  screenToWorld(cssX, cssY) {
    const { scale, x, y } = this.cam;
    return {
      x: (cssX * this.dpr - this.width / 2) / scale + x,
      y: (cssY * this.dpr - this.height / 2) / scale + y,
    };
  }

  worldToScreen(wx, wy) {
    const { scale, x, y } = this.cam;
    return { x: ((wx - x) * scale + this.width / 2) / this.dpr, y: ((wy - y) * scale + this.height / 2) / this.dpr };
  }

  computeCamera(reveal, mode, reduced) {
    const { subject, world, anchor } = this.portrait;
    const vw = this.width, vh = this.height;
    let scale, cx, cy;
    if (mode === 'content') {
      const c = this.portrait.content;
      scale = Math.min(vw / (c.right - c.left), vh / (c.bottom - c.top));
      cx = (c.left + c.right) / 2;
      cy = (c.top + c.bottom) / 2;
    } else if (mode === 'world') {
      scale = Math.min(vw / world.w, vh / world.h);
      cx = world.w / 2;
      cy = world.h / 2;
    } else {
      // The portrait fills the page; header / buttons float over it, so frame within the free area.
      const insetT = this.insets.top, insetB = this.insets.bottom;
      const availH = Math.max(1, vh - insetT - insetB);
      const { top, bottom, left, right } = this.portrait.content;
      // Head-and-shoulders fit, then zoom in a little more so the shoulders run off the sides of
      // the screen (no visible edge), but never so far that the hair or chin get cropped.
      let fit = Math.min(vw / subject.w, availH / subject.h);
      const coverW = vw / ((right - left) * 0.94);
      const maxZoom = availH / (6.4 * this.portrait.dWorld);
      fit = Math.min(Math.max(fit, coverW), Math.max(fit, maxZoom));
      const viewH = availH / fit;
      const viewW = vw / fit;
      cx = viewW >= right - left ? (left + right) / 2 : Math.min(Math.max(subject.cx, left + viewW / 2), right - viewW / 2);
      if (bottom - top <= viewH * 0.96) {
        cy = (top + bottom) / 2; // whole person fits: centre them
      } else {
        // Taller than the view: head and shoulders, without showing empty space at either end.
        const lo = top - 0.08 * viewH + viewH / 2;
        const hi = bottom + 0.03 * viewH - viewH / 2;
        cy = Math.min(Math.max(subject.cy, lo), Math.max(lo, hi));
      }
      scale = fit;
      if (!reduced) {
        // Start tight on the eyes, pull back between ~1s and ~3.2s.
        const e = ease(clamp01((reveal - 1.0) / 2.2));
        const zoom = Math.exp(Math.log(REVEAL_ZOOM) * (1 - e));
        scale = fit * zoom;
        cx = anchor.x + (cx - anchor.x) * e;
        cy = anchor.y + (cy - anchor.y) * e;
      }
      // Shift so the content sits in the free area between the overlays.
      cy -= (insetT - insetB) / 2 / scale;
    }
    this.cam = { scale, x: cx, y: cy };
    return this.cam;
  }

  /**
   * state: { reveal, now, motion (0..1), gx, gy, blink, mode, reduced, speed }
   */
  draw(state) {
    if (this.lost) return;
    const gl = this.gl;
    const { reveal, now, motion = 1, gx = 0, gy = 0, blink = 0, mode = 'fit', reduced = false, speed = 1 } = state;

    const uploaded = this.eyes.update(gx, gy, blink);
    if (uploaded) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.dynBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.dyn, 0, uploaded);
    }

    const settled = this.computeCamera(1e3, mode, true); // final framing (no intro zoom)
    const cam = this.computeCamera(reveal, mode, reduced);
    gl.viewport(0, 0, this.width, this.height);
    if (this.opts.transparent) gl.clearColor(0, 0, 0, 0);
    else gl.clearColor(STAGE_COLOR[0], STAGE_COLOR[1], STAGE_COLOR[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    const decorate = !this.opts.transparent;
    if (decorate) this.drawBackground(reveal, now, motion, settled.scale);

    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);
    gl.uniform2f(this.u.uRes, this.width, this.height);
    gl.uniform3f(this.u.uCam, cam.scale, cam.x, cam.y);
    gl.uniform1f(this.u.uReveal, reveal);
    gl.uniform1f(this.u.uNow, now);
    gl.uniform1f(this.u.uMotion, motion);
    gl.uniform1f(this.u.uSpeed, speed);
    gl.uniform4fv(this.u.uImpacts, this.impacts);
    gl.uniform1f(this.u.uGlow, 0);
    gl.uniform1f(this.u.uBias, 0);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.portrait.n);
  }

  dispose() {
    const gl = this.gl;
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    if (!gl) return;
    gl.deleteBuffer(this.quad);
    gl.deleteBuffer(this.statBuf);
    gl.deleteBuffer(this.dynBuf);
    gl.deleteTexture(this.tex);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.prog);
    gl.deleteProgram(this.bgProg);
    gl.deleteVertexArray(this.bgVao);
    gl.deleteTexture(this.maskTex);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    this.gl = null;
  }
}
