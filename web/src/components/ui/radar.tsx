'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';
import { polar, radarPoints } from '@/lib/chart-math';
import { useInView } from '@/hooks/use-in-view';
import { ChartContainer, ChartDataTable, ChartLegend, ChartLive, ChartState, ChartTooltip, SERIES, type ChartStateKind } from '@/components/ui/chart';

export type RadarAxis = { id: string; label: string };
export type RadarLayer = { id: string; label: string; values: readonly (number | null)[]; color?: string };

export type RadarProps = {
  axes: readonly RadarAxis[];
  layers: readonly RadarLayer[];
  /** Accessible name, e.g. "Your profile against the breakout profile". */
  label: string;
  /** The value at the rim (default 100). */
  max?: number;
  /** px (default 280). */
  size?: number;
  format?: (v: number) => string;
  showLegend?: boolean;
  state?: ChartStateKind;
  onRetry?: () => void;
  setupHref?: string;
  emptyText?: string;
  className?: string;
};

type XY = { x: number; y: number };

/** Runs of consecutive present vertices, wrapping round: a missing axis breaks the outline instead of pulling it to the centre (R11). */
function openRuns(pts: (XY | null)[]): XY[][] {
  const n = pts.length;
  const start = pts.findIndex((p) => p == null);
  if (start < 0) return [];
  const out: XY[][] = [];
  let cur: XY[] = [];
  for (let k = 1; k <= n; k++) {
    const p = pts[(start + k) % n];
    if (p == null) {
      if (cur.length) out.push(cur);
      cur = [];
    } else cur.push(p);
  }
  if (cur.length) out.push(cur);
  return out;
}

/**
 * Radar (SPEC §14.2.19, GladOS GRadar): an n-axis spider on line spokes and
 * rings; each layer is a 1.5 px stroke with a 12 % fill. Hovering a layer
 * sifts the others to 35 %; the legend shows and hides layers. The chart is
 * one tab stop: arrows move round the axes and the tooltip lists each layer.
 * Layers open from the centre (.6 → 1) and their strokes draw on first view.
 */
export function Radar({ axes, layers, label, max = 100, size = 280, format = (v) => String(Math.round(v)), showLegend = true, state = 'ready', onRetry, setupHref, emptyText, className }: RadarProps) {
  const [viewRef, inView] = useInView<SVGSVGElement>();
  const [hover, setHover] = React.useState<string | null>(null);
  const [hidden, setHidden] = React.useState<string[]>([]);
  const [axis, setAxis] = React.useState<number | null>(null);
  const n = axes.length;
  const pad = 40;
  const c = size / 2;
  const r = c - pad;
  const color = (l: RadarLayer, i: number) => l.color ?? SERIES[i % SERIES.length];
  const visible = layers.filter((l) => !hidden.includes(l.id));
  const ang = (k: number) => (2 * Math.PI * k) / Math.max(1, n);
  // one value per axis: a missing one is null (a gap), and extra values are ignored
  const at = (l: RadarLayer, k: number) => {
    const v = l.values[k];
    return v != null && Number.isFinite(v) ? v : null;
  };
  const empty = !n || !layers.length || layers.every((l) => axes.every((_, k) => at(l, k) == null));
  const effective: ChartStateKind = state === 'ready' && empty ? 'empty' : state;
  const axisText = (k: number) => `${axes[k].label}: ${visible.map((l) => `${l.label} ${at(l, k) == null ? 'No data' : format(at(l, k) as number)}`).join(', ')}`;

  return (
    <ChartContainer label={label} className={cn('items-center', className)}>
      {effective !== 'ready' ? (
        <ChartState state={effective} height={size} onRetry={onRetry} setupHref={setupHref} emptyText={emptyText} />
      ) : (
        <div className="relative" style={{ width: size, height: size }}>
          <svg
            ref={viewRef}
            width={size}
            height={size}
            viewBox={`0 0 ${size} ${size}`}
            role="img"
            aria-label={label}
            tabIndex={0}
            className="block overflow-visible rounded-well outline-none focus-visible:glass-focus"
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowDown') setAxis((a) => ((a ?? -1) + 1) % n);
              else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') setAxis((a) => ((a ?? 0) - 1 + n) % n);
              else if (e.key === 'Home') setAxis(0);
              else if (e.key === 'End') setAxis(n - 1);
              else if (e.key === 'Escape') setAxis(null);
              else return;
              e.preventDefault();
            }}
            onBlur={() => setAxis(null)}
          >
            {[0.25, 0.5, 0.75, 1].map((f) => (
              <polygon
                key={f}
                points={axes
                  .map((_, k) => {
                    const p = polar(c, c, r * f, ang(k));
                    return `${p.x},${p.y}`;
                  })
                  .join(' ')}
                fill="none"
                stroke="var(--g-line)"
              />
            ))}
            {axes.map((a, k) => {
              const end = polar(c, c, r, ang(k));
              const lab = polar(c, c, r + 14, ang(k));
              const anchor = Math.abs(lab.x - c) < 4 ? 'middle' : lab.x > c ? 'start' : 'end';
              return (
                <g key={a.id}>
                  <line x1={c} y1={c} x2={end.x} y2={end.y} stroke={axis === k ? 'var(--g-ring)' : 'var(--g-line)'} strokeWidth={axis === k ? 1.5 : 1} />
                  <text x={lab.x} y={lab.y} textAnchor={anchor} dominantBaseline="middle" className={cn('text-[10.5px]', axis === k ? 'fill-g-ink' : 'fill-g-muted')}>
                    {a.label}
                  </text>
                </g>
              );
            })}
            <g className={inView ? '[animation:gl-spread_var(--dur-draw)_var(--ease-spring)_backwards]' : 'opacity-0'} style={{ transformOrigin: `${c}px ${c}px` }}>
              {visible.map((l) => {
                const i = layers.indexOf(l);
                const col = color(l, i);
                const pts = radarPoints(axes.map((_, k) => at(l, k)), max, c, c, r, n);
                const complete = pts.every((p) => p != null);
                const dim = hover != null && hover !== l.id;
                return (
                  <g key={l.id} opacity={dim ? 0.35 : 1} className="transition-opacity duration-[var(--dur-colour)]" onPointerEnter={() => setHover(l.id)} onPointerLeave={() => setHover(null)}>
                    {complete ? (
                      <>
                        <polygon points={(pts as XY[]).map((p) => `${p.x},${p.y}`).join(' ')} fill={`color-mix(in srgb, ${col} 12%, transparent)`} stroke="none" />
                        <path
                          d={`M${(pts as XY[]).map((p) => `${p.x},${p.y}`).join('L')}Z`}
                          pathLength={1}
                          fill="none"
                          stroke={col}
                          strokeWidth={1.5}
                          strokeLinejoin="round"
                          className={inView ? 'glass-draw' : undefined}
                          style={{ ['--i' as string]: i }}
                        />
                      </>
                    ) : (
                      openRuns(pts).map((run, k) =>
                        run.length > 1 ? (
                          <path key={k} d={`M${run.map((p) => `${p.x},${p.y}`).join('L')}`} fill="none" stroke={col} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
                        ) : null,
                      )
                    )}
                    {pts.map((p, k) => (p ? <circle key={k} cx={p.x} cy={p.y} r={axis === k ? 4 : 2.5} fill={col} stroke={axis === k ? 'var(--g-bg)' : 'none'} strokeWidth={2} /> : null))}
                  </g>
                );
              })}
            </g>
          </svg>
          {axis != null ? (
            <ChartTooltip
              x={polar(c, c, r * 0.6, ang(axis)).x}
              y={polar(c, c, r * 0.6, ang(axis)).y}
              containerWidth={size}
              title={axes[axis].label}
              lines={visible.map((l) => {
                const v = at(l, axis);
                return (
                  <>
                    <span className="size-2 rounded-full" style={{ background: color(l, layers.indexOf(l)) }} />
                    {l.label}
                    <span className="ms-auto ps-3 text-g-ink">{v == null ? 'No data' : format(v)}</span>
                  </>
                );
              })}
            />
          ) : null}
        </div>
      )}
      {showLegend && layers.length > 1 && effective === 'ready' ? (
        <ChartLegend
          items={layers.map((l, i) => ({ id: l.id, label: l.label, color: color(l, i), hidden: hidden.includes(l.id) }))}
          onToggle={(id) => setHidden((h) => (h.includes(id) ? h.filter((k) => k !== id) : layers.length - h.length > 1 ? [...h, id] : h))}
          className="justify-center"
        />
      ) : null}
      <ChartLive>{effective === 'ready' && axis != null && axis < n ? axisText(axis) : ''}</ChartLive>
      <ChartDataTable caption={label} columns={['Axis', ...layers.map((l) => l.label)]} rows={axes.map((a, k) => [a.label, ...layers.map((l) => (at(l, k) == null ? null : format(at(l, k) as number)))])} />
    </ChartContainer>
  );
}
