'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { OTPField as BaseOTP } from '@base-ui/react/otp-field';
import { cn } from '@/lib/utils';

export type InputOTPProps = Omit<React.ComponentProps<typeof BaseOTP.Root>, 'children'> & {
  /** Split the cells into groups, e.g. [3, 3] for 123-456. */
  groups?: number[];
  invalid?: boolean;
  'aria-label'?: string;
};

/** One-time code: sunk cells; the active cell lights its rim (SPEC §13.18). Paste fills every cell. */
function InputOTP({ length, groups, invalid, className, 'aria-label': ariaLabel = 'One-time code', autoComplete = 'one-time-code', ...props }: InputOTPProps) {
  const sizes = groups ?? [length];
  const firstLabelId = React.useId();
  let index = 0;
  return (
    <BaseOTP.Root data-slot="input-otp" length={length} autoComplete={autoComplete} aria-label={ariaLabel} className={cn('flex items-center gap-2', className)} {...props}>
      <span id={firstLabelId} hidden>
        {`${ariaLabel}, digit 1 of ${length}`}
      </span>
      {sizes.map((n, gi) => (
        <React.Fragment key={gi}>
          {gi > 0 ? <span aria-hidden className="h-0.5 w-2.5 rounded-pill bg-g-line" /> : null}
          <span className="flex gap-1.5">
            {Array.from({ length: n }, () => {
              const i = index++;
              return (
                <BaseOTP.Input
                  key={i}
                  // Base UI ignores aria-label on the first cell and asks for a label element
                  {...(i === 0 ? { 'aria-labelledby': firstLabelId } : { 'aria-label': `${ariaLabel}, digit ${i + 1} of ${length}` })}
                  aria-invalid={invalid || undefined}
                  className={cn(
                    'glass-sunk glass-transition h-14 w-12 rounded-input border-0 text-center font-[inherit] text-[22px] font-light tabular-nums text-g-ink caret-[var(--g-accent)] outline-none',
                    'focus-visible:glass-sunk-focus data-[filled]:[animation:gl-rise-sm_var(--dur-overlay)_var(--ease-enter)] aria-[invalid=true]:glass-sunk-invalid',
                  )}
                />
              );
            })}
          </span>
        </React.Fragment>
      ))}
    </BaseOTP.Root>
  );
}

export { InputOTP };
