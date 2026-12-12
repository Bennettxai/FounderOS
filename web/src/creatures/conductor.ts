/**
 * The Conductor's ring of department ticks (spec/v3/workstreams/B-brain.md
 * §6.7, B-46, Q-B-11): a static ring at 1.25r around its pearl body. The
 * ticks inside each department's arc of bearing are that department's
 * family colour, 2 px, so the Conductor carries every department on the
 * dial's own bearings. Nothing on it moves.
 *
 * One geometry for every surface: the Brain's core draws these ticks with
 * its stroke program, and `<ConductorRing>` draws them as SVG around the
 * Agents hero.
 */
import { familyToken, type HueFamily } from './palette';

/** A department's place on the dial: the centre bearing of its sector (degrees, 000 up, clockwise) and its family. */
export type DialSector = { bearing: number; family: HueFamily; span?: number };

export type ConductorTick = { bearing: number; family: HueFamily; token: string };

/** Ticks per department sector, the ring radius (in body radii), the tick length (CSS px) and width (2 px, department strokes). */
export const CONDUCTOR_RING = { perSector: 6, radius: 1.25, length: 4, width: 2 };

/**
 * The ticks: `perSector` per department, spread evenly across its sector's
 * span (by default 360 / sector count), each in its department's token.
 */
export function conductorTicks(sectors: readonly DialSector[], perSector = CONDUCTOR_RING.perSector): ConductorTick[] {
  const out: ConductorTick[] = [];
  const n = sectors.length;
  if (!n) return out;
  for (const s of sectors) {
    const span = s.span ?? 360 / n;
    const step = span / perSector;
    for (let j = 0; j < perSector; j++) {
      const bearing = (((s.bearing + (j - (perSector - 1) / 2) * step) % 360) + 360) % 360;
      out.push({ bearing, family: s.family, token: familyToken(s.family, 0) });
    }
  }
  return out;
}

/** Sectors for departments in dial order: department slot i at bearing 180 + i * 360 / n (the dial starts at 6 o'clock). */
export function dialSectors(families: readonly HueFamily[]): DialSector[] {
  const n = families.length;
  return families.map((family, i) => ({ bearing: (180 + (i * 360) / n) % 360, family }));
}
