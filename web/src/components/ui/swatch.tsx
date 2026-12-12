'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { RadioGroup as BaseRadioGroup } from '@base-ui/react/radio-group';
import { Radio as BaseRadio } from '@base-ui/react/radio';
import { cn } from '@/lib/utils';

const SIZE = { sm: 'size-5', md: 'size-7', lg: 'size-9' } as const;

export type SwatchProps = Omit<React.ComponentProps<'span'>, 'color'> & {
  /** Any CSS colour or token (`var(--g-series-2)`). Data-driven colours (pillars, labels) are why this takes a value. */
  color: string;
  label: string;
  size?: keyof typeof SIZE;
};

/** A convex colour chip (SPEC §14.1.11). Use SwatchGroup to make it choosable. */
function Swatch({ color, label, size = 'md', className, style, ...props }: SwatchProps) {
  return (
    <span
      data-slot="swatch"
      role="img"
      aria-label={label}
      title={label}
      className={cn('inline-block flex-none rounded-full bg-[image:var(--gl-convex)] shadow-[var(--g-shadow-sm)]', SIZE[size], className)}
      style={{ backgroundColor: color, ...style }}
      {...props}
    />
  );
}

export type SwatchGroupProps = Omit<React.ComponentProps<typeof BaseRadioGroup>, 'children'> & {
  options: { value: string; color: string; label: string }[];
  size?: keyof typeof SIZE;
};

/** Choose one colour: arrow keys move; the chosen swatch takes an accent ring and glow. */
function SwatchGroup({ options, size = 'md', className, ...props }: SwatchGroupProps) {
  return (
    <BaseRadioGroup data-slot="swatch-group" className={cn('flex flex-wrap gap-2', className)} {...props}>
      {options.map((o) => (
        <BaseRadio.Root
          key={o.value}
          value={o.value}
          aria-label={o.label}
          title={o.label}
          className={cn(
            'rounded-full bg-[image:var(--gl-convex)] shadow-[var(--g-shadow-sm)] outline-none glass-transition focus-visible:glass-focus',
            'data-[checked]:shadow-[var(--g-shadow-sm),0_0_0_2px_var(--g-bg),0_0_0_4px_rgba(var(--g-accent-rgb),0.7),0_0_14px_-2px_var(--gl-glow)]',
            SIZE[size],
          )}
          style={{ backgroundColor: o.color }}
        />
      ))}
    </BaseRadioGroup>
  );
}

export { Swatch, SwatchGroup };
