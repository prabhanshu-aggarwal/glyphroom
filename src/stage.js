// The on-screen portrait: render loop, pointer interaction, gaze + blink behaviour.
import { LivePortrait } from './live.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const ease = (t) => t * t * (3 - 2 * t);

export class Stage {
  /**
   * @param {HTMLElement} host element that holds the canvas (fills the stage)
   * @param {{onInteract?: () => void, onFirstFrame?: () => void}} hooks
   */
  constructor(host, hooks = {}) {
    this.host = host;
    this.hooks = hooks;
    this.lp = null;
    this.portrait = null;
    this.clock = 0;
    this.revealStart = 0;
    this.lastTs = 0;
    this.running = false;
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.motionOn = !this.reduced;
    this.suspended = false;

    this.pointer = { x: 0, y: 0, time: -99, touch: false, down: false };
    this.lastImpact = { x: 0, y: 0, t: -1 };
    this.gaze = { x: 0, y: 0, tx: 0, ty: 0 };
    this.nextIdle = 2;
    this.nextBlink = 3.6;
    this.blinkStart = -9;

    this.raf = 0;
    this.tick = this.tick.bind(this);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(host);
    this.bindPointer();
  }

  // ---- portrait lifecycle -------------------------------------------------
  setPortrait(portrait, { replay = true } = {}) {
    const oldLp = this.lp;
    const canvas = document.createElement('canvas');
    canvas.className = 'glyph-canvas';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'Animated portrait made of coloured text characters');
    this.host.appendChild(canvas);
    let lp;
    try {
      lp = new LivePortrait(canvas, portrait, { reducedMotion: this.reduced });
    } catch (err) {
      canvas.remove();
      throw err;
    }
    this.lp = lp;
    this.portrait = portrait;
    this.resize();
    if (replay) this.replay();
    this.gaze = { x: 0, y: 0, tx: 0, ty: 0 };
    this.blinkStart = -9;
    this.nextBlink = this.clock + 3.8;
    // Draw one frame before showing it, then drop the previous canvas.
    this.render();
    requestAnimationFrame(() => {
      canvas.classList.add('is-ready');
      if (oldLp) {
        const old = oldLp.canvas;
        old.classList.remove('is-ready');
        setTimeout(() => {
          oldLp.dispose();
          old.remove();
        }, 350);
      }
    });
    if (!this.running) this.start();
  }

  replay() {
    this.revealStart = this.clock;
    this.lp?.clearImpacts();
    this.hooks.onReplay?.();
  }

  get revealTime() {
    return this.clock - this.revealStart;
  }

  setMotion(on) {
    this.motionOn = on;
  }

  /** Stop drawing (e.g. while exporting on a second WebGL context). */
  suspend(v) {
    this.suspended = v;
    if (!v) this.lastTs = 0;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.lastTs = 0;
    this.raf = requestAnimationFrame(this.tick);
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  dispose() {
    this.stop();
    this.resizeObserver.disconnect();
    this.lp?.dispose();
    this.lp?.canvas.remove();
    this.lp = null;
  }

  // ---- sizing -------------------------------------------------------------
  resize() {
    if (!this.lp) return;
    const rect = this.host.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.cssW = Math.max(1, rect.width);
    this.cssH = Math.max(1, rect.height);
    const ins = this.hooks.getInsets?.() || { top: 0, bottom: 0 };
    this.lp.insets = { top: ins.top * dpr, bottom: ins.bottom * dpr };
    this.lp.setSize(this.cssW * dpr, this.cssH * dpr, dpr);
  }

  // ---- loop ---------------------------------------------------------------
  tick(ts) {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.tick);
    const dt = this.lastTs ? Math.min(0.05, (ts - this.lastTs) / 1000) : 1 / 60;
    this.lastTs = ts;
    if (this.suspended) return;
    this.clock += dt;
    if (this.lp?.lost) {
      // WebGL context was lost (backgrounded tab etc.): rebuild on a fresh canvas.
      try {
        this.setPortrait(this.portrait, { replay: false });
      } catch (e) {
        console.warn(e);
      }
      return;
    }
    this.behave(dt);
    this.render();
  }

  behave(dt) {
    const g = this.gaze;
    const reveal = this.revealTime;
    const p = this.pointer;
    const lp = this.lp;
    const hasEyes = lp?.eyes.enabled;
    if (!hasEyes) return;

    const hold = p.touch ? 1.8 : 3.2;
    const recent = this.clock - p.time < hold;
    if (recent && reveal > 1.8) {
      const eye = lp.worldToScreen(this.portrait.anchor.x, this.portrait.anchor.y);
      const scale = 0.32 * Math.min(this.cssW, this.cssH);
      let vx = (p.x - eye.x) / scale;
      let vy = (p.y - eye.y) / scale;
      const len = Math.hypot(vx, vy);
      if (len > 1) {
        vx /= len;
        vy /= len;
      }
      g.tx = vx;
      g.ty = vy;
    } else if (this.motionOn && this.clock > this.nextIdle) {
      // Quiet idle glances.
      if (Math.random() < 0.4) {
        g.tx = 0;
        g.ty = 0;
      } else {
        g.tx = (Math.random() - 0.5) * 0.55;
        g.ty = (Math.random() - 0.5) * 0.3;
      }
      this.nextIdle = this.clock + 1.3 + Math.random() * 2.4;
    } else if (!recent && !this.motionOn) {
      g.tx = 0;
      g.ty = 0;
    }
    const k = 1 - Math.exp(-dt * 10);
    g.x += (g.tx - g.x) * k;
    g.y += (g.ty - g.y) * k;

    if (this.motionOn && reveal > 3.2 && this.clock > this.nextBlink) {
      this.blinkStart = this.clock;
      this.nextBlink = this.clock + (Math.random() < 0.2 ? 0.42 : 2.6 + Math.random() * 3.2);
    }
  }

  blinkValue() {
    const u = (this.clock - this.blinkStart) / 0.22;
    if (u < 0 || u > 1) return 0;
    return ease(1 - Math.abs(2 * u - 1));
  }

  render() {
    const lp = this.lp;
    if (!lp || lp.lost) return;
    const reveal = this.revealTime;
    const g = this.gaze;
    const eyesReady = reveal > 1.4;
    lp.draw({
      reveal,
      now: this.clock,
      motion: this.motionOn ? 1 : 0,
      gx: eyesReady ? g.x : 0,
      gy: eyesReady ? g.y : 0,
      blink: this.blinkValue(),
      reduced: this.reduced,
      speed: this.reduced ? 3 : 1,
    });
    if (!this.firstFrameDone) {
      this.firstFrameDone = true;
      this.hooks.onFirstFrame?.();
    }
  }

  // ---- interaction --------------------------------------------------------
  bindPointer() {
    const el = this.host;
    const local = (e) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const poke = (e, strength) => {
      if (!this.lp) return;
      const { x, y } = local(e);
      const w = this.lp.screenToWorld(x, y);
      const last = this.lastImpact;
      const moved = Math.hypot(w.x - last.x, w.y - last.y);
      if (strength < 1.2 && (this.clock - last.t < 0.07 || moved < 2.5)) return;
      this.lp.addImpact(w.x, w.y, this.clock, strength);
      this.lastImpact = { x: w.x, y: w.y, t: this.clock };
    };
    el.addEventListener('pointerdown', (e) => {
      const { x, y } = local(e);
      Object.assign(this.pointer, { x, y, time: this.clock, touch: e.pointerType !== 'mouse', down: true });
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      poke(e, 1.35);
      this.hooks.onInteract?.();
    });
    el.addEventListener('pointermove', (e) => {
      const { x, y } = local(e);
      const touch = e.pointerType !== 'mouse';
      Object.assign(this.pointer, { x, y, time: this.clock, touch });
      if (this.pointer.down) poke(e, 1.0);
      else if (!touch) poke(e, 0.3);
    });
    const up = (e) => {
      this.pointer.down = false;
      this.pointer.time = this.clock;
      try {
        el.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse') this.pointer.time = this.clock - 1.5;
    });
  }
}
