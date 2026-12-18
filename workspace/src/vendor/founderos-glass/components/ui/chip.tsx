'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Toggle as BaseToggle } from '@base-ui/react/toggle';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

export type ChipProps = React.ComponentProps<typeof BaseToggle> & {
  size?: 'md' | 'compact';
  count?: number;
  /** Why it is disabled; becomes the title and the accessible description (R12). */
  disabledReason?: string;
  /** Show a remove button (tag inputs). */
  onRemove?: () => void;
  removeLabel?: string;
};

const CHIP =
  'glass-convex glass-transition inline-flex select-none items-center gap-1.5 whitespace-nowrap rounded-pill bg-g-card-2 font-[inherit] text-g-muted [&_svg]:size-3.5';

/**
 * A convex filter chip; pressed glows (SPEC §14.1.10). With `onRemove` it is a
 * removable tag instead: a static chip with its own remove button beside the
 * label (never a button inside a button).
 */
function Chip({ className, size = 'md', count, disabledReason, onRemove, removeLabel = 'Remove', children, title, 'aria-describedby': describedBy, ...props }: ChipProps) {
  const reasonId = React.useId();
  const sizing = size === 'compact' ? 'h-6 px-2.5 text-faint' : 'h-8 px-3.5 text-[12.5px]';
  const showReason = Boolean(props.disabled && disabledReason);
  const describe = showReason ? [reasonId, describedBy].filter(Boolean).join(' ') : describedBy;
  const reason = showReason ? (
    <span id={reasonId} hidden>
      {disabledReason}
    </span>
  ) : null;
  if (onRemove) {
    // a static tag: the toggle-only props have no element to go to; the rest land on the tag
    const { disabled, pressed: _p, defaultPressed: _d, onPressedChange: _o, value: _v, render: _r, nativeButton: _n, ...rest } = props;
    return (
      <span
        data-slot="chip"
        data-removable=""
        data-disabled={disabled ? '' : undefined}
        {...(rest as React.ComponentProps<'span'>)}
        title={showReason ? disabledReason : title}
        className={cn(CHIP, sizing, 'pe-1 text-g-ink', disabled && 'cursor-not-allowed opacity-45', className as string | undefined)}
      >
        {children}
        {count !== undefined ? <span className="rounded-pill bg-g-well px-1.5 text-faint tabular-nums text-g-muted">{count}</span> : null}
        <button
          type="button"
          aria-label={removeLabel}
          aria-describedby={describe}
          disabled={disabled}
          onClick={onRemove}
          onKeyDown={(e) => {
            if (e.key === 'Backspace' || e.key === 'Delete') {
              e.preventDefault();
              onRemove();
            }
          }}
          className="inline-flex size-5 items-center justify-center rounded-pill text-g-muted outline-none hover:text-g-ink focus-visible:glass-focus disabled:pointer-events-none"
        >
          <X className="!size-3" />
        </button>
        {reason}
      </span>
    );
  }
  return (
    <>
    <BaseToggle
      data-slot="chip"
      title={showReason ? disabledReason : title}
      aria-describedby={describe}
      className={cn(
        CHIP,
        sizing,
        'glass-press outline-none hover:glass-hl hover:text-g-ink focus-visible:glass-focus data-[pressed]:glass-on data-[pressed]:text-g-ink data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45',
        className,
      )}
      {...props}
    >
      {children}
      {count !== undefined ? <span className="rounded-pill bg-g-well px-1.5 text-faint tabular-nums text-g-muted">{count}</span> : null}
    </BaseToggle>
    {reason}
    </>
  );
}

export { Chip };
