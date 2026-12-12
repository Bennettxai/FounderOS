'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';
import { dotFill, heatAlpha, peakIndex } from '@/lib/chart-math';
import { useInView } from '@/hooks/use-in-view';
import { CHART_MOTION_CAP, ChartContainer, ChartState, ChartTooltip, useChartSize, type ChartStateKind } from '@/components/ui/chart';

export type DotColumn = {
  id: string;
  /** Under the column: "M", "Nov 3". An empty string leaves it blank. */
  label: string;
  /** Count mode: the column's value. null is absent (hollow dots), never 0. */
  value?: number | null;
  /** Alpha mode: one value per row, top to bottom. null is absent. */
  cells?: readonly (number | null)[];
  /** What the column means, for its name and tooltip: "Sunday: 24 leads". Default built from the values. */
  title?: string;
};

export type DotMatrixProps = {
  columns: readonly DotColumn[];
  /** Accessible name, e.g. "Pings per source per day". */
  label: string;
  /** `count`: dots fill from the bottom by value. `alpha`: every dot is a cell, its strength the cell's value. */
  mode?: 'count' | 'alpha';
  /** Dots per column (count mode; default 6). Alpha mode uses the length of `cells`. */
  rows?: number;
  /** Alpha mode: a label per row (sources), drawn on the left. */
  rowLabels?: readonly string[];
  /** Scale; default the busiest column (count) or the data's range (alpha). */
  max?: number;
  /** Dot colour (default the accent). */
  color?: string;
  /** The busiest column in full ink (count mode, default on). */
  peakInk?: boolean;
  /** Column indices after which a wider gap is drawn: [6] splits 7 + 7 days. */
  breaks?: readonly number[];
  /** 4 px dots instead of 6. */
  compact?: boolean;
  /** Columns become a radio group: arrows move, Enter or Space picks. */
  onSelect?: (column: DotColumn, index: number) => void;
  selected?: string | null;
  format?: (v: number) => string;
  state?: ChartStateKind;
  onRetry?: () => void;
  setupHref?: string;
  emptyText?: string;
  className?: string;
};

/**
 * Dot Matrix (SPEC §14.2.16, GladOS GDotMatrix): columns of dots with labels
 * underneath, for counts (daily dots) or a source × day density. Columns are
 * one tab stop: arrows, Home and End move between them and show the tooltip.
 * Dots fill in on first view.
 */
export function DotMatrix({
  columns,
  label,
  mode = 'count',
  rows: rowsProp = 6,
  rowLabels,
  max,
  color = 'var(--g-accent)',
  peakInk = true,
  breaks = [],
  compact = false,
  onSelect,
  selected = null,
  format = (v) => v.toLocaleString('en-US'),
  state = 'ready',
  onRetry,
  setupHref,
  emptyText,
  className,
}: DotMatrixProps) {
  const [sizeRef, { width }] = useChartSize<HTMLDivElement>();
  const [viewRef, inView] = useInView<HTMLDivElement>();
  const [active, setActive] = React.useState<number | null>(null);
  const [focusState, setFocusAt] = React.useState(0);
  // the tab stop stays on a real column when there are fewer of them
  const focusAt = Math.max(0, Math.min(focusState, columns.length - 1));
  const colRefs = React.useRef<(HTMLElement | null)[]>([]);
  const rows = mode === 'alpha' ? Math.max(1, ...columns.map((c) => c.cells?.length ?? 0)) : rowsProp;
  const dot = compact ? 4 : 6;
  // rows with labels need room for the label text
  const gap = rowLabels?.length ? Math.max(compact ? 2 : 3, 12 - (compact ? 4 : 6)) : compact ? 2 : 3;

  const values = columns.map((c) => c.value ?? null);
  const cellVals = columns.flatMap((c) => (c.cells ?? []).filter((v): v is number => v != null && Number.isFinite(v)));
  const allAbsent = mode === 'alpha' ? !cellVals.length : values.every((v) => v == null);
  const effective: ChartStateKind = state === 'ready' && (!columns.length || allAbsent) ? 'empty' : state;
  const allZero = mode === 'alpha' ? cellVals.every((v) => v <= 0) : values.every((v) => v == null || v <= 0);
  const lit = dotFill(values, rows, max);
  // above the motion budget the dots are drawn in place (§9.7)
  const still = columns.length * rows > CHART_MOTION_CAP;
  const peak = mode === 'count' && peakInk && !allZero ? peakIndex(values) : -1;
  const cMin = cellVals.length ? Math.min(0, ...cellVals) : 0;
  const cMax = max ?? (cellVals.length ? Math.max(...cellVals) : 0);

  const titleOf = (c: DotColumn) => {
    if (c.title) return c.title;
    if (mode === 'alpha') return `${c.label}: ${(rowLabels ?? []).map((r, k) => `${r} ${c.cells?.[k] == null ? 'no data' : format(c.cells[k] as number)}`).join(', ') || (c.cells ?? []).map((v) => (v == null ? 'no data' : format(v))).join(', ')}`;
    return `${c.label}: ${c.value == null ? 'no data' : format(c.value)}`;
  };

  const move = (to: number) => {
    const i = Math.max(0, Math.min(columns.length - 1, to));
    setFocusAt(i);
    setActive(i);
    colRefs.current[i]?.focus();
  };

  const labelW = rowLabels?.length ? Math.min(120, Math.max(...rowLabels.map((r) => r.length * 6.2 + 8))) : 0;
  // where each column's centre sits, for the tooltip
  const breakW = 10;
  const colW = columns.length ? Math.max(dot + 4, (width - labelW - breaks.length * breakW) / columns.length) : 0;
  const centre = (i: number) => labelW + i * colW + breaks.filter((b) => b < i).length * breakW + colW / 2;

  return (
    <ChartContainer label={label} className={className}>
      {effective !== 'ready' ? (
        <ChartState state={effective} height={rows * (dot + gap) + 28} onRetry={onRetry} setupHref={setupHref} emptyText={emptyText} />
      ) : (
        <div ref={sizeRef} className="relative w-full">
          <div ref={viewRef} className="flex w-full items-stretch">
            {rowLabels?.length ? (
              <div aria-hidden className="flex shrink-0 flex-col pe-2 text-[10px] leading-none text-g-muted" style={{ width: labelW, paddingTop: 4 - gap / 2 }}>
                {Array.from({ length: rows }, (_, r) => (
                  <span key={r} className="flex items-center justify-end overflow-hidden text-ellipsis whitespace-nowrap" style={{ height: dot + gap }}>
                    {rowLabels[r] ?? ''}
                  </span>
                ))}
              </div>
            ) : null}
            <div
              role={onSelect ? 'radiogroup' : 'group'}
              aria-label={allZero ? `${label}: none in this range` : label}
              className="flex min-w-0 flex-1"
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight' || e.key === 'ArrowDown') move(focusAt + 1);
                else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') move(focusAt - 1);
                else if (e.key === 'Home') move(0);
                else if (e.key === 'End') move(columns.length - 1);
                else if (e.key === 'Escape') setActive(null);
                else if ((e.key === 'Enter' || e.key === ' ') && onSelect) onSelect(columns[focusAt], focusAt);
                else return;
                e.preventDefault();
              }}
            >
              {columns.map((c, i) => {
                const title = titleOf(c);
                const absent = mode === 'count' ? c.value == null : !(c.cells ?? []).some((v) => v != null);
                const fill = i === peak ? 'var(--g-ink)' : color;
                const dots = Array.from({ length: rows }, (_, r) => {
                  let style: React.CSSProperties | undefined;
                  let kind: 'on' | 'off' | 'absent' = 'off';
                  if (mode === 'alpha') {
                    const v = c.cells?.[r] ?? null;
                    if (v == null) kind = 'absent';
                    else {
                      const a = v > 0 ? heatAlpha(v, cMin, cMax) : 0;
                      if (a > 0) {
                        kind = 'on';
                        style = { background: `color-mix(in srgb, ${color} ${Math.round(a * 100)}%, transparent)` };
                      }
                    }
                  } else if (absent) kind = 'absent';
                  else if (rows - r <= (lit[i] ?? 0)) {
                    kind = 'on';
                    style = { background: fill };
                  }
                  return (
                    <span
                      key={r}
                      data-dot={kind}
                      className={cn(
                        'block shrink-0 rounded-full',
                        kind === 'off' && 'bg-[color-mix(in_srgb,var(--g-dim)_35%,transparent)]',
                        kind === 'absent' && 'shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--g-dim)_70%,transparent)]',
                        kind === 'on' && !still && (inView ? 'glass-pop' : 'scale-0'),
                      )}
                      style={{ width: dot, height: dot, ...style, ['--i' as string]: Math.min(i, 16) }}
                    />
                  );
                });
                const common = {
                  ref: (el: HTMLElement | null) => {
                    colRefs.current[i] = el;
                  },
                  tabIndex: i === focusAt ? 0 : -1,
                  'aria-label': title,
                  'data-selected': selected === c.id || undefined,
                  onPointerEnter: () => setActive(i),
                  onPointerLeave: () => setActive((a) => (a === i ? null : a)),
                  onFocus: () => {
                    setFocusAt(i);
                    setActive(i);
                  },
                  onBlur: () => setActive((a) => (a === i ? null : a)),
                  className: cn(
                    'group/col flex min-w-0 flex-1 flex-col items-center gap-1.5 rounded-[6px] py-1 outline-none focus-visible:glass-focus',
                    breaks.includes(i) && 'me-2.5',
                    onSelect && 'cursor-pointer hover:bg-[var(--gl-row-hover-bg)]',
                    selected != null && selected !== c.id && '[&_[data-dot=on]]:opacity-45',
                  ),
                };
                const inner = (
                  <>
                    <span className="flex flex-col items-center" style={{ gap }}>
                      {dots}
                    </span>
                    {c.label ? <span className="max-w-full truncate text-[10px] leading-none text-g-muted">{c.label}</span> : null}
                  </>
                );
                return onSelect ? (
                  <button key={c.id} type="button" role="radio" aria-checked={selected === c.id} onClick={() => onSelect(c, i)} {...common}>
                    {inner}
                  </button>
                ) : (
                  <div key={c.id} role="img" {...common}>
                    {inner}
                  </div>
                );
              })}
            </div>
          </div>
          {allZero ? <p className="m-0 mt-1 text-faint text-g-muted">None in this range.</p> : null}
          {active != null && width > 0 ? <ChartTooltip x={centre(active)} y={(rows * (dot + gap)) / 2} containerWidth={width} title={titleOf(columns[active])} /> : null}
        </div>
      )}
    </ChartContainer>
  );
}
