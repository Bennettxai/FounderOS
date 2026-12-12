import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { ArrowDownRight, ArrowRight, ArrowUpRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { deltaIfMeaningful, formatDelta, type Delta as DeltaValue } from '@/lib/delta-math';

export type DeltaProps = Omit<React.ComponentProps<'span'>, 'children'> & {
  /** A precomputed delta, or pass `cur` and `prev`. */
  delta?: DeltaValue | null;
  cur?: number | null;
  prev?: number | null;
  money?: boolean;
  /** Down is good (costs, errors). */
  invert?: boolean;
  /** Hide the delta when the previous value is below this (not enough data). */
  min?: number;
  /** "vs last 7 days", added to the title. */
  window?: string;
  /** `percent` (default) or `absolute`: always show the change itself (+136). */
  format?: 'percent' | 'absolute';
  /** A pill with a rim in the tone (never a fill). */
  pill?: boolean;
};

const TONE = { ok: 'text-g-ok', err: 'text-g-err', neutral: 'text-g-muted' } as const;

/** `↗ +1.4%` in the tone's colour; nothing when either side is missing (SPEC §14.1.5). Never a filled pill. */
function Delta({ delta, cur, prev, money, invert, min, window, format, pill, className, ...props }: DeltaProps) {
  const opts = { money, invert, format };
  const d = delta !== undefined ? delta : min != null ? deltaIfMeaningful(cur, prev, min, opts) : formatDelta(cur, prev, opts);
  if (!d) return null;
  const Icon = d.direction === 'up' ? ArrowUpRight : d.direction === 'down' ? ArrowDownRight : ArrowRight;
  return (
    <span data-slot="delta" data-tone={d.tone} title={window ? `${d.title} · ${window}` : d.title} className={cn('inline-flex items-center gap-0.5 text-cap tabular-nums', TONE[d.tone], pill && 'rounded-pill px-1.5 py-px shadow-[inset_0_0_0_1px_color-mix(in_srgb,currentColor_35%,transparent)]', className)} {...props}>
      <Icon aria-hidden className="size-3" strokeWidth={1.75} />
      <span>{d.text}</span>
      {window ? <span className="sr-only"> {window}</span> : null}
    </span>
  );
}

export { Delta, formatDelta, deltaIfMeaningful };
export type { DeltaValue };
