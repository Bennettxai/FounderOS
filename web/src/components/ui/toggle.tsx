'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Toggle as BaseToggle } from '@base-ui/react/toggle';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const toggleVariants = cva(
  'glass-transition glass-press inline-flex select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-pill font-[inherit] text-g-muted outline-none hover:text-g-ink focus-visible:glass-focus data-[pressed]:text-g-ink data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45 [&_svg]:size-4',
  {
    variants: {
      variant: {
        default: 'glass-convex bg-g-card-2 hover:glass-hl data-[pressed]:glass-on',
        outline: 'bg-transparent shadow-[inset_0_0_0_1px_var(--g-line)] data-[pressed]:glass-convex data-[pressed]:glass-on',
        ghost: 'bg-transparent hover:bg-[var(--gl-row-hover-bg)] data-[pressed]:glass-convex data-[pressed]:glass-on',
      },
      size: { sm: 'h-7 min-w-7 px-2 text-cap', md: 'h-8 min-w-8 px-2.5 text-[12.5px]', lg: 'h-10 min-w-10 px-3 text-body' },
    },
    defaultVariants: { variant: 'default', size: 'md' },
  },
);

export type ToggleProps = React.ComponentProps<typeof BaseToggle> & VariantProps<typeof toggleVariants> & { disabledReason?: string };

/**
 * Convex at rest; pressed glows (SPEC §13.5). With `disabledReason`, a disabled
 * toggle stays focusable (aria-disabled, presses ignored) and the reason is its
 * description (R12, as Button does).
 */
function Toggle({ className, variant, size, disabledReason, title, disabled, onPressedChange, 'aria-describedby': describedBy, ...props }: ToggleProps) {
  const reasonId = React.useId();
  const showReason = Boolean(disabled && disabledReason);
  return (
    <>
      <BaseToggle
        data-slot="toggle"
        title={showReason ? disabledReason : title}
        disabled={showReason ? false : disabled}
        aria-disabled={showReason || undefined}
        data-disabled={showReason ? '' : undefined}
        aria-describedby={showReason ? [reasonId, describedBy].filter(Boolean).join(' ') : describedBy}
        onPressedChange={(pressed, details) => {
          if (showReason) return details.cancel();
          onPressedChange?.(pressed, details);
        }}
        className={cn(toggleVariants({ variant, size }), className)}
        {...props}
      />
      {showReason ? (
        // outside the toggle so it describes it without joining its name
        <span id={reasonId} hidden>
          {disabledReason}
        </span>
      ) : null}
    </>
  );
}

export { Toggle, toggleVariants };
