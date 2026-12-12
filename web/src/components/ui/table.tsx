import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Table (SPEC §12.24): rows stay clear (no blur per row); hover lights a row;
 * selected rows carry an accent bar; the sticky head is a solid layer.
 */
let warnedCaption = false;

function Table({ className, bare, stickyHeader, containerClassName, ...props }: React.ComponentProps<'table'> & { bare?: boolean; stickyHeader?: boolean; containerClassName?: string }) {
  if (process.env.NODE_ENV !== 'production' && !warnedCaption && !React.Children.toArray(props.children).some((c) => React.isValidElement(c) && c.type === TableCaption)) {
    warnedCaption = true;
    console.warn('[FounderOS Glass] Every Table needs a TableCaption as a direct child (it can be hidden).');
  }
  return (
    <div
      data-slot="table-container"
      data-glass={bare ? undefined : 'page'}
      data-sticky={stickyHeader ? '' : undefined}
      className={cn('relative w-full overflow-auto', !bare && 'glass-face rounded-nested', containerClassName)}
    >
      <table data-slot="table" className={cn('w-full caption-bottom border-collapse text-[13px]', className)} {...props} />
    </div>
  );
}

function TableHeader({ className, ...props }: React.ComponentProps<'thead'>) {
  return (
    <thead
      data-slot="table-header"
      className={cn('[[data-sticky]_&_th]:sticky [[data-sticky]_&_th]:top-0 [[data-sticky]_&_th]:z-[1] [[data-sticky]_&_th]:bg-g-layer', className)}
      {...props}
    />
  );
}

function TableBody({ className, ...props }: React.ComponentProps<'tbody'>) {
  // the last row drops its bottom line only; a selected row keeps its accent bar
  return <tbody data-slot="table-body" className={cn('[&>tr:last-child]:[--tr-line:transparent]', className)} {...props} />;
}

function TableFooter({ className, ...props }: React.ComponentProps<'tfoot'>) {
  return <tfoot data-slot="table-footer" className={cn('font-medium shadow-[inset_0_1px_0_var(--g-line)]', className)} {...props} />;
}

export type TableRowProps = React.ComponentProps<'tr'> & {
  selected?: boolean;
  dim?: boolean;
  interactive?: boolean;
  /** Make the whole row a link: the first cell's content becomes a stretched link (Tab reaches it). */
  href?: string;
};

/**
 * A row. With `href`, the first cell's content is wrapped in a link stretched
 * over the row (put `relative z-[1]` on other controls in the row). With
 * `onClick` and no href, the row is focusable and Enter or Space clicks it.
 */
function TableRow({ className, selected, dim, interactive, href, onKeyDown, children, ...props }: TableRowProps) {
  const clickable = !href && Boolean(props.onClick);
  let first = true;
  const cells = href
    ? React.Children.map(children, (child) => {
        if (!first || !React.isValidElement<{ children?: React.ReactNode }>(child)) return child;
        first = false;
        return React.cloneElement(child, {
          children: (
            <a href={href} data-slot="table-row-link" className="rounded-[4px] text-inherit no-underline outline-none after:absolute after:inset-0 focus-visible:after:shadow-[inset_0_0_0_2px_rgba(var(--g-accent-rgb),0.7)]">
              {child.props.children}
            </a>
          ),
        });
      })
    : children;
  return (
    <tr
      data-slot="table-row"
      data-selected={selected ? '' : undefined}
      aria-selected={selected}
      tabIndex={clickable ? 0 : undefined}
      onKeyDown={(e) => {
        onKeyDown?.(e);
        if (clickable && !e.defaultPrevented && e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          e.currentTarget.click();
        }
      }}
      className={cn(
        'shadow-[inset_0_-1px_0_var(--tr-line,var(--g-line))] glass-transition',
        (interactive || props.onClick || href) && 'cursor-pointer hover:bg-[var(--gl-row-hover-bg)]',
        href && 'relative',
        clickable && 'outline-none focus-visible:shadow-[inset_0_0_0_2px_rgba(var(--g-accent-rgb),0.7)]',
        selected && 'shadow-[inset_2px_0_0_var(--g-accent),inset_0_-1px_0_var(--tr-line,var(--g-line))]',
        dim && '[&>td]:text-g-muted',
        className,
      )}
      {...props}
    >
      {cells}
    </tr>
  );
}

export type TableHeadProps = React.ComponentProps<'th'> & {
  sort?: 'asc' | 'desc' | 'none';
  onSort?: () => void;
  numeric?: boolean;
};

function TableHead({ className, sort, onSort, numeric, children, ...props }: TableHeadProps) {
  const Icon = sort === 'asc' ? ArrowUp : sort === 'desc' ? ArrowDown : ArrowUpDown;
  return (
    <th
      data-slot="table-head"
      aria-sort={sort === 'asc' ? 'ascending' : sort === 'desc' ? 'descending' : sort === 'none' ? 'none' : undefined}
      className={cn('h-10 whitespace-nowrap px-4 text-start align-middle text-cap font-normal text-g-muted', numeric && 'text-end', className)}
      {...props}
    >
      {onSort ? (
        <button
          type="button"
          onClick={onSort}
          className={cn('-mx-1.5 inline-flex items-center gap-1 rounded-[6px] px-1.5 py-0.5 outline-none hover:text-g-ink focus-visible:glass-focus', sort && sort !== 'none' && 'text-g-ink')}
        >
          {children}
          <Icon aria-hidden className={cn('size-3', (!sort || sort === 'none') && 'opacity-50')} />
        </button>
      ) : (
        children
      )}
    </th>
  );
}

function TableCell({ className, numeric, ...props }: React.ComponentProps<'td'> & { numeric?: boolean }) {
  return <td data-slot="table-cell" className={cn('px-4 py-3 align-middle text-g-ink', numeric && 'text-end tabular-nums', className)} {...props} />;
}

function TableCaption({ className, hidden, ...props }: React.ComponentProps<'caption'> & { hidden?: boolean }) {
  return <caption data-slot="table-caption" className={cn('px-4 py-3 text-start text-cap text-g-muted', hidden && 'sr-only', className)} {...props} />;
}

export { Table, TableHeader, TableBody, TableFooter, TableHead, TableRow, TableCell, TableCaption };
