// Photo loading (EXIF-correct, downscaled) and the example portrait.
import { buildPortrait, hasPerson } from './portrait.js';

const BASE = import.meta.env.BASE_URL;
const MAX_SIDE = 1400;

function loadImageElement(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('decode-failed'));
    img.src = url;
  });
}

/** Decode a File/Blob into an upright, downscaled canvas. */
export async function fileToCanvas(file, maxSide = MAX_SIDE) {
  let source;
  let cleanup = () => {};
  try {
    source = await createImageBitmap(file, { imageOrientation: 'from-image' });
    cleanup = () => source.close?.();
  } catch {
    const url = URL.createObjectURL(file);
    try {
      source = await loadImageElement(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  const sw = source.width || source.naturalWidth;
  const sh = source.height || source.naturalHeight;
  if (!sw || !sh) throw new Error('decode-failed');
  const scale = Math.min(1, maxSide / Math.max(sw, sh));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(sw * scale));
  canvas.height = Math.max(1, Math.round(sh * scale));
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  cleanup();
  return canvas;
}

/** Full pipeline for an uploaded photo. Throws Error('no-person') / Error('decode-failed'). */
export async function portraitFromFile(file, onStatus) {
  onStatus?.('Reading your photo…');
  const canvas = await fileToCanvas(file);
  onStatus?.('Finding your face…');
  const { analyzePhoto } = await import('./vision.js');
  const analysis = await analyzePhoto(canvas);
  if (!hasPerson(analysis)) throw new Error('no-person');
  onStatus?.('Building your portrait…');
  await new Promise((r) => setTimeout(r, 30)); // let the status paint
  const portrait = buildPortrait(canvas, analysis);
  canvas.width = canvas.height = 0; // release the working photo
  return portrait;
}

/** The bundled example: analysis was baked ahead of time so no models are needed. */
export async function loadExamplePortrait() {
  const [meta, photo, maskImg] = await Promise.all([
    fetch(`${BASE}example.analysis.json`).then((r) => r.json()),
    loadImageElement(`${BASE}example.jpg`),
    loadImageElement(`${BASE}example.mask.png`),
  ]);
  const canvas = document.createElement('canvas');
  canvas.width = photo.naturalWidth;
  canvas.height = photo.naturalHeight;
  canvas.getContext('2d').drawImage(photo, 0, 0);

  const mc = document.createElement('canvas');
  mc.width = meta.mw;
  mc.height = meta.mh;
  const mctx = mc.getContext('2d', { willReadFrequently: true });
  mctx.drawImage(maskImg, 0, 0);
  const px = mctx.getImageData(0, 0, meta.mw, meta.mh).data;
  const fg = new Uint8Array(meta.mw * meta.mh);
  const hair = new Uint8Array(meta.mw * meta.mh);
  for (let i = 0; i < fg.length; i++) {
    fg[i] = px[i * 4];
    hair[i] = px[i * 4 + 1];
  }
  const analysis = { width: meta.width, height: meta.height, mw: meta.mw, mh: meta.mh, fg, hair, landmarks: meta.landmarks };
  return buildPortrait(canvas, analysis);
}
