'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { NumberField as BaseNumberField } from '@base-ui/react/number-field';
import { Minus, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';

export type NumberFieldProps = React.ComponentProps<typeof BaseNumberField.Root> & {
  size?: 'sm' | 'md';
  invalid?: boolean;
  decrementLabel?: string;
  incrementLabel?: string;
  'aria-label'?: string;
};

/** A sunk input with convex steppers inside the well's ends (SPEC §14.1.16). */
function NumberField({ className, size = 'md', invalid, decrementLabel = 'Decrease', incrementLabel = 'Increase', 'aria-label': ariaLabel, ...props }: NumberFieldProps) {
  const step = 'inline-flex aspect-square h-full items-center justify-center rounded-pill text-g-muted outline-none glass-transition hover:bg-[var(--gl-row-hover-bg)] hover:text-g-ink focus-visible:glass-focus data-[disabled]:opacity-45 [&_svg]:size-3.5';
  return (
    <BaseNumberField.Root data-slot="number-field" className={cn('inline-flex', className)} {...props}>
      <BaseNumberField.Group
        data-invalid={invalid ? '' : undefined}
        className={cn(
          'glass-sunk glass-transition flex w-full items-center gap-0.5 rounded-input p-0.5',
          'has-[input:focus-visible]:glass-sunk-focus data-[invalid]:glass-sunk-invalid',
          size === 'sm' ? 'h-8' : 'h-9',
        )}
      >
        <BaseNumberField.Decrement aria-label={decrementLabel} className={step}>
          <Minus />
        </BaseNumberField.Decrement>
        {/* glass-lint-allow focus: the group shows focus (has-[input:focus-visible]) */}
        <BaseNumberField.Input aria-label={ariaLabel} aria-invalid={invalid || undefined} className="h-full w-full min-w-0 border-0 bg-transparent text-center font-[inherit] text-body tabular-nums text-g-ink outline-none" />
        <BaseNumberField.Increment aria-label={incrementLabel} className={step}>
          <Plus />
        </BaseNumberField.Increment>
      </BaseNumberField.Group>
    </BaseNumberField.Root>
  );
}

export { NumberField };
