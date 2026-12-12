import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { cn } from '@/lib/utils';
import { ABSENT, ABSENT_LABEL, isPresent } from '@/lib/format';
import { CountUp } from '@/components/ui/count-up';

export type BigNumberProps = Omit<React.ComponentProps<'span'>, 'children'> & {
  /** null or undefined renders the absent mark, never 0 (R11). */
  value: string | number | null | undefined;
  unit?: React.ReactNode;
  size?: 'display' | 'title' | 'section';
  /** Count up on first view (default true). */
  count?: boolean;
};

const SIZE = { display: 'text-display', title: 'text-title', section: 'text-section' } as const;

/** A large light figure with tabular numerals that counts up (SPEC §14.1.4). */
function BigNumber({ value, unit, size = 'display', count = true, className, ...props }: BigNumberProps) {
  const present = isPresent(value ?? null);
  return (
    <span data-slot="big-number" className={cn('inline-flex items-baseline gap-1 font-light leading-none tracking-[-0.02em] text-g-ink tabular-nums', SIZE[size], className)} {...props}>
      {present ? (
        count ? <CountUp value={value as string | number} /> : <span>{value}</span>
      ) : (
        <span data-slot="big-number-absent" className="text-g-muted">
          <span aria-hidden>{ABSENT}</span>
          <span className="sr-only">{ABSENT_LABEL}</span>
        </span>
      )}
      {present && unit ? <span className="text-[0.4em] font-normal tracking-normal text-g-muted">{unit}</span> : null}
    </span>
  );
}

export { BigNumber };
