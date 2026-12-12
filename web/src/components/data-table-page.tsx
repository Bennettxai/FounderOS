'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Trash2 } from 'lucide-react';
import { DataTable, type DataTableProps } from '@/components/ui/data-table';
import { Page, PageBody, PageHeader } from '@/components/ui/page';
import { Sheet, SheetBody, SheetContent, SheetFooter, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';

/**
 * Data table page block (SPEC §15.2.5): a page around a Data Table; clicking a
 * row, or Enter or Space on a focused row, opens a Sheet with its details and
 * an optional delete. Pass `loading` while rows are fetched and `error` (with
 * `onRetry`) when they fail, so the table never says "No rows match." for
 * data it doesn't have yet.
 */
export type DataTablePageProps<T> = Omit<DataTableProps<T>, 'onRowClick'> & {
  title: React.ReactNode;
  pageCaption?: React.ReactNode;
  actions?: React.ReactNode;
  rowTitle: (row: T) => string;
  rowDescription?: (row: T) => React.ReactNode;
  renderDetail: (row: T) => React.ReactNode;
  onDelete?: (row: T) => void | Promise<unknown>;
};

export function DataTablePage<T>({ title, pageCaption, actions, rowTitle, rowDescription, renderDetail, onDelete, ...table }: DataTablePageProps<T>) {
  const [row, setRow] = React.useState<T | null>(null);
  return (
    <Page>
      <PageHeader title={title} caption={pageCaption} actions={actions} />
      <PageBody>
        <DataTable {...table} onRowClick={setRow} />
      </PageBody>
      <Sheet open={row !== null} onOpenChange={(o) => !o && setRow(null)}>
        <SheetContent>
          {row ? (
            <>
              <SheetHeader>
                <SheetTitle>{rowTitle(row)}</SheetTitle>
                {rowDescription ? <SheetDescription>{rowDescription(row)}</SheetDescription> : null}
              </SheetHeader>
              <SheetBody>{renderDetail(row)}</SheetBody>
              {onDelete ? (
                <SheetFooter>
                  <AlertDialog tone="danger">
                    <AlertDialogTrigger render={<Button variant="ghost" className="text-g-err" />}>
                      <Trash2 className="size-4" /> Delete
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Delete “{rowTitle(row)}”?</AlertDialogTitle>
                        <AlertDialogDescription>This can&apos;t be undone.</AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel />
                        <AlertDialogAction
                          onAction={async () => {
                            await onDelete(row);
                            setRow(null);
                          }}
                        >
                          Delete
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </SheetFooter>
              ) : null}
            </>
          ) : null}
        </SheetContent>
      </Sheet>
    </Page>
  );
}
