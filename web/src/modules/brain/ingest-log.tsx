import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTable, DataTableColumnHeader, type ColumnDef } from '@/components/ui/data-table';
import { ErrorLine } from '@/components/ui/error-line';
import { Progress } from '@/components/ui/progress';
import { Small } from '@/components/ui/typography';
import { useSession } from '@/lib/session';
import { brainKeys, ingestsQuery, retryIngest, type Ingest } from './api';

/** While anything is sending, the log polls (the outcome also lands on the brain topic). */
export const INGEST_POLL_MS = 1500;

export function useIngests() {
  return useQuery({ ...ingestsQuery, refetchInterval: (q) => (q.state.data?.items.some((i) => i.status === 'sending') ? INGEST_POLL_MS : false) });
}

const KIND: Record<Ingest['kind'], string> = { text: 'Text', file: 'File', url: 'Website' };

/** "3 min ago" from an ISO time, honest about the clock it was given. */
export function agoWords(iso: string | null, now = Date.now()): string {
  if (!iso) return '';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (Number.isNaN(s)) return '';
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

export function IngestStatus({ row, onRetry, retrying }: { row: Ingest; onRetry?: () => void; retrying?: boolean }) {
  if (row.status === 'sending') {
    return (
      <span className="flex min-w-32 flex-col gap-1">
        <Badge tone="accent" variant="outline" dot>
          Sending
        </Badge>
        <Progress value={null} size="sm" label="Sending to the brain" />
      </span>
    );
  }
  if (row.status === 'indexed') {
    return (
      <Badge tone="ok" dot>
        Indexed
      </Badge>
    );
  }
  return (
    <span className="flex min-w-0 flex-col gap-1">
      <span className="flex items-center gap-2">
        <Badge tone="err">Failed</Badge>
        {onRetry ? (
          <Button size="sm" variant="ghost" busy={retrying} onClick={onRetry} aria-label={`Retry ${row.title}`}>
            <RotateCw /> Retry
          </Button>
        ) : null}
      </span>
      {row.error_message ? <Small className="max-w-72 whitespace-normal text-g-err">{row.error_message}</Small> : null}
    </span>
  );
}

/** The ingest log (M07 §3.3): kind, title, source, status with the real error, by, when; Retry on failed. */
export function IngestLog() {
  const qc = useQueryClient();
  const q = useIngests();
  const me = useSession().data?.user.id;
  const [retryError, setRetryError] = React.useState<string | null>(null);
  const retry = useMutation({
    mutationFn: (id: string) => retryIngest(id),
    onMutate: () => setRetryError(null),
    onError: (e) => setRetryError(e instanceof Error ? e.message : 'Retry failed.'),
    onSettled: () => void qc.invalidateQueries({ queryKey: brainKeys.ingests }),
  });
  const columns: ColumnDef<Ingest, unknown>[] = [
    { accessorKey: 'kind', header: 'Kind', cell: ({ row }) => KIND[row.original.kind] },
    { accessorKey: 'title', header: ({ column }) => <DataTableColumnHeader column={column} title="Title" />, cell: ({ row }) => <span className="font-medium">{row.original.title}</span> },
    {
      id: 'source',
      header: 'Source',
      cell: ({ row }) => {
        const r = row.original;
        return <span className="block max-w-56 truncate">{r.source_url ?? r.filename ?? 'Pasted text'}</span>;
      },
    },
    {
      accessorKey: 'status',
      header: 'Status',
      cell: ({ row }) => (
        <IngestStatus row={row.original} retrying={retry.isPending && retry.variables === row.original.id} onRetry={row.original.status === 'failed' ? () => retry.mutate(row.original.id) : undefined} />
      ),
    },
    { id: 'by', header: 'By', cell: ({ row }) => (row.original.created_by && row.original.created_by === me ? 'You' : row.original.created_by ? 'A teammate' : 'An agent') },
    { accessorKey: 'created_at', header: ({ column }) => <DataTableColumnHeader column={column} title="When" />, cell: ({ row }) => agoWords(row.original.created_at) },
  ];
  if (q.isError) return <ErrorLine align="start">{q.error instanceof Error ? q.error.message : 'The ingest log could not load.'}</ErrorLine>;
  return (
    <div className="flex flex-col gap-2" data-testid="brain-ingest-log">
      {retryError ? <ErrorLine align="start">{retryError}</ErrorLine> : null}
      <DataTable columns={columns} data={q.data?.items ?? []} caption="Ingest log" getRowId={(r) => r.id} pageSize={10} emptyText={q.isPending ? 'Loading the log' : 'Nothing added yet.'} />
    </div>
  );
}
