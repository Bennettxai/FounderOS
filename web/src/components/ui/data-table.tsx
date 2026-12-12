'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import {
  flexRender,
  getCoreRowModel,
  getFacetedRowModel,
  getFacetedUniqueValues,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type Column,
  type ColumnDef,
  type ColumnFiltersState,
  type RowSelectionState,
  type SortingState,
  type Table as TanTable,
  type VisibilityState,
} from '@tanstack/react-table';
import { ArrowDown, ArrowUp, ArrowUpDown, Check, ChevronLeft, ChevronRight, PlusCircle, Settings2, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { SearchInput } from '@/components/ui/input-group';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Badge } from '@/components/ui/badge';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * Data Table (SPEC §13.30): Table + TanStack Table 8, with the helpers shadcn
 * ships (sortable header, faceted filter, view options, toolbar, pagination,
 * row selection). Rows stay clear; selection is the accent bar. Sorting,
 * filtering and pagination run on the client over `data`; server-side
 * pagination and row virtualisation aren't built in.
 */
export type DataTableProps<T> = {
  columns: ColumnDef<T, unknown>[];
  data: T[];
  /** Required: what the table holds (visually hidden by default). */
  caption: string;
  showCaption?: boolean;
  /** Column id the search box filters. */
  searchColumn?: string;
  searchPlaceholder?: string;
  /** Faceted filters in the toolbar. */
  filters?: { column: string; title: string; options: { value: string; label: string }[] }[];
  /** Add a selection column. */
  selectable?: boolean;
  /** Rows open on click, and on Enter or Space when focused (each row becomes a tab stop). */
  onRowClick?: (row: T) => void;
  /** Rows are being fetched: skeleton rows instead of the empty text. */
  loading?: boolean;
  /** How many skeleton rows (default: the page size, at most 5). */
  loadingRows?: number;
  loadingLabel?: string;
  /** The rows failed to load: shown in place of the rows, with Retry when `onRetry` is set. */
  error?: React.ReactNode;
  onRetry?: () => void;
  retryBusy?: boolean;
  getRowId?: (row: T, index: number) => string;
  pageSize?: number;
  emptyText?: string;
  toolbarEnd?: React.ReactNode;
  stickyHeader?: boolean;
  className?: string;
};

export function DataTableColumnHeader<T>({ column, title, numeric }: { column: Column<T, unknown>; title: string; numeric?: boolean }) {
  if (!column.getCanSort()) return <span className={cn(numeric && 'block text-end')}>{title}</span>;
  const dir = column.getIsSorted();
  const Icon = dir === 'asc' ? ArrowUp : dir === 'desc' ? ArrowDown : ArrowUpDown;
  return (
    <button
      type="button"
      onClick={() => column.toggleSorting(dir === 'asc')}
      className={cn('-mx-1.5 inline-flex items-center gap-1 rounded-[6px] px-1.5 py-0.5 outline-none hover:text-g-ink focus-visible:glass-focus', dir && 'text-g-ink', numeric && 'ms-auto flex')}
    >
      {title}
      <Icon aria-hidden className={cn('size-3', !dir && 'opacity-50')} />
    </button>
  );
}

export function DataTableFacetedFilter<T>({ column, title, options }: { column?: Column<T, unknown>; title: string; options: { value: string; label: string }[] }) {
  const facets = column?.getFacetedUniqueValues();
  const selected = new Set((column?.getFilterValue() as string[] | undefined) ?? []);
  return (
    <Popover>
      <PopoverTrigger render={<Button size="sm" variant="outline" />}>
        <PlusCircle className="size-3.5" />
        {title}
        {selected.size ? (
          <Badge size="xs" tone="accent" className="ms-1">
            {selected.size}
          </Badge>
        ) : null}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-56 p-0">
        <Command>
          <CommandInput placeholder={title} aria-label={`Filter ${title}`} />
          <CommandList>
            <CommandEmpty>No matches.</CommandEmpty>
            <CommandGroup>
              {options.map((o) => {
                const on = selected.has(o.value);
                return (
                  <CommandItem
                    key={o.value}
                    value={o.label}
                    onSelect={() => {
                      if (on) selected.delete(o.value);
                      else selected.add(o.value);
                      const next = [...selected];
                      column?.setFilterValue(next.length ? next : undefined);
                    }}
                  >
                    <span className={cn('flex size-4 items-center justify-center rounded-[5px] shadow-[var(--g-shadow-sm)]', on ? 'bg-g-card-2 text-g-accent' : 'bg-g-card-2')}>
                      {on ? <Check className="!size-3 !text-g-accent" /> : null}
                    </span>
                    {o.label}
                    {facets?.get(o.value) != null ? <span className="ms-auto text-faint tabular-nums text-g-muted">{facets.get(o.value)}</span> : null}
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export function DataTableViewOptions<T>({ table }: { table: TanTable<T> }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="sm" variant="ghost" />}>
        <Settings2 className="size-3.5" /> View
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Columns</DropdownMenuLabel>
          {table
            .getAllColumns()
            .filter((c) => c.getCanHide())
            .map((c) => (
              <DropdownMenuCheckboxItem key={c.id} checked={c.getIsVisible()} onCheckedChange={(v) => c.toggleVisibility(Boolean(v))}>
                {(c.columnDef.meta as { label?: string } | undefined)?.label ?? c.id}
              </DropdownMenuCheckboxItem>
            ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function DataTablePagination<T>({ table }: { table: TanTable<T> }) {
  const selected = table.getFilteredSelectedRowModel().rows.length;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-1 text-cap text-g-muted">
      <span>{selected ? `${selected} of ${table.getFilteredRowModel().rows.length} selected` : `${table.getFilteredRowModel().rows.length} rows`}</span>
      <div className="flex items-center gap-2">
        <span className="tabular-nums">
          Page {table.getState().pagination.pageIndex + 1} of {Math.max(1, table.getPageCount())}
        </span>
        <Button size="icon-sm" variant="ghost" aria-label="Previous page" disabled={!table.getCanPreviousPage()} onClick={() => table.previousPage()}>
          <ChevronLeft />
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label="Next page" disabled={!table.getCanNextPage()} onClick={() => table.nextPage()}>
          <ChevronRight />
        </Button>
      </div>
    </div>
  );
}

export type DataTableToolbarProps<T> = Pick<DataTableProps<T>, 'searchColumn' | 'searchPlaceholder' | 'filters' | 'toolbarEnd'> & {
  table: TanTable<T>;
  /** The column visibility menu (default true). */
  viewOptions?: boolean;
};

/** Search box, faceted filters, Reset and the View menu, for a table built with useReactTable. */
export function DataTableToolbar<T>({ table, searchColumn, searchPlaceholder = 'Search', filters, toolbarEnd, viewOptions = true }: DataTableToolbarProps<T>) {
  const search = searchColumn ? table.getColumn(searchColumn) : undefined;
  const filtered = table.getState().columnFilters.length > 0;
  return (
    <div data-slot="data-table-toolbar" className="flex flex-wrap items-center gap-2">
      {search ? <SearchInput className="w-full max-w-60" value={(search.getFilterValue() as string) ?? ''} onValueChange={(v) => search.setFilterValue(v || undefined)} placeholder={searchPlaceholder} /> : null}
      {filters?.map((f) => (
        <DataTableFacetedFilter key={f.column} column={table.getColumn(f.column)} title={f.title} options={f.options} />
      ))}
      {filtered ? (
        <Button size="sm" variant="ghost" onClick={() => table.resetColumnFilters()}>
          Reset <X className="size-3.5" />
        </Button>
      ) : null}
      <div className="ms-auto flex items-center gap-2">
        {toolbarEnd}
        {viewOptions ? <DataTableViewOptions table={table} /> : null}
      </div>
    </div>
  );
}

/** Interactive content inside a cell keeps its own click; the row doesn't open as well. */
const fromControl = (e: React.SyntheticEvent) => {
  const hit = (e.target as HTMLElement).closest('a, button, input, select, textarea, label, [role="checkbox"], [role="button"]');
  return hit !== null && hit !== e.currentTarget && e.currentTarget.contains(hit);
};

function DataTable<T>({
  columns,
  data,
  caption,
  showCaption,
  searchColumn,
  searchPlaceholder = 'Search',
  filters,
  selectable,
  onRowClick,
  loading,
  loadingRows,
  loadingLabel = 'Loading rows',
  error,
  onRetry,
  retryBusy,
  getRowId,
  pageSize = 10,
  emptyText = 'No rows match.',
  toolbarEnd,
  stickyHeader,
  className,
}: DataTableProps<T>) {
  const [sorting, setSorting] = React.useState<SortingState>([]);
  const [columnFilters, setColumnFilters] = React.useState<ColumnFiltersState>([]);
  const [columnVisibility, setColumnVisibility] = React.useState<VisibilityState>({});
  const [rowSelection, setRowSelection] = React.useState<RowSelectionState>({});
  const cols = React.useMemo<ColumnDef<T, unknown>[]>(() => {
    // faceted filter columns match any of the chosen values
    const facet = new Set(filters?.map((f) => f.column));
    const withFacets = columns.map((c) => {
      const id = (c as { id?: string; accessorKey?: string }).id ?? (c as { accessorKey?: string }).accessorKey;
      return id && facet.has(id) && !c.filterFn ? { ...c, filterFn: (row: { getValue: (k: string) => unknown }, colId: string, value: string[]) => !value?.length || value.includes(String(row.getValue(colId))) } : c;
    }) as ColumnDef<T, unknown>[];
    return selectable
        ? [
            {
              id: '__select',
              enableSorting: false,
              enableHiding: false,
              header: ({ table }) => (
                <Checkbox
                  aria-label="Select all rows on this page"
                  checked={table.getIsAllPageRowsSelected()}
                  indeterminate={table.getIsSomePageRowsSelected()}
                  onCheckedChange={(v) => table.toggleAllPageRowsSelected(Boolean(v))}
                />
              ),
              cell: ({ row }) => <Checkbox aria-label="Select row" checked={row.getIsSelected()} onCheckedChange={(v) => row.toggleSelected(Boolean(v))} onClick={(e) => e.stopPropagation()} />,
            },
            ...withFacets,
          ]
        : withFacets;
  }, [columns, selectable, filters]);
  const table = useReactTable({
    data,
    columns: cols,
    getRowId,
    state: { sorting, columnFilters, columnVisibility, rowSelection },
    enableRowSelection: Boolean(selectable),
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    onColumnVisibilityChange: setColumnVisibility,
    onRowSelectionChange: setRowSelection,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    getFacetedRowModel: getFacetedRowModel(),
    getFacetedUniqueValues: getFacetedUniqueValues(),
    initialState: { pagination: { pageSize } },
  });
  const filtered = columnFilters.length > 0;
  const span = Math.max(1, table.getVisibleLeafColumns().length);
  const failed = error != null && error !== false;
  const rows = table.getRowModel().rows;
  const bodyRow = (content: React.ReactNode) => (
    <TableRow>
      <TableCell colSpan={span}>{content}</TableCell>
    </TableRow>
  );
  let body: React.ReactNode;
  if (loading) {
    body = Array.from({ length: loadingRows ?? Math.min(pageSize, 5) }, (_, i) => (
      <TableRow key={`loading-${i}`} aria-hidden>
        {table.getVisibleLeafColumns().map((c) => (
          <TableCell key={c.id}>{c.id === '__select' ? <Skeleton shape="input" width={16} height={16} /> : <Skeleton width={i % 2 ? '48%' : '72%'} />}</TableCell>
        ))}
      </TableRow>
    ));
  } else if (failed) {
    body = bodyRow(
      <Empty inline kind="error" onRetry={onRetry} retryBusy={retryBusy}>
        <EmptyHeader>
          <EmptyTitle className="text-g-err">{error}</EmptyTitle>
        </EmptyHeader>
      </Empty>,
    );
  } else if (rows.length) {
    body = rows.map((row) => {
      const open = onRowClick ? () => onRowClick(row.original) : undefined;
      return (
        <TableRow
          key={row.id}
          selected={row.getIsSelected()}
          tabIndex={open ? 0 : undefined}
          onClick={open ? (e) => !fromControl(e) && open() : undefined}
          onKeyDown={
            open
              ? (e) => {
                  if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
                  e.preventDefault();
                  open();
                }
              : undefined
          }
          // rows don't draw outlines in every engine: the inset ring backs up the focus outline
          className={open ? 'outline-none focus-visible:glass-focus focus-visible:shadow-[inset_0_0_0_2px_var(--g-focus)]' : undefined}
        >
          {row.getVisibleCells().map((cell) => (
            <TableCell key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</TableCell>
          ))}
        </TableRow>
      );
    });
  } else {
    body = bodyRow(
      <Empty inline>
        <EmptyHeader>
          <EmptyTitle>{emptyText}</EmptyTitle>
          {filtered ? <EmptyDescription>Clear the filters to see everything.</EmptyDescription> : null}
        </EmptyHeader>
      </Empty>,
    );
  }
  return (
    <div data-slot="data-table" aria-busy={loading || undefined} className={cn('flex w-full flex-col gap-3', className)}>
      {searchColumn || filters?.length || toolbarEnd ? (
        <DataTableToolbar table={table} searchColumn={searchColumn} searchPlaceholder={searchPlaceholder} filters={filters} toolbarEnd={toolbarEnd} />
      ) : null}
      <span role="status" className="sr-only">
        {loading ? loadingLabel : ''}
      </span>
      <Table stickyHeader={stickyHeader}>
        <TableCaption hidden={!showCaption}>{caption}</TableCaption>
        <TableHeader>
          {table.getHeaderGroups().map((hg) => (
            <TableRow key={hg.id}>
              {hg.headers.map((h) => (
                <TableHead key={h.id} aria-sort={h.column.getIsSorted() === 'asc' ? 'ascending' : h.column.getIsSorted() === 'desc' ? 'descending' : undefined} className={h.id === '__select' ? 'w-10' : undefined}>
                  {h.isPlaceholder ? null : flexRender(h.column.columnDef.header, h.getContext())}
                </TableHead>
              ))}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>{body}</TableBody>
      </Table>
      {!loading && !failed && (table.getPageCount() > 1 || selectable) ? <DataTablePagination table={table} /> : null}
    </div>
  );
}

export { DataTable };
export type { ColumnDef };
