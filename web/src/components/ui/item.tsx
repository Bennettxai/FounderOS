import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

/**
 * Item (SPEC §12.25): list rows that stay clear (no blur per row) and light on
 * hover and selection. ItemGroup is the list; KeyValue is a definition list.
 */
function ItemGroup({ className, divided, ...props }: React.ComponentProps<'div'> & { divided?: boolean }) {
  return (
    <div
      data-slot="item-group"
      role="list"
      data-divided={divided ? '' : undefined}
      className={cn(
        'flex flex-col',
        divided &&
          '[&>[data-slot=item]+[data-slot=item]]:rounded-none [&>[data-slot=item]+[data-slot=item]]:shadow-[inset_0_1px_0_var(--g-line)] [&>*+[data-slot=item-wrap]>[data-slot=item]]:rounded-none [&>*+[data-slot=item-wrap]>[data-slot=item]]:shadow-[inset_0_1px_0_var(--g-line)]',
        className,
      )}
      {...props}
    />
  );
}

const itemVariants = cva(
  'group/item relative flex min-h-11 items-center gap-3 rounded-input px-3 py-2 text-body text-g-ink no-underline outline-none glass-row glass-transition focus-visible:glass-focus',
  {
    variants: {
      variant: {
        plain: '',
        outline: 'shadow-[inset_0_0_0_1px_var(--g-line)]',
        face: 'glass-face glass-raised rounded-nested',
      },
      size: { sm: 'min-h-9 py-1.5 gap-2.5', md: '' },
      interactive: { true: 'cursor-pointer hover:glass-row-hover', false: '' },
    },
    defaultVariants: { variant: 'plain', size: 'md', interactive: false },
  },
);

export type ItemProps = Omit<React.ComponentProps<'div'>, 'role'> &
  VariantProps<typeof itemVariants> & {
    href?: string;
    as?: 'div' | 'a' | 'button' | 'li';
    selected?: boolean;
    dimmed?: boolean | 'strong';
    disabled?: boolean;
    disabledReason?: string;
  };

function Item({ className, variant, size, href, as, selected, dimmed, disabled, disabledReason, interactive, onClick, title, ...props }: ItemProps) {
  const Tag = (as ?? (href ? 'a' : onClick ? 'button' : 'div')) as React.ElementType;
  const isAction = Tag === 'a' || Tag === 'button';
  const el = (
    <Tag
      data-slot="item"
      role={isAction || Tag === 'li' ? undefined : 'listitem'}
      href={disabled ? undefined : href}
      type={Tag === 'button' ? 'button' : undefined}
      onClick={disabled ? undefined : onClick}
      aria-disabled={disabled || undefined}
      aria-current={selected && Tag === 'a' ? 'true' : undefined}
      aria-pressed={selected !== undefined && Tag === 'button' ? selected : undefined}
      title={disabled && disabledReason ? disabledReason : title}
      data-selected={selected ? '' : undefined}
      data-dimmed={dimmed === 'strong' ? 'strong' : dimmed ? '' : undefined}
      className={cn(
        itemVariants({ variant, size, interactive: (interactive ?? isAction) && !disabled }),
        'w-full text-start font-[inherit]',
        selected && 'glass-row-selected',
        // dimmed lowers emphasis without failing contrast: titles go muted, media fades (decorative)
        dimmed && '[&_[data-slot=item-title]]:text-g-muted [&_[data-slot=item-actions]]:text-g-muted [&_[data-slot=item-media]]:opacity-60',
        dimmed === 'strong' && '[&_[data-slot=item-media]]:opacity-40',
        dimmed && variant === 'face' && 'glass-dimmed [&>*]:opacity-100',
        // a face never takes opacity (R4, R13): a disabled face fades its contents instead
        disabled && (variant === 'face' ? 'cursor-default [&>*]:opacity-45' : 'cursor-default opacity-45'),
        className,
      )}
      {...props}
    />
  );
  // links and buttons can't be list items: a list item wraps them (display: contents)
  return isAction ? (
    <div data-slot="item-wrap" role="listitem" className="contents">
      {el}
    </div>
  ) : (
    el
  );
}

function ItemMedia({ className, variant = 'icon', ...props }: React.ComponentProps<'div'> & { variant?: 'icon' | 'image' | 'plain' }) {
  return (
    <div
      data-slot="item-media"
      className={cn(
        'flex flex-none items-center justify-center text-g-muted',
        variant === 'icon' && 'glass-well size-8 rounded-[10px] [&_svg]:size-4',
        variant === 'image' && 'size-10 overflow-hidden rounded-[10px] [&_img]:size-full [&_img]:object-cover',
        className,
      )}
      {...props}
    />
  );
}

function ItemContent({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="item-content" className={cn('flex min-w-0 flex-1 flex-col gap-0.5', className)} {...props} />;
}

function ItemTitle({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="item-title" className={cn('truncate text-body text-g-ink', className)} {...props} />;
}

function ItemDescription({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="item-description" className={cn('truncate text-cap text-g-muted', className)} {...props} />;
}

function ItemActions({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="item-actions" className={cn('flex flex-none items-center gap-2 text-body tabular-nums text-g-ink', className)} {...props} />;
}

function ItemHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="item-header" className={cn('flex basis-full items-center justify-between gap-2', className)} {...props} />;
}

function ItemFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="item-footer" className={cn('flex basis-full items-center justify-between gap-2', className)} {...props} />;
}

function ItemSeparator({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="item-separator" role="separator" className={cn('my-1 h-px bg-g-line', className)} {...props} />;
}

export type KeyValueProps = React.ComponentProps<'dl'> & {
  items: readonly { label: React.ReactNode; value: React.ReactNode; key?: string; title?: string }[];
};

/** Label / value pairs; values are tabular and right-aligned. */
function KeyValue({ items, className, ...props }: KeyValueProps) {
  return (
    <dl data-slot="key-value" className={cn('m-0 flex flex-col', className)} {...props}>
      {items.map((it, i) => (
        <div key={it.key ?? i} className="flex justify-between gap-4 py-[7px] text-body" title={it.title}>
          <dt className="text-g-muted">{it.label}</dt>
          <dd className="m-0 min-w-0 text-end tabular-nums text-g-ink [overflow-wrap:anywhere]">{it.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export { ItemGroup, Item, ItemMedia, ItemContent, ItemTitle, ItemDescription, ItemActions, ItemHeader, ItemFooter, ItemSeparator, KeyValue, itemVariants };
