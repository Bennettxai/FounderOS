import { useMemo, useState, useSyncExternalStore } from 'react';
import { Link, Outlet, useLocation, useNavigate } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Bar } from '@/components/ui/bar';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DataTable, DataTableColumnHeader, type ColumnDef } from '@/components/ui/data-table';
import { LineChart } from '@/components/ui/line-chart';
import { ShareBar } from '@/components/ui/share-bar';
import { Sheet, SheetContent, SheetHeader, SheetPanel, SheetTitle } from '@/components/ui/sheet';
import { Sparkline } from '@/components/ui/sparkline';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Muted, Small } from '@/components/ui/typography';
import type { BreakdownRow, Dim, Filters, UsageEvent } from './api';
import { DIM_LABEL, KIND_LABEL, bucketLabel, dollars, fmtCents, fmtDollars, fmtMoney } from './format';
import { ViewStates } from './frame';
import { useBreakdown, useEvents, viewState, type UsageSearch } from './hooks';
import { OverTime, TopSpenders } from './overview';

export const SPEND_DIMS = ['agent', 'computer', 'module', 'person', 'kind'] as const;
export type SpendDim = (typeof SPEND_DIMS)[number];

/** A drilldown dimension: the table's five plus provider and model (LLM rows). */
export function isDim(d: string): d is Dim {
  return (SPEND_DIMS as readonly string[]).includes(d) || d === 'provider' || d === 'model';
}
export type SpendSearch = UsageSearch & { by?: SpendDim; f?: string };

/** A null key travels in the URL as "~" (the "No agent" row). */
export const keyParam = (k: string | null | undefined) => k ?? '~';
export const keyValue = (k: string) => (k === '~' ? '' : k);

/** The parent drills of a nested drill, "agent:<id>,kind:llm". */
export function parseTrail(f: string | undefined): { by: Dim; key: string }[] {
  if (!f) return [];
  return f
    .split(',')
    .map((p) => p.split(':'))
    .filter(([d, k]) => isDim(d) && k !== undefined)
    .map(([d, k]) => ({ by: d as Dim, key: k }));
}

const SUB: Record<Dim, Dim[]> = {
  agent: ['kind', 'computer'],
  computer: ['kind'],
  module: ['agent'],
  person: ['agent', 'kind'],
  kind: ['provider', 'model'],
  provider: ['model'],
  model: ['agent'],
};

function rowColumns(onOpen: (r: BreakdownRow) => void): ColumnDef<BreakdownRow, unknown>[] {
  return [
    {
      id: 'label',
      accessorKey: 'label',
      header: ({ column }) => <DataTableColumnHeader column={column} title="Name" />,
      cell: ({ row }) => (
        <button type="button" className="text-start underline-offset-[3px] hover:underline" onClick={() => onOpen(row.original)} data-testid="usage-row-open">
          {row.original.label}
          {row.original.deleted ? <span className="sr-only"> (deleted)</span> : null}
        </button>
      ),
    },
    {
      id: 'cost',
      accessorFn: (r) => r.known_cents,
      header: ({ column }) => <DataTableColumnHeader column={column} title="Cost" numeric />,
      cell: ({ row }) => <span className="tabular-nums">{fmtMoney(row.original)}</span>,
    },
    {
      id: 'share',
      accessorFn: (r) => r.share_pct ?? -1,
      header: 'Share',
      cell: ({ row }) =>
        row.original.share_pct === null ? (
          <Muted>Not reported</Muted>
        ) : (
          <Bar label={`${row.original.label} share`} value={row.original.share_pct} max={100} valueLabel={`${Math.round(row.original.share_pct)} %`} size="sm" />
        ),
    },
    {
      id: 'trend',
      header: 'Trend',
      enableSorting: false,
      cell: ({ row }) => <Sparkline label={`${row.original.label} per bucket`} values={row.original.daily.map((v) => dollars(v))} width={96} height={24} />,
    },
    {
      id: 'unknown',
      accessorFn: (r) => r.unknown_count,
      header: 'Not reported',
      cell: ({ row }) =>
        row.original.unknown_count ? (
          <Badge tone="warn" size="xs">
            {row.original.unknown_count}
          </Badge>
        ) : null,
    },
    {
      id: 'qty',
      header: 'Quantity',
      enableSorting: false,
      cell: ({ row }) => (row.original.quantity !== null && row.original.unit ? `${row.original.quantity} ${row.original.unit}` : <Muted>Mixed</Muted>),
    },
    {
      id: 'credits',
      accessorFn: (r) => r.credits ?? -1,
      header: 'Credits',
      cell: ({ row }) => (row.original.credits === null ? <Muted>None</Muted> : row.original.credits.toLocaleString()),
    },
  ];
}

/** /usage/spend (§3.2): one dimension's rows, each opening its drilldown. */
export function SpendScreen({ search, onSearch }: { search: SpendSearch; onSearch: (s: SpendSearch) => void }) {
  const by = search.by ?? 'agent';
  const q = useBreakdown(search, by);
  const navigate = useNavigate();
  const columns = useMemo(
    () => rowColumns((r) => void navigate({ to: '/usage/spend/$by/$key', params: { by, key: keyParam(r.key) }, search: (s) => ({ ...s, f: undefined }) })),
    [by, navigate],
  );
  const state = viewState(q);
  const drilling = useLocation({ select: (l) => /^\/usage\/spend\/[^/]+\/[^/]+/.test(l.pathname) });
  return (
    <div className="flex min-w-0 gap-4" data-testid="usage-spend">
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        {/* W04: moved here from Overview, above the table (W04 §3.4). While a drilldown is open it
            steps aside: the docked panel's frost beside the avatars' idle motion would re-blur every frame (CR24). */}
        {drilling ? null : (
          <div className="grid min-w-0 gap-4 lg:grid-cols-2" data-testid="usage-spend-top">
            <Card data-testid="usage-over-time">
              <Small>Over time</Small>
              <OverTime search={search} />
            </Card>
            <Card>
              <Small>Top spenders</Small>
              <TopSpenders search={search} />
            </Card>
          </div>
        )}
        <ToggleGroup aria-label="Split by" value={[by]} onValueChange={(v: unknown[]) => v[0] && onSearch({ ...search, by: v[0] as SpendDim })}>
          {SPEND_DIMS.map((d) => (
            <ToggleGroupItem key={d} value={d}>
              {DIM_LABEL[d]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <Card>
          {state !== 'ready' || !q.data ? (
            <ViewStates state={state} error={q.error} onRetry={() => void q.refetch()} />
          ) : q.data.rows.length === 0 ? (
            <ViewStates state="ready" empty />
          ) : (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-baseline gap-2">
                <Small>Total</Small>
                <span className="tabular-nums" data-testid="usage-spend-total">
                  {fmtMoney(q.data.total)}
                </span>
              </div>
              <DataTable caption={`Spend by ${DIM_LABEL[by].toLowerCase()}`} columns={columns} data={q.data.rows} getRowId={(r) => keyParam(r.key)} pageSize={50} />
            </div>
          )}
        </Card>
      </div>
      <Outlet />
    </div>
  );
}

function eventColumns(): ColumnDef<UsageEvent, unknown>[] {
  return [
    { id: 'at', accessorKey: 'at', header: 'Time', cell: ({ row }) => new Date(row.original.at).toLocaleString() },
    { id: 'kind', accessorKey: 'kind', header: 'Kind', cell: ({ row }) => KIND_LABEL[row.original.kind] ?? row.original.kind },
    { id: 'qty', header: 'Quantity', cell: ({ row }) => `${row.original.quantity} ${row.original.unit}` },
    { id: 'cost', header: 'Cost', cell: ({ row }) => (row.original.cost_cents === null ? <Muted>Not reported</Muted> : fmtCents(row.original.cost_cents)) },
    { id: 'ref', header: 'Provider ref', cell: ({ row }) => (row.original.provider_ref ? <code className="text-faint">{row.original.provider_ref}</code> : <Muted>None</Muted>) },
    {
      id: 'source',
      header: 'Source',
      cell: ({ row }) => {
        const e = row.original;
        const label = e.labels.computer ?? e.labels.agent ?? e.labels.module ?? e.labels.person ?? 'Open';
        return e.source_href ? <a href={e.source_href}>{label}</a> : <Muted>{label}</Muted>;
      },
    },
  ];
}

/**
 * The drilldown sheet (§3.2): the daily line, a sub-split per §3.2, the
 * events (paged), and Back for nested drills.
 */
export function DrillSheet({ by, keyId, search }: { by: Dim; keyId: string; search: SpendSearch }) {
  const navigate = useNavigate();
  const trail = parseTrail(search.f);
  const filters: Filters = Object.fromEntries([...trail, { by, key: keyId }].map((t) => [t.by, keyValue(t.key)]));
  const subs = SUB[by].filter((d) => !(d in filters));
  const [sub, setSub] = useState<Dim>(subs[0] ?? 'kind');
  const split = useBreakdown(search, sub, filters);
  const parent = useBreakdown(search, by, Object.fromEntries(trail.map((t) => [t.by, keyValue(t.key)])));
  const [cursor, setCursor] = useState<string | null>(null);
  const [cursors, setCursors] = useState<(string | null)[]>([]);
  const ev = useEvents(search, filters, cursor);
  const me = parent.data?.rows.find((r) => keyParam(r.key) === keyId);
  const label = me?.label ?? (keyId === '~' ? `No ${DIM_LABEL[by].toLowerCase()}` : DIM_LABEL[by]);
  const buckets = split.data?.rows.length
    ? split.data.rows[0].daily.map((_, i) => split.data!.rows.reduce<number | null>((a, r) => (r.daily[i] === null ? a : (a ?? 0) + (r.daily[i] ?? 0)), null))
    : [];
  const line = buckets.map((v, i) => ({ x: String(i + 1), cents: dollars(v) }));
  const back = () => {
    if (!trail.length) return void navigate({ to: '/usage/spend', search: (s) => ({ ...s, f: undefined }) });
    const last = trail[trail.length - 1];
    const rest = trail
      .slice(0, -1)
      .map((t) => `${t.by}:${t.key}`)
      .join(',');
    void navigate({ to: '/usage/spend/$by/$key', params: { by: last.by, key: last.key }, search: (s) => ({ ...s, f: rest || undefined }) });
  };
  const drill = (r: BreakdownRow) => {
    const f = [...trail, { by, key: keyId }].map((t) => `${t.by}:${t.key}`).join(',');
    void navigate({ to: '/usage/spend/$by/$key', params: { by: sub, key: keyParam(r.key) }, search: (s) => ({ ...s, f }) });
  };
  const columns = useMemo(() => eventColumns(), []);
  return (
    <DrillFrame title={`${DIM_LABEL[by]}: ${label}`} onClose={() => void navigate({ to: '/usage/spend', search: (s) => ({ ...s, f: undefined }) })}>
      <div className="flex flex-col gap-4 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={back} data-testid="usage-drill-back">
            <ArrowLeft /> Back
          </Button>
          {trail.length ? (
            <Muted data-testid="usage-drill-trail">
              {trail.map((t) => DIM_LABEL[t.by]).join(' / ')} / {DIM_LABEL[by]}
            </Muted>
          ) : null}
          <span className="ms-auto tabular-nums" data-testid="usage-drill-total">
            {me ? fmtMoney(me) : null}
          </span>
        </div>
        {line.length ? <LineChart label={`${label} per bucket`} data={line} x="x" series={[{ key: 'cents', label: 'Spend' }]} yFormat={fmtDollars} height={160} /> : null}
        {subs.length ? (
          <ToggleGroup aria-label="Split the drill by" value={[sub]} onValueChange={(v: unknown[]) => v[0] && setSub(v[0] as Dim)}>
            {subs.map((d) => (
              <ToggleGroupItem key={d} value={d}>
                By {DIM_LABEL[d].toLowerCase()}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        ) : null}
        {split.data?.rows.some((r) => r.known_cents > 0) ? (
          <ShareBar
            label={`${label} by ${DIM_LABEL[sub].toLowerCase()}`}
            segments={split.data.rows.filter((r) => r.known_cents > 0).map((r) => ({ id: keyParam(r.key), label: r.label, value: r.known_cents }))}
          />
        ) : null}
        {subs.length && split.data?.rows.length ? (
          <div className="flex flex-col gap-1" data-testid="usage-drill-split">
            {split.data.rows.map((r) => (
              <button
                key={keyParam(r.key)}
                type="button"
                className="flex justify-between gap-2 rounded-input px-2 py-1 text-start glass-row"
                onClick={() => drill(r)}
                data-testid="usage-drill-sub"
              >
                <span>{r.label}</span>
                <span className="tabular-nums">{fmtMoney(r)}</span>
              </button>
            ))}
          </div>
        ) : null}
        {ev.isLoading ? (
          <ViewStates state="loading" />
        ) : ev.isError ? (
          <ViewStates state="error" error={ev.error} onRetry={() => void ev.refetch()} />
        ) : (
          <div className="flex flex-col gap-2" data-testid="usage-drill-events">
            <DataTable caption={`Events for ${label}`} columns={columns} data={ev.data?.items ?? []} getRowId={(e) => e.id} pageSize={50} emptyText="No events in this period" />
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!cursors.length}
                onClick={() => {
                  const prev = cursors[cursors.length - 1] ?? null;
                  setCursors(cursors.slice(0, -1));
                  setCursor(prev);
                }}
              >
                Newer
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!ev.data?.next_cursor}
                onClick={() => {
                  setCursors([...cursors, cursor]);
                  setCursor(ev.data?.next_cursor ?? null);
                }}
              >
                Older
              </Button>
            </div>
          </div>
        )}
        <Link to="/usage/spend" search={(s) => ({ ...s, f: undefined })} className="sr-only">
          Close
        </Link>
      </div>
    </DrillFrame>
  );
}

/** Wide enough for the 640 px docked panel beside the list (the sidebar plus a usable list). */
const DOCK_QUERY = '(min-width: 1200px)';
const subscribeDock = (on: () => void) => {
  const m = window.matchMedia(DOCK_QUERY);
  m.addEventListener('change', on);
  return () => m.removeEventListener('change', on);
};

/**
 * The drilldown's frame: docked beside the list on wide windows, and a sheet over the
 * page below 1,200 px, where a 640 px panel in the page flow pushed it sideways (W03-17).
 */
function DrillFrame({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const docked = useSyncExternalStore(
    subscribeDock,
    () => window.matchMedia(DOCK_QUERY).matches,
    () => true,
  );
  if (docked) {
    return (
      <SheetPanel open onOpenChange={(o) => !o && onClose()} size="lg" title={title} data-testid="usage-drill">
        {children}
      </SheetPanel>
    );
  }
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" size={640} data-testid="usage-drill" className="overflow-y-auto">
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
        </SheetHeader>
        {children}
      </SheetContent>
    </Sheet>
  );
}

export { bucketLabel };
