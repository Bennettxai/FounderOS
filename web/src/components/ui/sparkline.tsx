'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';
import { areaPath, linePath, linear, type Pt } from '@/lib/chart-math';
import { useInView } from '@/hooks/use-in-view';

export type SparklineProps = {
  values: readonly (number | null)[];
  /** Accessible name, e.g. "Followers, last 30 days". */
  label: string;
  color?: string;
  width?: number;
  height?: number;
  /** Fill under the line. */
  area?: boolean;
  className?: string;
};

/** A small line with a last-point dot; null is a gap (SPEC §14.2.3). Draws in on first view. */
export function Sparkline({ values, label, color = 'var(--g-accent)', width = 120, height = 32, area, className }: SparklineProps) {
  const [ref, inView] = useInView<SVGSVGElement>();
  const uid = React.useId().replace(/:/g, '');
  const ok = (v: number | null): v is number => v != null && Number.isFinite(v);
  const nums = values.filter(ok);
  const min = Math.min(...nums, 0);
  const max = Math.max(...nums, 1);
  const y = linear([min, max], [height - 3, 3]);
  const x = (i: number) => (values.length <= 1 ? width / 2 : 2 + (i / (values.length - 1)) * (width - 4));
  const pts: Pt[] = values.map((v, i) => [x(i), ok(v) ? y(v) : null]);
  const lastIdx = values.length - 1 - [...values].reverse().findIndex(ok);
  const summary = nums.length ? `${label}: from ${nums[0]} to ${nums[nums.length - 1]}, high ${Math.max(...nums)}` : `${label}: no data`;
  return (
    <svg ref={ref} data-slot="sparkline" role="img" aria-label={summary} width={width} height={height} viewBox={`0 0 ${width} ${height}`} className={cn('block overflow-visible', className)}>
      {area && nums.length > 0 ? (
        <>
          <defs>
            <linearGradient id={uid} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={color} stopOpacity={0.3} />
              <stop offset="1" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          {/* each run fills down on its own, so a gap stays empty (R11) */}
          <path d={areaPath(pts, height)} fill={`url(#${uid})`} className={inView ? '' : 'opacity-0'} />
        </>
      ) : null}
      <path d={linePath(pts)} pathLength={1} fill="none" stroke={color} strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" className={cn(inView ? 'glass-draw [--dur-draw:400ms]' : 'opacity-0')} />
      {nums.length > 0 && lastIdx < values.length && ok(values[lastIdx]) ? <circle cx={x(lastIdx)} cy={y(values[lastIdx] as number)} r={2.5} fill={color} className={inView ? '' : 'opacity-0'} /> : null}
    </svg>
  );
}
