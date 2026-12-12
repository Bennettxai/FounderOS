/**
 * Chart maths for FounderOS Glass charts (SPEC §14.2): scales, nice ticks,
 * paths with gaps for null (never zero, R11), monotone curves and arcs.
 */
export type Pt = [number, number | null];

export function niceStep(span: number, count: number): number {
  const raw = span / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(raw || 1));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
}

/** Rounded ticks covering [min, max]; min is pulled to 0 when the data is all positive and near it. */
export function niceTicks(min: number, max: number, count = 4): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  if (min === max) {
    max = min + 1;
    min = Math.min(0, min);
  }
  const step = niceStep(max - min, count);
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const out: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) out.push(Math.round(v / step) * step);
  return out;
}

/**
 * Ticks for a value axis that always takes in 0 (bars and areas grow from it).
 * The data sets the range; only with no data, or all 0, does it run 0 to 1.
 */
export function valueTicks(values: readonly number[], count = 4): number[] {
  const f = values.filter((v) => Number.isFinite(v));
  return niceTicks(Math.min(0, ...f), Math.max(0, ...f), count);
}

export function linear(domain: [number, number], range: [number, number]) {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  const k = d1 === d0 ? 0 : (r1 - r0) / (d1 - d0);
  const f = (v: number) => r0 + (v - d0) * k;
  f.invert = (p: number) => (k === 0 ? d0 : d0 + (p - r0) / k);
  return f;
}

/** Band positions for n categories across [r0, r1]. */
export function band(n: number, range: [number, number], padding = 0.2) {
  const [r0, r1] = range;
  const step = (r1 - r0) / Math.max(1, n);
  const width = step * (1 - padding);
  return { step, width, x: (i: number) => r0 + i * step + (step - width) / 2 };
}

/** Split points into runs without nulls (each run is drawn on its own: gaps stay gaps). */
export function runs(points: Pt[]): [number, number][][] {
  const out: [number, number][][] = [];
  let cur: [number, number][] = [];
  for (const [x, y] of points) {
    if (y == null || !Number.isFinite(y)) {
      if (cur.length) out.push(cur);
      cur = [];
    } else cur.push([x, y]);
  }
  if (cur.length) out.push(cur);
  return out;
}

/** Monotone (Fritsch–Carlson) tangents for a run of three or more points. */
function tangents(run: [number, number][]): number[] {
  const n = run.length;
  const dx: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(run[i + 1][0] - run[i][0]);
    m.push((run[i + 1][1] - run[i][1]) / (dx[i] || 1));
  }
  const t: number[] = [m[0]];
  for (let i = 1; i < n - 1; i++) t.push(m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2);
  t.push(m[n - 2]);
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) {
      t[i] = 0;
      t[i + 1] = 0;
      continue;
    }
    const a = t[i] / m[i];
    const b = t[i + 1] / m[i];
    const h = a * a + b * b;
    if (h > 9) {
      const s = 3 / Math.sqrt(h);
      t[i] = s * a * m[i];
      t[i + 1] = s * b * m[i];
    }
  }
  return t;
}

export type Curve = 'linear' | 'monotone' | 'step';

/**
 * The path commands between consecutive points of a run: `fwd[i]` goes from
 * point i to i + 1, `rev[i]` traces the same piece back from i + 1 to i. The
 * stacked area's lower edge walks `rev`, so it lies exactly on the band below.
 */
function segments(run: [number, number][], curve: Curve): { fwd: string[]; rev: string[] } {
  const fwd: string[] = [];
  const rev: string[] = [];
  const t = curve === 'monotone' && run.length >= 3 ? tangents(run) : null;
  for (let i = 0; i < run.length - 1; i++) {
    const [x0, y0] = run[i];
    const [x1, y1] = run[i + 1];
    if (t) {
      const h = (x1 - x0) / 3;
      const c0 = `${x0 + h},${y0 + h * t[i]}`;
      const c1 = `${x1 - h},${y1 - h * t[i + 1]}`;
      fwd.push(`C${c0} ${c1} ${x1},${y1}`);
      rev.push(`C${c1} ${c0} ${x0},${y0}`);
    } else if (curve === 'step') {
      fwd.push(`H${x1}V${y1}`);
      rev.push(`V${y0}H${x0}`);
    } else {
      fwd.push(`L${x1},${y1}`);
      rev.push(`L${x0},${y0}`);
    }
  }
  return { fwd, rev };
}

/** Index spans [first, last] of the runs without nulls. */
function spans(points: Pt[]): [number, number][] {
  const out: [number, number][] = [];
  let start = -1;
  points.forEach(([, y], i) => {
    const ok = y != null && Number.isFinite(y);
    if (ok && start < 0) start = i;
    if (!ok && start >= 0) {
      out.push([start, i - 1]);
      start = -1;
    }
  });
  if (start >= 0) out.push([start, points.length - 1]);
  return out;
}

export function linePath(points: Pt[], curve: Curve = 'monotone'): string {
  return runs(points)
    .map((r) => `M${r[0][0]},${r[0][1]}${segments(r, curve).fwd.join('')}`)
    .join('');
}

/**
 * Area under each run down to y0, or along a lower line for stacked areas. A
 * null leaves a gap in the fill as well as the line. The lower line is curved
 * like the line it sits on (the full series below), so stacked bands meet.
 */
export function areaPath(points: Pt[], y0: number | number[], curve: Curve = 'monotone'): string {
  const lower = Array.isArray(y0) ? points.map((p, i): [number, number] => [p[0], Number.isFinite(y0[i]) ? y0[i] : 0]) : null;
  const back = lower ? segments(lower, curve).rev : null;
  return spans(points)
    .map(([a, b]) => {
      const run = points.slice(a, b + 1) as [number, number][];
      const top = `M${run[0][0]},${run[0][1]}${segments(run, curve).fwd.join('')}`;
      if (lower && back) {
        let d = `${top}L${lower[b][0]},${lower[b][1]}`;
        for (let k = b - 1; k >= a; k--) d += back[k];
        return `${d}Z`;
      }
      return `${top}L${run[run.length - 1][0]},${y0}L${run[0][0]},${y0}Z`;
    })
    .join('');
}

/** An annular sector (donut slice), angles in radians from 12 o'clock clockwise. A full turn draws the whole ring. */
export function arcPath(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number): string {
  if (a1 - a0 >= Math.PI * 2 - 1e-6) {
    // an arc whose ends meet is not drawn (SVG), so a full ring is two half arcs per edge; the inner edge runs
    // the other way to cut the hole
    const ring = (r: number, sweep: 0 | 1) => `M${cx},${cy - r}A${r},${r} 0 1 ${sweep} ${cx},${cy + r}A${r},${r} 0 1 ${sweep} ${cx},${cy - r}Z`;
    return r0 > 0 ? `${ring(r1, 1)}${ring(r0, 0)}` : ring(r1, 1);
  }
  const p = (r: number, a: number) => [cx + r * Math.sin(a), cy - r * Math.cos(a)];
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const [x0, y0] = p(r1, a0);
  const [x1, y1] = p(r1, a1);
  const [x2, y2] = p(r0, a1);
  const [x3, y3] = p(r0, a0);
  return `M${x0},${y0}A${r1},${r1} 0 ${large} 1 ${x1},${y1}L${x2},${y2}A${r0},${r0} 0 ${large} 0 ${x3},${y3}Z`;
}

export function compactNumber(v: number): string {
  return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(v);
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

const finite = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

/** Index of the largest finite value, or -1 when there is none (or every value is 0 or below). */
export function peakIndex(values: readonly (number | null)[]): number {
  let at = -1;
  let best = 0;
  values.forEach((v, i) => {
    if (finite(v) && v > best) {
      best = v;
      at = i;
    }
  });
  return at;
}

/** A point on a circle, `a` in radians clockwise from 12 o'clock (the same convention as arcPath). */
export function polar(cx: number, cy: number, r: number, a: number): { x: number; y: number } {
  return { x: cx + r * Math.sin(a), y: cy - r * Math.cos(a) };
}

/**
 * Radar vertices: axis k at 2πk/n, value/max of the radius (clamped to the rim). null stays null: a gap, never the
 * centre. `axes` is the number of spokes (default the number of values); a missing value is null.
 */
export function radarPoints(values: readonly (number | null)[], max: number, cx: number, cy: number, r: number, axes: number = values.length): ({ x: number; y: number } | null)[] {
  const n = Math.max(1, axes);
  return Array.from({ length: Math.max(0, axes) }, (_, k) => {
    const v = values[k];
    return finite(v) ? polar(cx, cy, r * (max > 0 ? clamp(v / max, 0, 1) : 0), (2 * Math.PI * k) / n) : null;
  });
}

/** Heat alpha: .08 at `min`, 1 at `max`; null or non-finite is 0 (no fill, R11). */
export function heatAlpha(v: number | null | undefined, min: number, max: number): number {
  if (!finite(v)) return 0;
  if (max <= min) return 1;
  return Math.round((0.08 + 0.92 * clamp((v - min) / (max - min), 0, 1)) * 100) / 100;
}

/**
 * Dots lit per column. The busiest column (or `max`) fills all `rows`; any
 * value above 0 lights at least one dot, so a small count never reads as
 * zero; 0 lights none; null stays null (absent).
 */
export function dotFill(values: readonly (number | null)[], rows: number, max?: number): (number | null)[] {
  const m = max !== undefined && max > 0 ? max : Math.max(0, ...values.filter(finite));
  return values.map((v) => (!finite(v) ? null : v <= 0 || m === 0 ? 0 : clamp(Math.round((v / m) * rows), 1, rows)));
}

export type Rect = { x: number; y: number; w: number; h: number };

function worst(row: number[], short: number): number {
  const s = row.reduce((a, b) => a + b, 0);
  const mx = Math.max(...row);
  const mn = Math.min(...row);
  return s && mn ? Math.max((short * short * mx) / (s * s), (s * s) / (short * short * mn)) : Infinity;
}

/** Squarified treemap (Bruls et al.). `areas` are already scaled to the rect's area and sorted largest first. */
export function squarify(areas: readonly number[], r: Rect): Rect[] {
  const out: Rect[] = [];
  let { x, y, w, h } = r;
  let i = 0;
  while (i < areas.length) {
    const short = Math.min(w, h);
    const row = [areas[i]];
    let j = i + 1;
    while (j < areas.length && worst([...row, areas[j]], short) <= worst(row, short)) row.push(areas[j++]);
    const s = row.reduce((a, b) => a + b, 0);
    if (w >= h) {
      const cw = h ? s / h : 0;
      let cy = y;
      for (const a of row) {
        const ch = cw ? a / cw : 0;
        out.push({ x, y: cy, w: cw, h: ch });
        cy += ch;
      }
      x += cw;
      w -= cw;
    } else {
      const rh = w ? s / w : 0;
      let cx = x;
      for (const a of row) {
        const rw = rh ? a / rh : 0;
        out.push({ x: cx, y, w: rw, h: rh });
        cx += rw;
      }
      y += rh;
      h -= rh;
    }
    i = j;
  }
  return out;
}

/** Scale positive values to fill `r` and squarify them. The result keeps input order; values that are not above 0 get null. */
export function treemapLayout(values: readonly (number | null)[], r: Rect): (Rect | null)[] {
  const idx = values
    .map((v, i) => ({ i, v: finite(v) && v > 0 ? v : 0 }))
    .filter((p) => p.v > 0)
    .sort((a, b) => b.v - a.v);
  const total = idx.reduce((s, p) => s + p.v, 0);
  const out: (Rect | null)[] = values.map(() => null);
  if (total === 0 || r.w <= 0 || r.h <= 0) return out;
  const scale = (r.w * r.h) / total;
  const rects = squarify(
    idx.map((p) => p.v * scale),
    r,
  );
  idx.forEach((p, k) => {
    out[p.i] = rects[k];
  });
  return out;
}

/** Inset a rect by gap / 2 on every side so neighbours sit `gap` apart (never below zero size). */
export function insetRect(q: Rect, gap: number): Rect {
  const g = gap / 2;
  return { x: q.x + g, y: q.y + g, w: Math.max(0, q.w - gap), h: Math.max(0, q.h - gap) };
}

/** A log10 scale over a positive domain. */
export function logScale(domain: [number, number], range: [number, number]) {
  const l = linear([Math.log10(domain[0]), Math.log10(domain[1])], range);
  const f = (v: number) => l(Math.log10(v));
  f.invert = (p: number) => 10 ** l.invert(p);
  return f;
}

/**
 * Ticks for a log axis over [min, max] (both above 0): powers of ten, plus 2
 * and 5 between them when the span is under three decades. The first and last
 * ticks cover the data, so they double as the domain.
 */
export function logTicks(min: number, max: number): number[] {
  if (!(min > 0) || !(max > 0)) return [1, 10];
  if (max < min) [min, max] = [max, min];
  const lo = Math.floor(Math.log10(min));
  const hi = Math.max(lo + 1, Math.ceil(Math.log10(max)));
  const steps = hi - lo < 3 ? [1, 2, 5] : [1];
  const out: number[] = [];
  for (let e = lo; e <= hi; e++) {
    for (const s of steps) {
      const v = Number((s * 10 ** e).toPrecision(12));
      if (e === hi && s > 1) break;
      out.push(v);
    }
  }
  // trim the steps that sit wholly outside the data, keeping one on each side
  let a = 0;
  while (a + 1 < out.length && out[a + 1] <= min) a++;
  let b = out.length - 1;
  while (b - 1 > a && out[b - 1] >= max) b--;
  return out.slice(a, b + 1);
}

// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
