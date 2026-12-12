'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';
import { useInView } from '@/hooks/use-in-view';

export type RulerProps = { label: string; value: number | null; max: number; ticks?: number; limit?: number; format?: (v: number) => string; tone?: 'accent' | 'warn' | 'over'; className?: string };

/** A linear gauge with ticks and an optional limit marker (SPEC §14.2.15). Past the limit it turns err. */
export function Ruler({ label, value, max, ticks = 10, limit, format = (v) => String(v), tone = 'accent', className }: RulerProps) {
  const [ref, inView] = useInView<HTMLDivElement>();
  // value / max on 0..1; a max of 0 or below never gives NaN (0 is empty, above it is full)
  const share = (v: number) => (!Number.isFinite(v) ? 0 : !(max > 0) ? (v > 0 ? 1 : 0) : Math.max(0, Math.min(1, v / max)));
  const frac = value == null ? 0 : share(value);
  const over = tone === 'over' || (limit != null && value != null && value > limit);
  const fill = over ? 'bg-g-err' : tone === 'warn' ? 'bg-g-warn' : 'bg-g-accent shadow-[0_0_10px_var(--gl-glow)]';
  return (
    <div data-slot="ruler" className={cn('flex w-full flex-col gap-1.5', className)}>
      <div className="flex items-baseline justify-between text-cap">
        <span className="text-g-muted">{label}</span>
        <span className="tabular-nums text-g-ink">{value == null ? '—' : `${format(value)} / ${format(max)}`}</span>
      </div>
      <div
        ref={ref}
        // null is no data, not zero: it is an image with that name rather than a meter at 0 (R11). A meter's
        // value stays inside its range; the text says the real figure when it is over
        {...(value == null ? { role: 'img', 'aria-label': `${label}: no data` } : { role: 'meter', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': Math.max(0, max), 'aria-valuenow': Math.max(0, Math.min(value, Math.max(0, max))), 'aria-valuetext': `${format(value)} of ${format(max)}` })}
        className="relative h-5"
      >
        <div className="glass-track absolute inset-x-0 top-1 h-2 overflow-hidden rounded-pill">
          {value != null ? <span className={cn('block h-full origin-left rounded-pill', fill, inView ? 'glass-grow-x' : 'scale-x-0')} style={{ width: `${frac * 100}%` }} /> : null}
        </div>
        <div aria-hidden className="absolute inset-x-0 bottom-0 flex justify-between px-px">
          {Array.from({ length: ticks + 1 }, (_, i) => (
            <span key={i} className={cn('w-px bg-g-line', i % 5 === 0 ? 'h-1.5' : 'h-1')} />
          ))}
        </div>
        {limit != null ? <span aria-hidden title={`Limit ${format(limit)}`} className="absolute top-0 h-4 w-0.5 -translate-x-1/2 rounded-pill bg-g-ink" style={{ left: `${share(limit) * 100}%` }} /> : null}
      </div>
    </div>
  );
}
