// Gaze + blink. The eyes are re-rendered into a tiny working canvas (iris slid
// inside the eye opening, eyelid skin drawn over it for blinks), then only the
// handful of glyph cells covering the eyes is re-sampled and re-shaded.
import { SAMPLE, sampleTile, shadeTile, yAt } from './portrait.js';

const rgb = (c) => `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`;

function tracePoly(ctx, poly) {
  ctx.beginPath();
  poly.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
}

export class EyeController {
  constructor(portrait, dyn) {
    this.portrait = portrait;
    this.dyn = dyn;
    this.state = null;
    this.eyes = (portrait.eyes || []).map((e) => this.prepare(e));
  }

  get enabled() {
    return this.eyes.length > 0;
  }

  prepare(e) {
    const c = e.cells;
    // Pad by 3 cells so sharpening + edge detection match the full-image result.
    const P = 3;
    const rx0 = Math.max(0, c.x0 - P), ry0 = Math.max(0, c.y0 - P);
    const rx1 = Math.min(this.portrait.cols, c.x1 + P), ry1 = Math.min(this.portrait.rows, c.y1 + P);
    const region = { x0: rx0, y0: ry0, w: rx1 - rx0, h: ry1 - ry0 };
    const work = document.createElement('canvas');
    work.width = region.w * SAMPLE;
    work.height = region.h * SAMPLE;
    const wctx = work.getContext('2d', { willReadFrequently: true });

    // Pre-render the visible iris (with the lid-covered part filled in) once.
    const { iris } = e;
    const tw = Math.ceil(iris.rx * 2 * 1.5);
    const th = Math.ceil(iris.ry * 2 * 1.5);
    const irisCanvas = document.createElement('canvas');
    irisCanvas.width = tw;
    irisCanvas.height = th;
    const ictx = irisCanvas.getContext('2d');
    ictx.translate(tw / 2 - iris.cx, th / 2 - iris.cy);
    ictx.fillStyle = rgb(e.irisColor);
    ictx.beginPath();
    ictx.ellipse(iris.cx, iris.cy, iris.rx * 1.04, iris.ry * 1.04, 0, 0, Math.PI * 2);
    ictx.fill();
    ictx.save();
    tracePoly(ictx, e.poly);
    ictx.clip();
    ictx.beginPath();
    ictx.ellipse(iris.cx, iris.cy, iris.rx * 1.04, iris.ry * 1.04, 0, 0, Math.PI * 2);
    ictx.clip();
    const base = this.portrait.base.canvas;
    ictx.drawImage(base, iris.cx - tw / 2, iris.cy - th / 2, tw, th, iris.cx - tw / 2, iris.cy - th / 2, tw, th);
    ictx.restore();

    return { ...e, region, work, wctx, irisCanvas, tw, th };
  }

  /**
   * gx, gy in [-1,1]; blink in [0,1]. Returns the number of dynamic floats to upload (0 if unchanged).
   */
  update(gx, gy, blink) {
    if (!this.enabled) return 0;
    const key = `${gx.toFixed(2)}|${gy.toFixed(2)}|${blink.toFixed(1)}`;
    if (key === this.state) return 0;
    this.state = key;
    for (const e of this.eyes) this.renderEye(e, gx, gy, blink);
    return this.portrait.eyeCount * 4;
  }

  renderEye(e, gx, gy, blink) {
    const { region, wctx: ctx, work } = e;
    const S = SAMPLE;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, work.width, work.height);
    ctx.drawImage(this.portrait.base.canvas, region.x0 * S, region.y0 * S, work.width, work.height, 0, 0, work.width, work.height);
    ctx.setTransform(1, 0, 0, 1, -region.x0 * S, -region.y0 * S);

    const { iris } = e;
    const travel = Math.max(0, e.width / 2 - iris.rx) * 0.85;
    const dx = gx * travel;
    const dy = gy * iris.ry * 0.38;

    if (Math.abs(dx) + Math.abs(dy) > 0.15) {
      ctx.save();
      tracePoly(ctx, e.poly);
      ctx.clip();
      ctx.fillStyle = rgb(e.sclera);
      ctx.beginPath();
      ctx.ellipse(iris.cx, iris.cy, iris.rx * 1.12, iris.ry * 1.12, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.drawImage(e.irisCanvas, iris.cx + dx - e.tw / 2, iris.cy + dy - e.th / 2);
      ctx.restore();
    }

    if (blink > 0.04) {
      const N = 14;
      const top = [], bottom = [];
      for (let i = 0; i <= N; i++) {
        const x = e.outer.x + ((e.inner.x - e.outer.x) * i) / N;
        const yu = yAt(e.upperLine, x);
        const yl = yAt(e.lowerLine, x);
        top.push({ x, y: yu - S * 0.6 });
        bottom.push({ x, y: yu + (yl - yu) * 0.82 * blink });
      }
      ctx.save();
      tracePoly(ctx, e.poly);
      ctx.clip();
      ctx.fillStyle = rgb(e.lid);
      tracePoly(ctx, [...top, ...bottom.slice().reverse()]);
      ctx.fill();
      ctx.restore();
      // Lash line along the closing edge.
      ctx.strokeStyle = rgb(e.lash);
      ctx.lineWidth = S * (0.5 + 0.5 * blink);
      ctx.lineCap = 'round';
      ctx.globalAlpha = Math.min(1, blink * 1.6);
      ctx.beginPath();
      bottom.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    const pix = ctx.getImageData(0, 0, work.width, work.height).data;
    const tile = sampleTile(pix, region.w, region.h, null, 0, 0, 0);
    tile.ox = region.x0;
    tile.oy = region.y0;
    const n = region.w * region.h;
    const out = { glyph: new Float32Array(n), r: new Float32Array(n), g: new Float32Array(n), b: new Float32Array(n) };
    shadeTile(tile, this.portrait.levels, out);
    const { cells } = e;
    const cols = this.portrait.cols;
    for (let cy = cells.y0; cy < cells.y1; cy++) {
      for (let cx = cells.x0; cx < cells.x1; cx++) {
        const inst = this.portrait.cellToInst[cy * cols + cx];
        if (inst < 0) continue;
        const t = (cy - region.y0) * region.w + (cx - region.x0);
        const o = inst * 4;
        this.dyn[o] = out.glyph[t];
        this.dyn[o + 1] = out.r[t];
        this.dyn[o + 2] = out.g[t];
        this.dyn[o + 3] = out.b[t];
      }
    }
  }
}
