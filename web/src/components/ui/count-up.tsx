'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { useCountUp } from '@/hooks/use-count-up';
import { useInView } from '@/hooks/use-in-view';
import { cn } from '@/lib/utils';

/** A figure that counts up when it first comes into view. Screen readers get the final value only. */
function CountUp({ value, className, duration, ...props }: Omit<React.ComponentProps<'span'>, 'children'> & { value: string | number; duration?: number }) {
  const final = String(value);
  const [ref, inView] = useInView<HTMLSpanElement>();
  const text = useCountUp(final, { duration, start: inView });
  return (
    <span ref={ref} data-slot="count-up" className={cn('tabular-nums', className)} {...props}>
      <span aria-hidden>{inView ? text : final}</span>
      <span className="sr-only">{final}</span>
    </span>
  );
}

export { CountUp };
