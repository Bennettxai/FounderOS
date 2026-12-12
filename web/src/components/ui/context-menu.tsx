'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { ContextMenu as BaseContextMenu } from '@base-ui/react/context-menu';
import { Menu as BaseMenu } from '@base-ui/react/menu';
import { Separator as BaseSeparator } from '@base-ui/react/separator';
import { Check, ChevronRight, Circle } from 'lucide-react';
import { cn } from '@/lib/utils';

const POPUP = 'glass-float glass-enter min-w-48 rounded-nested p-1.5 text-body text-g-ink outline-none';
const ITEM =
  'relative flex w-full cursor-default select-none items-center gap-2.5 rounded-input px-2.5 py-1.5 text-[13px] text-g-ink outline-none glass-row glass-transition data-[highlighted]:glass-row-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-45 [&_svg:not([class*=size-])]:size-4 [&_svg]:text-g-muted';

/** Context Menu (SPEC §13.20): the dropdown menu's glass, opened at the pointer (long-press on touch). */
function ContextMenu(props: React.ComponentProps<typeof BaseContextMenu.Root>) {
  return <BaseContextMenu.Root data-slot="context-menu" {...props} />;
}

function ContextMenuTrigger({ className, ...props }: React.ComponentProps<typeof BaseContextMenu.Trigger>) {
  return <BaseContextMenu.Trigger data-slot="context-menu-trigger" className={cn('outline-none', className)} {...props} />;
}

function ContextMenuContent({ className, ...props }: React.ComponentProps<typeof BaseMenu.Popup>) {
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner className="z-[60]">
        <BaseMenu.Popup data-slot="context-menu-content" data-glass="float" className={cn(POPUP, className)} {...props} />
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

function ContextMenuItem({ className, variant = 'default', inset, disabledReason, title, ...props }: React.ComponentProps<typeof BaseMenu.Item> & { variant?: 'default' | 'danger'; inset?: boolean; disabledReason?: string }) {
  return (
    <BaseMenu.Item
      data-slot="context-menu-item"
      title={props.disabled && disabledReason ? disabledReason : title}
      className={cn(ITEM, inset && 'ps-9', variant === 'danger' && 'text-g-err [&_svg]:text-g-err data-[highlighted]:bg-g-err-soft', className)}
      {...props}
    />
  );
}

function ContextMenuCheckboxItem({ className, children, ...props }: React.ComponentProps<typeof BaseMenu.CheckboxItem>) {
  return (
    <BaseMenu.CheckboxItem data-slot="context-menu-checkbox-item" className={cn(ITEM, 'ps-9', className)} {...props}>
      <span className="absolute start-2.5 flex size-4 items-center justify-center">
        <BaseMenu.CheckboxItemIndicator>
          <Check className="size-4 !text-g-accent" />
        </BaseMenu.CheckboxItemIndicator>
      </span>
      {children}
    </BaseMenu.CheckboxItem>
  );
}

function ContextMenuRadioGroup(props: React.ComponentProps<typeof BaseMenu.RadioGroup>) {
  return <BaseMenu.RadioGroup data-slot="context-menu-radio-group" {...props} />;
}

function ContextMenuRadioItem({ className, children, ...props }: React.ComponentProps<typeof BaseMenu.RadioItem>) {
  return (
    <BaseMenu.RadioItem data-slot="context-menu-radio-item" className={cn(ITEM, 'ps-9', className)} {...props}>
      <span className="absolute start-2.5 flex size-4 items-center justify-center">
        <BaseMenu.RadioItemIndicator>
          <Circle className="size-2 fill-current !text-g-accent [filter:drop-shadow(0_0_3px_var(--gl-glow))]" />
        </BaseMenu.RadioItemIndicator>
      </span>
      {children}
    </BaseMenu.RadioItem>
  );
}

function ContextMenuSub(props: React.ComponentProps<typeof BaseMenu.SubmenuRoot>) {
  return <BaseMenu.SubmenuRoot data-slot="context-menu-sub" {...props} />;
}

function ContextMenuSubTrigger({ className, inset, children, ...props }: React.ComponentProps<typeof BaseMenu.SubmenuTrigger> & { inset?: boolean }) {
  return (
    <BaseMenu.SubmenuTrigger data-slot="context-menu-sub-trigger" className={cn(ITEM, 'data-[popup-open]:glass-row-hover', inset && 'ps-9', className)} {...props}>
      {children}
      <ChevronRight className="ms-auto size-4 rtl:-scale-x-100" />
    </BaseMenu.SubmenuTrigger>
  );
}

function ContextMenuSubContent({ className, sideOffset = 4, ...props }: React.ComponentProps<typeof BaseMenu.Popup> & { sideOffset?: number }) {
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner side="inline-end" align="start" sideOffset={sideOffset} alignOffset={-6} className="z-[61]">
        <BaseMenu.Popup data-slot="context-menu-sub-content" data-glass="float" className={cn(POPUP, className)} {...props} />
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

function ContextMenuGroup(props: React.ComponentProps<typeof BaseMenu.Group>) {
  return <BaseMenu.Group data-slot="context-menu-group" {...props} />;
}

function ContextMenuLabel({ className, ...props }: React.ComponentProps<typeof BaseMenu.GroupLabel>) {
  return <BaseMenu.GroupLabel data-slot="context-menu-label" className={cn('px-2.5 py-1.5 text-faint uppercase tracking-wider text-g-muted', className)} {...props} />;
}

function ContextMenuSeparator({ className, ...props }: React.ComponentProps<typeof BaseSeparator>) {
  return <BaseSeparator data-slot="context-menu-separator" className={cn('-mx-1.5 my-1.5 h-px bg-g-line', className)} {...props} />;
}

function ContextMenuShortcut({ className, ...props }: React.ComponentProps<'span'>) {
  return <span data-slot="context-menu-shortcut" className={cn('ms-auto font-mono text-faint tracking-wide text-g-muted', className)} {...props} />;
}

export {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuCheckboxItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuGroup,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent,
};
