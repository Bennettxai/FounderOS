'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Input as BaseInput } from '@base-ui/react/input';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

/** A sunk well with a lit bottom lip; focus is the accent rim and glow (SPEC §12.4). */
const inputVariants = cva(
  [
    'glass-sunk glass-transition w-full min-w-0 rounded-input border-0 bg-clip-padding font-[inherit] text-g-ink outline-none',
    'placeholder:text-g-dim focus-visible:glass-sunk-focus disabled:cursor-not-allowed disabled:opacity-45',
    'aria-[invalid=true]:glass-sunk-invalid data-[invalid]:glass-sunk-invalid',
    'file:me-3 file:rounded-pill file:border-0 file:bg-g-card-2 file:px-3 file:py-1 file:text-cap file:text-g-ink',
  ],
  {
    variants: {
      size: { sm: 'h-8 px-2.5 text-[12.5px]', md: 'h-9 px-3 text-body', lg: 'h-11 px-4 text-[15px]' },
    },
    defaultVariants: { size: 'md' },
  },
);

export type InputProps = Omit<React.ComponentProps<typeof BaseInput>, 'size'> &
  VariantProps<typeof inputVariants> & { invalid?: boolean };

function Input({ className, size, invalid, ...props }: InputProps) {
  return (
    <BaseInput
      data-slot="input"
      aria-invalid={invalid || props['aria-invalid'] || undefined}
      className={cn(inputVariants({ size }), className)}
      {...props}
    />
  );
}

export { Input, inputVariants };
