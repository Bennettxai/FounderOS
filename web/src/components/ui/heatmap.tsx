'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';
import { heatAlpha } from '@/lib/chart-math';
import { useInView } from '@/hooks/use-in-view';
import { CHART_MOTION_CAP, ChartContainer, ChartStage, ChartState, ChartTooltip, useChartSize, type ChartStateKind } from '@/components/ui/chart';

export type HeatmapQuadrants = {
  /** Rows above the split (the split is drawn after this many rows). */
  row: number;
  /** Columns left of the split. */
  col: number;
  /** Quadrant names, shown on the axes: top ones above the grid, bottom ones below it. */
  labels?: { topLeft?: string; topRight?: string; bottomLeft?: string; bottomRight?: string };
};

export type HeatmapProps = {
  rows: readonly string[];
  cols: readonly string[];
  /** values[row][col]; null is no value (no fill, read as "No data"), never 0. */
  values: readonly (readonly (number | null)[])[];
  /** Accessible name, e.g. "Posts by depth and breakout ratio". */
  label: string;
  /** Colour scale; default the data's min and max. */
  scale?: { min: number; max: number };
  /** Fill colour (default the accent). */
  color?: string;
  /** Axis titles. */
  xLabel?: string;
  yLabel?: string;
  /** Splits the grid into four labelled quadrants (Content Lab's Breakouts field). */
  quadrants?: HeatmapQuadrants;
  /** Enter on a cell, or a click. */
  onCell?: (row: number, col: number, value: number | null) => void;
  format?: (v: number) => string;
  /** The tooltip line; default "row · col: value". */
  cellTitle?: (row: number, col: number, v: number | null) => string;
  /** Largest cell in px (default 32). */
  maxCell?: number;
  showScale?: boolean;
  state?: ChartStateKind;
  onRetry?: () => void;
  setupHref?: string;
  emptyText?: string;
  className?: string;
};

const GAP = 3;

/**
 * Heatmap (SPEC §14.2.17, GladOS GHeatmap): an x × y grid of square cells,
 * strength as the accent's alpha from .08 to 1, with a scale under it. The
 * grid is an ARIA grid with one tab stop: arrows, Home, End and Ctrl+Home /
 * Ctrl+End move, Enter calls `onCell`. It is also the screen-reader table.
 * Cells fill in on first view.
 */
export function Heatmap({
  rows,
  cols,
  values,
  label,
  scale,
  color = 'var(--g-accent)',
  xLabel,
  yLabel,
  quadrants,
  onCell,
  format = (v) => v.toLocaleString('en-US'),
  cellTitle,
  maxCell = 32,
  showScale = true,
  state = 'ready',
  onRetry,
  setupHref,
  emptyText,
  className,
}: HeatmapProps) {
  const [sizeRef, { width }] = useChartSize<HTMLDivElement>();
  const [viewRef, inView] = useInView<HTMLDivElement>();
  const [focusAt, setFocus] = React.useState<[number, number]>([0, 0]);
  // the tab stop stays on a real cell when the grid shrinks
  const focus: [number, number] = [Math.max(0, Math.min(focusAt[0], rows.length - 1)), Math.max(0, Math.min(focusAt[1], cols.length - 1))];
  const [active, setActive] = React.useState<[number, number] | null>(null);
  const cellRefs = React.useRef<Map<string, HTMLDivElement>>(new Map());
  const flat = values.flatMap((r) => r.filter((v): v is number => v != null && Number.isFinite(v)));
  const effective: ChartStateKind = state === 'ready' && (!flat.length || !rows.length || !cols.length) ? 'empty' : state;
  const min = scale?.min ?? (flat.length ? Math.min(...flat) : 0);
  const max = scale?.max ?? (flat.length ? Math.max(...flat) : 0);

  const labelW = Math.min(120, Math.max(36, ...rows.map((r) => r.length * 6.2 + 10)));
  const cell = Math.max(10, Math.min(maxCell, Math.floor((width - labelW - (yLabel ? 18 : 0)) / Math.max(1, cols.length)) - GAP));
  const tpl = `${labelW}px repeat(${cols.length}, ${cell}px)`;
  const showCols = cell >= 22;
  const titleOf = (r: number, c: number) => {
    const v = values[r]?.[c] ?? null;
    return cellTitle ? cellTitle(r, c, v) : `${rows[r]} · ${cols[c]}: ${v == null ? 'No data' : format(v)}`;
  };
  const go = (r: number, c: number) => {
    const rr = Math.max(0, Math.min(rows.length - 1, r));
    const cc = Math.max(0, Math.min(cols.length - 1, c));
    setFocus([rr, cc]);
    setActive([rr, cc]);
    cellRefs.current.get(`${rr}:${cc}`)?.focus();
  };
  const x0 = (yLabel ? 18 : 0) + labelW;
  // the first cell sits one gap after the row labels
  const cx = (c: number) => x0 + GAP + c * (cell + GAP) + cell / 2;
  const top = quadrants?.labels && (quadrants.labels.topLeft || quadrants.labels.topRight) ? 18 : 0;
  const headH = (showCols ? 15 : 0) + GAP;
  const cy = (r: number) => top + headH + r * (cell + GAP) + cell / 2;
  const gridW = cols.length * (cell + GAP) - GAP;
  const gridH = rows.length * (cell + GAP) - GAP;
  const qLabel = 'text-[10px] font-medium uppercase tracking-[0.06em] text-g-muted';
  // above the motion budget the cells are drawn in place (§9.7)
  const still = rows.length * cols.length > CHART_MOTION_CAP;

  return (
    <ChartContainer label={label} className={className}>
      {effective !== 'ready' ? (
        <ChartState state={effective} height={200} onRetry={onRetry} setupHref={setupHref} emptyText={emptyText} />
      ) : (
        <ChartStage>
          <div ref={sizeRef} className="relative w-full">
            {width > 0 ? (
              <div ref={viewRef} className="relative flex">
                {yLabel ? (
                  <div aria-hidden className="flex w-[18px] shrink-0 items-center justify-center">
                    <span className="-rotate-90 whitespace-nowrap text-[10.5px] text-g-muted">{yLabel}</span>
                  </div>
                ) : null}
                <div className="relative">
                  {top ? (
                    <div aria-hidden className="flex h-[18px] items-start" style={{ paddingInlineStart: labelW }}>
                      <span className={cn(qLabel, 'truncate')} style={{ width: GAP + (quadrants?.col ?? 0) * (cell + GAP) }}>
                        {quadrants?.labels?.topLeft}
                      </span>
                      <span className={cn(qLabel, 'truncate ps-1')}>{quadrants?.labels?.topRight}</span>
                    </div>
                  ) : null}
                  <div
                    role="grid"
                    aria-label={label}
                    aria-rowcount={rows.length + 1}
                    aria-colcount={cols.length + 1}
                    className="flex flex-col"
                    style={{ gap: GAP }}
                    onKeyDown={(e) => {
                      const [r, c] = focus;
                      if (e.key === 'ArrowRight') go(r, c + 1);
                      else if (e.key === 'ArrowLeft') go(r, c - 1);
                      else if (e.key === 'ArrowDown') go(r + 1, c);
                      else if (e.key === 'ArrowUp') go(r - 1, c);
                      else if (e.key === 'Home') go(e.ctrlKey || e.metaKey ? 0 : r, 0);
                      else if (e.key === 'End') go(e.ctrlKey || e.metaKey ? rows.length - 1 : r, cols.length - 1);
                      else if (e.key === 'Escape') setActive(null);
                      else if ((e.key === 'Enter' || e.key === ' ') && onCell) onCell(r, c, values[r]?.[c] ?? null);
                      else return;
                      e.preventDefault();
                    }}
                  >
                    <div role="row" className="grid items-end" style={{ gridTemplateColumns: tpl, gap: GAP, height: showCols ? 15 : undefined }}>
                      <span role="columnheader">
                        <span className="sr-only">{yLabel ?? 'Row'}</span>
                      </span>
                      {cols.map((c, j) => (
                        <span key={j} role="columnheader" title={c} className={cn('truncate text-center text-[10px] leading-none text-g-muted', !showCols && 'sr-only')}>
                          {c}
                        </span>
                      ))}
                    </div>
                    {rows.map((rl, i) => (
                      <div key={i} role="row" className="grid" style={{ gridTemplateColumns: tpl, gap: GAP }}>
                        <span role="rowheader" title={rl} className="flex items-center justify-end truncate pe-2 text-[10.5px] text-g-muted" style={{ height: cell }}>
                          {rl}
                        </span>
                        {cols.map((cl, j) => {
                          const v = values[i]?.[j] ?? null;
                          const a = heatAlpha(v, min, max);
                          const isFocus = focus[0] === i && focus[1] === j;
                          return (
                            <div
                              key={j}
                              ref={(el) => {
                                if (el) cellRefs.current.set(`${i}:${j}`, el);
                                else cellRefs.current.delete(`${i}:${j}`);
                              }}
                              role="gridcell"
                              tabIndex={isFocus ? 0 : -1}
                              data-empty={v == null || undefined}
                              onPointerEnter={() => setActive([i, j])}
                              onPointerLeave={() => setActive(null)}
                              onFocus={() => {
                                setFocus([i, j]);
                                setActive([i, j]);
                              }}
                              onBlur={() => setActive(null)}
                              onClick={() => {
                                setFocus([i, j]);
                                onCell?.(i, j, v);
                              }}
                              className={cn(
                                'rounded-[4px] outline-none focus-visible:glass-focus',
                                onCell && 'cursor-pointer',
                                v == null ? 'shadow-[inset_0_0_0_1px_var(--g-line)]' : 'bg-[color-mix(in_srgb,var(--g-dim)_14%,transparent)]',
                              )}
                              style={{ height: cell }}
                            >
                              <span
                                aria-hidden
                                className={cn('block size-full rounded-[4px]', a > 0 && !still && (inView ? 'glass-pop' : 'scale-0'))}
                                style={a > 0 ? { background: `color-mix(in srgb, ${color} ${Math.round(a * 100)}%, transparent)`, ['--i' as string]: Math.min(i + j, 14) } : undefined}
                              />
                              <span className="sr-only">{v == null ? 'No data' : format(v)}</span>
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                  {quadrants ? (
                    <svg aria-hidden className="pointer-events-none absolute overflow-visible" style={{ left: labelW + GAP, top: top + headH, width: gridW, height: gridH }}>
                      <line x1={quadrants.col * (cell + GAP) - GAP / 2} x2={quadrants.col * (cell + GAP) - GAP / 2} y1={-4} y2={gridH + 4} stroke="var(--g-ink)" strokeOpacity={0.55} strokeDasharray="3 3" />
                      <line y1={quadrants.row * (cell + GAP) - GAP / 2} y2={quadrants.row * (cell + GAP) - GAP / 2} x1={-4} x2={gridW + 4} stroke="var(--g-ink)" strokeOpacity={0.55} strokeDasharray="3 3" />
                    </svg>
                  ) : null}
                  {quadrants?.labels && (quadrants.labels.bottomLeft || quadrants.labels.bottomRight) ? (
                    <div aria-hidden className="mt-1.5 flex" style={{ paddingInlineStart: labelW }}>
                      <span className={cn(qLabel, 'truncate')} style={{ width: GAP + quadrants.col * (cell + GAP) }}>
                        {quadrants.labels.bottomLeft}
                      </span>
                      <span className={cn(qLabel, 'truncate ps-1')}>{quadrants.labels.bottomRight}</span>
                    </div>
                  ) : null}
                  {xLabel ? (
                    <div aria-hidden className="mt-1 text-center text-[10.5px] text-g-muted" style={{ paddingInlineStart: labelW + GAP, width: labelW + GAP + gridW }}>
                      {xLabel}
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}
            {active && width > 0 ? <ChartTooltip x={cx(active[1])} y={cy(active[0])} containerWidth={width} title={titleOf(active[0], active[1])} /> : null}
          </div>
          {showScale && width > 0 ? (
            <div className="mt-3 flex items-center gap-2 text-faint tabular-nums text-g-muted" style={{ paddingInlineStart: (yLabel ? 18 : 0) + labelW }}>
              <span>{format(min)}</span>
              <i aria-hidden className="block h-1.5 w-24 rounded-pill" style={{ background: `linear-gradient(90deg, color-mix(in srgb, ${color} 8%, transparent), ${color})` }} />
              <span>{format(max)}</span>
            </div>
          ) : null}
        </ChartStage>
      )}
    </ChartContainer>
  );
}
