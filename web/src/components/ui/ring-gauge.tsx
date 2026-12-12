'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';
import { useInView } from '@/hooks/use-in-view';
import { ChartState, type ChartStateKind } from '@/components/ui/chart';

export type RingGaugeProps = {
  /** null renders the track only, with "No data" (R11). */
  value: number | null;
  max: number;
  /** A tick on the ring (budget, target). */
  reference?: number;
  label: string;
  scaleCaption?: string;
  format?: (v: number) => string;
  centre?: React.ReactNode;
  size?: number;
  tone?: 'accent' | 'ok' | 'warn' | 'err';
  /** Honest states (default `ready`): loading, error and unconfigured replace the ring. */
  state?: ChartStateKind;
  onRetry?: () => void;
  setupHref?: string;
  emptyText?: string;
  className?: string;
};

/** value / max on 0..1; a max of 0 or below never gives NaN (0 is empty, above it is full). */
const share = (v: number, max: number) => (!Number.isFinite(v) ? 0 : !(max > 0) ? (v > 0 ? 1 : 0) : Math.max(0, Math.min(1, v / max)));

const STROKE = { accent: 'stroke-g-accent', ok: 'stroke-g-ok', warn: 'stroke-g-warn', err: 'stroke-g-err' } as const;

/** A ring that closes to its value on first view, with an optional reference tick (SPEC §14.2.10). */
export function RingGauge({ value, max, reference, label, scaleCaption, format = (v) => String(Math.round(v)), centre, size = 140, tone = 'accent', state = 'ready', onRetry, setupHref, emptyText, className }: RingGaugeProps) {
  const [ref, inView] = useInView<SVGSVGElement>();
  const r = 42;
  const frac = value == null ? 0 : share(value, max);
  const over = value != null && value > max;
  const refA = reference != null ? share(reference, max) * Math.PI * 2 : null;
  if (state !== 'ready') {
    return (
      <div data-slot="ring-gauge" data-state={state} className={cn('relative inline-flex flex-col items-center gap-1', className)}>
        <div style={{ width: size }}>
          <ChartState state={state} height={size} onRetry={onRetry} setupHref={setupHref} emptyText={emptyText} />
        </div>
        <span className="text-cap text-g-muted">{label}</span>
      </div>
    );
  }
  return (
    <div data-slot="ring-gauge" className={cn('relative inline-flex flex-col items-center gap-1', className)}>
      <div className="relative" style={{ width: size, height: size }}>
        <svg ref={ref} role="img" aria-label={value == null ? `${label}: no data` : `${label}: ${format(value)} of ${format(max)}`} viewBox="0 0 100 100" width={size} height={size}>
          <circle cx="50" cy="50" r={r} fill="none" stroke="var(--g-well)" strokeWidth="8" />
          {value != null ? (
            <circle
              cx="50"
              cy="50"
              r={r}
              fill="none"
              strokeWidth="8"
              strokeLinecap="round"
              pathLength={100}
              strokeDasharray={`${inView ? frac * 100 : 0} 100`}
              transform="rotate(-90 50 50)"
              className={cn(over ? STROKE.err : STROKE[tone], 'transition-[stroke-dasharray] duration-[var(--dur-draw)] [transition-timing-function:var(--ease-enter)] [filter:drop-shadow(0_0_4px_var(--gl-glow))]')}
            />
          ) : null}
          {refA != null ? <line x1={50 + 36 * Math.sin(refA)} y1={50 - 36 * Math.cos(refA)} x2={50 + 48 * Math.sin(refA)} y2={50 - 48 * Math.cos(refA)} stroke="var(--g-ink)" strokeWidth="1.5" strokeLinecap="round" /> : null}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          {centre ?? <span className="text-section font-light tabular-nums text-g-ink">{value == null ? '—' : format(value)}</span>}
        </div>
      </div>
      <span className="text-cap text-g-muted">{label}</span>
      {scaleCaption ? <span className="text-faint text-g-muted">{scaleCaption}</span> : null}
    </div>
  );
}
