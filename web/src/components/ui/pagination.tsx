import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { ChevronLeft, ChevronRight, MoreHorizontal } from 'lucide-react';
import { cn } from '@/lib/utils';

/** Pages to show around the current one: [1, '…', 4, 5, 6, '…', 20]. */
export function usePagination({ page, count, siblings = 1 }: { page: number; count: number; siblings?: number }): (number | 'ellipsis')[] {
  const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  if (count <= 5 + siblings * 2) return range(1, count);
  const left = Math.max(2, page - siblings);
  const right = Math.min(count - 1, page + siblings);
  return [1, ...(left > 2 ? (['ellipsis'] as const) : []), ...range(left, right), ...(right < count - 1 ? (['ellipsis'] as const) : []), count];
}

function Pagination({ className, 'aria-label': label = 'Pagination', ...props }: React.ComponentProps<'nav'>) {
  return <nav data-slot="pagination" aria-label={label} className={cn('flex justify-center', className)} {...props} />;
}

function PaginationContent({ className, ...props }: React.ComponentProps<'ul'>) {
  return <ul data-slot="pagination-content" className={cn('m-0 flex list-none items-center gap-1 p-0', className)} {...props} />;
}

function PaginationItem(props: React.ComponentProps<'li'>) {
  return <li data-slot="pagination-item" {...props} />;
}

const ITEM = 'inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded-pill px-2 text-[12.5px] tabular-nums text-g-muted no-underline outline-none glass-transition hover:bg-[var(--gl-row-hover-bg)] hover:text-g-ink focus-visible:glass-focus';

/** A page link; the current page is convex and lit (SPEC §13.11). */
function PaginationLink({ className, isActive, ...props }: React.ComponentProps<'a'> & { isActive?: boolean }) {
  return (
    <a
      data-slot="pagination-link"
      aria-current={isActive ? 'page' : undefined}
      className={cn(ITEM, isActive && 'glass-convex glass-on text-g-ink hover:bg-g-card-2', className)}
      {...props}
    />
  );
}

function PaginationPrevious({ className, children = 'Previous', ...props }: React.ComponentProps<'a'>) {
  return (
    <a data-slot="pagination-previous" aria-label="Go to the previous page" className={cn(ITEM, 'pe-3', className)} {...props}>
      <ChevronLeft className="size-4" />
      <span className="hidden sm:inline">{children}</span>
    </a>
  );
}

function PaginationNext({ className, children = 'Next', ...props }: React.ComponentProps<'a'>) {
  return (
    <a data-slot="pagination-next" aria-label="Go to the next page" className={cn(ITEM, 'ps-3', className)} {...props}>
      <span className="hidden sm:inline">{children}</span>
      <ChevronRight className="size-4" />
    </a>
  );
}

function PaginationEllipsis({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span data-slot="pagination-ellipsis" aria-hidden className={cn('flex size-8 items-center justify-center text-g-muted', className)} {...props}>
      <MoreHorizontal className="size-4" />
    </span>
  );
}

export { Pagination, PaginationContent, PaginationItem, PaginationLink, PaginationPrevious, PaginationNext, PaginationEllipsis };
