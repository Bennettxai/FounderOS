'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';
import { compactNumber, linear, logScale, logTicks, niceTicks } from '@/lib/chart-math';
import { useInView } from '@/hooks/use-in-view';
import { CHART_MOTION_CAP, ChartContainer, ChartDataTable, ChartLegend, ChartLive, ChartStage, ChartState, ChartTooltip, SERIES, useChartSize, type ChartStateKind } from '@/components/ui/chart';

export type ScatterPoint = {
  id: string;
  label: string;
  /** null is absent: the point is not drawn and is counted under the chart. */
  x: number | null;
  y: number | null;
  /** A key into `groups` (colour and legend). */
  group?: string;
  /** Draws a ring round the point (e.g. your own posts). */
  ringed?: boolean;
  /**
   * How loud the point is: `field` is a small faint dot of the crowd, `emphasized` a full point, `glow` an emphasized
   * point with a glow. When any point is emphasized, the arrows step through the emphasized ones only.
   */
  level?: 'field' | 'emphasized' | 'glow';
};

export type ScatterGroup = { id: string; label: string; color?: string };

export type ScatterQuadrants = {
  /** Where the split lines sit, in data units (e.g. the niche medians). */
  x: number;
  y: number;
  labels?: { topLeft?: string; topRight?: string; bottomLeft?: string; bottomRight?: string };
};

export type ScatterProps = {
  points: readonly ScatterPoint[];
  /** Accessible name, e.g. "Depth against breakout ratio". */
  label: string;
  xLabel: string;
  yLabel: string;
  xScale?: 'linear' | 'log';
  yScale?: 'linear' | 'log';
  groups?: readonly ScatterGroup[];
  quadrants?: ScatterQuadrants;
  height?: number;
  xFormat?: (v: number) => string;
  yFormat?: (v: number) => string;
  /** The ring's name in the legend (default "Ringed"). */
  ringLabel?: string;
  onSelect?: (point: ScatterPoint) => void;
  selected?: string | null;
  /** A shaded x range (e.g. the last 7 days). */
  band?: { from: number; to: number; label?: string };
  /** Horizontal guide lines at y values; an emphasized one is drawn in ink, a dashed one dashed. */
  guides?: readonly { y: number; label?: string; emphasized?: boolean; dashed?: boolean }[];
  /** Your own x ticks ("14d ago", "7d", "now"), replacing the computed ones. */
  xTicks?: readonly { value: number; label: string }[];
  /** For a small card (302 px): tighter margins, no axis titles, no legend or notes under it. */
  compact?: boolean;
  state?: ChartStateKind;
  onRetry?: () => void;
  setupHref?: string;
  emptyText?: string;
  className?: string;
};

const FULL_M = { top: 12, right: 14, bottom: 40, left: 52 };
const COMPACT_M = { top: 8, right: 8, bottom: 22, left: 32 };

/**
 * Scatter (D20, SPEC §14.6): points on linear or log axes, with optional
 * quadrant split lines and names (Content Lab's Breakouts field). null or, on a
 * log axis, zero-or-below values are not drawn and the count says so. The plot
 * is one tab stop: arrows step through the points in x order, Enter selects.
 */
export function Scatter({
  points,
  label,
  xLabel,
  yLabel,
  xScale = 'linear',
  yScale = 'linear',
  groups = [],
  quadrants,
  height = 300,
  xFormat = compactNumber,
  yFormat = compactNumber,
  ringLabel = 'Ringed',
  onSelect,
  selected = null,
  band,
  guides = [],
  xTicks,
  compact = false,
  state = 'ready',
  onRetry,
  setupHref,
  emptyText,
  className,
}: ScatterProps) {
  const M = compact ? COMPACT_M : FULL_M;
  const [sizeRef, { width }] = useChartSize<HTMLDivElement>();
  const [viewRef, inView] = useInView<SVGSVGElement>();
  const [active, setActive] = React.useState<number | null>(null);
  const [hidden, setHidden] = React.useState<string[]>([]);
  // the live region speaks only for keyboard moves, not for every pointer move
  const [byKey, setByKey] = React.useState(false);
  const ok = (v: number | null, s: 'linear' | 'log'): v is number => v != null && Number.isFinite(v) && (s === 'linear' || v > 0);
  const drawable = points.filter((p) => ok(p.x, xScale) && ok(p.y, yScale));
  const absent = points.filter((p) => p.x == null || p.y == null || !Number.isFinite(p.x) || !Number.isFinite(p.y)).length;
  const offLog = points.length - drawable.length - absent;
  const shown = drawable.filter((p) => !p.group || !hidden.includes(p.group)).sort((a, b) => (a.x as number) - (b.x as number) || (a.y as number) - (b.y as number));
  // the keyboard walks the emphasized points when there are any, else all of them
  const loud = (p: ScatterPoint) => p.level === 'emphasized' || p.level === 'glow';
  const keyIdx = shown.some(loud) ? shown.map((p, i) => (loud(p) ? i : -1)).filter((i) => i >= 0) : shown.map((_, i) => i);
  const effective: ChartStateKind = state === 'ready' && !drawable.length ? 'empty' : state;

  const xs = drawable.map((p) => p.x as number);
  const ys = drawable.map((p) => p.y as number);
  // a split line the axis cannot place (zero or below on a log axis) is not drawn
  const qOk = (q: number | undefined, sc: 'linear' | 'log'): q is number => q != null && ok(q, sc);
  const withQ = (vals: number[], q: number | undefined, sc: 'linear' | 'log') => (qOk(q, sc) ? [...vals, q] : vals);
  const ticksFor = (vals: number[], s: 'linear' | 'log') => (s === 'log' ? logTicks(Math.min(...vals), Math.max(...vals)) : niceTicks(Math.min(...vals), Math.max(...vals), 4));
  const xExtra = [...(xTicks ?? []).map((t) => t.value), ...(band ? [band.from, band.to] : [])].filter((v) => ok(v, xScale));
  const yExtra = guides.map((g) => g.y).filter((v) => ok(v, yScale));
  const xt = xTicks?.length ? (() => {
    const all = [...xs, ...xExtra];
    return [Math.min(...all), Math.max(...all)];
  })() : drawable.length ? ticksFor(withQ([...xs, ...xExtra], quadrants?.x, xScale), xScale) : [0, 1];
  const yt = drawable.length ? ticksFor(withQ([...ys, ...yExtra], quadrants?.y, yScale), yScale) : [0, 1];
  const plotW = Math.max(0, width - M.left - M.right);
  const plotH = height - M.top - M.bottom;
  const xr: [number, number] = [M.left, M.left + plotW];
  const yr: [number, number] = [M.top + plotH, M.top];
  const fx = xScale === 'log' ? logScale([xt[0], xt[xt.length - 1]], xr) : linear([xt[0], xt[xt.length - 1]], xr);
  const fy = yScale === 'log' ? logScale([yt[0], yt[yt.length - 1]], yr) : linear([yt[0], yt[yt.length - 1]], yr);
  const groupColor = (g?: string) => {
    const i = groups.findIndex((x) => x.id === g);
    return i < 0 ? SERIES[0] : (groups[i].color ?? SERIES[i % SERIES.length]);
  };
  // above the motion budget the entrance is skipped (SPEC §9.7)
  const animate = inView && shown.length <= CHART_MOTION_CAP;
  const cur = active != null ? shown[active] : null;

  const nearest = (e: React.PointerEvent<SVGSVGElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - b.left;
    const py = e.clientY - b.top;
    let best = -1;
    let d = 24 * 24;
    shown.forEach((p, i) => {
      const dx = fx(p.x as number) - px;
      const dy = fy(p.y as number) - py;
      if (dx * dx + dy * dy < d) {
        d = dx * dx + dy * dy;
        best = i;
      }
    });
    return best < 0 ? null : best;
  };

  const notes = [absent ? `${absent} not drawn: no value` : '', offLog ? `${offLog} not drawn: zero or below on a log axis` : ''].filter(Boolean);
  const qx = quadrants && width > 0 && qOk(quadrants.x, xScale) ? fx(quadrants.x) : 0;
  const qy = quadrants && width > 0 && qOk(quadrants.y, yScale) ? fy(quadrants.y) : 0;
  // x labels thin out so they never collide
  const xShow = new Set<number>();
  let lastX = -Infinity;
  for (const t of xTicks?.length ? [] : xt) {
    if (width > 0 && fx(t) - lastX >= 44) {
      xShow.add(t);
      lastX = fx(t);
    }
  }
  const qText = 'fill-g-muted text-[10px] font-medium uppercase tracking-[0.06em]';

  return (
    <ChartContainer label={label} className={className}>
      {effective !== 'ready' ? (
        <ChartState state={effective} height={height} onRetry={onRetry} setupHref={setupHref} emptyText={emptyText ?? (notes.length ? `Nothing to draw: ${notes.join(' · ')}.` : undefined)} />
      ) : (
        <ChartStage className="p-0">
          <div ref={sizeRef} className="relative w-full" style={{ height }}>
            {width > 0 ? (
              <svg
                ref={viewRef}
                width={width}
                height={height}
                role="img"
                aria-label={label}
                tabIndex={0}
                className="block rounded-well outline-none focus-visible:glass-focus"
                onPointerMove={(e) => {
                  setByKey(false);
                  setActive(nearest(e));
                }}
                onPointerLeave={() => setActive(null)}
                onClick={() => cur && onSelect?.(cur)}
                onKeyDown={(e) => {
                  const pos = active == null ? -1 : keyIdx.indexOf(active);
                  const step = (d: number) => keyIdx[Math.max(0, Math.min(keyIdx.length - 1, pos < 0 ? (d > 0 ? 0 : keyIdx.length - 1) : pos + d))];
                  if (!keyIdx.length) return;
                  if (e.key === 'ArrowRight' || e.key === 'ArrowUp') setActive(step(1));
                  else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') setActive(step(-1));
                  else if (e.key === 'Home') setActive(keyIdx[0]);
                  else if (e.key === 'End') setActive(keyIdx[keyIdx.length - 1]);
                  else if (e.key === 'Escape') setActive(null);
                  else if (e.key === 'Enter' && cur) onSelect?.(cur);
                  else return;
                  setByKey(true);
                  e.preventDefault();
                }}
                onBlur={() => {
                  setActive(null);
                  setByKey(false);
                }}
              >
                {band && ok(band.from, xScale) && ok(band.to, xScale) ? (
                  <g data-slot="scatter-band" aria-hidden>
                    <rect x={Math.min(fx(band.from), fx(band.to))} y={M.top} width={Math.abs(fx(band.to) - fx(band.from))} height={plotH} fill="var(--g-accent)" fillOpacity={0.08} />
                    {band.label ? (
                      <text x={Math.min(fx(band.from), fx(band.to)) + 6} y={M.top + 12} className="fill-g-muted text-[10px]">
                        {band.label}
                      </text>
                    ) : null}
                  </g>
                ) : null}
                {/* grid and ticks */}
                {xTicks?.length
                  ? xTicks.map((t) => (
                      <g key={`xt${t.value}`}>
                        <line x1={fx(t.value)} x2={fx(t.value)} y1={M.top} y2={M.top + plotH} stroke="var(--g-line)" />
                        <text x={fx(t.value)} y={M.top + plotH + 14} textAnchor={fx(t.value) > M.left + plotW - 20 ? 'end' : fx(t.value) < M.left + 20 ? 'start' : 'middle'} className="fill-g-muted text-[10.5px] tabular-nums">
                          {t.label}
                        </text>
                      </g>
                    ))
                  : null}
                {(xTicks?.length ? [] : xt).map((t) => (
                  <g key={`x${t}`}>
                    <line x1={fx(t)} x2={fx(t)} y1={M.top} y2={M.top + plotH} stroke="var(--g-line)" />
                    {xShow.has(t) ? (
                      <text x={fx(t)} y={M.top + plotH + 14} textAnchor="middle" className="fill-g-muted text-[10.5px] tabular-nums">
                        {xFormat(t)}
                      </text>
                    ) : null}
                  </g>
                ))}
                {yt.map((t) => (
                  <g key={`y${t}`}>
                    <line x1={M.left} x2={M.left + plotW} y1={fy(t)} y2={fy(t)} stroke="var(--g-line)" />
                    <text x={M.left - 8} y={fy(t)} dy="0.32em" textAnchor="end" className="fill-g-muted text-[10.5px] tabular-nums">
                      {yFormat(t)}
                    </text>
                  </g>
                ))}
                {compact ? null : (
                  <>
                    <text x={M.left + plotW / 2} y={height - 6} textAnchor="middle" className="fill-g-muted text-[10.5px]">
                      {xLabel}
                    </text>
                    <text transform={`translate(12 ${M.top + plotH / 2}) rotate(-90)`} textAnchor="middle" className="fill-g-muted text-[10.5px]">
                      {yLabel}
                    </text>
                  </>
                )}
                {guides
                  .filter((g) => ok(g.y, yScale))
                  .map((g) => (
                    <g key={`g${g.y}`} data-slot="scatter-guide" aria-hidden>
                      <line x1={M.left} x2={M.left + plotW} y1={fy(g.y)} y2={fy(g.y)} stroke={g.emphasized ? 'var(--g-ink)' : 'var(--g-muted)'} strokeOpacity={g.emphasized ? 0.7 : 0.45} strokeDasharray={g.dashed ? '3 4' : undefined} />
                      {g.label ? (
                        <text x={M.left + plotW - 4} y={fy(g.y) - 4} textAnchor="end" className={cn('text-[10px]', g.emphasized ? 'fill-g-ink' : 'fill-g-muted')}>
                          {g.label}
                        </text>
                      ) : null}
                    </g>
                  ))}
                {quadrants ? (
                  <g aria-hidden>
                    {qOk(quadrants.x, xScale) ? <line x1={qx} x2={qx} y1={M.top} y2={M.top + plotH} stroke="var(--g-ink)" strokeOpacity={0.5} strokeDasharray="3 4" /> : null}
                    {qOk(quadrants.y, yScale) ? <line x1={M.left} x2={M.left + plotW} y1={qy} y2={qy} stroke="var(--g-ink)" strokeOpacity={0.5} strokeDasharray="3 4" /> : null}
                    {quadrants.labels?.topLeft ? (
                      <text x={M.left + 6} y={M.top + 12} className={qText}>
                        {quadrants.labels.topLeft}
                      </text>
                    ) : null}
                    {quadrants.labels?.topRight ? (
                      <text x={M.left + plotW - 6} y={M.top + 12} textAnchor="end" className={qText}>
                        {quadrants.labels.topRight}
                      </text>
                    ) : null}
                    {quadrants.labels?.bottomLeft ? (
                      <text x={M.left + 6} y={M.top + plotH - 6} className={qText}>
                        {quadrants.labels.bottomLeft}
                      </text>
                    ) : null}
                    {quadrants.labels?.bottomRight ? (
                      <text x={M.left + plotW - 6} y={M.top + plotH - 6} textAnchor="end" className={qText}>
                        {quadrants.labels.bottomRight}
                      </text>
                    ) : null}
                  </g>
                ) : null}
                {/* points */}
                {shown.map((p, i) => {
                  const cx = fx(p.x as number);
                  const cy = fy(p.y as number);
                  const col = p.level === 'field' ? 'var(--g-muted)' : groupColor(p.group);
                  const hot = active === i || selected === p.id;
                  const base = p.level === 'field' ? 2.5 : p.level ? 4.5 : 3.5;
                  const alpha = p.level === 'field' ? 0.4 : active != null && !hot ? 0.55 : 0.9;
                  return (
                    <g key={p.id} data-level={p.level} className={cn('[transform-box:fill-box] [transform-origin:center]', animate ? 'glass-pop' : !inView ? 'scale-0' : undefined)} style={{ ['--i' as string]: Math.min(Math.floor(i / 8), 12) }}>
                      {p.ringed ? <circle cx={cx} cy={cy} r={7} fill="none" stroke="var(--g-ink)" strokeWidth={1.25} /> : null}
                      {p.level === 'glow' ? <circle cx={cx} cy={cy} r={11} fill={col} fillOpacity={0.18} className="[filter:blur(4px)]" /> : null}
                      <circle cx={cx} cy={cy} r={hot ? base + 1.5 : base} fill={col} fillOpacity={alpha} stroke={hot ? 'var(--g-bg)' : 'none'} strokeWidth={2} />
                    </g>
                  );
                })}
              </svg>
            ) : null}
            {cur && width > 0 ? (
              <ChartTooltip
                x={fx(cur.x as number)}
                y={fy(cur.y as number)}
                containerWidth={width}
                title={cur.label}
                lines={[
                  <span key="x">
                    {xLabel}: <span className="text-g-ink">{xFormat(cur.x as number)}</span>
                  </span>,
                  <span key="y">
                    {yLabel}: <span className="text-g-ink">{yFormat(cur.y as number)}</span>
                  </span>,
                ]}
                hint={cur.group ? groups.find((g) => g.id === cur.group)?.label : undefined}
              />
            ) : null}
          </div>
        </ChartStage>
      )}
      {effective === 'ready' && !compact && (groups.length > 1 || points.some((p) => p.ringed)) ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {groups.length > 1 ? (
            <ChartLegend
              items={groups.map((g, i) => ({ id: g.id, label: g.label, color: g.color ?? SERIES[i % SERIES.length], hidden: hidden.includes(g.id) }))}
              onToggle={(id) => setHidden((h) => (h.includes(id) ? h.filter((k) => k !== id) : groups.length - h.length > 1 ? [...h, id] : h))}
            />
          ) : null}
          {points.some((p) => p.ringed) ? (
            <span className="inline-flex items-center gap-1.5 px-2 text-faint text-g-muted">
              <span aria-hidden className="size-2.5 rounded-full shadow-[inset_0_0_0_1.25px_var(--g-ink)]" />
              {ringLabel}
            </span>
          ) : null}
        </div>
      ) : null}
      {effective === 'ready' && !compact && notes.length ? <p className="m-0 text-faint text-g-muted">{notes.join(' · ')}</p> : null}
      <ChartLive>{effective === 'ready' && byKey && cur ? `${cur.label}: ${xLabel} ${xFormat(cur.x as number)}, ${yLabel} ${yFormat(cur.y as number)}` : ''}</ChartLive>
      <ChartDataTable
        caption={label}
        columns={['Point', xLabel, yLabel, ...(groups.length ? ['Group'] : [])]}
        rows={points.map((p) => [p.label, p.x == null ? null : xFormat(p.x), p.y == null ? null : yFormat(p.y), ...(groups.length ? [groups.find((g) => g.id === p.group)?.label ?? null] : [])])}
      />
    </ChartContainer>
  );
}
