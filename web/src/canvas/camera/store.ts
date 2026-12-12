import { type Point, type Rect, WORLD_LIMIT, ZOOM_MAX, ZOOM_MIN } from '../types';

/**
 * The camera (C §3.2, C-10): a non-React store. A screen point is
 * `world * zoom + (x, y)` in stage px. Nothing here touches the DOM or
 * React; the frame loop (`loop.ts`) writes the world transform once a frame
 * and the LOD controller reads the camera when it settles. M's follow
 * subscribes to it (§3.9).
 */
export type Camera = { x: number; y: number; zoom: number };

/** Button and key steps (§3.2). */
export const ZOOM_STEPS = [0.1, 0.15, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2] as const;
/** Ctrl + wheel (and pinch): zoom *= exp(-deltaY * WHEEL_ZOOM_K). The perf script uses the same constant. */
export const WHEEL_ZOOM_K = 0.004;
/** `will-change: transform` is dropped this long after the camera settles (§3.2). */
export const SETTLE_MS = 150;

export const clampZoom = (z: number): number => (Number.isFinite(z) ? Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)) : 1);

export type CameraListener = (cam: Camera) => void;

export class CameraStore {
  private cam: Camera = { x: 0, y: 0, zoom: 1 };
  private listeners = new Set<CameraListener>();
  private settleListeners = new Set<(settled: boolean) => void>();
  private viewport = { w: 1, h: 1 };
  private lastMove = -Infinity;
  private moving = false;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private now: () => number;

  constructor(init?: Partial<Camera>, now: () => number = () => performance.now()) {
    this.now = now;
    if (init) this.cam = this.clamp({ ...this.cam, ...init });
  }

  get(): Camera {
    return this.cam;
  }

  /** The stage size in px. */
  setViewport(w: number, h: number): void {
    this.viewport = { w: Math.max(1, w), h: Math.max(1, h) };
    this.cam = this.clamp(this.cam);
  }
  getViewport(): { w: number; h: number } {
    return this.viewport;
  }

  subscribe(l: CameraListener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  /** Called with true when the camera starts moving and false SETTLE_MS after it stops. */
  onMoving(l: (moving: boolean) => void): () => void {
    this.settleListeners.add(l);
    return () => this.settleListeners.delete(l);
  }
  isMoving(): boolean {
    return this.moving;
  }
  /** ms since the camera last moved (Infinity before the first move). */
  sinceMove(): number {
    return this.now() - this.lastMove;
  }

  set(next: Partial<Camera>): void {
    const c = this.clamp({ ...this.cam, ...next });
    if (c.x === this.cam.x && c.y === this.cam.y && c.zoom === this.cam.zoom) return;
    this.cam = c;
    this.lastMove = this.now();
    if (!this.moving) {
      this.moving = true;
      for (const l of this.settleListeners) l(true);
    }
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      this.moving = false;
      for (const l of this.settleListeners) l(false);
    }, SETTLE_MS);
    for (const l of this.listeners) l(c);
  }

  panBy(dx: number, dy: number): void {
    this.set({ x: this.cam.x + dx, y: this.cam.y + dy });
  }

  /** Zoom to `zoom` keeping the world point under the stage point `about` where it is. */
  zoomAbout(about: Point, zoom: number): void {
    const z = clampZoom(zoom);
    const { x, y, zoom: z0 } = this.cam;
    this.set({ zoom: z, x: about.x - ((about.x - x) * z) / z0, y: about.y - ((about.y - y) * z) / z0 });
  }

  /** One wheel event with Ctrl or Cmd (or a pinch). */
  wheelZoom(about: Point, deltaY: number): void {
    this.zoomAbout(about, this.cam.zoom * Math.exp(-deltaY * WHEEL_ZOOM_K));
  }

  /** The next step up (dir 1) or down (-1) from the current zoom, about the viewport centre unless a point is given. */
  step(dir: 1 | -1, about?: Point): void {
    const z = this.cam.zoom;
    const next = dir > 0 ? ZOOM_STEPS.find((s) => s > z + 1e-6) : [...ZOOM_STEPS].reverse().find((s) => s < z - 1e-6);
    if (next === undefined) return;
    this.zoomAbout(about ?? { x: this.viewport.w / 2, y: this.viewport.h / 2 }, next);
  }

  toWorld(p: Point): Point {
    const { x, y, zoom } = this.cam;
    return { x: (p.x - x) / zoom, y: (p.y - y) / zoom };
  }
  toScreen(p: Point): Point {
    const { x, y, zoom } = this.cam;
    return { x: p.x * zoom + x, y: p.y * zoom + y };
  }
  rectToScreen(r: Rect): Rect {
    const { x, y, zoom } = this.cam;
    return { x: r.x * zoom + x, y: r.y * zoom + y, w: r.w * zoom, h: r.h * zoom };
  }
  /** The world rect the stage shows. */
  visibleWorld(): Rect {
    const a = this.toWorld({ x: 0, y: 0 });
    return { x: a.x, y: a.y, w: this.viewport.w / this.cam.zoom, h: this.viewport.h / this.cam.zoom };
  }

  /** The camera that shows `world` inside the stage rect `into` (stage px), at most at `maxZoom`. */
  fitCamera(world: Rect, into: Rect, maxZoom = 1): Camera {
    const zoom = clampZoom(Math.min(maxZoom, into.w / Math.max(1, world.w), into.h / Math.max(1, world.h)));
    return this.clamp({
      zoom,
      x: into.x + (into.w - world.w * zoom) / 2 - world.x * zoom,
      y: into.y + (into.h - world.h * zoom) / 2 - world.y * zoom,
    });
  }

  /** Clamp zoom to K1's range and the world point at the stage centre to ±1,000,000. */
  clamp(c: Camera): Camera {
    const zoom = clampZoom(c.zoom);
    const cx = this.viewport.w / 2;
    const cy = this.viewport.h / 2;
    const fin = (v: number) => (Number.isFinite(v) ? v : 0);
    const wx = Math.min(WORLD_LIMIT, Math.max(-WORLD_LIMIT, (cx - fin(c.x)) / zoom));
    const wy = Math.min(WORLD_LIMIT, Math.max(-WORLD_LIMIT, (cy - fin(c.y)) / zoom));
    return { zoom, x: cx - wx * zoom, y: cy - wy * zoom };
  }

  dispose(): void {
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.listeners.clear();
    this.settleListeners.clear();
  }
}
