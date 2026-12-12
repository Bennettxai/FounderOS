/**
 * The idle motion's maths (§6.4), mirrored from the vertex shader so it can
 * be tested in Node (W06-40). The shader's `node()` adds this drift to every
 * node with an amplitude; keep the two in step (idle-motion.test.ts reads
 * the shader source for the same constants).
 */
const TAU = Math.PI * 2;

/** A node's drift at `tS` seconds: a slow Lissajous, period 7 to 13 s by phase, |offset| <= amplitude. */
export function driftAt(amp: number, phase: number, tS: number): [number, number] {
  const w = TAU / (7 + 6 * phase);
  const ph = phase * TAU;
  const k = amp * Math.SQRT1_2;
  return [k * Math.sin(w * tS + ph), k * Math.sin(w * 1.13 * tS + ph * 1.7)];
}

/** The glow's breathing factor at `tS`: ±10% over 4 to 6 s, in three phase groups. */
export function glowBreath(phase: number, tS: number): number {
  const g = Math.floor(phase * 3);
  return 1 + 0.1 * Math.sin((TAU * tS) / (4 + g) + g * 2.0944);
}
