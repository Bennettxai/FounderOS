/**
 * Gaze (spec/v3/workstreams/B-brain.md §6.5, B-43).
 *
 * Where a creature looks is a yaw and pitch (radians) that slide its eyes
 * over the sphere; the sphere never turns. Both clamp to +/-0.45 rad and
 * ease over 180 ms on the one curve. The shader eases from (from, to, t0);
 * the CPU writes only when a target changes.
 *
 * Who decides the target, in order (the first that applies wins):
 *   1. called by the Conductor (K7 `dispatch.proposed` to it): the core
 *   2. a `knowledge.read` or `.write` in flight: the document or band
 *   3. a sibling locked on: that sibling, so the department turns to look
 *   4. the pointer within 120 px (at most 16 creatures per frame, nearest first)
 *   5. the Conductor, idle: the viewer
 *   6. default: outward along its sector bearing, 0.1 rad up
 * Events beat the pointer: a real read or call is what the creature is doing.
 */
import { easeInstrument } from '../instrument/ease';
import { GAZE } from './rig';

export type Gaze = readonly [yaw: number, pitch: number];
export type Point = { x: number; y: number };

export const GAZE_CLAMP = GAZE.clamp;
export const GAZE_MS = GAZE.ms;
/** Pointer gaze reach and the per-frame cap (§6.5). */
export const POINTER_REACH_PX = 120;
export const POINTER_MAX_PER_FRAME = 16;
/** The default look: up by this much (rad). */
export const DEFAULT_UP = 0.1;

const clamp = (v: number, lim = GAZE_CLAMP) => (v < -lim ? -lim : v > lim ? lim : v);

/** Clamp a gaze to +/-0.45 rad on both axes. */
export function clampGaze(g: Gaze): Gaze {
  return [clamp(g[0]), clamp(g[1])];
}

/**
 * The gaze from a creature at `from` (screen px, y down) toward `to`. `depth`
 * is how far "into the screen" the target sits, in px: a nearer target
 * turns the eyes more. Yaw is positive to the right, pitch positive up.
 */
export function gazeToward(from: Point, to: Point, depth = 80): Gaze {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  return clampGaze([Math.atan2(dx, depth), Math.atan2(-dy, depth)]);
}

/** Outward along a bearing (degrees, 000 up, clockwise), 0.1 rad up. */
export function gazeAlongBearing(bearingDeg: number): Gaze {
  const b = (bearingDeg * Math.PI) / 180;
  return clampGaze([Math.sin(b) * GAZE_CLAMP, Math.cos(b) * GAZE_CLAMP + DEFAULT_UP]);
}

/** Straight at the viewer. */
export const VIEWER: Gaze = [0, 0];

/** The eased gaze at `now` for a move from `from` to `to` that started at `t0` (the shader's sum, on the CPU). */
export function easeGaze(from: Gaze, to: Gaze, t0: number, now: number): Gaze {
  const k = easeInstrument((now - t0) / GAZE_MS);
  return clampGaze([from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k]);
}

/** What a creature knows about its surroundings this frame. */
export type GazeContext = {
  /** Where it is (screen px). */
  at: Point;
  /** Its sector bearing, degrees (workers in the dial). */
  bearing?: number;
  conductor?: boolean;
  /** Its state allows gaze at all (rig `gaze` = 1). */
  gazeOn?: boolean;
  /** Idle: only an idle Conductor looks at the viewer. */
  idle?: boolean;
  /** Called by the Conductor: the core's position. */
  calledBy?: Point | null;
  /** A read or write in flight: its target's position. */
  pulseTarget?: Point | null;
  /** A locked-on sibling's position. */
  siblingLocked?: Point | null;
  /** The pointer, if this creature is among the 16 nearest within reach this frame. */
  pointer?: Point | null;
};

export type GazeAim = { reason: 'called' | 'pulse' | 'sibling' | 'pointer' | 'viewer' | 'bearing' | 'forward'; gaze: Gaze };

/** The §6.5 table, in priority order. */
export function resolveGaze(c: GazeContext): GazeAim {
  if (c.gazeOn === false) return { reason: 'forward', gaze: VIEWER };
  if (c.calledBy) return { reason: 'called', gaze: gazeToward(c.at, c.calledBy) };
  if (c.pulseTarget) return { reason: 'pulse', gaze: gazeToward(c.at, c.pulseTarget) };
  if (c.siblingLocked) return { reason: 'sibling', gaze: gazeToward(c.at, c.siblingLocked) };
  if (c.pointer) return { reason: 'pointer', gaze: gazeToward(c.at, c.pointer) };
  if (c.conductor && c.idle !== false) return { reason: 'viewer', gaze: VIEWER };
  if (c.bearing !== undefined) return { reason: 'bearing', gaze: gazeAlongBearing(c.bearing) };
  return { reason: 'forward', gaze: VIEWER };
}

/**
 * Which creatures follow the pointer this frame: those within 120 px,
 * nearest first, at most 16. Returns their indices into `at`.
 */
export function pointerFollowers(at: readonly Point[], pointer: Point | null, max = POINTER_MAX_PER_FRAME, reach = POINTER_REACH_PX): number[] {
  if (!pointer) return [];
  const near: [number, number][] = [];
  const r2 = reach * reach;
  for (let i = 0; i < at.length; i++) {
    const dx = at[i].x - pointer.x;
    const dy = at[i].y - pointer.y;
    const d2 = dx * dx + dy * dy;
    if (d2 <= r2) near.push([d2, i]);
  }
  near.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return near.slice(0, max).map((n) => n[1]);
}

/** Gaze targets as numbers that changed: the CPU writes a creature only when this is true. */
export function gazeChanged(a: Gaze | null | undefined, b: Gaze, eps = 1e-3): boolean {
  return !a || Math.abs(a[0] - b[0]) > eps || Math.abs(a[1] - b[1]) > eps;
}
