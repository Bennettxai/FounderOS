'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox';
import { CheckboxGroup as BaseCheckboxGroup } from '@base-ui/react/checkbox-group';
import { cn } from '@/lib/utils';

/** A disabled CheckboxGroup, so each row's label can dim itself (no :has(), L-W08-1). */
const GroupDisabledContext = React.createContext(false);

export type CheckboxProps = React.ComponentProps<typeof BaseCheckbox.Root> & {
  size?: 'sm' | 'md';
  /** Why it is disabled; becomes the title and the accessible description (R12). */
  disabledReason?: string;
  /** A label rendered beside the box (the whole row is clickable). */
  children?: React.ReactNode;
};

/** A small convex box; checked glows and the tick draws in (SPEC §12.8). */
function Checkbox({ className, size = 'md', disabledReason, children, title, 'aria-describedby': describedBy, ...props }: CheckboxProps) {
  const reasonId = React.useId();
  const groupDisabled = React.useContext(GroupDisabledContext);
  const disabled = Boolean(props.disabled) || groupDisabled;
  const showReason = Boolean(props.disabled && disabledReason);
  const reason = showReason ? (
    <span id={reasonId} hidden>
      {disabledReason}
    </span>
  ) : null;
  const box = (
    <BaseCheckbox.Root
      data-slot="checkbox"
      title={showReason ? disabledReason : title}
      aria-describedby={showReason ? [reasonId, describedBy].filter(Boolean).join(' ') : describedBy}
      className={cn(
        'glass-convex glass-transition relative inline-flex flex-none items-center justify-center rounded-[6px] bg-g-card-2 text-g-accent outline-none',
        'focus-visible:glass-focus data-[checked]:[--gl-on-glow:0_0_12px_-2px_var(--gl-glow)] data-[indeterminate]:[--gl-on-glow:0_0_12px_-2px_var(--gl-glow)]',
        'data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45 data-[invalid]:[--gl-hl:inset_0_0_0_1px_var(--g-err)]',
        size === 'sm' ? 'size-3.5' : 'size-4',
        !children && className,
      )}
      {...props}
    >
      <BaseCheckbox.Indicator data-slot="checkbox-indicator" className="flex items-center justify-center" keepMounted={false}>
        <svg viewBox="0 0 16 16" fill="none" aria-hidden className="size-full p-[2px] [filter:drop-shadow(0_0_3px_var(--gl-glow))]">
          {props.indeterminate ? (
            <path d="M4 8h8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" pathLength={1} className="glass-draw [--dur-draw:220ms]" />
          ) : (
            <path d="M3.5 8.5 6.5 11.5 12.5 4.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" pathLength={1} className="glass-draw [--dur-draw:300ms]" />
          )}
        </svg>
      </BaseCheckbox.Indicator>
    </BaseCheckbox.Root>
  );
  if (!children) {
    return (
      <>
        {box}
        {reason}
      </>
    );
  }
  return (
    <label data-slot="checkbox-label" data-disabled={disabled ? '' : undefined} className={cn('inline-flex cursor-pointer select-none items-center gap-2.5 text-body text-g-ink data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45', className)}>
      {box}
      <span>{children}</span>
      {reason}
    </label>
  );
}

function CheckboxGroup({ className, ...props }: React.ComponentProps<typeof BaseCheckboxGroup>) {
  return (
    <GroupDisabledContext.Provider value={Boolean(props.disabled)}>
      <BaseCheckboxGroup data-slot="checkbox-group" className={cn('flex flex-col gap-2.5', className)} {...props} />
    </GroupDisabledContext.Provider>
  );
}

export { Checkbox, CheckboxGroup };
