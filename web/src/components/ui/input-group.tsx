'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Search, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Kbd, KbdGroup, useShortcut } from '@/components/ui/kbd';

/** Input Group (SPEC §13.17): the group is the sunk well; addons sit inside it. */
function InputGroup({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="input-group"
      role="group"
      className={cn(
        'glass-sunk glass-transition relative flex w-full min-w-0 items-center rounded-input has-[textarea]:flex-col has-[textarea]:items-stretch has-[textarea]:rounded-well',
        'has-[[data-slot=input-group-control]:focus-visible]:glass-sunk-focus has-[[aria-invalid=true]]:glass-sunk-invalid has-[[data-slot=input-group-control]:disabled]:opacity-45',
        className,
      )}
      {...props}
    />
  );
}

/* glass-lint-allow focus: the group shows focus (has-[…:focus-visible]) */
function InputGroupInput({ className, ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      data-slot="input-group-control"
      className={cn('h-9 min-w-0 flex-1 border-0 bg-transparent px-3 font-[inherit] text-body text-g-ink outline-none placeholder:text-g-dim', className)}
      {...props}
    />
  );
}

/* glass-lint-allow focus: the group shows focus */
function InputGroupTextarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="input-group-control"
      className={cn('min-h-20 w-full resize-none border-0 bg-transparent px-3 py-2.5 font-[inherit] text-body text-g-ink outline-none placeholder:text-g-dim', className)}
      {...props}
    />
  );
}

function InputGroupAddon({ className, align = 'inline-start', ...props }: React.ComponentProps<'div'> & { align?: 'inline-start' | 'inline-end' | 'block-start' | 'block-end' }) {
  return (
    <div
      data-slot="input-group-addon"
      data-align={align}
      className={cn(
        'flex flex-none items-center gap-1.5 text-g-muted [&_svg:not([class*=size-])]:size-4',
        align === 'inline-start' && 'order-first ps-3',
        align === 'inline-end' && 'order-last pe-1.5',
        align === 'block-start' && 'order-first w-full px-3 pt-2.5',
        align === 'block-end' && 'order-last w-full justify-between px-2 pb-2',
        className,
      )}
      {...props}
    />
  );
}

function InputGroupText({ className, ...props }: React.ComponentProps<'span'>) {
  return <span data-slot="input-group-text" className={cn('text-cap text-g-muted', className)} {...props} />;
}

export type SearchInputProps = Omit<React.ComponentProps<'input'>, 'size' | 'value' | 'onChange'> & {
  value: string;
  onValueChange: (value: string) => void;
  /** Show a shortcut hint such as 'mod+k'. */
  shortcut?: string;
  clearLabel?: string;
};

/** A ready-made search field: icon, clear button and an optional shortcut hint. */
function SearchInput({ value, onValueChange, shortcut, clearLabel = 'Clear search', className, placeholder = 'Search', ref, ...props }: SearchInputProps) {
  const input = React.useRef<HTMLInputElement | null>(null);
  return (
    <InputGroup className={className}>
      <InputGroupAddon>
        <Search aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        type="search"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onValueChange(e.target.value)}
        className="[&::-webkit-search-cancel-button]:hidden"
        ref={(el) => {
          input.current = el;
          if (typeof ref === 'function') ref(el);
          else if (ref) ref.current = el;
        }}
        {...props}
      />
      <InputGroupAddon align="inline-end">
        {value ? (
          <button
            type="button"
            aria-label={clearLabel}
            onClick={() => {
              onValueChange('');
              // the button goes away once the value is empty: keep focus in the field
              input.current?.focus();
            }}
            className="inline-flex size-6 items-center justify-center rounded-pill text-g-muted outline-none hover:text-g-ink focus-visible:glass-focus"
          >
            <X className="size-3.5" />
          </button>
        ) : shortcut ? (
          <ShortcutHint combo={shortcut} />
        ) : null}
      </InputGroupAddon>
    </InputGroup>
  );
}

function ShortcutHint({ combo }: { combo: string }) {
  const keys = useShortcut(combo);
  return (
    <KbdGroup aria-hidden>
      {keys.map((k, i) => (
        <Kbd key={i}>{k}</Kbd>
      ))}
    </KbdGroup>
  );
}

export { InputGroup, InputGroupInput, InputGroupTextarea, InputGroupAddon, InputGroupText, SearchInput };
