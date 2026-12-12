/**
 * Level 3, the document field (spec/v3/workstreams/B-brain.md §5.3), for
 * the look-dev prototype. Documents sit on the same dial: bearing = their
 * department's sector (a seeded spread over 84% of it), radius = age
 * (r = 0.20R + 0.72R (1 - clamp(ln(1 + age) / ln 366)): today at 0.92R).
 * Each sector is 24 radial bins drawn as arcs: 1 to 4 device px by count
 * quartile, ink-24, 56 or 100 by the share written in 7 days. Bands, not
 * dots, until zoom: a bin resolves into squares when its arc length per
 * document reaches 4 px on screen, with a 2 px crossfade, and only the
 * honest cap's documents (the 1,000 most linked) resolve.
 *
 * Unmapped documents: the core's own narrow sector at bearing 000, inside
 * the core ring (bearing 000 is also a department sector's centre when N is
 * even, so they can't share the field).
 */
import type { InstrumentColours } from '../tokens';
import { at, type Builder, type ShapeState } from './build';
import { ageRadius, fmt, idSpread, type FxDocument, type Model } from '../model';
import { binStyle, quartiles, type DialLayout } from './dial';

export type FieldOpts = {
  colours: InstrumentColours;
  /** L3 zoom, 1x to 8x (bands only at 1x: squares resolve only when zoomed in, §5.3). */
  zoom: number;
  /** CSS px per world px on screen (the camera scale), for the 4 px per document rule. */
  screenScale: number;
  /** World rectangle in view, for culling squares. */
  view: { x0: number; y0: number; x1: number; y1: number };
  showAll?: boolean;
  alpha?: number;
  /** Band radii in R: L3 is 0.20 to 0.92; the dive moves them from L1's 0.64 to 0.86. */
  r0?: number;
  r1?: number;
};

const BINS = 24;

export function docShapeState(s: FxDocument['state']): ShapeState {
  return s === 'ingesting' ? 'running' : s === 'written' ? 'solid' : s === 'failed' ? 'notched' : s === 'excluded' ? 'dashed' : 'hollow';
}

/** The honest cap: the 1,000 most linked documents (ties by id), as a set of ids. */
export function capSet(docs: FxDocument[], cap: number): Set<string> {
  return new Set(
    [...docs]
      .sort((a, b) => b.degree - a.degree || (a.id < b.id ? -1 : 1))
      .slice(0, cap)
      .map((d) => d.id),
  );
}

export function drawField(b: Builder, model: Model, L: DialLayout, o: FieldOpts): { squares: number } {
  const c = o.colours;
  const R = L.R;
  const a = o.alpha ?? 1;
  const f0 = o.r0 ?? 0.2;
  const f1 = o.r1 ?? 0.92;
  const cap = capSet(model.documents, model.fx.meta.docs_cap);
  const width = 360 / L.sectors.length;
  const half = width * 0.42;
  type Bin = { docs: FxDocument[]; recent: number; frac: number };
  const sectorBins: Bin[][] = L.sectors.map((sec) => {
    const bins: Bin[] = Array.from({ length: BINS }, (_, i) => ({ docs: [], recent: 0, frac: f0 + ((i + 0.5) / BINS) * (f1 - f0) }));
    for (const d of sec.dept.docs) {
      const k = (ageRadius(d.age_days) - 0.2) / 0.72;
      const i = Math.min(BINS - 1, Math.max(0, Math.floor(k * BINS)));
      bins[i].docs.push(d);
      if (d.age_days < 7) bins[i].recent++;
    }
    return bins;
  });
  const q = quartiles(sectorBins.flat().map((x) => x.docs.length));
  let squares = 0;
  const maxSquares = 1000;
  L.sectors.forEach((sec, si) => {
    for (const bin of sectorBins[si]) {
      const n = bin.docs.length;
      if (!n) continue;
      const st = binStyle(n, bin.recent, q);
      // Arc length per document on screen (CSS px).
      const perDoc = ((bin.frac * R * half * 2 * Math.PI) / 180 / n) * o.screenScale;
      const resolve = o.zoom > 1 ? Math.min(1, Math.max(0, (perDoc - 3) / 2)) : 0;
      if (resolve < 1) b.arc(0, 0, bin.frac * R, sec.bearing - half, sec.bearing + half, c[st.ink], a * (1 - resolve), st.width, { segPx: 3 });
      if (resolve > 0) {
        const rest = bin.docs.filter((d) => !(o.showAll || cap.has(d.id)));
        // Documents beyond the cap stay a band (1 px ink-24) inside a resolved bin.
        if (rest.length) b.arc(0, 0, bin.frac * R, sec.bearing - half, sec.bearing + half, c.ink24, a * resolve, 1, { segPx: 3 });
        for (const d of bin.docs) {
          if (!(o.showAll || cap.has(d.id))) continue;
          if (squares >= maxSquares) break;
          const bearing = sec.bearing + (idSpread(d.id) * 2 - 1) * half;
          const r = ageRadius(d.age_days) * R;
          const [x, y] = at(0, 0, bearing, r);
          if (x < o.view.x0 || x > o.view.x1 || y < o.view.y0 || y > o.view.y1) continue;
          const size = d.degree >= 6 ? 5 : d.degree >= 2 ? 4 : 3;
          b.shape(x, y, size, 'square', docShapeState(d.state), c.ink100, a * resolve, d.progress ?? -1);
          squares++;
        }
      }
    }
  });
  // The unmapped sector: inside the core ring, at bearing 000.
  if (model.unmapped.length) {
    const r0 = 0.125 * R;
    const r1 = 0.185 * R;
    const bins = Array.from({ length: 8 }, (_, i) => ({ n: 0, frac: (r0 + ((i + 0.5) / 8) * (r1 - r0)) / R }));
    for (const d of model.unmapped) {
      const k = (ageRadius(d.age_days) - 0.2) / 0.72;
      bins[Math.min(7, Math.max(0, Math.floor(k * 8)))].n++;
    }
    const uq = quartiles(bins.map((x) => x.n));
    for (const bin of bins) if (bin.n) b.arc(0, 0, bin.frac * R, -9, 9, c.ink56, a, binStyle(bin.n, 0, uq).width, { segPx: 2 });
    const [lx, ly] = at(0, 0, 20, (r0 + r1) / 2);
    b.text({ x: lx + 4, y: ly + 2, text: `UNMAPPED · ${fmt(model.unmapped.length)}`, size: 7, track: 0.18, align: 'left', colour: '--in-ink-56', alpha: a });
  }
  return { squares };
}

/** The honest cap plate's copy (§5.3): never a rounded or invented number. */
export function capCopy(model: Model, showAll: boolean): string {
  const total = model.pagesTotal;
  const capN = Math.min(model.fx.meta.docs_cap, total);
  // Every document fits under the cap: there is nothing to show more of, so the plate just says so.
  if (total <= model.fx.meta.docs_cap) return `All ${fmt(total)}`;
  return showAll ? `All ${fmt(total)} · Show most linked` : `${fmt(capN)} most linked of ${fmt(total)} · Show all`;
}
