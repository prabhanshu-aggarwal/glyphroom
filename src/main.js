import './style.css';
import { Stage } from './stage.js';
import { FullscreenController } from './fullscreen.js';
import { loadExamplePortrait, portraitFromFile } from './photo.js';
import { exportPng, exportVideo, isInAppBrowser, videoSupport } from './exporter.js';

const $ = (id) => document.getElementById(id);
const el = {
  stage: $('stage'),
  host: $('glyph-host'),
  hint: $('hint'),
  status: $('status'),
  statusText: $('status-text'),
  error: $('error'),
  errorText: $('error-text'),
  errorRetry: $('error-retry'),
  usePhoto: $('use-photo'),
  fullscreen: $('fullscreen'),
  save: $('save'),
  file: $('file'),
  replay: $('replay'),
  motion: $('motion'),
  exitFs: $('exit-fs'),
  sheet: $('sheet'),
  sheetMenu: $('sheet-menu'),
  sheetProgress: $('sheet-progress'),
  sheetResult: $('sheet-result'),
  sheetError: $('sheet-error'),
  sheetErrorText: $('sheet-error-text'),
  saveVideo: $('save-video'),
  saveVideoNote: $('save-video-note'),
  saveImage: $('save-image'),
  inappNote: $('inapp-note'),
  progressText: $('progress-text'),
  progressBar: $('progress-bar'),
  progressCancel: $('progress-cancel'),
  resultPreview: $('result-preview'),
  resultMeta: $('result-meta'),
  resultDownload: $('result-download'),
  resultShare: $('result-share'),
  resultInapp: $('result-inapp'),
  sheetBack: $('sheet-back'),
};

const state = {
  portrait: null, // the portrait currently on stage (example or the visitor's)
  hasOwnPhoto: false,
  busy: false,
  exportAbort: null,
  resultUrl: null,
};

// ---------------------------------------------------------------------------
// Stage
// ---------------------------------------------------------------------------
let hintDismissed = false;
function dismissHint() {
  if (hintDismissed) return;
  hintDismissed = true;
  el.hint.classList.add('is-done');
}

// The header and buttons float over the portrait; tell the camera how much of the page they cover.
function getInsets() {
  if (document.documentElement.classList.contains('is-fullscreen')) return { top: 0, bottom: 0 };
  const stageRect = el.stage.getBoundingClientRect();
  const topbar = document.querySelector('.topbar').getBoundingClientRect();
  const actions = document.querySelector('.actions').getBoundingClientRect();
  const actionsH = Math.max(0, stageRect.bottom - actions.top);
  document.documentElement.style.setProperty('--actions-h', `${Math.round(actionsH)}px`);
  // Only count the solid part of each overlay, not the soft gradient.
  return { top: Math.max(0, topbar.bottom - stageRect.top - 14), bottom: Math.max(0, actionsH - 18) };
}

const stage = new Stage(el.host, { onInteract: dismissHint, getInsets });

function showStatus(text) {
  el.statusText.textContent = text;
  el.status.hidden = false;
  el.stage.classList.add('is-busy');
}
function hideStatus() {
  el.status.hidden = true;
  el.stage.classList.remove('is-busy');
}
function showError(message) {
  el.status.hidden = true;
  el.stage.classList.add('is-busy'); // dim the portrait behind the message
  el.errorText.textContent = message;
  el.error.hidden = false;
}
function hideError() {
  el.error.hidden = true;
  el.stage.classList.remove('is-busy');
}

function friendlyError(err) {
  const msg = (err && err.message) || '';
  if (msg === 'no-person') return 'We couldn’t find a person in that photo. Try a clear, well-lit selfie where your face is visible.';
  if (msg === 'decode-failed') return 'We couldn’t read that file. Try a JPG or PNG photo.';
  if (msg === 'webgl2-unavailable') return 'This browser can’t draw the portrait (it needs WebGL 2). Try Safari or Chrome.';
  return 'Something went wrong while building your portrait. Check your connection and try another photo.';
}

async function boot() {
  try {
    showStatus('Loading…');
    const portrait = await loadExamplePortrait();
    state.portrait = portrait;
    stage.setPortrait(portrait);
    hideStatus();
  } catch (err) {
    console.error(err);
    showError(friendlyError(err));
    return;
  }
  // Warm up the vision models quietly once the example is on screen.
  const conn = navigator.connection;
  if (!(conn && (conn.saveData || /2g/.test(conn.effectiveType || '')))) {
    const warm = () => import('./vision.js').then((m) => m.loadVision()).catch(() => {});
    if ('requestIdleCallback' in window) requestIdleCallback(warm, { timeout: 6000 });
    else setTimeout(warm, 4000);
  }
}

// ---------------------------------------------------------------------------
// Photo upload
// ---------------------------------------------------------------------------
el.usePhoto.addEventListener('click', () => {
  if (state.busy) return;
  el.file.value = '';
  el.file.click();
});
el.errorRetry.addEventListener('click', () => {
  hideError();
  el.file.value = '';
  el.file.click();
});

el.file.addEventListener('change', async () => {
  const file = el.file.files && el.file.files[0];
  if (!file || state.busy) return;
  state.busy = true;
  hideError();
  el.usePhoto.disabled = true;
  showStatus('Reading your photo…');
  try {
    const portrait = await portraitFromFile(file, showStatus);
    stage.setPortrait(portrait);
    state.portrait = portrait;
    state.hasOwnPhoto = true;
    el.usePhoto.textContent = 'Change photo';
    hideStatus();
  } catch (err) {
    console.error(err);
    showError(friendlyError(err));
  } finally {
    state.busy = false;
    el.usePhoto.disabled = false;
    el.file.value = '';
  }
});

// ---------------------------------------------------------------------------
// Stage controls
// ---------------------------------------------------------------------------
el.replay.addEventListener('click', () => stage.replay());
el.motion.addEventListener('click', () => {
  const on = el.motion.getAttribute('aria-pressed') !== 'true';
  el.motion.setAttribute('aria-pressed', String(on));
  el.motion.setAttribute('aria-label', on ? 'Pause ambient motion' : 'Play ambient motion');
  el.motion.title = on ? 'Pause motion' : 'Play motion';
  stage.setMotion(on);
});
if (!stage.motionOn) {
  el.motion.setAttribute('aria-pressed', 'false');
  el.motion.setAttribute('aria-label', 'Play ambient motion');
  el.motion.title = 'Play motion';
}

// ---------------------------------------------------------------------------
// Fullscreen
// ---------------------------------------------------------------------------
let exitTimer = 0;
function pokeExitButton() {
  el.exitFs.classList.remove('is-idle');
  clearTimeout(exitTimer);
  exitTimer = setTimeout(() => el.exitFs.classList.add('is-idle'), 2800);
}
const fs = new FullscreenController(el.stage, (active) => {
  document.body.classList.toggle('no-scroll', active);
  el.fullscreen.textContent = active ? 'Exit full screen' : 'Full screen';
  if (active) pokeExitButton();
  else clearTimeout(exitTimer);
  // Layout changed: let the stage re-measure on the next frame.
  requestAnimationFrame(() => stage.resize());
});
el.fullscreen.addEventListener('click', () => fs.toggle());
el.exitFs.addEventListener('click', (e) => {
  e.stopPropagation();
  fs.exit();
});
el.stage.addEventListener('pointerdown', () => {
  if (fs.active) pokeExitButton();
});
el.exitFs.addEventListener('pointerdown', (e) => e.stopPropagation());

// ---------------------------------------------------------------------------
// Save sheet
// ---------------------------------------------------------------------------
function showPane(name) {
  el.sheetMenu.hidden = name !== 'menu';
  el.sheetProgress.hidden = name !== 'progress';
  el.sheetResult.hidden = name !== 'result';
  el.sheetError.hidden = name !== 'error';
}

function clearResult() {
  if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
  state.resultUrl = null;
  el.resultPreview.replaceChildren();
}

function openSheet() {
  clearResult();
  const support = videoSupport();
  el.saveVideo.disabled = !support;
  el.saveVideoNote.textContent = support
    ? `Vertical 9:16 clip, about 7 seconds. Perfect for a Reel.`
    : 'Video saving isn’t available in this browser. Open this page in Safari or Chrome.';
  el.inappNote.hidden = !(isInAppBrowser() || !support);
  showPane('menu');
  el.sheet.hidden = false;
  document.body.classList.add('no-scroll');
  el.saveVideo.focus();
}

function closeSheet() {
  state.exportAbort?.abort();
  state.exportAbort = null;
  el.sheet.hidden = true;
  clearResult();
  if (!fs.active) document.body.classList.remove('no-scroll');
  stage.suspend(false);
}

el.save.addEventListener('click', openSheet);
el.sheet.addEventListener('click', (e) => {
  if (e.target.closest('[data-close]')) closeSheet();
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !el.sheet.hidden) closeSheet();
});
el.sheetBack.addEventListener('click', () => showPane('menu'));
el.progressCancel.addEventListener('click', () => {
  state.exportAbort?.abort();
});

function setProgress(text, frac) {
  el.progressText.textContent = text;
  el.progressBar.style.width = `${Math.round(frac * 100)}%`;
}

function showResult({ blob, filename, kind, meta }) {
  clearResult();
  const url = URL.createObjectURL(blob);
  state.resultUrl = url;
  let node;
  if (kind === 'video') {
    node = document.createElement('video');
    node.src = url;
    node.controls = true;
    node.loop = true;
    node.muted = true;
    node.autoplay = true;
    node.playsInline = true;
    node.setAttribute('playsinline', '');
    // Report the real length of the file once the browser has read it.
    node.addEventListener(
      'loadedmetadata',
      () => {
        if (Number.isFinite(node.duration) && node.duration > 0) {
          el.resultMeta.textContent = meta.replace(/\b\d+s\b/, `${node.duration.toFixed(1)}s`);
        }
      },
      { once: true },
    );
  } else {
    node = document.createElement('img');
    node.src = url;
    node.alt = 'Your portrait as a transparent PNG';
  }
  el.resultPreview.replaceChildren(node);
  el.resultMeta.textContent = meta;
  el.resultDownload.href = url;
  el.resultDownload.download = filename;
  el.resultInapp.hidden = !isInAppBrowser();

  const file = new File([blob], filename, { type: blob.type });
  const canShare = !!(navigator.canShare && navigator.share && navigator.canShare({ files: [file] }));
  el.resultShare.hidden = !canShare;
  el.resultShare.onclick = async () => {
    try {
      await navigator.share({ files: [file], title: 'My Glyphroom portrait' });
    } catch (err) {
      if (err && err.name !== 'AbortError') console.warn(err);
    }
  };
  showPane('result');
  // Offer the native share sheet straight away on phones that support it.
  if (canShare && matchMedia('(pointer: coarse)').matches) el.resultShare.focus();
}

async function runExport(kind) {
  if (!state.portrait) return;
  const abort = new AbortController();
  state.exportAbort = abort;
  stage.suspend(true);
  try {
    if (kind === 'video') {
      setProgress('Making your video…', 0);
      showPane('progress');
      await new Promise((r) => setTimeout(r, 60));
      const res = await exportVideo(state.portrait, {
        signal: abort.signal,
        onProgress: (f) => setProgress(`Making your video… ${Math.round(f * 100)}%`, f),
      });
      const mb = (res.blob.size / 1048576).toFixed(1);
      showResult({
        blob: res.blob,
        kind: 'video',
        filename: `glyphroom-portrait.${res.ext}`,
        meta: `${res.label}, ${res.width}×${res.height}, ${res.seconds}s, silent, ${mb} MB`,
      });
    } else {
      setProgress('Making your image…', 0.4);
      showPane('progress');
      await new Promise((r) => setTimeout(r, 60));
      const res = await exportPng(state.portrait);
      showResult({
        blob: res.blob,
        kind: 'image',
        filename: 'glyphroom-portrait.png',
        meta: `PNG, ${res.width}×${res.height}, transparent background`,
      });
    }
  } catch (err) {
    if (err && err.name === 'AbortError') {
      showPane('menu');
    } else {
      console.error(err);
      el.sheetErrorText.textContent =
        err && err.message === 'video-unsupported'
          ? 'This browser can’t record video. Open the page in Safari or Chrome, or save the image instead.'
          : 'We couldn’t finish that file. Please try again, or try Safari or Chrome.';
      showPane('error');
    }
  } finally {
    state.exportAbort = null;
    stage.suspend(false);
  }
}
el.saveVideo.addEventListener('click', () => runExport('video'));
el.saveImage.addEventListener('click', () => runExport('image'));

// Handy for debugging / automated checks.
window.__glyphroom = { stage, state, fs };

boot();
