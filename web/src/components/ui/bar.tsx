'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';
import { useInView } from '@/hooks/use-in-view';

const TONE = {
  accent: 'bg-g-accent',
  ok: 'bg-g-ok',
  warn: 'bg-g-warn',
  err: 'bg-g-err',
  muted: 'bg-g-dim',
  'series-2': 'bg-g-series-2',
  'series-3': 'bg-g-series-3',
  'series-4': 'bg-g-series-4',
} as const;
export type BarTone = keyof typeof TONE;
export type BarSegment = { value: number; tone?: BarTone; label: string };

export type BarProps = Omit<React.ComponentProps<'div'>, 'children'> & {
  /** Accessible name and the caption. */
  label: string;
  /** One value (with max), or several segments that add up along the bar. null or omitted is absent. */
  value?: number | null;
  max?: number;
  segments?: BarSegment[];
  tone?: BarTone;
  /** Caption on the right (e.g. "7.4 of 10 GB"). */
  valueLabel?: React.ReactNode;
  showLabel?: boolean;
  size?: 'sm' | 'md';
};

/** A meter bar: a sunk track, segments grow in order (SPEC §14.2.4, GladOS GBar). */
function Bar({ label, value, max = 100, segments, tone = 'accent', valueLabel, showLabel = true, size = 'md', className, ...props }: BarProps) {
  const [ref, inView] = useInView<HTMLDivElement>();
  // no segments and no value (null or omitted) is absent, never an empty "of 100"
  const absent = !segments && value == null;
  const segs: BarSegment[] = segments ?? (value == null ? [] : [{ value, tone, label }]);
  const total = segments ? Math.max(max, segs.reduce((a, s) => a + s.value, 0)) : max;
  const summary = absent ? `${label}: no data` : `${label}: ${segs.map((s) => `${s.label} ${s.value}`).join(', ')} of ${total}`;
  return (
    <div data-slot="bar" className={cn('flex w-full flex-col gap-1.5', className)} {...props}>
      {showLabel ? (
        <div className="flex items-baseline justify-between gap-3 text-cap">
          <span className="truncate text-g-muted">{label}</span>
          {valueLabel ? <span className="tabular-nums text-g-ink">{valueLabel}</span> : null}
        </div>
      ) : null}
      <div ref={ref} role="img" aria-label={summary} className={cn('glass-track flex w-full gap-[2px] overflow-hidden rounded-pill', size === 'sm' ? 'h-1.5' : 'h-2')}>
        {absent ? null : segs.map((s, i) => (
          <span
            key={i}
            title={`${s.label}: ${s.value}`}
            className={cn('block h-full first:rounded-s-pill last:rounded-e-pill', TONE[s.tone ?? tone], inView ? 'glass-grow-x' : 'scale-x-0')}
            style={{ width: `${(s.value / total) * 100}%`, ['--i' as string]: i }}
          />
        ))}
      </div>
    </div>
  );
}

export { Bar };
