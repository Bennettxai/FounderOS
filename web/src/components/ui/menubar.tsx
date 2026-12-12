'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Menubar as BaseMenubar } from '@base-ui/react/menubar';
import { Menu as BaseMenu } from '@base-ui/react/menu';
import { Separator as BaseSeparator } from '@base-ui/react/separator';
import { Check, ChevronRight, Circle } from 'lucide-react';
import { cn } from '@/lib/utils';

const POPUP = 'glass-float glass-enter min-w-52 rounded-nested p-1.5 text-body text-g-ink outline-none';
const ITEM =
  'relative flex w-full cursor-default select-none items-center gap-2.5 rounded-input px-2.5 py-1.5 text-[13px] text-g-ink outline-none glass-row data-[highlighted]:glass-row-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-45 [&_svg:not([class*=size-])]:size-4 [&_svg]:text-g-muted';

/** Menubar (SPEC §13.22): a chrome bar of menus; arrow keys move across them. */
function Menubar({ className, ...props }: React.ComponentProps<typeof BaseMenubar>) {
  return <BaseMenubar data-slot="menubar" data-glass="chrome" className={cn('glass-chrome inline-flex items-center gap-0.5 rounded-[14px] p-1 shadow-[0_0_0_1px_var(--gl-groove),inset_0_0_0_1px_var(--gl-highlight)]', className)} {...props} />;
}

function MenubarMenu(props: React.ComponentProps<typeof BaseMenu.Root>) {
  return <BaseMenu.Root data-slot="menubar-menu" {...props} />;
}

function MenubarTrigger({ className, ...props }: React.ComponentProps<typeof BaseMenu.Trigger>) {
  return (
    <BaseMenu.Trigger
      data-slot="menubar-trigger"
      className={cn('inline-flex h-7 items-center rounded-[10px] px-3 text-[13px] text-g-muted outline-none glass-transition hover:text-g-ink focus-visible:glass-focus data-[popup-open]:glass-convex data-[popup-open]:glass-on data-[popup-open]:text-g-ink', className)}
      {...props}
    />
  );
}

function MenubarContent({ className, align = 'start', sideOffset = 8, ...props }: React.ComponentProps<typeof BaseMenu.Popup> & { align?: 'start' | 'center' | 'end'; sideOffset?: number }) {
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner align={align} sideOffset={sideOffset} className="z-[60]">
        <BaseMenu.Popup data-slot="menubar-content" data-glass="float" className={cn(POPUP, className)} {...props} />
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

function MenubarItem({ className, ...props }: React.ComponentProps<typeof BaseMenu.Item>) {
  return <BaseMenu.Item data-slot="menubar-item" className={cn(ITEM, className)} {...props} />;
}

function MenubarCheckboxItem({ className, children, ...props }: React.ComponentProps<typeof BaseMenu.CheckboxItem>) {
  return (
    <BaseMenu.CheckboxItem data-slot="menubar-checkbox-item" className={cn(ITEM, 'ps-9', className)} {...props}>
      <span className="absolute start-2.5 flex size-4 items-center justify-center">
        <BaseMenu.CheckboxItemIndicator>
          <Check className="size-4 !text-g-accent" />
        </BaseMenu.CheckboxItemIndicator>
      </span>
      {children}
    </BaseMenu.CheckboxItem>
  );
}

function MenubarGroup(props: React.ComponentProps<typeof BaseMenu.Group>) {
  return <BaseMenu.Group data-slot="menubar-group" {...props} />;
}

/** A group heading. Base UI requires it inside a MenubarGroup. */
function MenubarLabel({ className, inset, ...props }: React.ComponentProps<typeof BaseMenu.GroupLabel> & { inset?: boolean }) {
  return <BaseMenu.GroupLabel data-slot="menubar-label" className={cn('px-2.5 py-1.5 text-faint uppercase tracking-wider text-g-muted', inset && 'ps-9', className)} {...props} />;
}

function MenubarRadioGroup(props: React.ComponentProps<typeof BaseMenu.RadioGroup>) {
  return <BaseMenu.RadioGroup data-slot="menubar-radio-group" {...props} />;
}

function MenubarRadioItem({ className, children, ...props }: React.ComponentProps<typeof BaseMenu.RadioItem>) {
  return (
    <BaseMenu.RadioItem data-slot="menubar-radio-item" className={cn(ITEM, 'ps-9', className)} {...props}>
      <span className="absolute start-2.5 flex size-4 items-center justify-center">
        <BaseMenu.RadioItemIndicator>
          <Circle className="size-2 fill-current !text-g-accent" />
        </BaseMenu.RadioItemIndicator>
      </span>
      {children}
    </BaseMenu.RadioItem>
  );
}

function MenubarSub(props: React.ComponentProps<typeof BaseMenu.SubmenuRoot>) {
  return <BaseMenu.SubmenuRoot data-slot="menubar-sub" {...props} />;
}

function MenubarSubTrigger({ className, children, ...props }: React.ComponentProps<typeof BaseMenu.SubmenuTrigger>) {
  return (
    <BaseMenu.SubmenuTrigger data-slot="menubar-sub-trigger" className={cn(ITEM, 'data-[popup-open]:glass-row-hover', className)} {...props}>
      {children}
      <ChevronRight className="ms-auto size-4 rtl:rotate-180" />
    </BaseMenu.SubmenuTrigger>
  );
}

function MenubarSubContent({ className, sideOffset = 4, ...props }: React.ComponentProps<typeof BaseMenu.Popup> & { sideOffset?: number }) {
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner side="inline-end" align="start" sideOffset={sideOffset} alignOffset={-6} className="z-[61]">
        <BaseMenu.Popup data-slot="menubar-sub-content" data-glass="float" className={cn(POPUP, className)} {...props} />
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

function MenubarSeparator({ className, ...props }: React.ComponentProps<typeof BaseSeparator>) {
  return <BaseSeparator data-slot="menubar-separator" className={cn('-mx-1.5 my-1.5 h-px bg-g-line', className)} {...props} />;
}

function MenubarShortcut({ className, ...props }: React.ComponentProps<'span'>) {
  return <span data-slot="menubar-shortcut" className={cn('ms-auto font-mono text-faint tracking-wide text-g-muted', className)} {...props} />;
}

export {
  Menubar,
  MenubarMenu,
  MenubarTrigger,
  MenubarContent,
  MenubarGroup,
  MenubarLabel,
  MenubarItem,
  MenubarCheckboxItem,
  MenubarRadioGroup,
  MenubarRadioItem,
  MenubarSeparator,
  MenubarShortcut,
  MenubarSub,
  MenubarSubTrigger,
  MenubarSubContent,
};
