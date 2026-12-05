// Video (9:16, silent, H.264 MP4 when the browser can) and transparent PNG export.
import { LivePortrait } from './live.js';

export const VIDEO_SECONDS = 7;

const VIDEO_TYPES = [
  { mime: 'video/mp4;codecs=avc1.640028', ext: 'mp4', label: 'MP4 (H.264)' },
  { mime: 'video/mp4;codecs=avc1.42E01F', ext: 'mp4', label: 'MP4 (H.264)' },
  { mime: 'video/mp4;codecs=avc1', ext: 'mp4', label: 'MP4 (H.264)' },
  { mime: 'video/mp4', ext: 'mp4', label: 'MP4' },
  { mime: 'video/webm;codecs=vp9', ext: 'webm', label: 'WebM (VP9)' },
  { mime: 'video/webm;codecs=vp8', ext: 'webm', label: 'WebM (VP8)' },
  { mime: 'video/webm', ext: 'webm', label: 'WebM' },
];

export function videoSupport() {
  if (typeof MediaRecorder === 'undefined' || !HTMLCanvasElement.prototype.captureStream) return null;
  return VIDEO_TYPES.find((t) => MediaRecorder.isTypeSupported(t.mime)) || null;
}

export function isInAppBrowser() {
  return /Instagram|FBAN|FBAV|FB_IAB|Line\/|Snapchat|TikTok/i.test(navigator.userAgent);
}

const ease = (t) => t * t * (3 - 2 * t);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// Scripted "performance" so every clip has a deliberate beat: reveal, glance, touch, blink.
const GAZE_KEYS = [
  [0, 0, 0],
  [3.5, 0, 0],
  [4.0, 0.85, -0.05],
  [4.9, 0.85, -0.05],
  [5.4, -0.75, 0.05],
  [6.1, -0.75, 0.05],
  [6.5, 0, 0],
];
function scriptedGaze(t) {
  const k = GAZE_KEYS;
  if (t <= k[0][0]) return [k[0][1], k[0][2]];
  for (let i = 1; i < k.length; i++) {
    if (t <= k[i][0]) {
      const u = ease(clamp01((t - k[i - 1][0]) / (k[i][0] - k[i - 1][0])));
      return [k[i - 1][1] + (k[i][1] - k[i - 1][1]) * u, k[i - 1][2] + (k[i][2] - k[i - 1][2]) * u];
    }
  }
  return [0, 0];
}
function scriptedBlink(t) {
  for (const s of [3.25, 5.15, 6.7]) {
    const u = (t - s) / 0.22;
    if (u >= 0 && u <= 1) return ease(1 - Math.abs(2 * u - 1));
  }
  return 0;
}

function hiddenCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.style.cssText = 'position:fixed;left:-20000px;top:0;pointer-events:none;';
  document.body.appendChild(c);
  return c;
}

export function pickVideoSize() {
  const coarse = matchMedia('(pointer: coarse)').matches;
  return coarse ? { w: 720, h: 1280, bps: 7_000_000 } : { w: 1080, h: 1920, bps: 12_000_000 };
}

/**
 * Record the portrait as a silent vertical clip.
 * @returns {Promise<{blob: Blob, ext: string, mime: string, label: string, width: number, height: number, seconds: number}>}
 */
export async function exportVideo(portrait, { onProgress, signal } = {}) {
  const type = videoSupport();
  if (!type) throw new Error('video-unsupported');
  const size = pickVideoSize();
  const canvas = hiddenCanvas(size.w, size.h);
  let lp;
  try {
    lp = new LivePortrait(canvas, portrait, { preserve: false });
    lp.setSize(size.w, size.h, 1);
    const stream = canvas.captureStream(30);
    let recorder;
    try {
      recorder = new MediaRecorder(stream, { mimeType: type.mime, videoBitsPerSecond: size.bps });
    } catch {
      recorder = new MediaRecorder(stream, { mimeType: type.mime });
    }
    const chunks = [];
    recorder.ondataavailable = (e) => e.data && e.data.size && chunks.push(e.data);
    const stopped = new Promise((resolve) => (recorder.onstop = resolve));

    const { anchor, dWorld } = portrait;
    const cheek = { x: anchor.x + dWorld * 0.85, y: anchor.y + dWorld * 0.75 };
    const hair = [
      { x: anchor.x - dWorld * 1.55, y: anchor.y - dWorld * 0.9 },
      { x: anchor.x - dWorld * 1.45, y: anchor.y - dWorld * 0.1 },
      { x: anchor.x - dWorld * 1.35, y: anchor.y + dWorld * 0.7 },
    ];
    const events = [
      { t: 4.3, x: cheek.x, y: cheek.y, s: 1.35 },
      { t: 5.7, x: hair[0].x, y: hair[0].y, s: 1.0 },
      { t: 5.78, x: hair[1].x, y: hair[1].y, s: 1.0 },
      { t: 5.86, x: hair[2].x, y: hair[2].y, s: 1.0 },
    ];
    let nextEvent = 0;

    const draw = (t) => {
      while (nextEvent < events.length && t >= events[nextEvent].t) {
        const e = events[nextEvent++];
        lp.addImpact(e.x, e.y, t, e.s);
      }
      const [gx, gy] = scriptedGaze(t);
      lp.draw({ reveal: t, now: t, motion: 1, gx, gy, blink: scriptedBlink(t), mode: 'fit' });
    };

    draw(0);
    recorder.start();
    const t0 = performance.now();
    await new Promise((resolve, reject) => {
      const loop = () => {
        if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
        const t = (performance.now() - t0) / 1000;
        draw(Math.min(t, VIDEO_SECONDS));
        onProgress?.(clamp01(t / VIDEO_SECONDS));
        if (t >= VIDEO_SECONDS) return resolve();
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    }).catch((e) => {
      if (recorder.state !== 'inactive') recorder.stop();
      throw e;
    });
    // Hold the final frame briefly so the encoder flushes it.
    draw(VIDEO_SECONDS);
    await new Promise((r) => setTimeout(r, 150));
    recorder.stop();
    await stopped;
    stream.getTracks().forEach((tr) => tr.stop());
    const blob = new Blob(chunks, { type: type.mime.split(';')[0] });
    if (!blob.size) throw new Error('video-empty');
    return { blob, ext: type.ext, mime: blob.type, label: type.label, width: size.w, height: size.h, seconds: VIDEO_SECONDS };
  } finally {
    lp?.dispose();
    canvas.remove();
  }
}

/** Sharp PNG of the assembled portrait on a transparent background. */
export async function exportPng(portrait) {
  // Crop to the person (plus a thin margin) so the PNG works as a sticker / overlay.
  const c = portrait.content;
  const W = 1440;
  const H = Math.min(3200, Math.round((W * (c.bottom - c.top)) / (c.right - c.left)));
  const canvas = hiddenCanvas(W, H);
  let lp;
  try {
    lp = new LivePortrait(canvas, portrait, { transparent: true, preserve: true });
    lp.setSize(W, H, 1);
    lp.draw({ reveal: 999, now: 0, motion: 0, gx: 0, gy: 0, blink: 0, mode: 'content' });
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('png-failed');
    return { blob, width: W, height: H };
  } finally {
    lp?.dispose();
    canvas.remove();
  }
}
