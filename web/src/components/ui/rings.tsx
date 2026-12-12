'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';
import { useInView } from '@/hooks/use-in-view';

export type RingsStatus = 'ok' | 'warn' | 'err' | 'off';
const STROKE = { ok: 'stroke-g-ok', warn: 'stroke-g-warn', err: 'stroke-g-err', off: 'stroke-g-dim' } as const;
const GLOW = {
  ok: '[filter:drop-shadow(0_0_4px_color-mix(in_srgb,var(--g-ok)_60%,transparent))]',
  warn: '[filter:drop-shadow(0_0_4px_color-mix(in_srgb,var(--g-warn)_60%,transparent))]',
  err: '[filter:drop-shadow(0_0_4px_color-mix(in_srgb,var(--g-err)_60%,transparent))]',
  off: '',
} as const;
const WORD = { ok: 'healthy', warn: 'needs attention', err: 'failing', off: 'off' } as const;

export type RingsProps = { value: number; status: RingsStatus; label: string; size?: number; className?: string };

/** Three concentric status rings that light from the inside out (SPEC §14.2.11, GladOS GRings). */
function Rings({ value, status, label, size = 86, className }: RingsProps) {
  const [ref, inView] = useInView<SVGSVGElement>();
  const lit = Math.max(0, Math.min(3, Math.floor(Number.isFinite(value) ? value : 0)));
  const text = `${label} (${WORD[status]})`;
  return (
    <svg ref={ref} data-slot="rings" data-status={status} role="img" aria-label={text} viewBox="0 0 86 86" width={size} height={size} className={cn('flex-none', className)}>
      <title>{text}</title>
      {[38, 28, 18].map((r, i) => {
        const on = 3 - i <= lit; // innermost lights first
        return (
          <g key={r}>
            <circle cx="43" cy="43" r={r} fill="none" strokeWidth="5" className="stroke-[var(--g-well)]" />
            {on ? (
              // breathe lives on its own group: on the circle it would replace the draw-in animation and the glow filter
              <g className={cn(status === 'warn' && 'glass-breathe-3')}>
                <circle
                  cx="43"
                  cy="43"
                  r={r}
                  fill="none"
                  strokeWidth="5"
                  strokeLinecap="round"
                  pathLength={1}
                  className={cn(STROKE[status], GLOW[status], inView ? 'glass-draw' : 'opacity-0')}
                  style={{ ['--i' as string]: 2 - i }}
                  transform="rotate(-90 43 43)"
                />
              </g>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

export { Rings };
