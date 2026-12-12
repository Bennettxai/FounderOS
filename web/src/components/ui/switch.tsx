'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Switch as BaseSwitch } from '@base-ui/react/switch';
import { cn } from '@/lib/utils';

export type SwitchProps = React.ComponentProps<typeof BaseSwitch.Root> & {
  size?: 'sm' | 'md';
  disabledReason?: string;
  /** A label beside the switch. */
  children?: React.ReactNode;
};

/**
 * A sunk track and a convex knob; on, the accent glows under the knob (SPEC §12.9).
 * With `disabledReason`, a disabled switch stays focusable (read-only, aria-disabled)
 * so keyboard and screen-reader users reach the reason (R12, as Button does).
 */
function Switch({ className, size = 'md', disabledReason, children, title, disabled, readOnly, 'aria-describedby': describedBy, ...props }: SwitchProps) {
  const reasonId = React.useId();
  const showReason = Boolean(disabled && disabledReason);
  const sw = (
    <BaseSwitch.Root
      data-slot="switch"
      title={showReason ? disabledReason : title}
      disabled={showReason ? false : disabled}
      readOnly={showReason || readOnly}
      aria-disabled={showReason || undefined}
      data-disabled={showReason ? '' : undefined}
      aria-describedby={showReason ? [reasonId, describedBy].filter(Boolean).join(' ') : describedBy}
      className={cn(
        'glass-track glass-transition relative inline-flex flex-none cursor-pointer items-center rounded-pill p-0.5 outline-none',
        'focus-visible:glass-focus data-[checked]:glass-track-on data-[checked]:bg-[rgba(var(--g-accent-rgb),0.22)]',
        'data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45',
        size === 'sm' ? 'h-4 w-7' : 'h-5 w-9',
        !children && className,
      )}
      {...props}
    >
      <BaseSwitch.Thumb
        data-slot="switch-thumb"
        className={cn(
          'block rounded-full bg-[image:var(--gl-convex)] bg-g-layer-2 shadow-[var(--g-shadow-sm)] transition-[translate] duration-[var(--dur-overlay)] [transition-timing-function:var(--ease-spring)]',
          size === 'sm' ? 'size-3 data-[checked]:translate-x-3 rtl:data-[checked]:-translate-x-3' : 'size-4 data-[checked]:translate-x-4 rtl:data-[checked]:-translate-x-4',
        )}
      />
    </BaseSwitch.Root>
  );
  // outside the control (and its label) so it describes it without joining its name
  const reason = showReason ? (
    <span id={reasonId} hidden>
      {disabledReason}
    </span>
  ) : null;
  if (!children)
    return (
      <>
        {sw}
        {reason}
      </>
    );
  return (
    <>
      <label data-slot="switch-label" data-disabled={disabled ? '' : undefined} className={cn('inline-flex cursor-pointer select-none items-center gap-3 text-body text-g-ink data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45', className)}>
        {sw}
        <span>{children}</span>
      </label>
      {reason}
    </>
  );
}

export { Switch };
