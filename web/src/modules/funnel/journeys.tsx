import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DataTable, type ColumnDef } from '@/components/ui/data-table';
import { Heatmap } from '@/components/ui/heatmap';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCaption, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { SearchInput } from '@/components/ui/input-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { SectionHeader, Small } from '@/components/ui/typography';
import { useScreenContext } from '@/modules/agents/public';
import { CRM_SLUGS, FunnelError, archiveQuery, journeysQuery, type CardMeta, type Journey, type JourneyList } from './api';
import { useFunnelParams, useSources } from './frame';
import { JourneySheet } from './journey-sheet';
import { LANE_LABEL, LANES, QUIET_BUCKETS, STAGE_LABEL, STAGES, likelihoodText, money, type FunnelSearch, type QuietBucket } from './model';
import { CardStateNote, FailedState, LoadingBlock, PartialBanner, RateLimited, TableStateRow, errorState } from './states';

const ALL = '__all';

/** The value cell: USD as dollars; any other currency in its own code, never converted. */
export function valueText(j: Journey): string {
  if (!j.value) return 'Not reported';
  return money(j.value.amount, j.value.currency);
}

export const journeyColumns: ColumnDef<Journey>[] = [
  { id: 'name', header: 'Person or company', accessorFn: (j) => j.person ?? j.company ?? j.name, cell: ({ row }) => <span data-testid="funnel-journey-name">{row.original.person ?? row.original.name}</span> },
  { id: 'stage', header: 'Stage', accessorFn: (j) => STAGE_LABEL[j.stage as keyof typeof STAGE_LABEL] },
  {
    id: 'state',
    header: 'State',
    accessorFn: (j) => j.state,
    cell: ({ row }) => (
      <Badge tone={row.original.state === 'stalled' ? 'warn' : row.original.state === 'converted' ? 'ok' : 'neutral'} variant="outline">
        {row.original.state}
      </Badge>
    ),
  },
  { id: 'quiet', header: 'Days quiet', accessorFn: (j) => j.days_quiet },
  { id: 'likelihood', header: 'Likelihood', accessorFn: (j) => j.likelihood ?? -1, cell: ({ row }) => likelihoodText(row.original.likelihood) },
  { id: 'relationship', header: 'Relationship', accessorFn: (j) => j.relationship ?? 'Not scored' },
  { id: 'value', header: 'Value', accessorFn: (j) => j.value?.amount ?? -1, cell: ({ row }) => <span data-testid="funnel-journey-value">{valueText(row.original)}</span> },
  { id: 'source', header: 'Source', accessorFn: (j) => (j.source === 'gohighlevel' ? 'GoHighLevel' : 'Attio') },
  { id: 'first', header: 'First touch', accessorFn: (j) => j.first_touch_channel },
  { id: 'last', header: 'Last touch', accessorFn: (j) => j.last_touch_at },
];

function Filters() {
  const { params, set } = useFunnelParams();
  const [q, setQ] = React.useState(params.q);
  React.useEffect(() => {
    const t = setTimeout(() => q !== params.q && set({ q: q || undefined }), 250);
    return () => clearTimeout(t);
  }, [q, params.q, set]);
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="funnel-journey-filters">
      <Select
        value={params.stage ?? ALL}
        onValueChange={(v) => set({ stage: v === ALL ? undefined : (v as FunnelSearch['stage']) })}
        items={[{ value: ALL, label: 'Every stage' }, ...STAGES.map((s) => ({ value: s, label: STAGE_LABEL[s] }))]}
      >
        <SelectTrigger size="sm" aria-label="Stage">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>Every stage</SelectItem>
          {STAGES.map((s) => (
            <SelectItem key={s} value={s}>
              {STAGE_LABEL[s]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <ToggleGroup size="sm" value={[params.state ?? ALL]} onValueChange={(v) => v[0] && set({ state: v[0] === ALL ? undefined : (v[0] as FunnelSearch['state']) })} aria-label="State">
        <ToggleGroupItem value={ALL}>All</ToggleGroupItem>
        <ToggleGroupItem value="active">Active</ToggleGroupItem>
        <ToggleGroupItem value="stalled">Stalled</ToggleGroupItem>
        <ToggleGroupItem value="converted">Converted</ToggleGroupItem>
      </ToggleGroup>
      <Select value={params.lane} onValueChange={(v) => set({ lane: v as FunnelSearch['lane'] })} items={LANES.map((l) => ({ value: l, label: LANE_LABEL[l] }))}>
        <SelectTrigger size="sm" aria-label="Lane">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {LANES.map((l) => (
            <SelectItem key={l} value={l}>
              {LANE_LABEL[l]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select
        value={params.source ?? ALL}
        onValueChange={(v) => set({ source: v === ALL ? undefined : (v as FunnelSearch['source']) })}
        items={[
          { value: ALL, label: 'Every source' },
          { value: 'attio', label: 'Attio' },
          { value: 'gohighlevel', label: 'GoHighLevel' },
        ]}
      >
        <SelectTrigger size="sm" aria-label="Source">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>Every source</SelectItem>
          <SelectItem value="attio">Attio</SelectItem>
          <SelectItem value="gohighlevel">GoHighLevel</SelectItem>
        </SelectContent>
      </Select>
      <SearchInput value={q} onValueChange={setQ} placeholder="Search by name or email" aria-label="Search journeys" className="w-64" />
    </div>
  );
}

/** The 429 / error answer shared by Journeys and Archive (no key is a 200 shape now, W11-16). */
export function JourneyErrors({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  if (errorState(error) === 'rate_limited') return <RateLimited error={error as FunnelError} onRetry={onRetry} />;
  return <FailedState error={error} />;
}

const QUIET_LABEL: Record<QuietBucket, string> = { '0-7': '0 to 7 days', '8-21': '8 to 21 days', '22-45': '22 to 45 days', '46-90': '46 to 90 days' };
const DECAY_STAGES = STAGES.slice(0, 4);

/**
 * W11-07: the decay map at the top of Journeys: stage rows by days-quiet
 * buckets; a cell filters the table to that stage and bucket. Without a CRM
 * every cell is empty (no value, never 0) and the card says why.
 */
function DecayMapCard({ list }: { list: JourneyList | undefined }) {
  const { params, set } = useFunnelParams();
  const meta = list?.meta;
  const rows = list?.decay_map.rows.length ? list.decay_map.rows : DECAY_STAGES.map((s) => ({ stage: s, label: STAGE_LABEL[s], cells: [null, null, null, null] as (number | null)[] }));
  const notSet = meta?.state === 'not_configured';
  return (
    <Card padding="sm" className="flex flex-col gap-3" data-layout="funnel.journeys.decay" data-testid="funnel-decay-map" data-depends={CRM_SLUGS.join(' ')}>
      <SectionHeader as="h3" size={22} title="Decay map" caption="Journeys by stage and days quiet. Pick a cell to filter the table." />
      {!list ? (
        <Skeleton shape="well" height={150} />
      ) : (
        <Heatmap
          label="Journeys by stage and days quiet"
          rows={rows.map((r) => r.label)}
          cols={QUIET_BUCKETS.map((b) => QUIET_LABEL[b])}
          values={notSet ? rows.map(() => [null, null, null, null]) : rows.map((r) => r.cells)}
          xLabel="Days quiet"
          yLabel="Stage"
          cellTitle={(r, c, v) => `${rows[r]?.label ?? ''}, ${QUIET_LABEL[QUIET_BUCKETS[c]!]}: ${v === null ? 'No data' : `${v} ${v === 1 ? 'journey' : 'journeys'}`}`}
          onCell={notSet ? undefined : (r, c) => set({ stage: (rows[r]?.stage ?? undefined) as FunnelSearch['stage'], quiet: params.quiet === QUIET_BUCKETS[c] && params.stage === rows[r]?.stage ? undefined : QUIET_BUCKETS[c] })}
          state={notSet ? 'unconfigured' : 'ready'}
          emptyText="No journeys yet."
        />
      )}
      {meta ? <CardStateNote meta={meta} slugs={CRM_SLUGS} sentence="Connect a CRM to see who is going quiet." /> : null}
      {params.quiet ? (
        <div className="flex items-center gap-2">
          <Badge variant="outline" data-testid="funnel-quiet-filter">
            {params.stage ? `${STAGE_LABEL[params.stage]}, ` : ''}
            {QUIET_LABEL[params.quiet]} quiet
          </Badge>
          <Button size="sm" variant="ghost" onClick={() => set({ quiet: undefined })}>
            Clear
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

const JOURNEY_HEADS = ['Person or company', 'Stage', 'State', 'Days quiet', 'Likelihood', 'Relationship', 'Value', 'Source', 'First touch', 'Last touch'];

/** W11-14: the table's header and one in-table row with Not configured and Set up. */
export function NotConfiguredTable({ caption, meta, sentence }: { caption: string; meta: CardMeta; sentence: string }) {
  return (
    <Table>
      <TableCaption hidden>{caption}</TableCaption>
      <TableHeader>
        <TableRow>
          {JOURNEY_HEADS.map((h) => (
            <TableHead key={h}>{h}</TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableStateRow colSpan={JOURNEY_HEADS.length} meta={meta} slugs={CRM_SLUGS} sentence={sentence} />
      </TableBody>
    </Table>
  );
}

/** `/funnel/journeys` and the journey sheet (§3.6), with the decay map on top (W11-07). */
export function JourneysScreen() {
  const { params, set } = useFunnelParams();
  const q = useQuery({ ...journeysQuery({ stage: params.stage, state: params.state, lane: params.lane, source: params.source, q: params.q, quiet: params.quiet }, params.sample), placeholderData: (prev) => prev });
  useSources(q.data?.sources ?? (q.error instanceof FunnelError ? q.error.sources : undefined));
  const leadId = params.lead && !params.lead.startsWith('trakyo:') ? params.lead : undefined;
  useScreenContext({
    title: 'Funnel journeys',
    summary: q.data ? (q.data.meta.state === 'not_configured' ? 'No CRM is set up, so there are no journeys to list.' : `${q.data.total} journeys shown${params.stage ? `, stage ${params.stage}` : ''}${params.state ? `, ${params.state}` : ''}.`) : 'Loading journeys.',
    selectedIds: leadId ? [leadId] : [],
  });
  return (
    <div className="flex flex-col gap-4" data-testid="funnel-journeys">
      <DecayMapCard list={q.data} />
      <div data-layout="funnel.journeys.filters">
        <Filters />
      </div>
      <Card padding="sm" className="flex flex-col gap-3" data-layout="funnel.journeys.table" data-testid="funnel-journeys-table" data-depends={CRM_SLUGS.join(' ')}>
        {q.error && !q.data ? (
          <JourneyErrors error={q.error} onRetry={() => void q.refetch()} />
        ) : !q.data ? (
          <LoadingBlock rows={1} height={320} />
        ) : q.data.meta.state === 'not_configured' ? (
          <NotConfiguredTable caption="Journeys" meta={q.data.meta} sentence="No journeys yet. Connect a CRM and they list themselves here." />
        ) : (
          <>
            <PartialBanner partial={q.data.partial} />
            <DataTable
              caption="Journeys"
              columns={journeyColumns}
              data={q.data.items}
              getRowId={(j) => j.id}
              onRowClick={(j) => set({ lead: j.id }, { replace: false })}
              pageSize={25}
              emptyText="No journeys in this period."
            />
          </>
        )}
      </Card>
      <JourneySheet id={leadId} sample={params.sample} onClose={() => set({ lead: undefined })} />
    </div>
  );
}

/** `/funnel/archive` (§3.7): read-only, its table kept without a CRM (W11-14). */
export function ArchiveScreen() {
  const { params, set } = useFunnelParams();
  const q = useQuery(archiveQuery(params.sample));
  useSources(q.data?.sources ?? (q.error instanceof FunnelError ? q.error.sources : undefined));
  const leadId = params.lead && !params.lead.startsWith('trakyo:') ? params.lead : undefined;
  useScreenContext({
    title: 'Funnel archive',
    summary: q.data ? (q.data.meta.state === 'not_configured' ? 'No CRM is set up, so the archive is empty.' : `${q.data.items.length} decayed journeys; Closed Lost ${q.data.closed_lost ?? 'not read'} excluded.`) : 'Loading the archive.',
  });
  return (
    <div className="flex flex-col gap-4" data-testid="funnel-archive">
      <Card padding="sm" className="flex flex-col gap-3" data-layout="funnel.archive.table" data-testid="funnel-archive-table" data-depends={CRM_SLUGS.join(' ')}>
        <SectionHeader as="h3" size={22} title="Archive" caption="Journeys quiet past the decay limit, and what the CRM marked Closed Lost." />
        {q.error && !q.data ? (
          <JourneyErrors error={q.error} onRetry={() => void q.refetch()} />
        ) : !q.data ? (
          <LoadingBlock rows={1} height={320} />
        ) : q.data.meta.state === 'not_configured' ? (
          <NotConfiguredTable caption="Archived journeys" meta={q.data.meta} sentence="Nothing archived yet. Connect a CRM and decayed journeys land here." />
        ) : (
          <>
            <PartialBanner partial={q.data.partial} />
            {q.data.closed_lost != null ? <Small data-testid="funnel-closed-lost">Closed Lost: {q.data.closed_lost} excluded</Small> : null}
            <DataTable
              caption="Journeys past 90 quiet days"
              columns={journeyColumns}
              data={q.data.items}
              getRowId={(j) => j.id}
              onRowClick={(j) => set({ lead: j.id }, { replace: false })}
              pageSize={25}
              emptyText="Nothing has decayed past 90 quiet days."
            />
          </>
        )}
      </Card>
      <JourneySheet id={leadId} sample={params.sample} onClose={() => set({ lead: undefined })} />
    </div>
  );
}
