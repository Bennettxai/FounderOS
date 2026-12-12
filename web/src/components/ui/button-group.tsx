'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Toolbar as BaseToolbar } from '@base-ui/react/toolbar';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';

const JOIN =
  'inline-flex w-fit items-stretch rounded-pill shadow-[var(--g-shadow-sm)] [&>*]:rounded-none [&>*]:shadow-none [&>*:first-child]:rounded-s-pill [&>*:last-child]:rounded-e-pill [&>*+*]:shadow-[inset_1px_0_0_var(--g-line)] data-[orientation=vertical]:flex-col data-[orientation=vertical]:rounded-[14px] data-[orientation=vertical]:[&>*:first-child]:rounded-t-[14px] data-[orientation=vertical]:[&>*:first-child]:rounded-s-none data-[orientation=vertical]:[&>*:last-child]:rounded-b-[14px] data-[orientation=vertical]:[&>*:last-child]:rounded-e-none data-[orientation=vertical]:[&>*+*]:shadow-[inset_0_1px_0_var(--g-line)]';

/**
 * Button Group (SPEC §13.10): joined convex faces that share one shadow, split
 * by grooves. `toolbar` adds roving focus (Base UI Toolbar) across its
 * `ButtonGroupItem`s; a plain `Button` inside a toolbar stays a normal tab stop.
 */
function ButtonGroup({ className, orientation = 'horizontal', toolbar, ...props }: React.ComponentProps<'div'> & { orientation?: 'horizontal' | 'vertical'; toolbar?: boolean }) {
  if (toolbar) {
    return <BaseToolbar.Root data-slot="button-group" orientation={orientation} data-orientation={orientation} className={cn(JOIN, className)} {...props} />;
  }
  return <div data-slot="button-group" role="group" data-orientation={orientation} className={cn(JOIN, className)} {...props} />;
}

export type ButtonGroupItemProps = Omit<React.ComponentProps<typeof BaseToolbar.Button>, 'render' | 'className'> &
  Pick<React.ComponentProps<typeof Button>, 'variant' | 'size' | 'busy' | 'disabledReason' | 'ring' | 'className'>;

/** A Button that joins a `toolbar` group's roving focus (arrow keys, Home, End). */
function ButtonGroupItem({ variant, size, busy, disabledReason, ring, className, disabled, ...props }: ButtonGroupItemProps) {
  return (
    // keeps the Button's data-slot, so the group's join rules and glass coverage apply as to any button
    <BaseToolbar.Button
      disabled={disabled}
      render={<Button variant={variant} size={size} busy={busy} disabled={disabled} disabledReason={disabledReason} ring={ring} className={className} />}
      {...props}
    />
  );
}

function ButtonGroupSeparator({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="button-group-separator" role="separator" className={cn('w-px self-stretch bg-g-line', className)} {...props} />;
}

function ButtonGroupText({ className, ...props }: React.ComponentProps<'span'>) {
  return <span data-slot="button-group-text" className={cn('inline-flex items-center bg-g-well px-3 text-cap text-g-muted', className)} {...props} />;
}

export { ButtonGroup, ButtonGroupItem, ButtonGroupSeparator, ButtonGroupText };
