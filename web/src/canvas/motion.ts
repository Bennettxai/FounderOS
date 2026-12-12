import type { Camera, CameraStore } from './camera/store';

/**
 * Motion (C §3.13, C-27; SPEC §3.4): one curve, `cubic-bezier(.2,.7,.2,1)`,
 * for every canvas move. Camera glides take 240 ms, Focus 200 ms, arrange
 * 240 ms. Reduced motion (the OS, or the kit's `data-motion="reduced"` on
 * <html>) and Calm (`data-calm` on <html>, B's mode) make every move an
 * instant cut. No springs, no bounce.
 */
export const CURVE = [0.2, 0.7, 0.2, 1] as const;
export const CURVE_CSS = 'cubic-bezier(.2,.7,.2,1)';
export const GLIDE_MS = 240;
export const FOCUS_MS = 200;
export const ARRANGE_MS = 240;

const [X1, Y1, X2, Y2] = CURVE;
const bez = (t: number, a: number, b: number) => 3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t;
const dBez = (t: number, a: number, b: number) => 3 * (1 - t) * (1 - t) * a + 6 * (1 - t) * t * (b - a) + 3 * t * t * (1 - b);

/** The curve at x in [0, 1]. */
export function ease(x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  let t = x;
  for (let i = 0; i < 8; i++) {
    const d = dBez(t, X1, X2);
    if (Math.abs(d) < 1e-6) break;
    t = Math.min(1, Math.max(0, t - (bez(t, X1, X2) - x) / d));
  }
  return bez(t, Y1, Y2);
}

/** True when moves must cut instantly: reduced motion or Calm. */
export function instantMotion(): boolean {
  if (typeof document === 'undefined') return true;
  const root = document.documentElement;
  if (root.dataset.calm !== undefined && root.dataset.calm !== 'off') return true;
  const m = root.dataset.motion;
  if (m === 'reduced') return true;
  if (m === 'full') return false;
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

let glideId = 0;

/** Move the camera to `to` on the curve (or cut, under reduced motion or Calm). A new glide or a user move cancels the old one. */
export function glide(camera: CameraStore, to: Camera, ms = GLIDE_MS): Promise<void> {
  const id = ++glideId;
  if (instantMotion() || ms <= 0) {
    camera.set(to);
    return Promise.resolve();
  }
  const from = camera.get();
  const t0 = performance.now();
  return new Promise((resolve) => {
    const step = (now: number) => {
      if (id !== glideId) return resolve();
      const k = ease((now - t0) / ms);
      // Interpolate zoom in log space so the motion feels even.
      const z = Math.exp(Math.log(from.zoom) + (Math.log(to.zoom) - Math.log(from.zoom)) * k);
      camera.set({ zoom: z, x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k });
      if (k < 1) requestAnimationFrame(step);
      else {
        camera.set(to);
        resolve();
      }
    };
    requestAnimationFrame(step);
  });
}

/** Stop any glide (the user took the camera). */
export function stopGlide(): void {
  glideId++;
}
