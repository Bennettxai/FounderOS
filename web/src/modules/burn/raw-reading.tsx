import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CodeBlock } from '@/components/ui/code-block';
import { DataTable } from '@/components/ui/data-table';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { Input } from '@/components/ui/input';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Muted, Small } from '@/components/ui/typography';
import { burnKeys, mintReporter, rawQuery, revokeReporter, sourcesQuery, type BurnRow, type BurnSources } from './api';
import { readAgo } from './model';

/**
 * Raw reading (W04 §3.4): the per-day table behind the burn for the last 35
 * days, and Sources checked: this Mac's folders (found or not, never their
 * paths), every machine with its last read and a stale badge after an hour,
 * and the reporter tokens (owner and admin; a new token is shown once).
 */

const n = (v: number | null) => (v === null ? 'Not split' : v.toLocaleString('en-US'));

const columns: ColumnDef<BurnRow, unknown>[] = [
  { id: 'machine', accessorKey: 'machine', header: 'Machine' },
  {
    id: 'plan',
    accessorKey: 'plan',
    header: 'Plan',
    cell: ({ row }) => (row.original.plan === 'codex' ? 'Codex' : 'Claude Code'),
  },
  { id: 'day', accessorKey: 'day', header: 'Day' },
  {
    id: 'model',
    accessorKey: 'model',
    header: 'Model',
    cell: ({ row }) => row.original.model || <Muted>Day total</Muted>,
  },
  { id: 'lane', accessorKey: 'lane', header: 'Lane' },
  { id: 'input', header: 'Input', cell: ({ row }) => n(row.original.input) },
  { id: 'output', header: 'Output', cell: ({ row }) => n(row.original.output) },
  {
    id: 'cache_write',
    header: 'Cache writes',
    cell: ({ row }) => n(row.original.cache_write),
  },
  {
    id: 'cache_read',
    header: 'Cache reads',
    cell: ({ row }) => (row.original.cache_read === null ? <Muted>Not read</Muted> : row.original.cache_read.toLocaleString('en-US')),
  },
  {
    id: 'burn',
    header: 'Burn',
    cell: ({ row }) => row.original.burn.toLocaleString('en-US'),
  },
];

function Rows() {
  const q = useQuery(rawQuery);
  return (
    <div data-testid="burn-raw-rows">
      <DataTable
        caption="Per-day burn, last 35 days"
        columns={columns}
        data={q.data?.rows ?? []}
        loading={q.isLoading}
        error={q.isError ? q.error.message : undefined}
        onRetry={() => void q.refetch()}
        emptyText="No rows yet. They appear once this Mac's transcripts are read or another machine pushes."
        pageSize={25}
      />
    </div>
  );
}

const FOLDER: Record<string, string> = {
  found: 'Found',
  not_found: 'Not found',
  not_read: 'Not read yet',
  off: 'Off',
};

function Local({ l }: { l: BurnSources['local'] }) {
  if (!l.enabled) {
    return (
      <Item variant="outline" data-testid="burn-source-local">
        <ItemContent>
          <ItemTitle>This Mac</ItemTitle>
          <ItemDescription>{l.reason}</ItemDescription>
        </ItemContent>
        <Badge variant="outline">Not read here</Badge>
      </Item>
    );
  }
  return (
    <ItemGroup divided data-testid="burn-source-local">
      {(
        [
          ['claude', 'Claude Code transcripts', l.claude, l.claude_files],
          ['codex', 'Codex sessions', l.codex, l.codex_files],
        ] as const
      ).map(([id, title, state, files]) => (
        <Item key={id} data-source={id} data-state={state}>
          <ItemContent>
            <ItemTitle>{title}</ItemTitle>
            <ItemDescription>
              {state === 'found' ? `${files} ${files === 1 ? 'file' : 'files'} read. ${readAgo(l.read_at)}` : state === 'not_found' ? "The folder isn't on this Mac." : 'Reading.'}
            </ItemDescription>
          </ItemContent>
          <Badge tone={state === 'found' ? 'ok' : undefined} variant={state === 'found' ? undefined : 'outline'}>
            {FOLDER[state] ?? state}
          </Badge>
        </Item>
      ))}
      <Item>
        <ItemContent>
          <ItemTitle>Last line understood</ItemTitle>
          <ItemDescription>
            {l.last_line_understood ?? 'None yet'}
            {l.unknown_lines ? `. ${l.unknown_lines.toLocaleString('en-US')} ${l.unknown_lines === 1 ? 'line' : 'lines'} not understood (skipped, never guessed).` : ''}
          </ItemDescription>
        </ItemContent>
      </Item>
    </ItemGroup>
  );
}

function MintDialog({ open, onOpenChange, disabled }: { open: boolean; onOpenChange: (o: boolean) => void; disabled?: boolean }) {
  const qc = useQueryClient();
  const [name, setName] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const [token, setToken] = React.useState<string | null>(null);
  const close = (o: boolean) => {
    if (!o) {
      setToken(null);
      setName('');
      setErr(null);
    }
    onOpenChange(o);
  };
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await mintReporter(name.trim());
      setToken(r.token);
      await qc.invalidateQueries({ queryKey: burnKeys.sources });
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'The token could not be made.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent data-testid="burn-mint-dialog">
        <DialogHeader>
          <DialogTitle>New reporter token</DialogTitle>
          <DialogDescription>For fos-usage-push on another Mac. It sends token counts only, never transcript text or paths.</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          {token ? (
            <>
              <Small>Copy it now. It is shown once and can't be read again.</Small>
              <div data-testid="burn-token-once">
                <CodeBlock code={token} language="text" />
              </div>
              <Muted className="text-cap">
                On the other Mac: fos-usage-push init --api {window.location.origin} --machine {name.trim() || '<name>'}, then fos-usage-push install.
              </Muted>
            </>
          ) : (
            <>
              <Input aria-label="Machine name" placeholder="mac-mini" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} disabled={disabled} />
              {err ? <ErrorLine align="start">{err}</ErrorLine> : null}
            </>
          )}
        </DialogBody>
        <DialogFooter>
          {token ? (
            <Button onClick={() => close(false)}>Done</Button>
          ) : (
            <Button busy={busy} disabled={!name.trim() || disabled} onClick={() => void submit()} data-testid="burn-mint-submit">
              Make the token
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Sources() {
  const q = useQuery(sourcesQuery);
  const qc = useQueryClient();
  const [minting, setMinting] = React.useState(false);
  const [revoking, setRevoking] = React.useState<string | null>(null);
  if (q.isLoading) return <Muted>Checking sources.</Muted>;
  if (q.isError || !q.data) return <ErrorLine align="start">{q.error?.message ?? 'Sources could not load.'}</ErrorLine>;
  const s = q.data;
  return (
    <div className="flex flex-col gap-5" data-testid="burn-sources">
      <section className="flex flex-col gap-2">
        <Small>This Mac</Small>
        <Local l={s.local} />
      </section>
      <section className="flex flex-col gap-2">
        <Small>Machines</Small>
        {s.machines.length ? (
          <ItemGroup divided data-testid="burn-machines">
            {s.machines.map((m) => (
              <Item key={m.id} data-machine={m.name} data-stale={m.stale || undefined}>
                <ItemContent>
                  <ItemTitle>{m.name}</ItemTitle>
                  <ItemDescription>
                    {m.source === 'local' ? 'Read here' : m.source === 'push' ? 'Pushes' : 'Imported from GladOS'}
                    {m.covered_from ? ` · since ${m.covered_from}` : ''}
                    {m.last_read_at ? ` · ${readAgo(m.last_read_at).replace(/\.$/, '').toLowerCase()}` : ''}
                  </ItemDescription>
                </ItemContent>
                {m.stale ? (
                  <Badge tone="warn" variant="outline" data-testid="burn-stale">
                    Stale
                  </Badge>
                ) : null}
                {m.last_error ? <Badge tone="err">{m.last_error}</Badge> : null}
              </Item>
            ))}
          </ItemGroup>
        ) : (
          <Muted>No machine has read, pushed or been imported yet.</Muted>
        )}
      </section>
      <section className="flex flex-col gap-2" data-testid="burn-reporters">
        <div className="flex items-center justify-between gap-2">
          <Small>Reporter tokens</Small>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setMinting(true)}
            disabled={s.reporters_state !== 'ready'}
            disabledReason={s.reporters_state !== 'ready' ? s.reporters_note : undefined}
            data-testid="burn-mint"
          >
            New token
          </Button>
        </div>
        {s.reporters_state !== 'ready' ? (
          <Empty
            kind="unconfigured"
            inline
            setupHref="/compute"
            setupLabel="Set up Compute"
            notConfiguredLabel="Not configured"
            data-testid="burn-reporters-not-configured"
          >
            <EmptyHeader>
              <EmptyDescription>{s.reporters_note}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : s.reporters.length ? (
          <ItemGroup divided>
            {s.reporters.map((r) => (
              <Item key={r.id} data-reporter={r.name}>
                <ItemContent>
                  <ItemTitle>{r.name}</ItemTitle>
                  <ItemDescription>
                    {r.last_push_at
                      ? `Last push ${readAgo(r.last_push_at)
                          .replace(/^Read /, '')
                          .replace(/\.$/, '')}`
                      : 'No push yet'}
                  </ItemDescription>
                </ItemContent>
                {r.stale ? (
                  <Badge tone="warn" variant="outline">
                    Stale
                  </Badge>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  busy={revoking === r.id}
                  onClick={() => {
                    setRevoking(r.id);
                    void revokeReporter(r.id)
                      .then(() => qc.invalidateQueries({ queryKey: burnKeys.sources }))
                      .finally(() => setRevoking(null));
                  }}
                >
                  Revoke
                </Button>
              </Item>
            ))}
          </ItemGroup>
        ) : (
          <Empty inline>
            <EmptyHeader>
              <EmptyTitle>No reporter tokens</EmptyTitle>
              <EmptyDescription>Make one for each Mac that should push its burn.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </section>
      <MintDialog open={minting} onOpenChange={setMinting} disabled={s.reporters_state !== 'ready'} />
    </div>
  );
}

/** The Raw reading sheet, open on ?raw=rows|sources. */
export function RawReadingSheet({ tab, onTab, onClose }: { tab: 'rows' | 'sources' | undefined; onTab: (t: 'rows' | 'sources') => void; onClose: () => void }) {
  return (
    <Sheet open={!!tab} onOpenChange={(o) => !o && onClose()}>
      <SheetContent size={880} data-testid="burn-raw-sheet">
        <SheetHeader>
          <SheetTitle>Raw reading</SheetTitle>
          <SheetDescription>Token counts only. Never transcript text, never a path.</SheetDescription>
        </SheetHeader>
        <SheetBody className="flex flex-col gap-4">
          <Tabs value={tab ?? 'rows'} onValueChange={(v) => onTab(v as 'rows' | 'sources')}>
            <TabsList activateOnFocus={false}>
              <TabsTrigger value="rows">Per day</TabsTrigger>
              <TabsTrigger value="sources">Sources checked</TabsTrigger>
            </TabsList>
          </Tabs>
          {tab === 'sources' ? <Sources /> : <Rows />}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
