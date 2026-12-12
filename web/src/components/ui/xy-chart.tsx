'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';
import { areaPath, band, clamp, compactNumber, linear, linePath, valueTicks, type Curve, type Pt } from '@/lib/chart-math';
import { useInView } from '@/hooks/use-in-view';
import { useChartConfig, CHART_MOTION_CAP, ChartContainer, ChartDataTable, ChartLegend, ChartLive, ChartStage, ChartState, ChartTooltip, SERIES, useChartSize, type ChartStateKind } from '@/components/ui/chart';

/**
 * The XY frame behind line, area and bar charts (SPEC §14.2): nice axes, a
 * grid, a crosshair and tooltip that follow pointer and keyboard, legend
 * toggles, entrance motion on first view and a screen-reader table. null
 * values are gaps, never zero.
 */
export type XYSeries = { key: string; label: string; color?: string };
export type XYDatum = Record<string, string | number | null | undefined>;

export type XYChartProps = {
  data: readonly XYDatum[];
  /** The key holding each row's x label. */
  x: string;
  series: readonly XYSeries[];
  /** Accessible name, e.g. "Renders per day". */
  label: string;
  kind: 'line' | 'area' | 'bar';
  height?: number;
  curve?: Curve;
  stacked?: boolean;
  /** Stack to 100 % (bars and areas). */
  normalized?: boolean;
  /** Bars only: categories down the side, values along the bottom. Lines and areas ignore it. */
  horizontal?: boolean;
  /** Bars only: `capsule` rounds every segment fully, with a hairline gap between stacked segments (L-W04-2). */
  variant?: 'default' | 'capsule';
  showDots?: boolean;
  showGrid?: boolean;
  showLegend?: boolean;
  yFormat?: (v: number) => string;
  xFormat?: (v: string) => string;
  references?: readonly { value: number; label: string }[];
  state?: ChartStateKind;
  onRetry?: () => void;
  setupHref?: string;
  emptyText?: string;
  onSelect?: (row: XYDatum, index: number) => void;
  className?: string;
};

const M = { top: 10, right: 10, bottom: 24, left: 44 };

export function XYChart({
  data,
  x,
  series,
  label,
  kind,
  height = 220,
  curve = 'monotone',
  stacked = false,
  normalized = false,
  horizontal = false,
  variant = 'default',
  showDots = false,
  showGrid = true,
  showLegend = true,
  yFormat = compactNumber,
  xFormat = (v) => v,
  references = [],
  state = 'ready',
  onRetry,
  setupHref,
  emptyText,
  onSelect,
  className,
}: XYChartProps) {
  const [sizeRef, { width }] = useChartSize<HTMLDivElement>();
  const [viewRef, inView] = useInView<SVGSVGElement>();
  const [hidden, setHidden] = React.useState<string[]>([]);
  const [active, setActive] = React.useState<number | null>(null);
  // the live region speaks only for keyboard moves, not for every pointer move
  const [byKey, setByKey] = React.useState(false);
  const uid = React.useId().replace(/:/g, '');
  const visible = series.filter((s) => !hidden.includes(s.key));
  // a ChartContainer config colours a series through --color-<key>; without one, a key that names a theme colour
  // (input, border, ring, primary…) must not pick that colour up, so the series palette is used directly
  const config = useChartConfig();
  const color = (s: XYSeries, i: number) => s.color ?? (config[s.key] ? `var(--color-${s.key}, ${SERIES[i % SERIES.length]})` : SERIES[i % SERIES.length]);
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const empty = !data.length || data.every((d) => series.every((s) => num(d[s.key]) == null));
  const effective: ChartStateKind = state === 'ready' && empty ? 'empty' : state;
  const horiz = horizontal && kind === 'bar';

  // stacking (bars and areas): cumulative tops per series
  const stackOn = (stacked || normalized) && kind !== 'line';
  const totals = data.map((d) => visible.reduce((a, s) => a + (num(d[s.key]) ?? 0), 0));
  const value = (d: XYDatum, i: number, key: string) => {
    const v = num(d[key]);
    if (v == null) return null;
    return normalized ? (totals[i] ? (v / totals[i]) * 100 : 0) : v;
  };
  const stackTop = (i: number, upto: number) => visible.slice(0, upto + 1).reduce((a, s) => a + (value(data[i], i, s.key) ?? 0), 0);

  const values = stackOn ? data.map((_, i) => stackTop(i, visible.length - 1)) : data.flatMap((d, i) => visible.map((s) => value(d, i, s.key)).filter((v): v is number => v != null));
  const refVals = references.map((r) => r.value);
  // the value axis always takes in 0; only with no data (or all 0) does it run 0 to 1
  const ticks = normalized ? [0, 25, 50, 75, 100] : valueTicks([...values, ...refVals], 4);
  const n = data.length;
  const cats = data.map((d) => xFormat(String(d[x] ?? '')));
  // horizontal bars put the category names in the left margin
  const left = horiz ? clamp(Math.max(0, ...cats.map((c) => c.length)) * 6.2 + 14, M.left, 140) : M.left;
  const maxChars = Math.max(3, Math.floor((left - 14) / 6.2));
  const plotW = Math.max(0, width - left - M.right);
  const plotH = Math.max(0, height - M.top - M.bottom);
  // the value scale runs up the side, or along the bottom for horizontal bars
  const val = linear([ticks[0], ticks[ticks.length - 1]], horiz ? [left, left + plotW] : [M.top + plotH, M.top]);
  const bx = band(n, horiz ? [M.top, M.top + plotH] : [left, left + plotW], 0.28);
  const catAt = (i: number) => (kind === 'bar' ? bx.x(i) + bx.width / 2 : n <= 1 ? left + plotW / 2 : left + (i / (n - 1)) * plotW);
  const labelEvery = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(horiz ? plotH / 16 : plotW / 64))));
  // lines and areas always label the last point (anchored at the edge) and drop an every-nth label that would crowd it
  const showLabel = (i: number) => (kind === 'bar' ? i % labelEvery === 0 : i === n - 1 || (i % labelEvery === 0 && n - 1 - i >= labelEvery));
  const fmtY = (v: number) => (normalized ? `${Math.round(v)} %` : yFormat(v));
  const tipValue = (i: number, s: XYSeries) => {
    const v = num(data[i][s.key]);
    return v == null ? 'No data' : normalized ? `${Math.round(value(data[i], i, s.key) ?? 0)} %` : yFormat(v);
  };
  const rowText = (i: number) => `${cats[i]}: ${visible.map((s) => `${s.label} ${tipValue(i, s)}`).join(', ')}`;
  const rowEnd = (i: number) => (stackOn ? stackTop(i, visible.length - 1) : Math.max(0, ...visible.map((s) => value(data[i], i, s.key) ?? 0)));

  // above the motion budget nothing animates, and nothing waits hidden for the entrance (§9.7)
  const marks = kind === 'bar' || showDots ? visible.length * n : visible.length;
  const still = marks > CHART_MOTION_CAP;
  const motion = (on: string, off: string) => (still ? undefined : inView ? on : off);

  const nearest = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (horiz) return clamp(Math.floor((e.clientY - r.top - M.top) / (bx.step || 1)), 0, n - 1);
    const px = e.clientX - r.left;
    if (kind === 'bar') return clamp(Math.floor((px - left) / (bx.step || 1)), 0, n - 1);
    return clamp(Math.round(((px - left) / Math.max(1, plotW)) * (n - 1)), 0, n - 1);
  };

  return (
    <ChartContainer label={label} className={className}>
      {effective !== 'ready' ? (
        <ChartState state={effective} height={height} onRetry={onRetry} setupHref={setupHref} emptyText={emptyText} />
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
                onClick={() => active != null && onSelect?.(data[active], active)}
                onKeyDown={(e) => {
                  const next = e.key === 'ArrowRight' || (horiz && e.key === 'ArrowDown');
                  const prev = e.key === 'ArrowLeft' || (horiz && e.key === 'ArrowUp');
                  if (next) setActive((a) => Math.min(n - 1, (a ?? -1) + 1));
                  else if (prev) setActive((a) => Math.max(0, (a ?? n) - 1));
                  else if (e.key === 'Home') setActive(0);
                  else if (e.key === 'End') setActive(n - 1);
                  else if (e.key === 'Escape') setActive(null);
                  else if (e.key === 'Enter' && active != null) onSelect?.(data[active], active);
                  else return;
                  setByKey(true);
                  e.preventDefault();
                }}
                onBlur={() => setByKey(false)}
              >
                <defs>
                  {visible.map((s) => (
                    <linearGradient key={s.key} id={`${uid}-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0" stopColor={color(s, series.indexOf(s))} stopOpacity={stackOn ? 0.45 : 0.28} />
                      <stop offset="1" stopColor={color(s, series.indexOf(s))} stopOpacity={stackOn ? 0.18 : 0} />
                    </linearGradient>
                  ))}
                </defs>
                {/* grid and value axis */}
                {ticks.map((t, k) =>
                  horiz ? (
                    <g key={t}>
                      {showGrid ? <line x1={val(t)} x2={val(t)} y1={M.top} y2={M.top + plotH} stroke="var(--g-line)" /> : null}
                      <text x={val(t)} y={height - 6} textAnchor={k === 0 ? 'start' : k === ticks.length - 1 ? 'end' : 'middle'} className="fill-g-muted text-[10.5px] tabular-nums">
                        {fmtY(t)}
                      </text>
                    </g>
                  ) : (
                    <g key={t}>
                      {showGrid ? <line x1={left} x2={left + plotW} y1={val(t)} y2={val(t)} stroke="var(--g-line)" /> : null}
                      <text x={left - 8} y={val(t)} dy="0.32em" textAnchor="end" className="fill-g-muted text-[10.5px] tabular-nums">
                        {fmtY(t)}
                      </text>
                    </g>
                  ),
                )}
                {/* category labels */}
                {data.map((_, i) =>
                  !showLabel(i) ? null : horiz ? (
                    <text key={i} x={left - 8} y={catAt(i)} dy="0.32em" textAnchor="end" className="fill-g-muted text-[10.5px]">
                      {cats[i].length > maxChars ? `${cats[i].slice(0, maxChars - 1)}…` : cats[i]}
                    </text>
                  ) : (
                    <text key={i} x={catAt(i)} y={height - 6} textAnchor={kind !== 'bar' && i === 0 ? 'start' : kind !== 'bar' && i === n - 1 ? 'end' : 'middle'} className="fill-g-muted text-[10.5px]">
                      {cats[i]}
                    </text>
                  ),
                )}
                {references.map((r) =>
                  horiz ? (
                    <g key={r.label}>
                      <line x1={val(r.value)} x2={val(r.value)} y1={M.top} y2={M.top + plotH} stroke="var(--g-muted)" strokeDasharray="3 4" />
                      <text x={val(r.value) - 4} y={M.top + 8} textAnchor="end" className="fill-g-muted text-[10px]">
                        {r.label}
                      </text>
                    </g>
                  ) : (
                    <g key={r.label}>
                      <line x1={left} x2={left + plotW} y1={val(r.value)} y2={val(r.value)} stroke="var(--g-muted)" strokeDasharray="3 4" />
                      <text x={left + plotW} y={val(r.value) - 4} textAnchor="end" className="fill-g-muted text-[10px]">
                        {r.label}
                      </text>
                    </g>
                  ),
                )}
                {/* marks */}
                {kind === 'bar'
                  ? visible.map((s, si) => {
                      const c = color(s, series.indexOf(s));
                      const w = stackOn ? bx.width : bx.width / visible.length;
                      return data.map((d, i) => {
                        const v = value(d, i, s.key);
                        if (v == null) return null;
                        const top = stackOn ? stackTop(i, si) : v;
                        const base = stackOn ? top - v : 0;
                        const at = (stackOn ? bx.x(i) : bx.x(i) + si * w) + (stackOn ? 0 : 1);
                        const thick = Math.max(1, w - (stackOn ? 0 : 2));
                        const capsule = variant === 'capsule';
                        // capsules keep a 2 px gap between stacked segments, so each reads as its own pill
                        const inset = capsule && stackOn ? Math.min(1, Math.abs(val(base) - val(top)) / 4) : 0;
                        const from = Math.min(val(base), val(top)) + inset;
                        const len = Math.max(1, Math.abs(val(base) - val(top)) - inset * 2);
                        // a bar grows out of its zero line, whichever side of it the bar is on
                        const origin = horiz ? (v < 0 ? 'right center' : 'left center') : v < 0 ? 'center top' : 'center bottom';
                        return (
                          <rect
                            key={`${s.key}-${i}`}
                            x={horiz ? from : at}
                            y={horiz ? at : from}
                            width={horiz ? len : thick}
                            height={horiz ? thick : len}
                            rx={capsule ? Math.min(thick, len) / 2 : stackOn ? 2 : 4}
                            fill={c}
                            opacity={active == null || active === i ? 0.9 : 0.45}
                            className={cn('[transform-box:fill-box]', motion(horiz ? 'glass-grow-x' : 'glass-grow-y', horiz ? 'scale-x-0' : 'scale-y-0'))}
                            style={{ transformOrigin: origin, ['--i' as string]: Math.min(i, 8) }}
                          />
                        );
                      });
                    })
                  : visible.map((s, si) => {
                      const c = color(s, series.indexOf(s));
                      const pts: Pt[] = data.map((d, i) => [catAt(i), value(d, i, s.key) == null ? null : val(stackOn ? stackTop(i, si) : (value(d, i, s.key) as number))]);
                      const lows = stackOn ? data.map((_, i) => (si === 0 ? val(0) : val(stackTop(i, si - 1)))) : val(0);
                      const last = [...pts].reverse().find((p) => p[1] != null);
                      return (
                        <g key={s.key}>
                          {kind === 'area' ? <path d={areaPath(pts, lows, curve)} fill={`url(#${uid}-${s.key})`} className={motion('glass-grow-y [transform-box:fill-box] [transform-origin:bottom]', 'opacity-0')} /> : null}
                          <path d={linePath(pts, curve)} pathLength={1} fill="none" stroke={c} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={motion('glass-draw', 'opacity-0')} />
                          {showDots ? pts.map((p, i) => (p[1] == null ? null : <circle key={i} cx={p[0]} cy={p[1]} r={2.5} fill={c} />)) : null}
                          {last && (inView || still) ? <circle cx={last[0]} cy={last[1] ?? 0} r={3.5} fill={c} stroke="var(--g-bg)" strokeWidth={2} className={still ? undefined : '[animation:gl-pop_var(--dur-overlay)_var(--ease-spring)_var(--dur-draw)_backwards]'} /> : null}
                        </g>
                      );
                    })}
                {/* crosshair */}
                {active != null ? (
                  <g aria-hidden>
                    {kind !== 'bar' ? <line x1={catAt(active)} x2={catAt(active)} y1={M.top} y2={M.top + plotH} stroke="var(--g-ring)" /> : null}
                    {kind !== 'bar'
                      ? visible.map((s, si) => {
                          const v = value(data[active], active, s.key);
                          return v == null ? null : <circle key={s.key} cx={catAt(active)} cy={val(stackOn ? stackTop(active, si) : v)} r={4} fill={color(s, series.indexOf(s))} stroke="var(--g-bg)" strokeWidth={2} />;
                        })
                      : null}
                  </g>
                ) : null}
              </svg>
            ) : null}
            {active != null && width > 0 ? (
              <ChartTooltip
                x={horiz ? val(rowEnd(active)) : catAt(active)}
                y={horiz ? catAt(active) : M.top + plotH / 3}
                containerWidth={width}
                title={cats[active]}
                lines={visible.map((s) => (
                  <>
                    <span className="size-2 rounded-full" style={{ background: color(s, series.indexOf(s)) }} />
                    {s.label}
                    <span className="ms-auto ps-3 text-g-ink">{tipValue(active, s)}</span>
                  </>
                ))}
              />
            ) : null}
          </div>
        </ChartStage>
      )}
      {showLegend && series.length > 1 ? (
        <ChartLegend
          items={series.map((s, i) => ({ id: s.key, label: s.label, color: color(s, i), hidden: hidden.includes(s.key) }))}
          onToggle={(id) => setHidden((h) => (h.includes(id) ? h.filter((k) => k !== id) : series.length - h.length > 1 ? [...h, id] : h))}
          onIsolate={(id) => setHidden(series.map((s) => s.key).filter((k) => k !== id))}
        />
      ) : null}
      <ChartLive>{effective === 'ready' && byKey && active != null && active < n ? rowText(active) : ''}</ChartLive>
      <ChartDataTable caption={label} columns={[x, ...series.map((s) => s.label)]} rows={data.map((d) => [String(d[x] ?? ''), ...series.map((s) => num(d[s.key]))])} />
    </ChartContainer>
  );
}
