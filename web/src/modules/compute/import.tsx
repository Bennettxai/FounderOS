import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { SetupLink } from '@/modules/connections/public';
import { computeKeys, runImport } from './api';
import { KIND_LABEL } from './format';
import { useImportable } from './hooks';

/**
 * Import from the account (M06 §3.5, owner): cloud machines on the install's
 * account that no workspace has tagged. Importing tags each one for this
 * workspace and registers it.
 */
export function ImportSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const q = useImportable(open);
  const [picked, setPicked] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const items = q.data?.items ?? [];
  const notSetUp = q.error && 'status' in q.error && (q.error as { status: number }).status === 503;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent data-testid="import-sheet">
        <SheetHeader>
          <SheetTitle>Import from the account</SheetTitle>
          <SheetDescription>Cloud computers and sandboxes on this FounderOS install's account that no workspace has claimed yet.</SheetDescription>
        </SheetHeader>
        <SheetBody>
          {q.isLoading ? (
            <Skeleton shape="input" />
          ) : notSetUp ? (
            <div className="flex flex-wrap items-center gap-2" data-testid="import-not-configured">
              <Badge variant="outline">Not set up</Badge>
              <SetupLink slug="miosa" />
            </div>
          ) : q.isError ? (
            <ErrorLine align="start">{q.error.message}</ErrorLine>
          ) : items.length === 0 ? (
            <Empty data-testid="import-empty">
              <EmptyHeader>
                <EmptyTitle>Nothing to import</EmptyTitle>
                <EmptyDescription>Every machine on the account already belongs to a workspace.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <Table data-testid="import-table">
              <TableHeader>
                <TableRow>
                  <TableHead>
                    <span className="sr-only">Pick</span>
                  </TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Kind</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Size</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((it) => (
                  <TableRow key={it.provider_id} data-testid="import-row">
                    <TableCell>
                      <Checkbox
                        aria-label={`Import ${it.name}`}
                        checked={picked.includes(it.provider_id)}
                        onCheckedChange={(v) => setPicked((p) => (v ? [...p, it.provider_id] : p.filter((x) => x !== it.provider_id)))}
                      />
                    </TableCell>
                    <TableCell>{it.name}</TableCell>
                    <TableCell>{KIND_LABEL[it.kind]}</TableCell>
                    <TableCell>{it.status_text}</TableCell>
                    <TableCell>{it.size || 'Not reported'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {err ? <ErrorLine live>{err}</ErrorLine> : null}
        </SheetBody>
        <SheetFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button
            disabled={!picked.length || busy}
            data-testid="import-submit"
            onClick={async () => {
              setBusy(true);
              setErr(null);
              try {
                await runImport(picked);
                setPicked([]);
                await qc.invalidateQueries({ queryKey: computeKeys.all });
                onOpenChange(false);
              } catch (e) {
                setErr(e instanceof Error ? e.message : 'Importing failed.');
              } finally {
                setBusy(false);
              }
            }}
          >
            Import {picked.length || ''}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
