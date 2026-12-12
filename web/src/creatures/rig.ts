/**
 * The creature rig (spec/v3/workstreams/B-brain.md §6.3, §6.4; K7 AgentState).
 *
 * Body colour never changes with state (D44, CR46). State lives only in the
 * eyes and the ring under the creature. This table is the one source the
 * shader is generated from (glsl.ts stringifies it), so the CPU, the shader
 * and the tests read the same numbers.
 *
 * Eye shape: a stroke along y = k * w * f(x / w), f = mix(1 - x^2, 1 - |x|, sharp):
 * k > 0 is `^`, 0 a flat line, k < 0 `◡`. `open` morphs the stroke into a dot.
 * `tilt` turns the left eye by +tilt and the right eye by -tilt (radians).
 * `lift` moves both eyes up or down the face (radians of pitch).
 */

export const AGENT_STATES = ['idle', 'asleep', 'talking', 'working', 'needs_you', 'error', 'done', 'disabled'] as const;
export type AgentState = (typeof AGENT_STATES)[number];
export const stateCode = (s: AgentState): number => AGENT_STATES.indexOf(s);

export const RING_FILLS = ['hollow', 'arc', 'solid', 'notched', 'dashed'] as const;
export type RingFill = (typeof RING_FILLS)[number];
/** Ring ink: 0 ink-24, 1 ink-56, 2 ink-100, 3 signal, 4 alert. */
export const RING_INKS = ['ink24', 'ink56', 'ink100', 'signal', 'alert'] as const;
export type RingInk = (typeof RING_INKS)[number];

export type EyePose = { k: number; sharp: number; tilt: number; open: number; lift: number };
export type StateRig = {
  eyes: EyePose;
  ring: { fill: RingFill; ink: RingInk; echo: boolean };
  /** Breathing period in ms (0: none). */
  breathe: number;
  blink: boolean;
  /** Gaze allowed (1) or held forward (0). */
  gaze: number;
  /** Morph into this state over ms (on the one curve). */
  morph: number;
  label: string;
};

const DEG = Math.PI / 180;

export const RIG: Record<AgentState, StateRig> = {
  idle: { eyes: { k: 0.5, sharp: 0.55, tilt: 0, open: 0, lift: 0 }, ring: { fill: 'hollow', ink: 'ink24', echo: false }, breathe: 4200, blink: true, gaze: 1, morph: 160, label: 'Idle' },
  asleep: { eyes: { k: -0.4, sharp: 0, tilt: 0, open: 0, lift: -0.02 }, ring: { fill: 'hollow', ink: 'ink24', echo: false }, breathe: 7000, blink: false, gaze: 0, morph: 160, label: 'Asleep' },
  talking: { eyes: { k: 0.5, sharp: 0.55, tilt: 0, open: 0, lift: 0 }, ring: { fill: 'hollow', ink: 'ink100', echo: true }, breathe: 0, blink: false, gaze: 1, morph: 160, label: 'Talking' },
  working: { eyes: { k: 0, sharp: 0, tilt: 0, open: 0, lift: -0.16 }, ring: { fill: 'arc', ink: 'ink100', echo: false }, breathe: 0, blink: false, gaze: 1, morph: 160, label: 'Working' },
  needs_you: { eyes: { k: 0, sharp: 0, tilt: 0, open: 1, lift: 0.02 }, ring: { fill: 'notched', ink: 'signal', echo: false }, breathe: 0, blink: false, gaze: 0, morph: 160, label: 'Needs you' },
  // `> <`: a sharp chevron (k +0.8) turned to point inward. Each arm sits about 35 degrees off horizontal.
  error: { eyes: { k: 0.8, sharp: 1, tilt: 90 * DEG, open: 0, lift: 0 }, ring: { fill: 'solid', ink: 'alert', echo: false }, breathe: 0, blink: false, gaze: 0, morph: 120, label: 'Error' },
  done: { eyes: { k: 0.8, sharp: 0.55, tilt: 0, open: 0, lift: 0.02 }, ring: { fill: 'solid', ink: 'ink100', echo: false }, breathe: 0, blink: false, gaze: 1, morph: 160, label: 'Done' },
  disabled: { eyes: { k: 0, sharp: 0, tilt: 0, open: 0, lift: 0 }, ring: { fill: 'dashed', ink: 'ink24', echo: false }, breathe: 0, blink: false, gaze: 0, morph: 160, label: 'Disabled' },
};

/** Eye placement and size, in sphere units (r = 1) and radians (§6.3). */
export const EYE = { yaw: 0.32, pitch: 0.12, stroke: 0.055, halfWidth: 0.16, dot: 0.085 };
/** The ring: a 1 px ellipse 0.30r below the body (§6.4). The Conductor's sits below its tick ring. */
export const RING = { cy: -1.3, rx: 0.8, ry: 0.2, conductorCy: -1.62 };
/** Gaze clamp and ease (§6.5). */
export const GAZE = { clamp: 0.45, ms: 180 };
/** Motion (§6.4): breathing amplitude, blink, hops, echo, working arc. */
export const MOTION = {
  breatheAmp: 0.02,
  blinkMs: 90,
  blinkSlotMs: 5000,
  blinkJitterMs: 2000,
  talkHopPx: 1.5,
  echoMs: 600,
  echoScale: 1.4,
  needsHopPx: 4,
  needsHopEvery: 2400,
  needsHopMs: 300,
  doneHopPx: 6,
  doneHopMs: 240,
  arcTurnMs: 1200,
  arcParked: 45 * DEG,
};

/** Zoom levels by on-screen radius in CSS px (§6.6), each with a 2 px crossfade band. */
export const LOD = { diamond: 3, eyes: 6, rig: 10, window: 20, band: 2, diamondHalf: 3 };

/** The integer hash the shader uses (seed, n) -> [0, 1). */
export function hash01(seed: number, n: number): number {
  let h = (seed ^ Math.imul(n >>> 0, 0x9e3779b9)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** The 24-bit seed the shader receives (a float attribute holds it exactly). */
export const seed24 = (seed: number) => seed & 0xffffff;

/** When blink n of a seeded schedule happens (ms): one per 5 s slot, jittered, so gaps run 3 to 7 s. */
export function blinkAt(seed: number, n: number): number {
  return n * MOTION.blinkSlotMs + hash01(seed24(seed), n) * MOTION.blinkJitterMs;
}

/** How closed the eyes are at time t (0 open .. 1 shut): a 90 ms triangle around each blink. */
export function blinkAmount(seed: number, t: number): number {
  const n = Math.floor(t / MOTION.blinkSlotMs);
  let best = 0;
  for (const m of [n - 1, n]) {
    const at = blinkAt(seed, m);
    const u = (t - at) / MOTION.blinkMs;
    if (u >= 0 && u <= 1) best = Math.max(best, 1 - Math.abs(2 * u - 1));
  }
  return best;
}

/** The still pose of each state (Calm and reduced motion, §6.4): the rig's eyes with no motion. */
export function stillPose(s: AgentState): EyePose {
  const e = RIG[s].eyes;
  // Talking holds its eyes raised 1 px (applied in px by the renderer); everything else is the table pose.
  return { ...e };
}
