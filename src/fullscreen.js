// Real fullscreen where the browser allows it, edge-to-edge fixed view where it doesn't (iPhone Safari).
export class FullscreenController {
  constructor(el, onChange) {
    this.el = el;
    this.onChange = onChange;
    this.pseudo = false;
    const sync = () => this.sync();
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('webkitfullscreenchange', sync);
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.pseudo) this.exit();
    });
    // Keep the pseudo view sized to the *visible* viewport (mobile browser bars, rotation).
    const fit = () => {
      const vv = window.visualViewport;
      document.documentElement.style.setProperty('--vvh', `${vv ? vv.height : window.innerHeight}px`);
    };
    fit();
    window.visualViewport?.addEventListener('resize', fit);
    window.addEventListener('resize', fit);
    window.addEventListener('orientationchange', fit);
  }

  get nativeElement() {
    return document.fullscreenElement || document.webkitFullscreenElement || null;
  }

  get active() {
    return !!this.nativeElement || this.pseudo;
  }

  get nativeSupported() {
    return !!(this.el.requestFullscreen || this.el.webkitRequestFullscreen);
  }

  async enter() {
    if (this.active) return;
    if (this.nativeSupported) {
      try {
        const req = this.el.requestFullscreen || this.el.webkitRequestFullscreen;
        const result = req.call(this.el, { navigationUI: 'hide' });
        if (result && result.then) await result;
        this.sync();
        return;
      } catch (err) {
        console.warn('Native fullscreen unavailable, using fixed view', err);
      }
    }
    this.pseudo = true;
    this.sync();
  }

  async exit() {
    if (this.nativeElement) {
      try {
        await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      } catch {
        /* ignore */
      }
    }
    this.pseudo = false;
    this.sync();
  }

  toggle() {
    return this.active ? this.exit() : this.enter();
  }

  sync() {
    const root = document.documentElement;
    const native = !!this.nativeElement;
    if (!native && !this.pseudo) root.classList.remove('is-fullscreen', 'pseudo-fs');
    else {
      root.classList.add('is-fullscreen');
      root.classList.toggle('pseudo-fs', !native && this.pseudo);
    }
    this.onChange?.(this.active);
  }
}
