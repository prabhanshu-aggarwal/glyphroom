// Turns a photo + person mask + face landmarks into a grid of coloured glyphs.
import { RAMP_LEN, IDX_V, IDX_UP, IDX_DOWN, IDX_H } from './glyphs.js';

export const COLS = 176;
export const CELL_ASPECT = 5 / 3; // cell height / cell width in world units
export const ROWS = Math.round((COLS * 16) / 9 / CELL_ASPECT);
export const WORLD_W = COLS;
export const WORLD_H = ROWS * CELL_ASPECT;
export const SAMPLE = 6; // pixels per cell in the working "cell image"
export const STRIDE = 8; // floats per instance in the static buffer

const CROP_ASPECT = WORLD_W / WORLD_H; // ~9:16
const GRID_W = COLS * SAMPLE;
const GRID_H = ROWS * SAMPLE;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- Face mesh landmark groups (MediaPipe Face Landmarker, 478 points) ----
const FACE_OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
const EYE_DEFS = {
  // "R" is the subject's right eye (left side of the image)
  R: { outer: 33, inner: 133, upper: [246, 161, 160, 159, 158, 157, 173], lower: [7, 163, 144, 145, 153, 154, 155], iris: 468, ring: [469, 470, 471, 472] },
  L: { outer: 263, inner: 362, upper: [466, 388, 387, 386, 385, 384, 398], lower: [249, 390, 373, 374, 380, 381, 382], iris: 473, ring: [474, 475, 476, 477] },
};

// ---------------------------------------------------------------------------
// Analysis helpers
// ---------------------------------------------------------------------------
function fgBounds(a) {
  const { mw, mh, fg } = a;
  const colCount = new Uint32Array(mw);
  const rowCount = new Uint32Array(mh);
  let total = 0;
  for (let y = 0; y < mh; y++) {
    const o = y * mw;
    for (let x = 0; x < mw; x++) {
      if (fg[o + x] > 127) {
        colCount[x]++;
        rowCount[y]++;
        total++;
      }
    }
  }
  const tc = Math.max(2, mh * 0.004);
  const tr = Math.max(2, mw * 0.004);
  let x0 = 0, x1 = mw - 1, y0 = 0, y1 = mh - 1;
  while (x0 < mw - 1 && colCount[x0] < tc) x0++;
  while (x1 > 0 && colCount[x1] < tc) x1--;
  while (y0 < mh - 1 && rowCount[y0] < tr) y0++;
  while (y1 > 0 && rowCount[y1] < tr) y1--;
  const sx = a.width / mw;
  const sy = a.height / mh;
  return { x0: x0 * sx, x1: (x1 + 1) * sx, y0: y0 * sy, y1: (y1 + 1) * sy, fraction: total / (mw * mh) };
}

export function hasPerson(a) {
  return fgBounds(a).fraction >= 0.015;
}

function mid(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function computeCrop(a, lm) {
  const W = a.width, H = a.height;
  const b = fgBounds(a);
  const fgW = Math.max(1, b.x1 - b.x0);
  const fgH = Math.max(1, b.y1 - b.y0);
  let cropW, cropH, cropX, cropY, eye, d;

  if (lm) {
    const eR = mid(lm[33], lm[133]);
    const eL = mid(lm[263], lm[362]);
    const eyeMid = { x: ((eR.x + eL.x) / 2) * W, y: ((eR.y + eL.y) / 2) * H };
    d = Math.hypot((eL.x - eR.x) * W, (eL.y - eR.y) * H);
    const faceCx = ((lm[234].x + lm[454].x) / 2) * W;
    // Render a wider area than the screen shows so the shoulders run off the edges
    // instead of ending in a hard vertical cut.
    cropW = clamp(fgW * 1.04, 5.8 * d, 7.6 * d);
    cropH = cropW / CROP_ASPECT;
    const cx = faceCx * 0.88 + ((b.x0 + b.x1) / 2) * 0.12;
    cropX = cx - cropW / 2;
    cropY = eyeMid.y - 0.3 * cropH;
    const minTop = b.y0 - 0.025 * cropH; // keep room above the hair
    if (cropY > minTop) cropY = minTop;
    eye = eyeMid;
  } else {
    cropW = Math.max(fgW * 1.12, fgH * 1.08 * CROP_ASPECT);
    cropH = cropW / CROP_ASPECT;
    cropX = (b.x0 + b.x1) / 2 - cropW / 2;
    cropY = b.y0 - 0.04 * cropH;
    d = fgW / 5.5;
    eye = { x: (b.x0 + b.x1) / 2, y: cropY + 0.24 * cropH };
  }
  return { x: cropX, y: cropY, w: cropW, h: cropH, eye, d, bounds: b };
}

function drawCrop(dst, src, srcW, srcH, crop, scaleX = 1, scaleY = 1) {
  const ctx = dst.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const ix0 = Math.max(0, crop.x), iy0 = Math.max(0, crop.y);
  const ix1 = Math.min(srcW, crop.x + crop.w), iy1 = Math.min(srcH, crop.y + crop.h);
  if (ix1 <= ix0 || iy1 <= iy0) return;
  const dx = ((ix0 - crop.x) / crop.w) * dst.width;
  const dy = ((iy0 - crop.y) / crop.h) * dst.height;
  const dw = ((ix1 - ix0) / crop.w) * dst.width;
  const dh = ((iy1 - iy0) / crop.h) * dst.height;
  ctx.drawImage(src, ix0 * scaleX, iy0 * scaleY, (ix1 - ix0) * scaleX, (iy1 - iy0) * scaleY, dx, dy, dw, dh);
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

// ---------------------------------------------------------------------------
// Cell sampling + shading (shared by the full build and live eye updates)
// ---------------------------------------------------------------------------
/** Average the colour of every cell in a tile. `pix` is RGBA for the tile. */
export function sampleTile(pix, tileCols, tileRows, weights, wStride, wOx, wOy) {
  const n = tileCols * tileRows;
  const r = new Float32Array(n), g = new Float32Array(n), b = new Float32Array(n), m = new Float32Array(n), L = new Float32Array(n);
  const pw = tileCols * SAMPLE;
  const inv = 1 / (SAMPLE * SAMPLE);
  for (let cy = 0; cy < tileRows; cy++) {
    for (let cx = 0; cx < tileCols; cx++) {
      let sr = 0, sg = 0, sb = 0, sw = 0;
      for (let py = 0; py < SAMPLE; py++) {
        const row = (cy * SAMPLE + py) * pw + cx * SAMPLE;
        const wrow = weights ? (wOy + cy * SAMPLE + py) * wStride + wOx + cx * SAMPLE : 0;
        for (let px = 0; px < SAMPLE; px++) {
          const o = (row + px) * 4;
          const w = weights ? weights[wrow + px] / 255 : 1;
          sr += pix[o] * w;
          sg += pix[o + 1] * w;
          sb += pix[o + 2] * w;
          sw += w;
        }
      }
      const i = cy * tileCols + cx;
      m[i] = sw * inv;
      if (sw > 1e-3) {
        r[i] = sr / sw / 255;
        g[i] = sg / sw / 255;
        b[i] = sb / sw / 255;
        L[i] = 0.2126 * r[i] + 0.7152 * g[i] + 0.0722 * b[i];
      }
    }
  }
  return { w: tileCols, h: tileRows, r, g, b, m, L };
}

/** Map sampled colours to glyph index + display colour. Writes into `out`. */
export function shadeTile(tile, levels, out) {
  const { w, h, r, g, b, m, L } = tile;
  const range = levels.hi - levels.lo;
  const nl0 = new Float32Array(w * h);
  for (let i = 0; i < nl0.length; i++) nl0[i] = clamp((L[i] - levels.lo) / range, 0, 1);
  const at0 = (x, y, c) => {
    const xx = clamp(x, 0, w - 1), yy = clamp(y, 0, h - 1);
    const j = yy * w + xx;
    return m[j] > 0.3 ? nl0[j] : c;
  };
  // Unsharp mask: makes eyes, brows, lips and nostrils pop at this coarse resolution.
  const nl = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = nl0[y * w + x];
      let sum = 0, cnt = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          sum += at0(x + dx, y + dy, c);
          cnt++;
        }
      }
      nl[y * w + x] = clamp(c + (c - sum / cnt) * levels.sharpen, 0, 1);
    }
  }
  const at = (x, y, c) => {
    const xx = clamp(x, 0, w - 1), yy = clamp(y, 0, h - 1);
    const j = yy * w + xx;
    return m[j] > 0.3 ? nl[j] : c;
  };
  const ox = tile.ox || 0, oy = tile.oy || 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const c = nl[i];
      const n = Math.pow(c, levels.gamma);
      // Local contrast -> directional character on strong edges.
      const gx = at(x + 1, y, c) - at(x - 1, y, c);
      const gy = at(x, y + 1, c) - at(x, y - 1, c);
      const mag = Math.hypot(gx, gy);
      // Dither the ramp a little so flat areas read as texture, not horizontal bands.
      const jitter = Math.sin((ox + x) * 12.9898 + (oy + y) * 78.233) * 43758.5453;
      const hsh = jitter - Math.floor(jitter);
      let glyph = clamp(Math.floor(n * (RAMP_LEN - 1) + (hsh - 0.5) * 0.9 + 0.5), 1, RAMP_LEN - 1);
      if (mag > levels.edge && n > 0.12) {
        const ax = Math.abs(gx), ay = Math.abs(gy);
        if (ax > 2 * ay) glyph = IDX_V;
        else if (ay > 2 * ax) glyph = IDX_H;
        else glyph = gx * gy > 0 ? IDX_UP : IDX_DOWN;
      }
      // Display colour: keep the photo's hue, lift it so it reads on black.
      const target = 0.38 + 0.62 * n;
      const Y = Math.max(0.04, L[i]);
      const k = target / Y;
      let cr = r[i] * k, cg = g[i] * k, cb = b[i] * k;
      const Yo = 0.2126 * cr + 0.7152 * cg + 0.0722 * cb;
      // Strong lifts (dark skin / hair) would otherwise turn neon-orange: ease off saturation.
      const sat = clamp(1.12 - 0.16 * (k - 1), 0.62, 1.12);
      cr = Yo + (cr - Yo) * sat;
      cg = Yo + (cg - Yo) * sat;
      cb = Yo + (cb - Yo) * sat;
      const mx = Math.max(cr, cg, cb);
      if (mx > 1) {
        // Keep hue when over-bright: blend towards white a little rather than clipping.
        const s = 1 / mx;
        cr *= s; cg *= s; cb *= s;
      }
      out.glyph[i] = glyph;
      out.r[i] = clamp(cr, 0, 1);
      out.g[i] = clamp(cg, 0, 1);
      out.b[i] = clamp(cb, 0, 1);
    }
  }
}

// ---------------------------------------------------------------------------
// Eye geometry (pixels in the cell image)
// ---------------------------------------------------------------------------
function pointInPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], bpt = poly[j];
    if (a.y > y !== bpt.y > y && x < ((bpt.x - a.x) * (y - a.y)) / (bpt.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function buildEye(def, lm, toPx, pix) {
  const P = (i) => toPx(lm[i]);
  const outer = P(def.outer), inner = P(def.inner);
  const upperLine = [outer, ...def.upper.map(P), inner].sort((p, q) => p.x - q.x);
  const lowerLine = [outer, ...def.lower.map(P), inner].sort((p, q) => p.x - q.x);
  const poly = [outer, ...def.upper.map(P), inner, ...def.lower.map(P).reverse()];
  const ring = def.ring.map(P);
  const ic = P(def.iris);
  const iris = {
    cx: ic.x,
    cy: ic.y,
    rx: (Math.max(...ring.map((p) => p.x)) - Math.min(...ring.map((p) => p.x))) / 2,
    ry: (Math.max(...ring.map((p) => p.y)) - Math.min(...ring.map((p) => p.y))) / 2,
  };
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of poly) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  const width = Math.hypot(inner.x - outer.x, inner.y - outer.y);
  const eye = { poly, upperLine, lowerLine, iris, outer, inner, width, bbox: { minX, maxX, minY, maxY } };

  // Colours: sclera (brightest part of the opening), iris, eyelid skin.
  const W = GRID_W;
  const samples = [];
  const irisSamples = [];
  for (let y = Math.floor(minY); y <= Math.ceil(maxY); y++) {
    for (let x = Math.floor(minX); x <= Math.ceil(maxX); x++) {
      if (!pointInPoly(x + 0.5, y + 0.5, poly)) continue;
      const o = (y * W + x) * 4;
      const px = [pix[o], pix[o + 1], pix[o + 2]];
      const l = 0.2126 * px[0] + 0.7152 * px[1] + 0.0722 * px[2];
      const dx = (x - iris.cx) / (iris.rx * 1.2), dy = (y - iris.cy) / (iris.ry * 1.2);
      if (dx * dx + dy * dy < 1) irisSamples.push({ px, l });
      else samples.push({ px, l });
    }
  }
  const avgOf = (arr, fallback) => {
    if (!arr.length) return fallback;
    const s = [0, 0, 0];
    for (const a of arr) { s[0] += a.px[0]; s[1] += a.px[1]; s[2] += a.px[2]; }
    return s.map((v) => v / arr.length);
  };
  samples.sort((p, q) => q.l - p.l);
  irisSamples.sort((p, q) => p.l - q.l);
  eye.sclera = avgOf(samples.slice(0, Math.max(1, Math.floor(samples.length * 0.45))), [225, 215, 210]);
  eye.irisColor = avgOf(irisSamples.slice(0, Math.max(1, Math.floor(irisSamples.length * 0.7))), [60, 40, 30]);
  // Lid skin: a strip above the upper lid.
  const lid = [];
  for (let t = 0.2; t <= 0.8; t += 0.1) {
    const x = outer.x + (inner.x - outer.x) * t;
    const yTop = yAt(upperLine, x);
    const y = Math.round(yTop - (maxY - minY) * 0.55 - 2);
    for (let dx = -1; dx <= 1; dx++) {
      const xx = Math.round(x) + dx;
      if (xx < 0 || xx >= W || y < 0 || y >= GRID_H) continue;
      const o = (y * W + xx) * 4;
      lid.push({ px: [pix[o], pix[o + 1], pix[o + 2]] });
    }
  }
  eye.lid = avgOf(lid, [200, 160, 140]);
  eye.lash = eye.lid.map((v) => v * 0.42);
  return eye;
}

export function yAt(line, x) {
  if (x <= line[0].x) return line[0].y;
  for (let i = 1; i < line.length; i++) {
    if (x <= line[i].x) {
      const a = line[i - 1], b = line[i];
      const t = (x - a.x) / Math.max(1e-6, b.x - a.x);
      return a.y + (b.y - a.y) * t;
    }
  }
  return line[line.length - 1].y;
}

function eyesAreTrustworthy(eyeR, eyeL, d, lm, crop, W, H) {
  const dPx = d;
  if (!(dPx > 8)) return false;
  const cellToSrc = crop.w / GRID_W; // source px per cell-image px (x)
  const wR = eyeR.width * cellToSrc, wL = eyeL.width * cellToSrc;
  const ratioR = wR / dPx, ratioL = wL / dPx;
  if (ratioR < 0.22 || ratioR > 0.75 || ratioL < 0.22 || ratioL > 0.75) return false;
  if (ratioR / ratioL > 1.8 || ratioR / ratioL < 0.55) return false;
  const roll = Math.atan2((lm[263].y - lm[33].y) * H, (lm[263].x - lm[33].x) * W);
  if (Math.abs(roll) > (40 * Math.PI) / 180) return false;
  for (const e of [eyeR, eyeL]) {
    const open = ((e.bbox.maxY - e.bbox.minY) * (crop.h / GRID_H)) / (e.width * cellToSrc);
    if (open < 0.14) return false; // eyes closed or squinting in the photo
    if (!(e.iris.rx > 1 && e.iris.ry > 1)) return false;
    if (e.iris.cx < e.bbox.minX || e.iris.cx > e.bbox.maxX || e.iris.cy < e.bbox.minY || e.iris.cy > e.bbox.maxY) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Main build
// ---------------------------------------------------------------------------
/**
 * @param {HTMLCanvasElement} photo  upright photo (already downscaled)
 * @param {object} a  analysis from vision.js (or baked example)
 */
export function buildPortrait(photo, a) {
  const W = a.width, H = a.height;
  const lm = a.landmarks && a.landmarks.length >= 478 ? a.landmarks : null;
  const crop = computeCrop(a, lm);

  // 1. Cell image (colour) + mask image.
  const base = makeCanvas(GRID_W, GRID_H);
  drawCrop(base, photo, W, H, crop);
  const basePix = base.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, GRID_W, GRID_H).data;

  const maskSrc = makeCanvas(a.mw, a.mh);
  {
    const ctx = maskSrc.getContext('2d');
    const id = ctx.createImageData(a.mw, a.mh);
    for (let i = 0; i < a.mw * a.mh; i++) {
      id.data[i * 4] = a.fg[i];
      id.data[i * 4 + 1] = a.hair[i];
      id.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(id, 0, 0);
  }
  const maskCanvas = makeCanvas(GRID_W, GRID_H);
  drawCrop(maskCanvas, maskSrc, W, H, crop, a.mw / W, a.mh / H);
  const maskPix = maskCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, GRID_W, GRID_H).data;
  const maskR = new Uint8ClampedArray(GRID_W * GRID_H);
  const hairPx = new Uint8ClampedArray(GRID_W * GRID_H);
  for (let i = 0; i < maskR.length; i++) {
    maskR[i] = maskPix[i * 4];
    hairPx[i] = maskPix[i * 4 + 1];
  }

  // Landmark -> cell-image pixel mapping.
  const toPx = (p) => ({ x: ((p.x * W - crop.x) / crop.w) * GRID_W, y: ((p.y * H - crop.y) / crop.h) * GRID_H });

  // 2. Face oval: fill holes the segmentation may leave inside the face.
  let faceR = null;
  let face = null;
  if (lm) {
    const fc = makeCanvas(GRID_W, GRID_H);
    const ctx = fc.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    FACE_OVAL.forEach((idx, i) => {
      const p = toPx(lm[idx]);
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.closePath();
    ctx.fill();
    const d = ctx.getImageData(0, 0, GRID_W, GRID_H).data;
    faceR = new Uint8ClampedArray(GRID_W * GRID_H);
    for (let i = 0; i < faceR.length; i++) {
      faceR[i] = d[i * 4];
      if (faceR[i] > maskR[i]) maskR[i] = faceR[i];
    }
    const pts = FACE_OVAL.map((i) => toPx(lm[i]));
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    face = {
      cx: (minX + maxX) / 2 / SAMPLE, // cell units
      cy: (minY + maxY) / 2 / SAMPLE,
      rx: (maxX - minX) / 2 / SAMPLE,
      ry: (maxY - minY) / 2 / SAMPLE,
      chin: toPx(lm[152]).y / SAMPLE,
    };
  }

  // 3. Per-cell colour + coverage.
  const tile = sampleTile(basePix, COLS, ROWS, maskR, GRID_W, 0, 0);
  const hairCell = new Float32Array(COLS * ROWS);
  const faceCell = new Float32Array(COLS * ROWS);
  const alpha = new Float32Array(COLS * ROWS);
  const imgSX = crop.w / COLS; // source px per cell (x)
  const imgSY = crop.h / ROWS;
  for (let cy = 0; cy < ROWS; cy++) {
    for (let cx = 0; cx < COLS; cx++) {
      let hs = 0, fs = 0;
      for (let py = 0; py < SAMPLE; py++) {
        const o = (cy * SAMPLE + py) * GRID_W + cx * SAMPLE;
        for (let px = 0; px < SAMPLE; px++) {
          hs += hairPx[o + px];
          if (faceR) fs += faceR[o + px];
        }
      }
      const i = cy * COLS + cx;
      hairCell[i] = hs / (SAMPLE * SAMPLE * 255);
      faceCell[i] = fs / (SAMPLE * SAMPLE * 255);
      // Softly dissolve where the photo itself ends (cut-off shoulders / frame edge).
      const sx = crop.x + (cx + 0.5) * imgSX;
      const sy = crop.y + (cy + 0.5) * imgSY;
      const fade =
        smoothstep(0, 0.035 * W, Math.min(sx, W - sx)) *
        smoothstep(0, 0.02 * H, sy) *
        smoothstep(0, 0.11 * H, H - sy) *
        // ...and where our own render area ends, so no hard cut shows on wide screens.
        smoothstep(0, 0.04 * crop.w, Math.min(sx - crop.x, crop.x + crop.w - sx)) *
        smoothstep(0, 0.05 * crop.h, crop.y + crop.h - sy);
      alpha[i] = smoothstep(0.28, 0.72, tile.m[i]) * fade;
    }
  }

  // 4. Tone: auto-levels over the person, face-adaptive gamma so every skin tone reads.
  const hist = new Uint32Array(256);
  let count = 0;
  for (let i = 0; i < alpha.length; i++) {
    if (alpha[i] > 0.5) {
      hist[Math.min(255, (tile.L[i] * 255) | 0)]++;
      count++;
    }
  }
  const pct = (p) => {
    let acc = 0;
    const t = count * p;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= t) return i / 255;
    }
    return 1;
  };
  let lo = pct(0.03), hi = pct(0.985);
  if (hi - lo < 0.3) {
    const c = (hi + lo) / 2;
    lo = c - 0.15;
    hi = c + 0.15;
  }
  const levels = { lo, hi, gamma: 0.78, edge: 0.42, sharpen: 0.9 };
  let faceSum = 0, faceN = 0;
  for (let i = 0; i < alpha.length; i++) {
    if (faceCell[i] > 0.7) {
      faceSum += clamp((tile.L[i] - lo) / (hi - lo), 0, 1);
      faceN++;
    }
  }
  if (faceN > 20) {
    const meanFace = Math.max(0.06, faceSum / faceN);
    levels.gamma = clamp(Math.log(0.62) / Math.log(meanFace), 0.42, 1.1);
  }

  const shaded = {
    glyph: new Float32Array(COLS * ROWS),
    r: new Float32Array(COLS * ROWS),
    g: new Float32Array(COLS * ROWS),
    b: new Float32Array(COLS * ROWS),
  };
  shadeTile(tile, levels, shaded);

  // 5. Eyes.
  let eyes = null;
  if (lm) {
    try {
      const eyeR = buildEye(EYE_DEFS.R, lm, toPx, basePix);
      const eyeL = buildEye(EYE_DEFS.L, lm, toPx, basePix);
      if (eyesAreTrustworthy(eyeR, eyeL, crop.d, lm, crop, W, H)) {
        for (const e of [eyeR, eyeL]) {
          const b = e.bbox;
          const cx0 = clamp(Math.floor(b.minX / SAMPLE) - 1, 1, COLS - 2);
          const cy0 = clamp(Math.floor(b.minY / SAMPLE) - 1, 1, ROWS - 2);
          const cx1 = clamp(Math.ceil(b.maxX / SAMPLE) + 1, 2, COLS - 1);
          const cy1 = clamp(Math.ceil(b.maxY / SAMPLE) + 1, 2, ROWS - 1);
          e.cells = { x0: cx0, y0: cy0, x1: cx1, y1: cy1 }; // inner cells [x0,x1) [y0,y1)
        }
        eyes = [eyeR, eyeL];
      }
    } catch (err) {
      console.warn('Eye setup failed', err);
    }
  }
  const isEyeCell = new Uint8Array(COLS * ROWS);
  if (eyes) {
    for (const e of eyes) {
      for (let y = e.cells.y0; y < e.cells.y1; y++) for (let x = e.cells.x0; x < e.cells.x1; x++) isEyeCell[y * COLS + x] = 1;
    }
  }

  // 6. Anchor (reveal origin), chin and shoulders.
  const eyeCell = { x: ((crop.eye.x - crop.x) / crop.w) * COLS, y: ((crop.eye.y - crop.y) / crop.h) * ROWS };
  const anchor = { x: eyeCell.x, y: eyeCell.y * CELL_ASPECT };
  const dWorld = (crop.d / crop.w) * COLS;
  const chinWorldY = face ? face.chin * CELL_ASPECT : anchor.y + 1.9 * dWorld;

  // 7. Instances: eye cells first so they can be updated with one small upload.
  const rand = mulberry32(1337);
  const order = [];
  for (let i = 0; i < alpha.length; i++) if (alpha[i] > 0.05 && isEyeCell[i]) order.push(i);
  const eyeCount = order.length;
  for (let i = 0; i < alpha.length; i++) if (alpha[i] > 0.05 && !isEyeCell[i]) order.push(i);
  const n = order.length;

  const stat = new Float32Array(n * STRIDE);
  const dyn = new Float32Array(n * 4);
  const cellToInst = new Int32Array(COLS * ROWS).fill(-1);
  let maxDist = 1;
  const dists = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const i = order[k];
    const cx = i % COLS, cy = (i / COLS) | 0;
    const wx = cx + 0.5, wy = (cy + 0.5) * CELL_ASPECT;
    dists[k] = Math.hypot(wx - anchor.x, (wy - anchor.y) * 0.85);
    if (dists[k] > maxDist) maxDist = dists[k];
  }
  for (let k = 0; k < n; k++) {
    const i = order[k];
    const cx = i % COLS, cy = (i / COLS) | 0;
    const wx = cx + 0.5, wy = (cy + 0.5) * CELL_ASPECT;
    cellToInst[i] = k;
    // Hair that is outside the face moves a little.
    let hairW = 0;
    if (face) {
      const ex = (cx + 0.5 - face.cx) / face.rx, ey = (cy + 0.5 - face.cy) / face.ry;
      hairW = hairCell[i] * smoothstep(1.05, 1.45, Math.hypot(ex, ey));
    } else {
      hairW = hairCell[i] * 0.5;
    }
    const shoulder = smoothstep(chinWorldY + 0.4 * dWorld, chinWorldY + 2.2 * dWorld, wy);
    const o = k * STRIDE;
    stat[o] = wx;
    stat[o + 1] = wy;
    stat[o + 2] = alpha[i];
    stat[o + 3] = rand();
    stat[o + 4] = clamp(dists[k] / maxDist, 0, 1);
    stat[o + 5] = hairW;
    stat[o + 6] = shoulder;
    stat[o + 7] = 0;
    dyn[k * 4] = shaded.glyph[i];
    dyn[k * 4 + 1] = shaded.r[i];
    dyn[k * 4 + 2] = shaded.g[i];
    dyn[k * 4 + 3] = shaded.b[i];
  }

  // Silhouette mask (for the ambient background) and colour palette (hair / skin / clothes).
  const alphaMask = new Uint8Array(COLS * ROWS);
  const acc = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
  for (let i = 0; i < alpha.length; i++) {
    alphaMask[i] = Math.round(clamp(alpha[i], 0, 1) * 255);
    if (alpha[i] < 0.5) continue;
    const k = hairCell[i] > 0.5 ? 0 : faceCell[i] > 0.6 ? 1 : faceCell[i] < 0.1 && hairCell[i] < 0.2 ? 2 : -1;
    if (k < 0) continue;
    acc[k][0] += tile.r[i];
    acc[k][1] += tile.g[i];
    acc[k][2] += tile.b[i];
    acc[k][3]++;
  }
  const fallbackPal = [[1, 0.68, 0.45], [1, 0.8, 0.65], [0.55, 0.7, 1]];
  const palette = new Float32Array(9);
  acc.forEach((a, k) => {
    let c = fallbackPal[k];
    if (a[3] >= 10) {
      c = [a[0] / a[3], a[1] / a[3], a[2] / a[3]];
      const mx = Math.max(c[0], c[1], c[2], 0.05);
      // Normalise to a bright, slightly pastel version of the photo's own colour.
      c = c.map((v) => Math.min(1, (v / mx) * 0.88 + 0.12));
    }
    palette.set(c, k * 3);
  });

  // Subject box (head & shoulders, 3:4) the camera fits on screen.
  // Head & shoulders: ~5.3 eye-distances wide, centred about 1.5 eye-distances below the eyes.
  const subject = { cx: anchor.x, cy: anchor.y + 1.5 * dWorld, w: 5.3 * dWorld, h: 7.4 * dWorld };
  // Vertical extent of the visible person, used to frame the camera.
  let top = Infinity, bottom = -Infinity, left = Infinity, right = -Infinity;
  for (let k = 0; k < n; k++) {
    if (stat[k * STRIDE + 2] > 0.5) {
      const x = stat[k * STRIDE], y = stat[k * STRIDE + 1];
      if (y < top) top = y;
      if (y > bottom) bottom = y;
      if (x < left) left = x;
      if (x > right) right = x;
    }
  }
  if (!(top < bottom) || !(left < right)) {
    top = 0;
    bottom = WORLD_H;
    left = 0;
    right = WORLD_W;
  }
  const content = {
    top: Math.max(0, top - CELL_ASPECT),
    bottom: Math.min(WORLD_H, bottom + CELL_ASPECT),
    left: Math.max(0, left - 1),
    right: Math.min(WORLD_W, right + 1),
  };

  return {
    cols: COLS,
    rows: ROWS,
    n,
    eyeCount,
    stat,
    dyn,
    cellToInst,
    base: { canvas: base, pix: basePix },
    levels,
    eyes,
    hasFace: !!lm,
    anchor,
    dWorld,
    subject,
    content,
    alphaMask,
    palette,
    world: { w: WORLD_W, h: WORLD_H },
  };
}
