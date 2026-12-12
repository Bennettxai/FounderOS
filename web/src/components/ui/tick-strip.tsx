'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';
import { useInView } from '@/hooks/use-in-view';
import { ChartDataTable } from '@/components/ui/chart';

export type TickRun = 'ok' | 'failed' | 'missing' | 'running';

export type TickStripProps = {
  /** Accessible name, e.g. "Renders, last 30 days". */
  label: string;
  /** Heights (ticks scale to the max); null is a gap, never zero. */
  values?: readonly (number | null)[];
  /** Or run states, one tick each. */
  runs?: readonly TickRun[];
  titles?: readonly string[];
  /** Index of the tick to mark (e.g. today). */
  marked?: number;
  height?: number;
  className?: string;
};

const RUN = {
  ok: 'bg-g-ok',
  failed: 'bg-g-err',
  missing: 'bg-g-track',
  running: 'bg-g-warn glass-breathe-3 shadow-[0_0_8px_color-mix(in_srgb,var(--g-warn)_50%,transparent)]',
} as const;
const RUN_WORD = { ok: 'ok', failed: 'failed', missing: 'no run', running: 'running' } as const;

/** The strip's accessible summary. A strip with no values says so instead of inventing a highest. */
export function tickSummary(label: string, values?: readonly (number | null)[], runs?: readonly TickRun[]): string {
  if (runs) {
    const count = (r: TickRun) => runs.filter((x) => x === r).length;
    return `${label}: ${count('ok')} ok, ${count('failed')} failed, ${count('running')} running`;
  }
  const present = (values ?? []).filter((v): v is number => v != null);
  if (!present.length) return `${label}: no data`;
  return `${label}: ${present.length} values, highest ${Math.max(...present)}`;
}

/** Ticks that grow left to right on first view (SPEC §14.2.14). */
function TickStrip({ label, values, runs, titles, marked, height = 28, className }: TickStripProps) {
  const [ref, inView] = useInView<HTMLDivElement>();
  const n = runs?.length ?? values?.length ?? 0;
  const present = (values ?? []).filter((v): v is number => v != null);
  // scale to the real highest (fractions too); 1 only guards an all-zero or empty strip
  const max = Math.max(0, ...present) || 1;
  const summary = tickSummary(label, values, runs);
  return (
    <div data-slot="tick-strip" className={cn('relative w-full', className)}>
      <div ref={ref} role="img" aria-label={summary} className="flex w-full items-end gap-[2px]" style={{ height }}>
        {Array.from({ length: n }, (_, i) => {
          const run = runs?.[i];
          const v = values?.[i];
          const h = run ? 100 : v == null ? 0 : Math.max(6, (v / max) * 100);
          return (
            // the outer tick grows; the inner fill carries the colour (and the breathe), so the two animations never collide
            <span
              key={i}
              title={titles?.[i] ?? (run ? RUN_WORD[run] : v == null ? 'No data' : String(v))}
              className={cn('block flex-1 origin-bottom rounded-[2px]', !run && v == null && 'h-[2px]', i === marked && 'shadow-[0_0_0_1px_var(--g-ink)]', inView ? 'glass-grow-y' : 'scale-y-0')}
              style={{ height: run || v != null ? `${h}%` : undefined, ['--i' as string]: Math.min(i, 7) }}
            >
              <span className={cn('block size-full rounded-[inherit]', run ? RUN[run] : v == null ? 'bg-g-line' : 'bg-g-accent/70')} />
            </span>
          );
        })}
      </div>
      {values ? <ChartDataTable caption={label} columns={['#', 'Value']} rows={values.map((v, i) => [titles?.[i] ?? i + 1, v])} /> : null}
    </div>
  );
}

export { TickStrip };
