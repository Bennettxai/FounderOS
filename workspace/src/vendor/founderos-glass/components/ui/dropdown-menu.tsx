'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Menu as BaseMenu } from '@base-ui/react/menu';
import { Separator as BaseSeparator } from '@base-ui/react/separator';
import { Check, ChevronRight, Circle } from 'lucide-react';
import { cn } from '@/lib/utils';

const POPUP = 'glass-float glass-enter min-w-48 max-w-[calc(100vw-32px)] rounded-nested p-1.5 text-body text-g-ink outline-none';
const ITEM =
  'relative flex w-full cursor-default select-none items-center gap-2.5 rounded-input px-2.5 py-1.5 text-[13px] text-g-ink outline-none glass-row glass-transition data-[highlighted]:glass-row-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-45 [&_svg:not([class*=size-])]:size-4 [&_svg]:text-g-muted';

function DropdownMenu(props: React.ComponentProps<typeof BaseMenu.Root>) {
  return <BaseMenu.Root data-slot="dropdown-menu" {...props} />;
}

function DropdownMenuTrigger(props: React.ComponentProps<typeof BaseMenu.Trigger>) {
  return <BaseMenu.Trigger data-slot="dropdown-menu-trigger" {...props} />;
}

export type DropdownMenuContentProps = React.ComponentProps<typeof BaseMenu.Popup> & {
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  sideOffset?: number;
};

/** The menu panel: float frost; rows light on hover and keyboard focus (SPEC §12.14). */
function DropdownMenuContent({ className, side = 'bottom', align = 'start', sideOffset = 6, ...props }: DropdownMenuContentProps) {
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner side={side} align={align} sideOffset={sideOffset} className="z-[60]">
        <BaseMenu.Popup data-slot="dropdown-menu-content" data-glass="float" className={cn(POPUP, className)} {...props} />
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

function DropdownMenuGroup(props: React.ComponentProps<typeof BaseMenu.Group>) {
  return <BaseMenu.Group data-slot="dropdown-menu-group" {...props} />;
}

/** A group heading. Base UI requires it inside a DropdownMenuGroup. */
function DropdownMenuLabel({ className, inset, ...props }: React.ComponentProps<typeof BaseMenu.GroupLabel> & { inset?: boolean }) {
  return <BaseMenu.GroupLabel data-slot="dropdown-menu-label" className={cn('px-2.5 py-1.5 text-faint uppercase tracking-wider text-g-muted', inset && 'ps-9', className)} {...props} />;
}

export type DropdownMenuItemProps = React.ComponentProps<typeof BaseMenu.Item> & { inset?: boolean; variant?: 'default' | 'danger'; disabledReason?: string };

function DropdownMenuItem({ className, inset, variant = 'default', disabledReason, title, children, 'aria-describedby': describedBy, ...props }: DropdownMenuItemProps) {
  const reasonId = React.useId();
  const showReason = Boolean(props.disabled && disabledReason);
  return (
    <BaseMenu.Item
      data-slot="dropdown-menu-item"
      data-variant={variant}
      title={showReason ? disabledReason : title}
      aria-describedby={showReason ? reasonId : describedBy}
      className={cn(
        ITEM,
        // a disabled item with a reason keeps pointer events so its tooltip shows (Base UI still blocks the click)
        showReason && 'data-[disabled]:pointer-events-auto',
        inset && 'ps-9',
        variant === 'danger' && 'text-g-err [&_svg]:text-g-err data-[highlighted]:bg-g-err-soft data-[highlighted]:[--gl-row-ring:inset_0_0_0_1px_color-mix(in_srgb,var(--g-err)_30%,transparent)]',
        className,
      )}
      {...props}
    >
      {children}
      {showReason ? (
        <span id={reasonId} hidden>
          {disabledReason}
        </span>
      ) : null}
    </BaseMenu.Item>
  );
}

function DropdownMenuCheckboxItem({ className, children, ...props }: React.ComponentProps<typeof BaseMenu.CheckboxItem>) {
  return (
    <BaseMenu.CheckboxItem data-slot="dropdown-menu-checkbox-item" className={cn(ITEM, 'ps-9', className)} {...props}>
      <span className="absolute start-2.5 flex size-4 items-center justify-center">
        <BaseMenu.CheckboxItemIndicator>
          <Check className="size-4 !text-g-accent [filter:drop-shadow(0_0_3px_var(--gl-glow))]" />
        </BaseMenu.CheckboxItemIndicator>
      </span>
      {children}
    </BaseMenu.CheckboxItem>
  );
}

function DropdownMenuRadioGroup(props: React.ComponentProps<typeof BaseMenu.RadioGroup>) {
  return <BaseMenu.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />;
}

function DropdownMenuRadioItem({ className, children, ...props }: React.ComponentProps<typeof BaseMenu.RadioItem>) {
  return (
    <BaseMenu.RadioItem data-slot="dropdown-menu-radio-item" className={cn(ITEM, 'ps-9', className)} {...props}>
      <span className="absolute start-2.5 flex size-4 items-center justify-center">
        <BaseMenu.RadioItemIndicator>
          <Circle className="size-2 fill-current !text-g-accent [filter:drop-shadow(0_0_3px_var(--gl-glow))]" />
        </BaseMenu.RadioItemIndicator>
      </span>
      {children}
    </BaseMenu.RadioItem>
  );
}

function DropdownMenuSeparator({ className, ...props }: React.ComponentProps<typeof BaseSeparator>) {
  return <BaseSeparator data-slot="dropdown-menu-separator" className={cn('-mx-1.5 my-1.5 h-px bg-g-line', className)} {...props} />;
}

function DropdownMenuShortcut({ className, ...props }: React.ComponentProps<'span'>) {
  return <span data-slot="dropdown-menu-shortcut" className={cn('ms-auto font-mono text-faint tracking-wide text-g-muted', className)} {...props} />;
}

function DropdownMenuSub(props: React.ComponentProps<typeof BaseMenu.SubmenuRoot>) {
  return <BaseMenu.SubmenuRoot data-slot="dropdown-menu-sub" {...props} />;
}

function DropdownMenuSubTrigger({ className, inset, children, ...props }: React.ComponentProps<typeof BaseMenu.SubmenuTrigger> & { inset?: boolean }) {
  return (
    <BaseMenu.SubmenuTrigger data-slot="dropdown-menu-sub-trigger" className={cn(ITEM, 'data-[popup-open]:glass-row-hover', inset && 'ps-9', className)} {...props}>
      {children}
      <ChevronRight className="ms-auto size-4" />
    </BaseMenu.SubmenuTrigger>
  );
}

function DropdownMenuSubContent({ className, sideOffset = 4, ...props }: React.ComponentProps<typeof BaseMenu.Popup> & { sideOffset?: number }) {
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner side="right" align="start" sideOffset={sideOffset} alignOffset={-6} className="z-[61]">
        <BaseMenu.Popup data-slot="dropdown-menu-sub-content" data-glass="float" className={cn(POPUP, className)} {...props} />
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
};
