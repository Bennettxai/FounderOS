'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { AlertCircle, PlugZap } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * Chart frame (SPEC §12.26, §14.2): the container, the sunk stage, the legend,
 * the solid tooltip, honest states and a screen-reader table. Every chart item
 * builds on these. Marks are leaves: they may fade, never blur.
 */
export type ChartConfig = Record<string, { label: string; color: string }>;

const ChartCtx = React.createContext<{ config: ChartConfig }>({ config: {} });
export const useChartConfig = () => React.useContext(ChartCtx).config;

/** Series colours default to the accent's series. */
export const SERIES = ['var(--g-series-1)', 'var(--g-series-2)', 'var(--g-series-3)', 'var(--g-series-4)', 'var(--g-series-5)', 'var(--g-series-6)', 'var(--g-series-7)', 'var(--g-series-8)'];

/** Above this many marks a chart skips its entrance motion (SPEC §9.7, §14.2). */
export const CHART_MOTION_CAP = 2000;

function ChartContainer({ config = {}, label, className, style, children, ...props }: React.ComponentProps<'figure'> & { config?: ChartConfig; label: string }) {
  const vars = Object.fromEntries(Object.entries(config).map(([k, v]) => [`--color-${k}`, v.color]));
  return (
    <ChartCtx.Provider value={{ config }}>
      <figure data-slot="chart" role="figure" aria-label={label} className={cn('relative m-0 flex min-w-0 flex-col gap-3', className)} style={{ ...vars, ...style }} {...props}>
        {children}
      </figure>
    </ChartCtx.Provider>
  );
}

/** The sunk stage a chart draws in. */
function ChartStage({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="chart-stage" className={cn('glass-well relative min-h-0 rounded-well bg-[var(--g-viz-stage)] p-3', className)} {...props} />;
}

export type LegendItem = { id: string; label: string; color: string; hidden?: boolean };

/**
 * Legend chips. With `onToggle` they are toggle buttons; with `onIsolate` too,
 * Shift+Enter, Shift+Space, Shift+click or a double-click shows only that series.
 */
function ChartLegend({ items, onToggle, onIsolate, layout = 'inline', label = 'Series', className }: { items: LegendItem[]; onToggle?: (id: string) => void; onIsolate?: (id: string) => void; layout?: 'inline' | 'stack'; label?: string; className?: string }) {
  // Shift+Space isolates on key down; some browsers still click on key up, and that click must not toggle
  const swallow = React.useRef(false);
  return (
    <div data-slot="chart-legend" role="group" aria-label={label} className={cn('flex gap-1.5', layout === 'inline' ? 'flex-wrap' : 'flex-col items-start', className)}>
      {items.map((it) => {
        const Tag = onToggle ? 'button' : 'span';
        return (
          <Tag
            key={it.id}
            type={onToggle ? 'button' : undefined}
            aria-pressed={onToggle ? !it.hidden : undefined}
            aria-keyshortcuts={onToggle && onIsolate ? 'Shift+Enter' : undefined}
            onClick={
              onToggle
                ? (e: React.MouseEvent) => {
                    if (swallow.current) {
                      swallow.current = false;
                      return;
                    }
                    if (onIsolate && e.shiftKey) onIsolate(it.id);
                    else onToggle(it.id);
                  }
                : undefined
            }
            onKeyDown={
              onToggle && onIsolate
                ? (e: React.KeyboardEvent) => {
                    if (!e.shiftKey || (e.key !== 'Enter' && e.key !== ' ')) return;
                    e.preventDefault();
                    swallow.current = true;
                    onIsolate(it.id);
                  }
                : undefined
            }
            onKeyUp={
              onToggle && onIsolate
                ? () => {
                    if (swallow.current) setTimeout(() => (swallow.current = false), 0);
                  }
                : undefined
            }
            onDoubleClick={onIsolate ? () => onIsolate(it.id) : undefined}
            title={onIsolate ? 'Click to show or hide; Shift+click, Shift+Enter or double-click to show only this' : undefined}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-pill px-2 py-0.5 text-faint text-g-muted outline-none glass-transition',
              onToggle && 'cursor-pointer hover:bg-[var(--gl-row-hover-bg)] hover:text-g-ink focus-visible:glass-focus',
              it.hidden && 'opacity-50',
            )}
          >
            <span aria-hidden className="size-2 rounded-full" style={{ background: it.color }} />
            {it.label}
          </Tag>
        );
      })}
    </div>
  );
}

/**
 * A solid tooltip positioned inside the chart; flips at the edges. It is
 * visual: a region that appears with its text already in it is not read out,
 * so charts whose focus stays put announce through an always-mounted
 * `ChartLive` instead.
 */
function ChartTooltip({ x, y, containerWidth, title, lines, hint, className }: { x: number; y: number; containerWidth: number; title: React.ReactNode; lines?: React.ReactNode[]; hint?: React.ReactNode; className?: string }) {
  const flip = x > containerWidth - 180;
  return (
    <div
      data-slot="chart-tooltip"
      className={cn('glass-layer-2 pointer-events-none absolute z-10 min-w-[120px] rounded-[10px] px-2.5 py-2 text-[12px] text-g-ink', className)}
      style={{ left: x, top: y, transform: `translate(${flip ? 'calc(-100% - 10px)' : '10px'}, -50%)` }}
    >
      <div className="font-medium">{title}</div>
      {lines?.map((l, i) => (
        <div key={i} className="mt-0.5 flex items-center gap-1.5 tabular-nums text-g-muted">
          {l}
        </div>
      ))}
      {hint ? <div className="mt-1 text-faint text-g-muted">{hint}</div> : null}
    </div>
  );
}

/**
 * A polite live region that stays mounted, so screen readers hear each change.
 * Pass the active point in words, or nothing.
 */
function ChartLive({ children }: { children?: React.ReactNode }) {
  return (
    <div data-slot="chart-live" role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {children}
    </div>
  );
}

export type ChartStateKind = 'ready' | 'loading' | 'empty' | 'error' | 'unconfigured';

/** Honest states for a chart: never an empty axis pretending to be data. */
function ChartState({ state, height = 160, emptyText = 'No data in this range.', onRetry, setupHref }: { state: Exclude<ChartStateKind, 'ready'>; height?: number; emptyText?: string; onRetry?: () => void; setupHref?: string }) {
  if (state === 'loading') return <Skeleton shape="well" height={height} />;
  return (
    <div data-slot="chart-state" data-state={state} className="glass-well flex flex-col items-center justify-center gap-2 rounded-well p-4 text-center" style={{ height }}>
      {state === 'error' ? <AlertCircle aria-hidden className="size-4 text-g-err" /> : state === 'unconfigured' ? <PlugZap aria-hidden className="size-4 text-g-muted" /> : null}
      <p className="m-0 text-cap text-g-muted">{state === 'error' ? 'Could not load this chart.' : state === 'unconfigured' ? 'Not configured.' : emptyText}</p>
      {state === 'error' && onRetry ? (
        <button type="button" onClick={onRetry} className="rounded-pill px-2 py-0.5 text-cap text-g-accent-ink underline underline-offset-2 outline-none focus-visible:glass-focus">
          Retry
        </button>
      ) : null}
      {state === 'unconfigured' && setupHref ? (
        <a href={setupHref} className="rounded-pill px-2 py-0.5 text-cap text-g-accent-ink underline underline-offset-2 outline-none focus-visible:glass-focus">
          Set up
        </a>
      ) : null}
    </div>
  );
}

/** The data as a visually hidden table, for screen readers. */
function ChartDataTable({ caption, columns, rows }: { caption: string; columns: string[]; rows: (string | number | null)[][] }) {
  return (
    <table data-slot="chart-data-table" className="sr-only">
      <caption>{caption}</caption>
      <thead>
        <tr>
          {columns.map((c) => (
            <th key={c} scope="col">
              {c}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            {r.map((v, j) => (
              <td key={j}>{v ?? 'No data'}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Width and height of an element, kept current (ResizeObserver). */
export function useChartSize<T extends HTMLElement>(): [React.RefCallback<T>, { width: number; height: number }] {
  const [el, setEl] = React.useState<T | null>(null);
  const [size, setSize] = React.useState({ width: 0, height: 0 });
  React.useEffect(() => {
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ width: e.contentRect.width, height: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, size];
}

export { ChartContainer, ChartStage, ChartLegend, ChartTooltip, ChartLive, ChartState, ChartDataTable };
