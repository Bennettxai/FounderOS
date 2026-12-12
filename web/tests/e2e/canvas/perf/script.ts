import type { Page } from '@playwright/test';

/**
 * C-04 (spec/v3/workstreams/C-canvas.md §3.8): the one scripted 20 s
 * interaction, shared by the P0 prototype and, from P1, the engine's perf
 * specs (C-33, C-34, C-35). Both import this module; neither keeps a copy.
 *
 * 1200 steps, one per 60 Hz frame:
 * - 0 to 4 s, pan four ways: plain wheel right, down, left, up (720 px/s).
 * - 4 to 10 s, pinch (Ctrl + wheel, which is how a trackpad pinch arrives)
 *   from the start zoom to 0.3, up to 1.5, and back to the start.
 * - 10 to 15 s, drag a window by its title bar four cells right, across the
 *   three iframes beside it, and drop it.
 * - 15 to 20 s, resize a terminal from its bottom-right handle out and back.
 *
 * Every input is a real browser input (CDP), so it goes through hit testing,
 * pointer capture and the compositor like a person's. What a surface must
 * offer for the script to drive it:
 * - `[data-window-id="<id>"] [data-window-titlebar]` and
 *   `[data-window-id="<id>"] [data-resize-handle="se"]`;
 * - plain wheel pans, Ctrl + wheel zooms about the pointer by
 *   `zoom *= exp(-deltaY * WHEEL_ZOOM_K)`;
 * - a `reset()` that puts the camera at the fixture's start and reports the
 *   zoom (the engine's `__canvasEngineBench.reset()`; the P0 prototype had its own).
 */

export const FRAME_MS = 1000 / 60;
export const DURATION_MS = 20_000;
export const STEP_COUNT = 1200;
/** Ctrl + wheel: zoom *= exp(-deltaY * WHEEL_ZOOM_K). */
export const WHEEL_ZOOM_K = 0.004;
export const PINCH_MIN = 0.3;
export const PINCH_MAX = 1.5;
const PAN_PX = 12;

export type Phase = 'pan' | 'pinch' | 'drag' | 'resize';
export type Step =
  | { at: number; phase: Phase; kind: 'wheel'; dx: number; dy: number; ctrl: boolean }
  | { at: number; phase: Phase; kind: 'down'; target: 'drag' | 'resize' }
  | { at: number; phase: Phase; kind: 'move'; dx: number; dy: number }
  | { at: number; phase: Phase; kind: 'up' }
  | { at: number; phase: Phase; kind: 'idle' };

/** A step before it is timed (Omit distributed over the union). */
type StepNoAt = Step extends infer S ? (S extends unknown ? Omit<S, 'at'> : never) : never;

export type ScriptParams = {
  /** The camera zoom after reset(). */
  startZoom: number;
  /** How far the drag goes, in world units (four cells in the fixtures). */
  dragWorldDx: number;
  /** How far the resize grows, in world units. */
  resizeWorld?: { w: number; h: number };
};

/** The steps, in order. Moves are offsets in screen px from where the gesture started. */
export function buildScript(p: ScriptParams): Step[] {
  const steps: Step[] = [];
  const at = () => steps.length * FRAME_MS;
  const push = (s: StepNoAt) => steps.push({ ...s, at: at() } as Step);

  // Pan: 60 frames each way, so the camera comes back to where it started.
  for (const [dx, dy] of [
    [PAN_PX, 0],
    [0, PAN_PX],
    [-PAN_PX, 0],
    [0, -PAN_PX],
  ] as const)
    for (let i = 0; i < 60; i++) push({ phase: 'pan', kind: 'wheel', dx, dy, ctrl: false });

  // Pinch: start -> 0.3 (90 frames), 0.3 -> 1.5 (180), 1.5 -> start (90), about one fixed point.
  const legs: [number, number, number][] = [
    [p.startZoom, PINCH_MIN, 90],
    [PINCH_MIN, PINCH_MAX, 180],
    [PINCH_MAX, p.startZoom, 90],
  ];
  for (const [from, to, n] of legs) {
    const dy = -Math.log(to / from) / WHEEL_ZOOM_K / n;
    for (let i = 0; i < n; i++) push({ phase: 'pinch', kind: 'wheel', dx: 0, dy, ctrl: true });
  }

  // Drag: down, 270 frames of movement, 14 frames held, up, 14 idle = 300.
  const dragPx = p.dragWorldDx * p.startZoom;
  push({ phase: 'drag', kind: 'down', target: 'drag' });
  for (let i = 1; i <= 270; i++) push({ phase: 'drag', kind: 'move', dx: (dragPx * i) / 270, dy: 18 * Math.sin((Math.PI * i) / 270) });
  for (let i = 0; i < 14; i++) push({ phase: 'drag', kind: 'idle' });
  push({ phase: 'drag', kind: 'up' });
  for (let i = 0; i < 14; i++) push({ phase: 'drag', kind: 'idle' });

  // Resize: down, 140 frames out, 140 back, up, 18 idle = 300.
  const grow = p.resizeWorld ?? { w: 360, h: 240 };
  const gx = grow.w * p.startZoom;
  const gy = grow.h * p.startZoom;
  push({ phase: 'resize', kind: 'down', target: 'resize' });
  for (let i = 1; i <= 140; i++) push({ phase: 'resize', kind: 'move', dx: (gx * i) / 140, dy: (gy * i) / 140 });
  for (let i = 139; i >= 0; i--) push({ phase: 'resize', kind: 'move', dx: (gx * i) / 140, dy: (gy * i) / 140 });
  push({ phase: 'resize', kind: 'up' });
  while (steps.length < STEP_COUNT) push({ phase: 'resize', kind: 'idle' });

  if (steps.length !== STEP_COUNT) throw new Error(`script has ${steps.length} steps, expected ${STEP_COUNT}`);
  return steps;
}

/** The surface the script drives. */
export type ScriptTarget = {
  /** Put the camera at the fixture's start; returns the zoom. */
  reset(): Promise<number>;
  /** Screen point to grab for the drag (title bar) or the resize (bottom-right handle). */
  grab(target: 'drag' | 'resize'): Promise<{ x: number; y: number }>;
};

/** A ScriptTarget from the DOM contract above plus the surface's reset hook. */
export function domTarget(page: Page, ids: { drag: string; resize: string }, reset: () => Promise<number>): ScriptTarget {
  return {
    reset,
    async grab(target) {
      const sel = target === 'drag' ? `[data-window-id="${ids.drag}"] [data-window-titlebar]` : `[data-window-id="${ids.resize}"] [data-resize-handle="se"]`;
      const box = await page.locator(sel).boundingBox();
      if (!box) throw new Error(`script: ${sel} is not on screen`);
      // The title bar is grabbed a little in from its left end, clear of the buttons; the handle at its centre.
      return target === 'drag' ? { x: box.x + Math.min(60, box.width / 3), y: box.y + box.height / 2 } : { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    },
  };
}

export type ScriptRun = { steps: number; ms: number; lateMax: number; lateP95: number; ackMs: number };

/**
 * Play the steps in real time, one per frame, with the pointer at the
 * viewport centre for the wheel phases. Inputs go straight to CDP
 * (Input.dispatchMouseEvent) and are not awaited one by one: Chrome answers
 * an input only once the page has handled it, which is aligned to frames, so
 * awaiting each would slow the script to the page's pace. Sent in order on
 * one session, they arrive in order, as a person's would whether or not the
 * page keeps up. Returns how late the sends ran and how long the last
 * inputs took to be handled after the script ended.
 */
export async function runScript(page: Page, steps: readonly Step[], target: ScriptTarget, viewport: { width: number; height: number }): Promise<ScriptRun> {
  const cdp = await page.context().newCDPSession(page);
  const pending: Promise<unknown>[] = [];
  const send = (params: Record<string, unknown>) => pending.push(cdp.send('Input.dispatchMouseEvent', params as never));
  let pos = { x: viewport.width / 2, y: viewport.height / 2 };
  let origin = pos;
  let held = false;
  send({ type: 'mouseMoved', x: pos.x, y: pos.y });
  await Promise.all(pending.splice(0));
  // Grab points are read before the clock starts, from the camera after reset(); only the gestures the steps hold
  // (a pan-only script, scenario B's, grabs nothing).
  const uses = new Set(steps.flatMap((s) => (s.kind === 'down' ? [s.target] : [])));
  const origin0 = { x: viewport.width / 2, y: viewport.height / 2 };
  const grabs = { drag: uses.has('drag') ? await target.grab('drag') : origin0, resize: uses.has('resize') ? await target.grab('resize') : origin0 };
  const late: number[] = [];
  const t0 = performance.now();
  for (const s of steps) {
    const due = t0 + s.at;
    let now = performance.now();
    if (due - now > 2) await new Promise((r) => setTimeout(r, due - now - 1));
    while ((now = performance.now()) < due) {
      // spin the last millisecond
    }
    late.push(now - due);
    if (s.kind === 'wheel') send({ type: 'mouseWheel', x: pos.x, y: pos.y, deltaX: s.dx, deltaY: s.dy, modifiers: s.ctrl ? 2 : 0 });
    else if (s.kind === 'down') {
      origin = pos = grabs[s.target];
      send({ type: 'mouseMoved', x: pos.x, y: pos.y });
      send({ type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', buttons: 1, clickCount: 1 });
      held = true;
    } else if (s.kind === 'move') {
      pos = { x: origin.x + s.dx, y: origin.y + s.dy };
      send({ type: 'mouseMoved', x: pos.x, y: pos.y, button: held ? 'left' : 'none', buttons: held ? 1 : 0 });
    } else if (s.kind === 'up') {
      send({ type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', buttons: 0, clickCount: 1 });
      held = false;
    }
  }
  const ms = performance.now() - t0;
  await Promise.all(pending);
  const ackMs = performance.now() - t0 - ms;
  await cdp.detach();
  const sorted = [...late].sort((a, b) => a - b);
  return { steps: steps.length, ms, lateMax: sorted[sorted.length - 1] ?? 0, lateP95: sorted[Math.ceil(0.95 * sorted.length) - 1] ?? 0, ackMs };
}
