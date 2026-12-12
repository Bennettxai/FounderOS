import type { CanvasEngine } from '../engine';
import { onPlane } from '../model';
import { SpatialHash } from '../snap/hash';
import { type Guide, snapMove, snapResize } from '../snap/snap';
import type { Op, Point, Rect } from '../types';
import { writeRect } from './rect-style';
import { edgesOf, type Handle, resizeRect } from './resize';

/**
 * Drag and resize (C §3.2, C-13, C-14): pointer capture on the handle, the
 * pointer shield on the stage, the DOM written straight (`transform`,
 * `width`, `height`) inside rAF, snapping on the primary window, and one op
 * batch at pointer-up: the moved rects plus the bring-to-front z. React
 * renders nothing until that batch is applied.
 */

export type GuidePainter = (guides: readonly Guide[]) => void;

export { writeRect };

type Session = {
  engine: CanvasEngine;
  pointerId: number;
  target: HTMLElement;
  start: Point;
  last: Point;
  queued: boolean;
  moved: boolean;
  rects: Map<string, Rect>;
  starts: Map<string, Rect>;
  frontOps: Op[];
  paint: GuidePainter;
  hash: SpatialHash;
  step: (p: Point, noSnap: boolean, keepAspect: boolean) => void;
  label: string;
  mode: 'move' | 'resize';
  noSnap: boolean;
  shift: boolean;
};

let session: Session | null = null;
export const gestureActive = (): boolean => session !== null;

/** Turn the z ops for bring-to-front into DOM z-index now, so the window rises at pointerdown without a React commit. */
function liftNow(engine: CanvasEngine, ops: Op[]) {
  if (!ops.length) return;
  const top = engine.windows().length + 10;
  let i = 0;
  for (const op of ops) if (op.k === 'win.set') {
    const el = engine.element(op.id);
    if (el) el.style.zIndex = String(top + i++);
  }
}

function begin(engine: CanvasEngine, e: PointerEvent, target: HTMLElement, s: Omit<Session, 'engine' | 'pointerId' | 'target' | 'start' | 'last' | 'queued' | 'moved' | 'noSnap' | 'shift'>) {
  session = { engine, pointerId: e.pointerId, target, start: { x: e.clientX, y: e.clientY }, last: { x: e.clientX, y: e.clientY }, queued: false, moved: false, noSnap: false, shift: false, ...s };
  try {
    target.setPointerCapture(e.pointerId);
  } catch {
    // A synthetic pointer can't be captured; the document listeners still follow it.
  }
  engine.setInteracting(true);
  target.addEventListener('pointermove', onMove);
  target.addEventListener('pointerup', onUp);
  target.addEventListener('pointercancel', onCancel);
  target.addEventListener('lostpointercapture', onLost);
  window.addEventListener('keydown', onKey, true);
  engine.emitDrag({ phase: 'start', mode: s.mode, rects: s.rects, pointer: { x: e.clientX, y: e.clientY } });
}

function onMove(e: PointerEvent) {
  const s = session;
  if (!s || e.pointerId !== s.pointerId) return;
  s.last = { x: e.clientX, y: e.clientY };
  s.noSnap = e.metaKey || e.ctrlKey;
  s.shift = e.shiftKey;
  if (!s.moved && Math.hypot(s.last.x - s.start.x, s.last.y - s.start.y) < 2) return;
  s.moved = true;
  if (!s.queued) {
    s.queued = true;
    requestAnimationFrame(frame);
  }
}

function frame() {
  const s = session;
  if (!s) return;
  s.queued = false;
  s.step(s.last, s.noSnap || !s.engine.settings.snap, s.shift);
  for (const [id, r] of s.rects) {
    const el = s.engine.element(id);
    if (el) writeRect(el, r);
  }
  s.engine.emitDrag({ phase: 'move', mode: s.mode, rects: s.rects, pointer: s.last });
}

function end(commit: boolean) {
  const s = session;
  if (!s) return;
  session = null;
  s.target.removeEventListener('pointermove', onMove);
  s.target.removeEventListener('pointerup', onUp);
  s.target.removeEventListener('pointercancel', onCancel);
  s.target.removeEventListener('lostpointercapture', onLost);
  window.removeEventListener('keydown', onKey, true);
  try {
    if (s.target.hasPointerCapture(s.pointerId)) s.target.releasePointerCapture(s.pointerId);
  } catch {
    // already released
  }
  s.paint([]);
  s.engine.setInteracting(false);
  if (s.queued) s.step(s.last, s.noSnap || !s.engine.settings.snap, s.shift);
  const changed = new Map<string, Rect>();
  if (commit && s.moved)
    for (const [id, r] of s.rects) {
      const a = s.starts.get(id)!;
      const rr = { x: round(r.x), y: round(r.y), w: round(r.w), h: round(r.h) };
      if (rr.x !== a.x || rr.y !== a.y || rr.w !== a.w || rr.h !== a.h) changed.set(id, rr);
    }
  if (!changed.size) {
    // Nothing moved (a click, or Esc): put the DOM back where React has it.
    for (const [id, r] of s.starts) {
      const el = s.engine.element(id);
      if (el) writeRect(el, r);
    }
  }
  s.engine.emitDrag({ phase: commit ? 'end' : 'cancel', mode: s.mode, rects: changed.size ? changed : s.starts, pointer: s.last });
  const primary = [...changed.keys()][0];
  const w = primary ? s.engine.getWindow(primary) : undefined;
  const r = primary ? changed.get(primary)! : null;
  const announce = w && r ? (s.mode === 'move' ? `${w.title || 'Window'} moved to ${r.x}, ${r.y}` : `${w.title || 'Window'} resized to ${r.w} by ${r.h}`) : undefined;
  // One batch: the rects and the z of the bring-to-front.
  if (changed.size || s.frontOps.length) void s.engine.setRects(changed, s.label, s.frontOps, announce);
  else s.engine.scheduleLod();
}

const round = (v: number) => Math.round(v);

function onUp(e: PointerEvent) {
  if (session && e.pointerId === session.pointerId) end(true);
}
function onCancel(e: PointerEvent) {
  if (session && e.pointerId === session.pointerId) end(false);
}
function onLost(e: PointerEvent) {
  // Capture lost without an up (the window lost focus): keep what the user did.
  if (session && e.pointerId === session.pointerId) end(true);
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && session) {
    e.preventDefault();
    e.stopPropagation();
    end(false);
  }
}

/** The windows a drag of `id` moves: the selection if it holds `id`, else `id`; with group members; never locked ones. */
export function movingSet(engine: CanvasEngine, id: string): string[] {
  const sel = engine.getUi().selection;
  const base = sel.has(id) ? [...sel] : [id];
  const out = new Set<string>();
  for (const wid of base) {
    const w = engine.getWindow(wid);
    if (!w || !onPlane(w) || w.locked) continue;
    out.add(wid);
    if (w.group_id) for (const m of engine.groupMembers(w.group_id)) if (!m.locked) out.add(m.id);
  }
  // The grabbed window leads (snapping follows it).
  return out.has(id) ? [id, ...[...out].filter((x) => x !== id)] : [...out];
}

function snapContext(engine: CanvasEngine, moving: Set<string>) {
  const items = engine
    .windows()
    .filter((w) => onPlane(w) && !moving.has(w.id))
    .map((w) => ({ id: w.id, rect: w.rect }));
  return new SpatialHash(items);
}

/** Start moving windows by a title bar or a group label. */
export function startMove(engine: CanvasEngine, e: PointerEvent, target: HTMLElement, ids: string[], paint: GuidePainter): boolean {
  // A view that lays windows out in screen space (Grid) has no drag: the plane isn't on screen.
  if (session || ids.length === 0 || engine.hasScreenLayout()) return false;
  const starts = new Map(ids.map((id) => [id, { ...engine.getWindow(id)!.rect }]));
  const rects = new Map([...starts].map(([id, r]) => [id, { ...r }]));
  const primary = ids[0]!;
  const frontOps = engine.frontOps(ids);
  liftNow(engine, frontOps);
  const hash = snapContext(engine, new Set(ids));
  const p0 = starts.get(primary)!;
  begin(engine, e, target, {
    rects,
    starts,
    frontOps,
    paint,
    hash,
    label: ids.length > 1 ? 'Move windows' : 'Move',
    mode: 'move',
    step: (p, noSnap) => {
      const z = engine.camera.get().zoom;
      const dx = (p.x - session!.start.x) / z;
      const dy = (p.y - session!.start.y) / z;
      let moved = { ...p0, x: p0.x + dx, y: p0.y + dy };
      let guides: Guide[] = [];
      if (!noSnap) {
        const r = snapMove(moved, { others: hash, zoom: z, viewport: engine.camera.visibleWorld(), grid: engine.settings.grid });
        moved = r.rect;
        guides = r.guides;
      }
      const ddx = moved.x - p0.x;
      const ddy = moved.y - p0.y;
      for (const [id, r0] of starts) rects.set(id, { ...r0, x: r0.x + ddx, y: r0.y + ddy });
      paint(guides);
    },
  });
  return true;
}

/** Start resizing one window from a handle. */
export function startResize(engine: CanvasEngine, e: PointerEvent, target: HTMLElement, id: string, handle: Handle, paint: GuidePainter): boolean {
  const w = engine.getWindow(id);
  if (session || !w || w.locked || !onPlane(w) || engine.hasScreenLayout()) return false;
  const start = { ...w.rect };
  const starts = new Map([[id, start]]);
  const rects = new Map([[id, { ...start }]]);
  const frontOps = engine.frontOps([id]);
  liftNow(engine, frontOps);
  const hash = snapContext(engine, new Set([id]));
  const lim = { ...engine.sizeLimits(w), aspect: engine.aspectOf(w) };
  const edges = edgesOf(handle);
  begin(engine, e, target, {
    rects,
    starts,
    frontOps,
    paint,
    hash,
    label: 'Resize',
    mode: 'resize',
    step: (p, noSnap, keepAspect) => {
      const z = engine.camera.get().zoom;
      const dx = (p.x - session!.start.x) / z;
      const dy = (p.y - session!.start.y) / z;
      let r = resizeRect(start, handle, dx, dy, lim, keepAspect);
      let guides: Guide[] = [];
      if (!noSnap && !lim.aspect && !keepAspect) {
        const s = snapResize(r, edges, { others: hash, zoom: z, viewport: engine.camera.visibleWorld(), grid: engine.settings.grid });
        // Snapping never takes a window past its limits.
        const fits = s.rect.w >= lim.min.w && s.rect.w <= lim.max.w && s.rect.h >= lim.min.h && s.rect.h <= lim.max.h;
        if (fits) {
          r = s.rect;
          guides = s.guides;
        }
      }
      rects.set(id, r);
      paint(guides);
    },
  });
  return true;
}

/** Cancel whatever gesture runs (the view changed, the space unmounted). */
export function cancelGesture(): void {
  end(false);
}
