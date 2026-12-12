import { useMemo, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { Download, Laptop, MoreHorizontal, Plus, RotateCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { Combobox, ComboboxContent, ComboboxInput, ComboboxItem } from '@/components/ui/combobox';
import { DataTable, DataTableColumnHeader, type ColumnDef } from '@/components/ui/data-table';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { Page, PageBody, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/skeleton';
import { Stat } from '@/components/ui/stat';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Muted, Small } from '@/components/ui/typography';
import { SetupLink, setupHrefFor } from '@/modules/connections/public';
import type { Computer, ComputeKind, ComputeSource, LifecycleAction, ListFilter, MachineRole } from './api';
import { AddMacDialog } from './add-mac';
import { ConfirmActionDialog } from './confirm';
import { KIND_LABEL, ago, fmtBurn, statusTone, ttlLeft } from './format';
import { atLeast, useComputeAction, useComputeSummary, useComputers, useInstallOperator, useMyRole } from './hooks';
import { ImportSheet } from './import';
import { MakeComputerDialog } from './make';
import { AssignDialog, ResizeDialog } from './manage';
import { CanopyCard, useThisMac } from './host';

export type ComputeListSearch = { kind?: ComputeKind; add?: 'mac'; role?: MachineRole; make?: 1; import?: 1; tag?: string; assigned?: string };

const FILTERS: { value: 'all' | ComputeKind; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'miosa_computer', label: 'Cloud computers' },
  { value: 'miosa_sandbox', label: 'Cloud sandboxes' },
  { value: 'own_machine', label: 'Macs' },
];

const ACTION_LABEL: Record<string, string> = { start: 'Start', stop: 'Stop', restart: 'Restart', pause: 'Pause', resume: 'Resume', extend: 'Extend' };

/** The FounderOS Compute source line (§3.1): Live, Fake, Not set up plus Set up, or Error with the reason. */
export function SourceLine({ source, onRetry }: { source: ComputeSource | undefined; onRetry?: () => void }) {
  if (!source) return null;
  const read = ago(source.read_at);
  return (
    <div data-testid="compute-source" data-depends="miosa" className="flex flex-wrap items-center gap-2">
      <Small>FounderOS Compute</Small>
      {source.state === 'live' ? (
        <Badge tone="ok" live>
          Live
        </Badge>
      ) : source.state === 'fake' ? (
        <Badge tone="warn" variant="outline">
          Fake
        </Badge>
      ) : source.state === 'not_set_up' ? (
        <>
          <Badge variant="outline">Not set up</Badge>
          <SetupLink slug="miosa" hint="Cloud computers and sandboxes need FounderOS Compute. Macs work without it." />
        </>
      ) : (
        <Badge tone="err">Error</Badge>
      )}
      {read && source.state !== 'not_set_up' ? (
        <Tooltip>
          <TooltipTrigger render={<span />}>
            <Small>Read {read} ago</Small>
          </TooltipTrigger>
          <TooltipContent>The registry matches FounderOS Compute within one poll.</TooltipContent>
        </Tooltip>
      ) : null}
      {source.state === 'error' && source.error ? (
        <ErrorLine
          align="start"
          action={
            onRetry ? (
              <Button size="sm" variant="ghost" onClick={onRetry}>
                <RotateCw /> Retry
              </Button>
            ) : undefined
          }
        >
          FounderOS Compute didn't answer: {source.error.message}
          {read ? ` Rows from the last good read stay, marked Last read ${read} ago.` : ''}
        </ErrorLine>
      ) : null}
    </div>
  );
}

function Explain({ children, why }: { children: React.ReactNode; why: string }) {
  return (
    <HoverCard>
      <HoverCardTrigger render={<div />}>{children}</HoverCardTrigger>
      <HoverCardContent className="max-w-xs">
        <Muted>{why}</Muted>
      </HoverCardContent>
    </HoverCard>
  );
}

function SummaryStats() {
  const q = useComputeSummary();
  const s = q.data;
  const cloud = s?.source.state === 'not_set_up' ? 'unconfigured' : q.isError ? 'error' : q.isLoading ? 'loading' : 'ready';
  const setup = setupHrefFor('miosa');
  const burn = s && s.burn_cents_per_hour !== null ? fmtBurn(s.burn_cents_per_hour) : null;
  return (
    <div className="grid grid-cols-2 gap-4 md:grid-cols-4" data-testid="compute-summary" data-region="compute.summary">
      <div data-depends="miosa">
        <Explain why="Cloud computers and sandboxes FounderOS Compute reports as running, from the registry's last read.">
          <Stat label="Running" value={s ? s.running : null} source="from FounderOS Compute" state={cloud} setupHref={setup} variant="card" />
        </Explain>
      </div>
      <div data-depends="miosa">
        <Explain why="The sum of the known rates of running cloud machines. Machines that report no rate aren't guessed; they're counted below it.">
          <Stat
            label="Burn now"
            value={burn}
            source={s && s.unknown_rate_count > 0 ? `Rate not given for ${s.unknown_rate_count}` : 'from FounderOS Compute rates'}
            state={cloud}
            setupHref={setup}
            variant="card"
          />
        </Explain>
      </div>
      <div data-depends="miosa">
        <Explain why="Paused cloud machines: they keep disk and memory and bill a small storage rate.">
          <Stat label="Asleep" value={s ? s.asleep : null} source="from FounderOS Compute" state={cloud} setupHref={setup} variant="card" />
        </Explain>
      </div>
      <Explain why="Macs whose watcher sent a heartbeat in the last 45 seconds.">
        <Stat
          label="Macs online"
          value={s ? `${s.macs_online} of ${s.macs_total}` : null}
          source="from heartbeats"
          state={q.isError ? 'error' : q.isLoading ? 'loading' : 'ready'}
          variant="card"
        />
      </Explain>
    </div>
  );
}

type RowAction = LifecycleAction | 'delete' | 'assign' | 'terminal' | 'editor';

function RowMenu({ c, onAction, canIde }: { c: Computer; onAction: (a: RowAction) => void; canIde: boolean }) {
  const allowed = Object.fromEntries(c.actions_allowed.map((a) => [a.action, a]));
  // W13-37: Terminal and Editor on cloud machines, manager and up; they need it running.
  const ide = canIde && c.kind !== 'own_machine' && c.status !== 'gone';
  const ideOff = c.status !== 'running' ? `${c.name} is ${c.status_text.toLowerCase()}. Start it first.` : undefined;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label={`Actions for ${c.name}`} />}>
        <MoreHorizontal />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem render={<Link to="/compute/$computerId" params={{ computerId: c.id }} />}>Open</DropdownMenuItem>
        {ide ? (
          <>
            <DropdownMenuItem disabled={Boolean(ideOff)} disabledReason={ideOff} onClick={() => onAction('terminal')} data-testid="compute-action-terminal">
              Terminal
            </DropdownMenuItem>
            <DropdownMenuItem disabled={Boolean(ideOff)} disabledReason={ideOff} onClick={() => onAction('editor')} data-testid="compute-action-editor">
              Editor
            </DropdownMenuItem>
          </>
        ) : null}
        {(['start', 'stop', 'restart', 'pause', 'resume', 'extend'] as const).map((a) => (
          <DropdownMenuItem
            key={a}
            disabled={!allowed[a]?.allowed}
            disabledReason={allowed[a]?.reason ?? undefined}
            onClick={() => onAction(a)}
            data-testid={`compute-action-${a}`}
          >
            {ACTION_LABEL[a]}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!allowed.resize?.allowed} disabledReason={allowed.resize?.reason ?? undefined} onClick={() => onAction('resize')} data-testid="compute-action-resize">
          Resize
        </DropdownMenuItem>
        <DropdownMenuItem disabled={c.status === 'gone'} disabledReason={c.status === 'gone' ? 'It was deleted.' : undefined} onClick={() => onAction('assign')} data-testid="compute-action-assign">
          Assign
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!allowed.delete?.allowed} disabledReason={allowed.delete?.reason ?? undefined} onClick={() => onAction('delete')} data-testid="compute-action-delete">
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function rateCell(c: Computer, notSetUp: boolean) {
  if (c.kind === 'own_machine') return <Muted>{c.rate.text}</Muted>;
  return <span data-depends="miosa">{notSetUp ? <Muted>Not set up</Muted> : c.rate.cents_per_hour === null ? <Muted>Rate not given</Muted> : c.rate.text}</span>;
}

function StatusBadge({ c }: { c: Computer }) {
  const tone = statusTone(c.status);
  const detail = [c.provider_status ? `Reported as ${c.provider_status}` : null, c.status_reason].filter(Boolean).join('. ');
  const badge = (
    <Badge tone={tone} variant={tone === 'neutral' ? 'outline' : 'default'} live={c.status === 'running'} dot={c.status !== 'running' && tone !== 'neutral'} data-testid="compute-status">
      {c.status_text}
    </Badge>
  );
  if (!detail) return badge;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>{badge}</TooltipTrigger>
      <TooltipContent>{detail}</TooltipContent>
    </Tooltip>
  );
}

function timeCell(c: Computer) {
  if (c.kind === 'miosa_sandbox') return ttlLeft(c.ttl_expires_at) ?? <Muted>No time to live</Muted>;
  if (c.kind === 'own_machine') return ago(c.last_seen_at) ? `${ago(c.last_seen_at)} ago` : <Muted>Never</Muted>;
  return <Muted>Runs until stopped</Muted>;
}

/** The registry on the library data table (§3.1, P6): sortable, the status faceted, the row menu last. */
function ComputerTable({ items, notSetUp, onAction, canIde }: { items: Computer[]; notSetUp: boolean; onAction: (c: Computer, a: RowAction) => void; canIde: boolean }) {
  const columns = useMemo<ColumnDef<Computer, unknown>[]>(
    () => [
      {
        id: 'name',
        accessorKey: 'name',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Name" />,
        cell: ({ row }) => {
          const c = row.original;
          return (
            <span className="flex flex-wrap items-center gap-2" data-testid="compute-name">
              <Link to="/compute/$computerId" params={{ computerId: c.id }}>
                {c.name}
              </Link>
              {c.role === 'studio_worker' ? (
                <Badge size="xs" variant="outline">
                  Studio worker
                </Badge>
              ) : null}
              {c.superseded_by ? (
                <Badge size="xs" variant="outline" data-testid="compute-left-behind">
                  Old copy
                </Badge>
              ) : null}
            </span>
          );
        },
      },
      { id: 'kind', accessorFn: (c) => KIND_LABEL[c.kind], header: 'Kind' },
      {
        id: 'status',
        accessorFn: (c) => c.status_text,
        header: ({ column }) => <DataTableColumnHeader column={column} title="Status" />,
        cell: ({ row }) => <StatusBadge c={row.original} />,
        filterFn: (row, id, v: string[]) => !v?.length || v.includes(row.getValue(id)),
      },
      { id: 'size', accessorFn: (c) => c.size ?? '', header: 'Size', cell: ({ row }) => row.original.size ?? <Muted>Not reported</Muted> },
      { id: 'assigned', accessorFn: (c) => c.assigned?.label ?? 'No one', header: 'Assigned to', cell: ({ row }) => (row.original.assigned ? row.original.assigned.label : <Muted>No one</Muted>) },
      { id: 'rate', accessorFn: (c) => c.rate.cents_per_hour ?? -1, header: 'Rate', cell: ({ row }) => rateCell(row.original, notSetUp) },
      { id: 'time', header: 'Time left or last seen', enableSorting: false, cell: ({ row }) => timeCell(row.original) },
      {
        id: 'tags',
        header: 'Tags',
        enableSorting: false,
        cell: ({ row }) =>
          row.original.tags.length ? (
            <span className="flex flex-wrap gap-1">
              {row.original.tags.map((t) => (
                <Chip key={t} size="compact">
                  {t}
                </Chip>
              ))}
            </span>
          ) : null,
      },
      { id: 'actions', header: () => <span className="sr-only">Actions</span>, enableSorting: false, enableHiding: false, cell: ({ row }) => <RowMenu c={row.original} canIde={canIde} onAction={(a) => onAction(row.original, a)} /> },
    ],
    [notSetUp, onAction, canIde],
  );
  const statuses = [...new Set(items.map((c) => c.status_text))].map((s) => ({ value: s, label: s }));
  return (
    <div data-testid="compute-table">
      <DataTable
        caption="Every machine this workspace can put work on"
        columns={columns}
        data={items}
        getRowId={(c) => c.id}
        filters={statuses.length > 1 ? [{ column: 'status', title: 'Status', options: statuses }] : undefined}
        pageSize={50}
        emptyText="No machine matches the filters"
      />
    </div>
  );
}

function filterOf(search: ComputeListSearch): ListFilter {
  const f: ListFilter = {};
  if (search.kind) f.kind = search.kind;
  if (search.tag) f.tag = search.tag;
  if (search.assigned) {
    const [k, id] = search.assigned.split(':');
    f.assigned_kind = k as ListFilter['assigned_kind'];
    if (id) f.assigned_id = id;
  }
  return f;
}

/** The tag chips and the assigned-to filter (§3.1, P6). */
function Filters({ items, search, onSearch }: { items: Computer[]; search: ComputeListSearch; onSearch: (s: ComputeListSearch) => void }) {
  const tags = [...new Set(items.flatMap((c) => c.tags))].sort();
  if (search.tag && !tags.includes(search.tag)) tags.push(search.tag);
  const who = new Map<string, string>([['none:', 'No one']]);
  for (const c of items) if (c.assigned) who.set(`${c.assigned.kind}:${c.assigned.id ?? ''}`, c.assigned.label);
  if (search.assigned && !who.has(search.assigned)) who.set(search.assigned, 'Assigned');
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="compute-filters">
      {tags.map((t) => (
        <Chip key={t} size="compact" pressed={search.tag === t} onPressedChange={(on) => onSearch({ ...search, tag: on ? t : undefined })} data-testid="compute-tag-chip">
          {t}
        </Chip>
      ))}
      <Combobox
        items={['all', ...who.keys()]}
        value={search.assigned ?? 'all'}
        itemToStringLabel={(v: string) => (v === 'all' ? 'Anyone' : (who.get(v) ?? v))}
        onValueChange={(v) => onSearch({ ...search, assigned: !v || v === 'all' ? undefined : String(v) })}
      >
        <ComboboxInput size="sm" placeholder="Assigned to anyone" aria-label="Assigned to" className="w-48" />
        <ComboboxContent>
          {(v: string) => (
            <ComboboxItem key={v} value={v}>
              {v === 'all' ? 'Anyone' : who.get(v)}
            </ComboboxItem>
          )}
        </ComboboxContent>
      </Combobox>
    </div>
  );
}

/** /compute (M06 §3.1): summary, source line, filters, the registry table, row actions behind the 412, Make, Import. */
export function ComputeListScreen({ search, onSearch }: { search: ComputeListSearch; onSearch: (s: ComputeListSearch) => void }) {
  const navigate = useNavigate();
  const list = useComputers(filterOf(search));
  const all = useComputers({});
  const actions = useComputeAction();
  const role = useMyRole();
  const [resizing, setResizing] = useState<Computer | null>(null);
  const [assigning, setAssigning] = useState<Computer | null>(null);
  const source = list.data?.source;
  const notSetUp = source?.state === 'not_set_up';
  const items = list.data?.items ?? [];
  const sorted = [...items.filter((c) => c.kind !== 'own_machine'), ...items.filter((c) => c.kind === 'own_machine')];
  const sandboxError = source?.sandbox_error;
  const canMake = atLeast(role, 'admin');
  const thisMac = useThisMac();
  // W01-SEC-12c: only the install operator (an owner here) imports; anyone else sees no Import at all.
  const operator = useInstallOperator();
  const canImport = operator && atLeast(role, 'owner');
  const makeButton = notSetUp ? (
    <SetupLink slug="miosa" hint="Making cloud computers needs FounderOS Compute." />
  ) : (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>
        <Button variant="outline" disabled={!canMake} onClick={() => onSearch({ ...search, make: 1 })} data-testid="compute-make">
          <Plus /> Make a computer
        </Button>
      </TooltipTrigger>
      {!canMake ? <TooltipContent>Admins and owners make computers.</TooltipContent> : null}
    </Tooltip>
  );
  const onAction = (c: Computer, a: RowAction) => {
    if (a === 'terminal' || a === 'editor') void navigate({ href: `/compute/${encodeURIComponent(c.id)}?tab=${a}` });
    else if (a === 'resize') setResizing(c);
    else if (a === 'assign') setAssigning(c);
    else void actions.ask(c.id, a, a === 'extend' ? 14400 : undefined);
  };
  return (
    <Page data-module="compute">
      <PageHeader
        title="Compute"
        caption="Every machine this workspace can put work on: cloud computers, cloud sandboxes and your Macs."
        actions={
          <>
            {thisMac ? (
              <Button variant="ghost" render={<Link to="/compute/this-mac" />} data-testid="compute-this-mac">
                <Laptop /> This Mac
              </Button>
            ) : null}
            {canImport && !notSetUp ? (
              <Button variant="ghost" onClick={() => onSearch({ ...search, import: 1 })} data-testid="compute-import">
                <Download /> Import
              </Button>
            ) : null}
            {makeButton}
            <Button onClick={() => onSearch({ ...search, add: 'mac' })} data-testid="compute-add-mac">
              <Plus /> Add a Mac
            </Button>
          </>
        }
      />
      <PageBody>
        <SummaryStats />
        <SourceLine source={source} onRetry={() => void list.refetch()} />
        <div className="flex flex-wrap items-center gap-3" data-region="compute.filters">
          <ToggleGroup
            aria-label="Filter by kind"
            value={[search.kind ?? 'all']}
            onValueChange={(v: unknown[]) => {
              const next = (v[0] as string | undefined) ?? 'all';
              onSearch({ ...search, kind: next === 'all' ? undefined : (next as ComputeKind) });
            }}
          >
            {FILTERS.map((f) => (
              <ToggleGroupItem key={f.value} value={f.value}>
                {f.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <Filters items={all.data?.items ?? items} search={search} onSearch={onSearch} />
        </div>
        {/* display: contents keeps the grid as it was; a later mount inside it doesn't replay PageBody's arrival (W03-05). */}
        <div className="contents">
          {actions.error ? (
            <ErrorLine live align="start" data-testid="compute-action-error">
              {actions.error}
            </ErrorLine>
          ) : null}
        </div>
        <Card data-region="compute.list">
          {list.isLoading ? (
            <div className="flex flex-col gap-3" data-testid="compute-loading">
              <Skeleton shape="input" />
              <Skeleton shape="input" />
              <Skeleton shape="input" />
            </div>
          ) : list.isError ? (
            <ErrorLine
              align="start"
              action={
                <Button size="sm" variant="ghost" onClick={() => void list.refetch()}>
                  <RotateCw /> Retry
                </Button>
              }
            >
              {list.error.message}
            </ErrorLine>
          ) : items.length === 0 && !search.tag && !search.assigned ? (
            <Empty data-testid="compute-empty">
              <EmptyHeader>
                <EmptyTitle>No computers yet</EmptyTitle>
                <EmptyDescription>A new one shows here as soon as it's made.</EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button onClick={() => onSearch({ ...search, add: 'mac' })}>
                  <Plus /> Add a Mac
                </Button>
                {makeButton}
              </EmptyContent>
            </Empty>
          ) : (
            <div className="flex flex-col gap-4">
              {sandboxError ? (
                <ErrorLine align="start" data-testid="compute-partial">
                  FounderOS Compute didn't list sandboxes: {sandboxError.message}
                </ErrorLine>
              ) : null}
              <ComputerTable items={sorted} notSetUp={notSetUp} onAction={onAction} canIde={atLeast(role, 'manager')} />
            </div>
          )}
        </Card>
        {/* W13: the Canopy card shows only in local operator mode; display: contents keeps the grid (W03-05). */}
        <div className="contents">{thisMac ? <CanopyCard owner={atLeast(role, 'owner')} /> : null}</div>
      </PageBody>
      <ConfirmActionDialog pending={actions.pending} onConfirm={actions.confirm} onDismiss={actions.dismiss} />
      <AddMacDialog open={search.add === 'mac'} defaultRole={search.role} onOpenChange={(o) => onSearch({ ...search, add: o ? 'mac' : undefined, role: o ? search.role : undefined })} />
      <MakeComputerDialog
        open={search.make === 1}
        onOpenChange={(o) => onSearch({ ...search, make: o ? 1 : undefined })}
        onMade={(c) => void navigate({ to: '/compute/$computerId', params: { computerId: c.id } })}
      />
      <ImportSheet open={search.import === 1 && canImport} onOpenChange={(o) => onSearch({ ...search, import: o ? 1 : undefined })} />
      <ResizeDialog c={resizing} onOpenChange={(o) => !o && setResizing(null)} onAsk={(size, allowRecreate) => resizing && void actions.ask(resizing.id, 'resize', undefined, { size, allowRecreate })} />
      <AssignDialog c={assigning} onOpenChange={(o) => !o && setAssigning(null)} />
    </Page>
  );
}
