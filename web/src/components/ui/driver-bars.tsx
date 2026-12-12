'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';
import { ABSENT } from '@/lib/format';
import { useInView } from '@/hooks/use-in-view';
import { ChartContainer, ChartState, type ChartStateKind } from '@/components/ui/chart';

const TONES = { accent: 'var(--g-accent)', ok: 'var(--g-ok)', warn: 'var(--g-warn)', err: 'var(--g-err)', muted: 'var(--g-dim)', soft: 'var(--g-track-soft)' } as const;
export type DriverTone = keyof typeof TONES;

export type DriverRow = {
  id: string;
  label: string;
  /** The row's value. With `scale="log"` it is a ratio (lift), 1 being no effect. null is absent: no bar, a dash. */
  value: number | null;
  /** The printed value; default the formatted value. */
  display?: React.ReactNode;
  /** An interval drawn as a whisker, in the same units as `value` (a 90 % interval). */
  interval?: readonly [number, number] | null;
  /** What the row means, spoken after the label; default the value and interval in words. */
  description?: string;
  tone?: DriverTone;
  /** Trailing content: a Confirmed badge, an n. */
  end?: React.ReactNode;
  onClick?: () => void;
  href?: string;
  selected?: boolean;
};

export type DriverBarsProps = {
  rows: readonly DriverRow[];
  /** Accessible name, e.g. "What lifts breakouts". */
  label: string;
  /**
   * `linear`: values as they are. Rows that are all 0 or above grow from the
   * left (GladOS); any value below 0 makes the bars diverge round a centre
   * zero. `log`: values are ratios drawn as log10 round 1 (log lift round 0).
   */
  scale?: 'linear' | 'log';
  /** The value at the end of the scale; default the largest row (or interval end). */
  max?: number;
  /** Rows after the first `top` draw in the soft tone. */
  top?: number;
  /** Label column width in px (default 112). */
  labelWidth?: number;
  format?: (v: number) => string;
  /** How the interval is named in words (default "90 % interval"). */
  intervalName?: string;
  state?: ChartStateKind;
  onRetry?: () => void;
  setupHref?: string;
  emptyText?: string;
  className?: string;
};

/**
 * Driver Bars (SPEC §14.2.8, GladOS GDriverBars): rows of label · bar ·
 * value. Signed or log values diverge round a zero line and take their tone
 * from the sign (up ok, down err) unless a row sets one. Intervals draw as
 * whiskers. A row with `onClick` or `href` is a real button or link. Bars grow
 * from zero on first view.
 */
export function DriverBars({
  rows,
  label,
  scale = 'linear',
  max,
  top,
  labelWidth = 112,
  format,
  intervalName = '90 % interval',
  state = 'ready',
  onRetry,
  setupHref,
  emptyText,
  className,
}: DriverBarsProps) {
  const [ref, inView] = useInView<HTMLUListElement>();
  const fmt = format ?? (scale === 'log' ? (v: number) => `${v.toFixed(v < 10 ? 2 : 1)}x` : (v: number) => v.toLocaleString('en-US'));
  const t = (v: number) => (scale === 'log' ? (v > 0 ? Math.log10(v) : null) : v);
  const present = rows.filter((r) => r.value != null && Number.isFinite(r.value));
  const effective: ChartStateKind = state === 'ready' && !present.length ? 'empty' : state;
  const all = rows.flatMap((r) => [r.value, ...(r.interval ?? [])]).filter((v): v is number => v != null && Number.isFinite(v)).map(t).filter((v): v is number => v != null);
  const signed = scale === 'log' || all.some((v) => v < 0);
  const extent = max != null ? Math.abs(t(max) ?? 0) : Math.max(0, ...all.map(Math.abs));
  const m = extent || 1;
  // positions in % of the track; a value past `max` stops at the end instead of spilling out
  const pos = (v: number) => Math.min(100, Math.max(0, signed ? 50 + (v / m) * 50 : (Math.max(0, v) / m) * 100));
  const zero = signed ? 50 : 0;

  return (
    <ChartContainer label={label} className={className}>
      {effective !== 'ready' ? (
        <ChartState state={effective} height={Math.max(3, rows.length) * 28} onRetry={onRetry} setupHref={setupHref} emptyText={emptyText} />
      ) : (
        // one grid for every row (subgrid), so tracks line up whatever the value and end widths
        <ul ref={ref} aria-label={label} className="m-0 grid list-none gap-y-0.5 p-0" style={{ gridTemplateColumns: `${labelWidth}px minmax(60px, 1fr) auto auto` }}>
          {rows.map((r, i) => {
            const v = r.value != null && Number.isFinite(r.value) ? t(r.value) : null;
            const soft = top !== undefined && i >= top;
            const tone = r.tone ?? (soft ? 'soft' : signed && v != null ? (v >= 0 ? 'ok' : 'err') : 'accent');
            const a = v == null ? 0 : Math.min(zero, pos(v));
            const b = v == null ? 0 : Math.max(zero, pos(v));
            const iv = r.interval ? ([t(r.interval[0]), t(r.interval[1])] as const) : null;
            const ivOk = iv && iv[0] != null && iv[1] != null;
            const words =
              r.description ??
              (r.value == null
                ? 'No data'
                : `${typeof r.display === 'string' ? r.display : fmt(r.value)}${r.interval ? `, ${intervalName} ${fmt(r.interval[0])} to ${fmt(r.interval[1])}` : ''}`);
            const inner = (
              <>
                <span className="truncate text-cap text-g-ink" title={r.label}>
                  {r.label}
                </span>
                <span aria-hidden className={cn('relative h-3.5', !signed && 'flex items-center')}>
                  <span className={cn('absolute inset-x-0 top-1/2 h-2 -translate-y-1/2 rounded-pill', signed ? 'bg-[color-mix(in_srgb,var(--g-dim)_12%,transparent)]' : 'glass-track')} />
                  {signed ? <span className="absolute inset-y-0 w-px bg-[var(--g-line-strong,var(--g-line))]" style={{ insetInlineStart: `${zero}%` }} /> : null}
                  {v != null && b - a > 0 ? (
                    <span
                      className={cn('absolute top-1/2 h-2 -translate-y-1/2', inView ? 'glass-grow-x' : 'scale-x-0', signed ? (v >= 0 ? 'rounded-e-pill' : 'rounded-s-pill') : 'rounded-pill')}
                      style={{ insetInlineStart: `${a}%`, width: `${Math.max(0.8, b - a)}%`, background: TONES[tone], transformOrigin: signed && v < 0 ? 'right center' : 'left center', ['--i' as string]: Math.min(i, 8) }}
                    />
                  ) : null}
                  {ivOk ? (
                    <span className="absolute top-1/2 h-px -translate-y-1/2 bg-g-ink" style={{ insetInlineStart: `${pos(Math.min(iv[0] as number, iv[1] as number))}%`, width: `${Math.abs(pos(iv[1] as number) - pos(iv[0] as number))}%` }}>
                      <span className="absolute -top-[3px] start-0 h-[7px] w-px bg-g-ink" />
                      <span className="absolute -top-[3px] end-0 h-[7px] w-px bg-g-ink" />
                    </span>
                  ) : null}
                </span>
                <span aria-hidden className="text-end text-cap tabular-nums text-g-ink">
                  {r.value == null ? <span className="text-g-muted">{ABSENT}</span> : (r.display ?? fmt(r.value))}
                </span>
                <span className="sr-only">{words}</span>
                {r.end != null ? <span className="flex justify-end">{r.end}</span> : <span />}
              </>
            );
            const rowCls = 'col-span-full grid w-full grid-cols-subgrid items-center gap-x-3 rounded-[8px] px-2 py-1.5 text-start';
            return (
              <li key={r.id} className="col-span-full grid grid-cols-subgrid">
                {r.onClick ? (
                  <button type="button" aria-pressed={r.selected} onClick={r.onClick} className={cn(rowCls, 'cursor-pointer outline-none glass-transition hover:bg-[var(--gl-row-hover-bg)] focus-visible:glass-focus', r.selected && 'bg-[var(--gl-row-hover-bg)]')}>
                    {inner}
                  </button>
                ) : r.href ? (
                  <a href={r.href} aria-current={r.selected ? 'true' : undefined} className={cn(rowCls, 'no-underline outline-none glass-transition hover:bg-[var(--gl-row-hover-bg)] focus-visible:glass-focus')}>
                    {inner}
                  </a>
                ) : (
                  <div className={rowCls}>
                    {inner}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </ChartContainer>
  );
}
