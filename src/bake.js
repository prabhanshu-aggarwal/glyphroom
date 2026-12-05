// Dev-only: run the real vision pipeline on public/example.jpg and store the
// result (mask PNG + landmarks JSON) so the example loads instantly in production.
// Usage: npm run dev, then open /bake.html once.
import { fileToCanvas } from './photo.js';
import { analyzePhoto } from './vision.js';

const out = document.getElementById('out');
try {
  const blob = await fetch('/example.jpg').then((r) => r.blob());
  const canvas = await fileToCanvas(blob, 1600);
  const a = await analyzePhoto(canvas);

  const mc = document.createElement('canvas');
  mc.width = a.mw;
  mc.height = a.mh;
  const ctx = mc.getContext('2d');
  const id = ctx.createImageData(a.mw, a.mh);
  for (let i = 0; i < a.mw * a.mh; i++) {
    id.data[i * 4] = a.fg[i];
    id.data[i * 4 + 1] = a.hair[i];
    id.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(id, 0, 0);
  const png = await new Promise((r) => mc.toBlob(r, 'image/png'));

  const r = (v) => Math.round(v * 1e5) / 1e5;
  const json = JSON.stringify({
    width: a.width,
    height: a.height,
    mw: a.mw,
    mh: a.mh,
    landmarks: a.landmarks ? a.landmarks.map((p) => ({ x: r(p.x), y: r(p.y) })) : null,
  });
  await fetch('/__bake/example.mask.png', { method: 'POST', body: png });
  await fetch('/__bake/example.analysis.json', { method: 'POST', body: json });
  out.textContent = `Baked. image ${a.width}x${a.height}, mask ${a.mw}x${a.mh}, landmarks ${a.landmarks ? a.landmarks.length : 'none'}`;
} catch (e) {
  out.textContent = 'Failed: ' + (e && e.message ? e.message : e);
  console.error(e);
}
window.__baked = true;
