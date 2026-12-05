// On-device person segmentation + face landmarks (MediaPipe Tasks Vision).
// This module is only imported on demand so the example portrait appears fast.
import { FilesetResolver, ImageSegmenter, FaceLandmarker } from '@mediapipe/tasks-vision';

const BASE = import.meta.env.BASE_URL;
const WASM_PATH = `${BASE}mediapipe/wasm`;
const SEGMENTER_MODEL = `${BASE}models/selfie_multiclass_256x256.tflite`;
const LANDMARKER_MODEL = `${BASE}models/face_landmarker.task`;

let loading = null;

async function create(factory) {
  // CPU is the most predictable delegate across browsers; both models are small.
  return factory('CPU');
}

export function loadVision() {
  if (!loading) {
    loading = (async () => {
      const fileset = await FilesetResolver.forVisionTasks(WASM_PATH);
      const [segmenter, landmarker] = await Promise.all([
        create((delegate) =>
          ImageSegmenter.createFromOptions(fileset, {
            baseOptions: { modelAssetPath: SEGMENTER_MODEL, delegate },
            runningMode: 'IMAGE',
            outputConfidenceMasks: true,
            outputCategoryMask: false,
          }),
        ),
        create((delegate) =>
          FaceLandmarker.createFromOptions(fileset, {
            baseOptions: { modelAssetPath: LANDMARKER_MODEL, delegate },
            runningMode: 'IMAGE',
            numFaces: 3,
            minFaceDetectionConfidence: 0.4,
            minFacePresenceConfidence: 0.4,
            outputFaceBlendshapes: false,
          }),
        ),
      ]);
      return { segmenter, landmarker };
    })().catch((err) => {
      loading = null; // allow a retry
      throw err;
    });
  }
  return loading;
}

function toBytes(float32) {
  const out = new Uint8Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const v = float32[i];
    out[i] = v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0;
  }
  return out;
}

/**
 * Analyse a photo canvas.
 * Returns { width, height, fg, hair, mw, mh, landmarks } where fg/hair are
 * Uint8Array masks (mw*mh) and landmarks is an array of {x,y} in 0..1 (or null).
 */
export async function analyzePhoto(canvas) {
  const { segmenter, landmarker } = await loadVision();

  // Segmentation: multiclass selfie model -> [background, hair, body-skin, face-skin, clothes, others]
  const seg = segmenter.segment(canvas);
  const masks = seg.confidenceMasks || [];
  if (masks.length < 2) {
    seg.close();
    throw new Error('segmentation-unavailable');
  }
  const mw = masks[0].width;
  const mh = masks[0].height;
  const bg = masks[0].getAsFloat32Array();
  const fgF = new Float32Array(bg.length);
  for (let i = 0; i < bg.length; i++) fgF[i] = 1 - bg[i];
  const hair = toBytes(masks[1].getAsFloat32Array());
  const fg = toBytes(fgF);
  seg.close();

  // Landmarks: pick the largest face.
  let landmarks = null;
  try {
    const res = landmarker.detect(canvas);
    let best = -1;
    for (const face of res.faceLandmarks || []) {
      let minX = 1, maxX = 0, minY = 1, maxY = 0;
      for (const p of face) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      const area = (maxX - minX) * (maxY - minY);
      if (area > best) {
        best = area;
        landmarks = face.map((p) => ({ x: p.x, y: p.y }));
      }
    }
  } catch (e) {
    console.warn('Face landmarks failed', e);
  }

  return { width: canvas.width, height: canvas.height, mw, mh, fg, hair, landmarks };
}
