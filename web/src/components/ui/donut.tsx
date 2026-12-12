'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';
import { arcPath } from '@/lib/chart-math';
import { useInView } from '@/hooks/use-in-view';
import { ChartContainer, ChartState, SERIES, type ChartStateKind } from '@/components/ui/chart';

export type DonutSegment = { id: string; label: string; value: number; color?: string };

export type DonutProps = {
  segments: readonly DonutSegment[];
  label: string;
  size?: number;
  thickness?: number;
  centre?: React.ReactNode;
  onSelect?: (s: DonutSegment) => void;
  /** Honest states (default `ready`): loading, error and unconfigured replace the ring. */
  state?: ChartStateKind;
  onRetry?: () => void;
  setupHref?: string;
  emptyText?: string;
  className?: string;
};

/** Donut (SPEC §14.2.9): slices close in on first view; the hovered or focused slice offsets 4 px. */
export function Donut({ segments, label, size = 160, thickness = 18, centre, onSelect, state = 'ready', onRetry, setupHref, emptyText, className }: DonutProps) {
  const [ref, inView] = useInView<SVGSVGElement>();
  const [hot, setHot] = React.useState<string | null>(null);
  const total = segments.reduce((a, s) => a + Math.max(0, s.value), 0);
  const c = size / 2;
  const r1 = c - 6;
  const r0 = r1 - thickness;
  // the gap sits between drawn slices: one slice alone is a whole ring
  const gap = segments.filter((s) => s.value > 0).length > 1 ? 0.03 : 0;
  let a = 0;
  const arcs = segments.map((s, i) => {
    const sweep = total ? (Math.max(0, s.value) / total) * Math.PI * 2 : 0;
    const start = a;
    a += sweep;
    return { s, i, a0: start + gap / 2, a1: Math.max(start + gap / 2, start + sweep - gap / 2), mid: start + sweep / 2 };
  });
  const summary = total ? `${label}: ${segments.map((s) => `${s.label} ${Math.round((Math.max(0, s.value) / total) * 100)} %`).join(', ')}` : `${label}: no data`;
  if (state !== 'ready') {
    return (
      <ChartContainer label={label} className={cn('inline-flex', className)} style={{ width: size }}>
        <ChartState state={state} height={size} onRetry={onRetry} setupHref={setupHref} emptyText={emptyText} />
      </ChartContainer>
    );
  }
  return (
    <div data-slot="donut" className={cn('relative inline-flex', className)} style={{ width: size, height: size }}>
      <svg ref={ref} role={onSelect ? 'group' : 'img'} aria-label={summary} width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="overflow-visible">
        <circle cx={c} cy={c} r={(r0 + r1) / 2} fill="none" stroke="var(--g-well)" strokeWidth={thickness} />
        {total
          ? arcs.map(({ s, i, a0, a1, mid }) => {
              const off = hot === s.id ? 4 : 0;
              return (
                <path
                  key={s.id}
                  d={arcPath(c, c, r0, r1, a0, a1)}
                  fill={s.color ?? SERIES[i % SERIES.length]}
                  tabIndex={onSelect ? 0 : undefined}
                  role={onSelect ? 'button' : undefined}
                  aria-label={onSelect ? `${s.label}: ${s.value}` : undefined}
                  onPointerEnter={() => setHot(s.id)}
                  onPointerLeave={() => setHot(null)}
                  onFocus={() => setHot(s.id)}
                  onBlur={() => setHot(null)}
                  onClick={() => onSelect?.(s)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter' && e.key !== ' ') return;
                    // Space would also scroll the page
                    e.preventDefault();
                    onSelect?.(s);
                  }}
                  className={cn('outline-none transition-[translate] duration-[var(--dur-lift)]', inView ? '[animation:gl-pop_var(--dur-draw)_var(--ease-spring)_backwards]' : 'opacity-0', onSelect && 'cursor-pointer focus-visible:[filter:drop-shadow(0_0_6px_var(--gl-glow))]')}
                  style={{ translate: `${Math.sin(mid) * off}px ${-Math.cos(mid) * off}px`, transformOrigin: `${c}px ${c}px`, animationDelay: `${i * 40}ms` }}
                >
                  <title>{`${s.label}: ${s.value}`}</title>
                </path>
              );
            })
          : null}
      </svg>
      {centre ? <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">{centre}</div> : null}
    </div>
  );
}
