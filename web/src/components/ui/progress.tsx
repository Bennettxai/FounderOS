'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Progress as BaseProgress } from '@base-ui/react/progress';
import { Meter as BaseMeter } from '@base-ui/react/meter';
import { cn } from '@/lib/utils';

const TONE = {
  accent: 'bg-g-accent shadow-[0_0_10px_var(--gl-glow)]',
  ok: 'bg-g-ok shadow-[0_0_10px_color-mix(in_srgb,var(--g-ok)_50%,transparent)]',
  warn: 'bg-g-warn shadow-[0_0_10px_color-mix(in_srgb,var(--g-warn)_50%,transparent)]',
  err: 'bg-g-err shadow-[0_0_10px_color-mix(in_srgb,var(--g-err)_50%,transparent)]',
} as const;

const RING = {
  accent: 'stroke-g-accent [filter:drop-shadow(0_0_4px_var(--gl-glow))]',
  ok: 'stroke-g-ok [filter:drop-shadow(0_0_4px_color-mix(in_srgb,var(--g-ok)_60%,transparent))]',
  warn: 'stroke-g-warn [filter:drop-shadow(0_0_4px_color-mix(in_srgb,var(--g-warn)_60%,transparent))]',
  err: 'stroke-g-err [filter:drop-shadow(0_0_4px_color-mix(in_srgb,var(--g-err)_60%,transparent))]',
} as const;

export type ProgressProps = Omit<React.ComponentProps<typeof BaseProgress.Root>, 'children'> & {
  /** null = indeterminate (a sweep runs along the track). */
  value: number | null;
  tone?: keyof typeof TONE;
  size?: 'sm' | 'md';
  variant?: 'bar' | 'circular';
  /** Running: the fill breathes. */
  live?: boolean;
  label?: React.ReactNode;
  showValue?: boolean;
};

/** A sunk track with a lit fill (SPEC §12.21). Indeterminate sweeps; live breathes. */
function Progress({ value, max = 100, tone = 'accent', size = 'md', variant = 'bar', live, label, showValue, className, ...props }: ProgressProps) {
  if (variant === 'circular') {
    const pct = value == null ? 25 : Math.max(0, Math.min(1, value / max)) * 100;
    return (
      <BaseProgress.Root data-slot="progress" value={value} max={max} className={cn('relative inline-flex items-center justify-center', size === 'sm' ? 'size-8' : 'size-10', className)} {...props}>
        {/* the label names the progressbar; the ring has no room to show it */}
        {label ? <BaseProgress.Label className="sr-only">{label}</BaseProgress.Label> : null}
        <svg viewBox="0 0 36 36" className={cn('size-full -rotate-90', value == null && 'glass-orbit')} aria-hidden>
          <circle cx="18" cy="18" r="15" fill="none" stroke="var(--g-well)" strokeWidth="3" />
          {/* breathe sits on its own group so its filter never replaces the ring's glow */}
          <g className={cn(live && 'glass-breathe')}>
            <circle cx="18" cy="18" r="15" fill="none" pathLength={100} strokeDasharray={`${pct} 100`} strokeLinecap="round" strokeWidth="3" className={cn('transition-[stroke-dasharray] duration-[var(--dur-draw)]', RING[tone])} />
          </g>
        </svg>
        {showValue && value != null ? <BaseProgress.Value className="absolute text-[10px] tabular-nums text-g-ink" /> : null}
      </BaseProgress.Root>
    );
  }
  return (
    <BaseProgress.Root data-slot="progress" value={value} max={max} className={cn('flex w-full flex-col gap-1.5', className)} {...props}>
      {label || showValue ? (
        <div className="flex items-center justify-between text-cap text-g-muted">
          {label ? <BaseProgress.Label>{label}</BaseProgress.Label> : <span />}
          {showValue && value != null ? <BaseProgress.Value className="tabular-nums text-g-ink" /> : null}
        </div>
      ) : null}
      <BaseProgress.Track className={cn('glass-track relative w-full overflow-hidden rounded-pill', size === 'sm' ? 'h-1' : 'h-1.5', value == null && 'glass-sweep')}>
        <BaseProgress.Indicator
          data-slot="progress-indicator"
          className={cn('block h-full rounded-pill transition-[width] duration-[var(--dur-draw)] [transition-timing-function:var(--ease-enter)]', TONE[tone], live && 'glass-breathe', value == null && 'hidden')}
        />
      </BaseProgress.Track>
    </BaseProgress.Root>
  );
}

/** A static measure (storage, quota): same look, Base UI Meter semantics. */
function Meter({ value, max = 100, tone = 'accent', label, showValue, className, ...props }: Omit<React.ComponentProps<typeof BaseMeter.Root>, 'children'> & { tone?: keyof typeof TONE; label?: React.ReactNode; showValue?: boolean }) {
  return (
    <BaseMeter.Root data-slot="meter" value={value} max={max} className={cn('flex w-full flex-col gap-1.5', className)} {...props}>
      {label || showValue ? (
        <div className="flex items-center justify-between text-cap text-g-muted">
          {label ? <BaseMeter.Label>{label}</BaseMeter.Label> : <span />}
          {showValue ? <BaseMeter.Value className="tabular-nums text-g-ink" /> : null}
        </div>
      ) : null}
      <BaseMeter.Track className="glass-track relative h-1.5 w-full overflow-hidden rounded-pill">
        <BaseMeter.Indicator className={cn('block h-full rounded-pill', TONE[tone])} />
      </BaseMeter.Track>
    </BaseMeter.Root>
  );
}

/** The live dot: accent, glowing, breathing. */
function ProgressDot({ className, label = 'In progress', ...props }: React.ComponentProps<'span'> & { label?: string }) {
  return <span data-slot="progress-dot" role="img" aria-label={label} className={cn('inline-block size-2 rounded-full bg-g-accent shadow-[0_0_10px_var(--gl-glow),inset_0_1px_0_var(--gl-sweep-light)] glass-breathe', className)} {...props} />;
}

export { Progress, Meter, ProgressDot };
