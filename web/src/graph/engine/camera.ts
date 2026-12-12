import { CAM_EASE, CAM_HOME, camK, easeRect, homeRect } from '../layout/knowledge';
import type { Rect, Size } from '../types';

/**
 * The single camera loop (M07 §3.2.8): one requestAnimationFrame loop eases
 * the SVG viewBox toward its target with pure easeRect (0.075, 0.3 going
 * home), writes only when a value changes, and sets --kg-cam-k so labels
 * keep one screen size. Each frame it also calls onFrame (the constellation
 * turn, the painter). Reduced motion snaps.
 */
export type CameraOptions = {
  size: Size;
  reduced: boolean;
  onFrame?: (now: number, rect: Rect) => void;
  /**
   * Stop the loop once the view has settled on its target (W03 §3.4: a page
   * at rest draws nothing). The next setTarget, setManual or wake runs it
   * again, and the settling frame still calls onFrame once. Off by default,
   * so a caller that animates every frame keeps its loop.
   */
  sleepWhenIdle?: boolean;
};

const settled = (a: Rect, b: Rect, eps: number) => Math.abs(a.x - b.x) < eps && Math.abs(a.y - b.y) < eps && Math.abs(a.w - b.w) < eps && Math.abs(a.h - b.h) < eps;

const fmt = (r: Rect) => `${r.x.toFixed(2)} ${r.y.toFixed(2)} ${r.w.toFixed(2)} ${r.h.toFixed(2)}`;

export class Camera {
  rect: Rect;
  private target: Rect;
  private home = false;
  private svg: SVGSVGElement;
  private opts: CameraOptions;
  private raf: number | null = null;
  private lastBox = '';
  private lastK = '';
  private sleeping = false;
  /** A wheel zoom or pan took the camera; the next click hands it back. */
  manual = false;

  constructor(svg: SVGSVGElement, opts: CameraOptions) {
    this.svg = svg;
    this.opts = opts;
    this.rect = homeRect(opts.size);
    this.target = this.rect;
    this.write();
  }

  setReduced(reduced: boolean) {
    this.opts = { ...this.opts, reduced };
  }

  /** Ease toward target (going home uses the faster home ease). */
  setTarget(target: Rect, isHome = false) {
    if (this.manual) return;
    this.target = target;
    this.home = isHome;
    this.wake();
  }

  /** Take manual control (wheel zoom, background pan). */
  setManual(rect: Rect) {
    this.manual = true;
    this.rect = rect;
    this.target = rect;
    this.write();
    this.wake();
  }

  /** Show `rect` now, with no easing (a first view). Hands manual control back. */
  jump(rect: Rect) {
    this.manual = false;
    this.rect = { ...rect };
    this.target = { ...rect };
    this.write();
    this.wake();
  }

  /** Run the loop again after it slept (sleepWhenIdle). */
  wake() {
    if (this.sleeping) {
      this.sleeping = false;
      this.start();
    }
  }

  releaseManual() {
    this.manual = false;
  }

  start() {
    if (this.raf !== null) return;
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop);
      let done = true;
      if (this.opts.reduced) {
        this.rect = { ...this.target };
      } else {
        const eased = easeRect(this.rect, this.target, this.home ? CAM_HOME : CAM_EASE);
        this.rect = eased.rect;
        done = eased.done;
        // Sleeping cameras settle once the rest is under a quarter of a screen pixel.
        if (!done && this.opts.sleepWhenIdle && settled(this.rect, this.target, (0.25 * this.rect.w) / Math.max(1, this.opts.size.w))) {
          this.rect = { ...this.target };
          done = true;
        }
      }
      this.write();
      this.opts.onFrame?.(now, this.rect);
      if (done && this.opts.sleepWhenIdle && this.raf !== null) {
        cancelAnimationFrame(this.raf);
        this.raf = null;
        this.sleeping = true;
      }
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop() {
    if (this.raf !== null) cancelAnimationFrame(this.raf);
    this.raf = null;
    this.sleeping = false;
  }

  private write() {
    const box = fmt(this.rect);
    if (box !== this.lastBox) {
      this.svg.setAttribute('viewBox', box);
      this.lastBox = box;
    }
    const k = camK(this.rect, this.opts.size).toFixed(4);
    if (k !== this.lastK) {
      this.svg.style.setProperty('--kg-cam-k', k);
      this.lastK = k;
    }
  }
}

/**
 * The world camera (W08-13): a pan and zoom camera for an HTML world (cards
 * as positioned elements) that writes one `translate(x, y) scale(s)` per
 * frame on its target layers and nothing else, so a pan or zoom never
 * renders React. It runs a rAF loop only while a tween runs: at rest it
 * draws nothing (W03 §3.4). Each write calls onFrame (the dot grid, the %
 * readout), and onMove reports when the view starts and stops moving
 * (blur and backdrop filters drop while it moves).
 */
export type WorldView = { x: number; y: number; s: number };

export type WorldCameraOptions = {
  /** The layers whose transform follows the camera. */
  targets: () => (HTMLElement | null)[];
  reduced: () => boolean;
  minScale?: number;
  maxScale?: number;
  onFrame?: (view: WorldView) => void;
  onMove?: (moving: boolean) => void;
  /** How long after the last write the view counts as still (ms). */
  settleMs?: number;
};

/** GladOS's ease (an ease-out quint): fast off the mark, long settle. */
export const worldEase = (t: number) => 1 - Math.pow(1 - t, 5);

/** The view zoomed by f about the screen point (px, py), clamped. */
export function zoomAbout(v: WorldView, f: number, px: number, py: number, min = 0.1, max = 4): WorldView {
  const s = Math.max(min, Math.min(max, v.s * f));
  const k = s / v.s;
  return { s, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
}

/** The view that fits `r` (world units) inside `area` (screen px) with `pad` px around it, at most `maxS`. */
export function fitWorld(r: Rect, area: Rect, pad = 32, maxS = 1, minS = 0.1): WorldView {
  const s = Math.max(minS, Math.min(maxS, (area.w - 2 * pad) / Math.max(1, r.w), (area.h - 2 * pad) / Math.max(1, r.h)));
  return { s, x: area.x + area.w / 2 - (r.x + r.w / 2) * s, y: area.y + area.h / 2 - (r.y + r.h / 2) * s };
}

export class WorldCamera {
  view: WorldView = { x: 0, y: 0, s: 1 };
  private opts: WorldCameraOptions;
  private raf: number | null = null;
  private settle: ReturnType<typeof setTimeout> | null = null;
  private moving = false;
  private done: (() => void) | null = null;

  constructor(opts: WorldCameraOptions) {
    this.opts = opts;
  }

  private clamp(v: WorldView): WorldView {
    const s = Math.max(this.opts.minScale ?? 0.1, Math.min(this.opts.maxScale ?? 4, v.s));
    return s === v.s ? v : { ...v, s };
  }

  /** Show `v` now (a drag, a wheel step; with `move` false, a first view, which isn't a movement). Cancels a running tween. */
  set(v: WorldView, move = true) {
    this.cancel();
    this.view = this.clamp(v);
    this.write(move);
  }

  panBy(dx: number, dy: number) {
    this.set({ ...this.view, x: this.view.x + dx, y: this.view.y + dy });
  }

  zoomAt(f: number, px: number, py: number) {
    this.set(zoomAbout(this.view, f, px, py, this.opts.minScale, this.opts.maxScale));
  }

  /** Ease to `to` over `ms`; resolves when it lands (or is cancelled). Reduced motion lands at once. */
  tween(to: WorldView, ms: number): Promise<void> {
    this.cancel();
    const target = this.clamp(to);
    if (this.opts.reduced() || ms <= 0) {
      this.view = target;
      this.write();
      return Promise.resolve();
    }
    const from = { ...this.view };
    const t0 = performance.now();
    return new Promise((resolve) => {
      this.done = resolve;
      const step = (now: number) => {
        const t = Math.min(1, (now - t0) / ms);
        const k = worldEase(t);
        this.view = { x: from.x + (target.x - from.x) * k, y: from.y + (target.y - from.y) * k, s: from.s + (target.s - from.s) * k };
        this.write();
        if (t < 1) this.raf = requestAnimationFrame(step);
        else {
          this.raf = null;
          this.done = null;
          resolve();
        }
      };
      this.raf = requestAnimationFrame(step);
    });
  }

  /** Stop a running tween where it is. */
  cancel() {
    if (this.raf !== null) cancelAnimationFrame(this.raf);
    this.raf = null;
    const d = this.done;
    this.done = null;
    d?.();
  }

  get animating() {
    return this.raf !== null;
  }

  /** Re-apply the current view (a new world element mounted). */
  refresh() {
    this.write(false);
  }

  dispose() {
    this.cancel();
    if (this.settle) clearTimeout(this.settle);
    this.settle = null;
  }

  private write(move = true) {
    const { x, y, s } = this.view;
    const t = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) scale(${s.toFixed(5)})`;
    for (const el of this.opts.targets()) if (el && el.style.transform !== t) el.style.transform = t;
    this.opts.onFrame?.(this.view);
    if (!move) return;
    if (!this.moving) {
      this.moving = true;
      this.opts.onMove?.(true);
    }
    if (this.settle) clearTimeout(this.settle);
    this.settle = setTimeout(() => {
      this.settle = null;
      if (this.raf !== null) return;
      this.moving = false;
      this.opts.onMove?.(false);
    }, this.opts.settleMs ?? 180);
  }
}
