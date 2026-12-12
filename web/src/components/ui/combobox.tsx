'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Combobox as BaseCombobox } from '@base-ui/react/combobox';
import { Check, ChevronsUpDown, X } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Combobox (SPEC §12.16): type to filter a floating glass list. `multiple`
 * collects chips inside the sunk well. Base UI does the filtering and keys.
 */
function Combobox<Value, Multiple extends boolean | undefined = false>(props: React.ComponentProps<typeof BaseCombobox.Root<Value, Multiple>>) {
  return <BaseCombobox.Root data-slot="combobox" {...(props as React.ComponentProps<typeof BaseCombobox.Root>)} />;
}

/** The sunk field: chips (when multiple), the input, a clear and a trigger. `invalid` marks the input itself (aria-invalid) and the well. */
function ComboboxInput({ className, placeholder, showClear = true, chips, size = 'md', invalid, 'aria-label': ariaLabel }: { className?: string; placeholder?: string; showClear?: boolean; chips?: React.ReactNode; size?: 'sm' | 'md'; invalid?: boolean; 'aria-label'?: string }) {
  return (
    <BaseCombobox.InputGroup
      data-slot="combobox-input-group"
      aria-invalid={invalid || undefined}
      className={cn(
        'glass-sunk glass-transition flex w-full min-w-0 flex-wrap items-center gap-1 rounded-input px-1.5',
        'has-[input:focus-visible]:glass-sunk-focus aria-[invalid=true]:glass-sunk-invalid',
        size === 'sm' ? 'min-h-8 py-0.5' : 'min-h-9 py-1',
        className,
      )}
    >
      {/* glass-lint-allow focus: the group shows focus */}
      {chips ? (
        <BaseCombobox.Chips className="contents">
          {chips}
          <BaseCombobox.Input placeholder={placeholder} aria-label={ariaLabel} aria-invalid={invalid || undefined} className="h-7 min-w-24 flex-1 border-0 bg-transparent px-1.5 font-[inherit] text-body text-g-ink outline-none placeholder:text-g-dim" />
        </BaseCombobox.Chips>
      ) : (
        <BaseCombobox.Input placeholder={placeholder} aria-label={ariaLabel} aria-invalid={invalid || undefined} className="h-7 min-w-24 flex-1 border-0 bg-transparent px-1.5 font-[inherit] text-body text-g-ink outline-none placeholder:text-g-dim" />
      )}
      {showClear ? (
        <BaseCombobox.Clear aria-label="Clear" className="inline-flex size-6 items-center justify-center rounded-pill text-g-muted outline-none hover:text-g-ink focus-visible:glass-focus">
          <X className="size-3.5" />
        </BaseCombobox.Clear>
      ) : null}
      <BaseCombobox.Trigger aria-label="Open the list" className="inline-flex size-6 items-center justify-center rounded-pill text-g-muted outline-none hover:text-g-ink focus-visible:glass-focus">
        <ChevronsUpDown className="size-3.5" />
      </BaseCombobox.Trigger>
    </BaseCombobox.InputGroup>
  );
}

/** Chips for a multiple combobox: render inside ComboboxInput's `chips`. */
function ComboboxChips<T>({ children }: { children: (value: T) => React.ReactNode }) {
  return (
    <BaseCombobox.Value>
      {(values: T[]) =>
        (values ?? []).map((v, i) => (
          <BaseCombobox.Chip
            key={i}
            className="glass-convex inline-flex h-6 items-center gap-1 rounded-pill bg-g-card-2 py-0 pe-1 ps-2.5 text-faint text-g-ink outline-none data-[highlighted]:glass-on focus-visible:glass-focus [animation:gl-pop_var(--dur-overlay)_var(--ease-spring)]"
          >
            {children(v)}
            <BaseCombobox.ChipRemove aria-label="Remove" className="inline-flex size-4 items-center justify-center rounded-pill text-g-muted hover:text-g-ink">
              <X className="size-3" />
            </BaseCombobox.ChipRemove>
          </BaseCombobox.Chip>
        ))
      }
    </BaseCombobox.Value>
  );
}

function ComboboxContent({ className, children, sideOffset = 6, emptyText = 'No matches.' }: { className?: string; children: React.ComponentProps<typeof BaseCombobox.List>['children']; sideOffset?: number; emptyText?: React.ReactNode }) {
  return (
    <BaseCombobox.Portal>
      <BaseCombobox.Positioner sideOffset={sideOffset} className="z-[60] outline-none">
        <BaseCombobox.Popup
          data-slot="combobox-content"
          data-glass="float"
          className={cn('glass-float glass-enter max-h-[min(var(--available-height),320px)] w-[var(--anchor-width)] min-w-56 overflow-y-auto rounded-nested p-1.5 text-body text-g-ink outline-none', className)}
        >
          <BaseCombobox.Empty className="px-2.5 py-3 text-center text-cap text-g-muted empty:hidden">{emptyText}</BaseCombobox.Empty>
          <BaseCombobox.List>{children}</BaseCombobox.List>
        </BaseCombobox.Popup>
      </BaseCombobox.Positioner>
    </BaseCombobox.Portal>
  );
}

function ComboboxItem({ className, children, ...props }: React.ComponentProps<typeof BaseCombobox.Item>) {
  return (
    <BaseCombobox.Item
      data-slot="combobox-item"
      className={cn(
        'relative flex w-full cursor-default select-none items-center gap-2.5 rounded-input py-1.5 pe-8 ps-2.5 text-[13px] text-g-ink outline-none glass-row',
        'data-[highlighted]:glass-row-hover data-[selected]:glass-row-selected data-[disabled]:pointer-events-none data-[disabled]:opacity-45 [&_svg:not([class*=size-])]:size-4',
        className,
      )}
      {...props}
    >
      {children}
      <BaseCombobox.ItemIndicator className="absolute end-2.5 flex items-center">
        <Check className="size-4 text-g-accent [filter:drop-shadow(0_0_3px_var(--gl-glow))]" />
      </BaseCombobox.ItemIndicator>
    </BaseCombobox.Item>
  );
}

function ComboboxGroup(props: React.ComponentProps<typeof BaseCombobox.Group>) {
  return <BaseCombobox.Group data-slot="combobox-group" {...props} />;
}

function ComboboxGroupLabel({ className, ...props }: React.ComponentProps<typeof BaseCombobox.GroupLabel>) {
  return <BaseCombobox.GroupLabel data-slot="combobox-group-label" className={cn('px-2.5 py-1.5 text-faint uppercase tracking-wider text-g-muted', className)} {...props} />;
}

export { Combobox, ComboboxInput, ComboboxChips, ComboboxContent, ComboboxItem, ComboboxGroup, ComboboxGroupLabel };
