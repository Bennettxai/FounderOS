/**
 * Level 3 geometry, the document field (spec/v3/workstreams/B-brain.md §5.3,
 * B-17): pure. Documents sit on the same dial: bearing is their department's
 * sector (a seeded spread over 84% of it; unmapped documents take the core's
 * own narrow sector at bearing 000), radius is age:
 * r = 0.20R + 0.72R (1 - clamp(ln(1 + age) / ln 366)), today at 0.92R and a
 * year or more at 0.20R.
 */
import { ageRadius, idSpread, type FxDocument } from '../model';
import type { DialLayout } from './dial';

export { ageRadius, idSpread };

/** The sector's share a document's bearing spreads over (§5.3). */
export const SPREAD = 0.84;
export const BINS = 24;

export type DocPlace = { id: string; bearing: number; r: number; x: number; y: number; bin: number };

/** Where every document sits in L3 (world px, origin at the dial centre). Unmapped documents sit on bearing 000 inside the core ring. */
export function placeDocuments(L: Pick<DialLayout, 'R' | 'sectors'>, docs: readonly FxDocument[]): DocPlace[] {
  const out: DocPlace[] = new Array(docs.length);
  const N = L.sectors.length;
  const half = (360 / Math.max(1, N)) * (SPREAD / 2);
  const bySlot = new Map(L.sectors.map((s) => [s.dept.slot, s.bearing]));
  for (let i = 0; i < docs.length; i++) {
    const d = docs[i];
    const frac = ageRadius(d.age_days);
    const k = (frac - 0.2) / 0.72;
    const bin = Math.min(BINS - 1, Math.max(0, Math.floor(k * BINS)));
    const centre = d.department === null ? undefined : bySlot.get(d.department);
    const bearing = centre === undefined ? (idSpread(d.id) * 2 - 1) * 9 : centre + (idSpread(d.id) * 2 - 1) * half;
    const r = centre === undefined ? (0.125 + 0.06 * k) * L.R : frac * L.R;
    const rad = (bearing * Math.PI) / 180;
    out[i] = { id: d.id, bearing, r, x: r * Math.sin(rad), y: -r * Math.cos(rad), bin };
  }
  return out;
}

/** The honest cap (§5.3): the `cap` most linked documents (ties by id). */
export function capIds(docs: readonly FxDocument[], cap: number): Set<string> {
  return new Set(
    [...docs]
      .sort((a, b) => b.degree - a.degree || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .slice(0, cap)
      .map((d) => d.id),
  );
}
