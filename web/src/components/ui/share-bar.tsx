'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';
import { useInView } from '@/hooks/use-in-view';
import { SERIES } from '@/components/ui/chart';

export type ShareSegment = { id: string; label: string; value: number; color?: string };

/** One 100 % bar of shares with a legend of percentages (SPEC §14.2.7). */
export function ShareBar({ segments, label, showLegend = true, className }: { segments: readonly ShareSegment[]; label: string; showLegend?: boolean; className?: string }) {
  const [ref, inView] = useInView<HTMLDivElement>();
  const total = segments.reduce((a, s) => a + Math.max(0, s.value), 0);
  const pct = (v: number) => (total ? (Math.max(0, v) / total) * 100 : 0);
  const color = (s: ShareSegment, i: number) => s.color ?? SERIES[i % SERIES.length];
  const summary = total ? `${label}: ${segments.map((s) => `${s.label} ${Math.round(pct(s.value))} %`).join(', ')}` : `${label}: no data`;
  return (
    <div data-slot="share-bar" className={cn('flex w-full flex-col gap-2.5', className)}>
      <div ref={ref} role="img" aria-label={summary} className="glass-track flex h-2.5 w-full gap-[2px] overflow-hidden rounded-pill">
        {total
          ? segments.map((s, i) => (
              <span key={s.id} title={`${s.label}: ${Math.round(pct(s.value))} %`} className={cn('block h-full', inView ? 'glass-grow-x' : 'scale-x-0')} style={{ width: `${pct(s.value)}%`, background: color(s, i), ['--i' as string]: i }} />
            ))
          : null}
      </div>
      {showLegend ? (
        <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-faint text-g-muted">
          {segments.map((s, i) => (
            <li key={s.id} className="flex items-center gap-1.5">
              <span aria-hidden className="size-2 rounded-full" style={{ background: color(s, i) }} />
              {s.label}
              <span className="tabular-nums text-g-ink">{total ? `${Math.round(pct(s.value))} %` : '—'}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
