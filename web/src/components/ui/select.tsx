'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Select as BaseSelect } from '@base-ui/react/select';
import { Separator as BaseSeparator } from '@base-ui/react/separator';
import { Check, ChevronDown, ChevronUp, ChevronsUpDown } from 'lucide-react';
import { cn } from '@/lib/utils';

function Select(props: React.ComponentProps<typeof BaseSelect.Root>) {
  return <BaseSelect.Root data-slot="select" {...props} />;
}

export type SelectTriggerProps = React.ComponentProps<typeof BaseSelect.Trigger> & { size?: 'sm' | 'md' | 'lg'; invalid?: boolean };

/** A sunk trigger; open or focused, it takes the accent rim (SPEC §12.15). */
function SelectTrigger({ className, size = 'md', invalid, children, ...props }: SelectTriggerProps) {
  return (
    <BaseSelect.Trigger
      data-slot="select-trigger"
      aria-invalid={invalid || undefined}
      className={cn(
        'glass-sunk glass-transition inline-flex w-full min-w-0 items-center justify-between gap-2 rounded-input font-[inherit] text-g-ink outline-none',
        'focus-visible:glass-sunk-focus data-[popup-open]:glass-sunk-focus aria-[invalid=true]:glass-sunk-invalid data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45',
        size === 'sm' ? 'h-8 px-2.5 text-[12.5px]' : size === 'lg' ? 'h-11 px-4 text-[15px]' : 'h-9 px-3 text-body',
        className,
      )}
      {...props}
    >
      {children}
      <BaseSelect.Icon className="flex text-g-muted">
        <ChevronsUpDown className="size-3.5" />
      </BaseSelect.Icon>
    </BaseSelect.Trigger>
  );
}

/** Shows the chosen item's label (pass `items` to Select) or the placeholder. */
function SelectValue({ className, ...props }: React.ComponentProps<typeof BaseSelect.Value>) {
  return <BaseSelect.Value data-slot="select-value" className={cn('truncate data-[placeholder]:text-g-muted', className)} {...props} />;
}

function SelectContent({ className, children, alignItemWithTrigger = true, sideOffset = 6, ...props }: React.ComponentProps<typeof BaseSelect.Popup> & { alignItemWithTrigger?: boolean; sideOffset?: number }) {
  return (
    <BaseSelect.Portal>
      <BaseSelect.Positioner alignItemWithTrigger={alignItemWithTrigger} sideOffset={sideOffset} className="z-[60] outline-none">
        <BaseSelect.ScrollUpArrow className="glass-float absolute inset-x-1.5 top-1 z-[1] flex h-5 cursor-default items-center justify-center rounded-input text-g-muted">
          <ChevronUp className="size-3.5" />
        </BaseSelect.ScrollUpArrow>
        <BaseSelect.Popup
          data-slot="select-content"
          data-glass="float"
          className={cn('glass-float glass-enter max-h-[var(--available-height)] min-w-[var(--anchor-width)] overflow-y-auto rounded-nested p-1.5 text-body text-g-ink outline-none', className)}
          {...props}
        >
          <BaseSelect.List>{children}</BaseSelect.List>
        </BaseSelect.Popup>
        <BaseSelect.ScrollDownArrow className="glass-float absolute inset-x-1.5 bottom-1 z-[1] flex h-5 cursor-default items-center justify-center rounded-input text-g-muted">
          <ChevronDown className="size-3.5" />
        </BaseSelect.ScrollDownArrow>
      </BaseSelect.Positioner>
    </BaseSelect.Portal>
  );
}

function SelectItem({ className, children, ...props }: React.ComponentProps<typeof BaseSelect.Item>) {
  return (
    <BaseSelect.Item
      data-slot="select-item"
      className={cn(
        'relative flex w-full cursor-default select-none items-center gap-2.5 rounded-input py-1.5 pe-8 ps-2.5 text-[13px] text-g-ink outline-none glass-row',
        'data-[highlighted]:glass-row-hover data-[selected]:glass-row-selected data-[disabled]:pointer-events-none data-[disabled]:opacity-45 [&_svg:not([class*=size-])]:size-4',
        className,
      )}
      {...props}
    >
      <BaseSelect.ItemText className="flex items-center gap-2.5">{children}</BaseSelect.ItemText>
      <BaseSelect.ItemIndicator className="absolute end-2.5 flex items-center">
        <Check className="size-4 text-g-accent [filter:drop-shadow(0_0_3px_var(--gl-glow))]" />
      </BaseSelect.ItemIndicator>
    </BaseSelect.Item>
  );
}

function SelectGroup(props: React.ComponentProps<typeof BaseSelect.Group>) {
  return <BaseSelect.Group data-slot="select-group" {...props} />;
}

function SelectLabel({ className, ...props }: React.ComponentProps<typeof BaseSelect.GroupLabel>) {
  return <BaseSelect.GroupLabel data-slot="select-label" className={cn('px-2.5 py-1.5 text-faint uppercase tracking-wider text-g-muted', className)} {...props} />;
}

function SelectSeparator({ className, ...props }: React.ComponentProps<typeof BaseSeparator>) {
  return <BaseSeparator data-slot="select-separator" className={cn('-mx-1.5 my-1.5 h-px bg-g-line', className)} {...props} />;
}

export { Select, SelectTrigger, SelectValue, SelectContent, SelectItem, SelectGroup, SelectLabel, SelectSeparator };
