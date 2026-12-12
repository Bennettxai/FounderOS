import * as React from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ArrowUpRight, ExternalLink } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { BigNumber } from '@/components/ui/big-number';
import { Bar } from '@/components/ui/bar';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { Combobox, ComboboxContent, ComboboxInput, ComboboxItem } from '@/components/ui/combobox';
import { Delta } from '@/components/ui/delta';
import { DotMatrix } from '@/components/ui/dot-matrix';
import { DotNumber } from '@/components/ui/dot-number';
import { FunnelStep } from '@/components/ui/funnel-step';
import { LineChart } from '@/components/ui/line-chart';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Muted, SectionHeader, Small } from '@/components/ui/typography';
import { useScreenContext } from '@/modules/agents/public';
import { CRM_SLUGS, FunnelError, TRAKYO_SLUG, attentionQuery, overviewQuery, type AttentionItem, type CardMeta, type Overview, type OverviewQuery } from './api';
import { useFunnelParams, useSources } from './frame';
import {
  HEADER_TABS,
  LANE_LABEL,
  LANES,
  STAGE_LABEL,
  STAGES,
  WEEKDAYS,
  WEEKDAY_NAMES,
  cents,
  count as countText,
  daysQuiet,
  likelihoodText,
  pctOneDecimal,
  type FunnelSearch,
  type Stage,
} from './model';
import { CardStateNote, FailedState, PartialBanner, RateLimited, SetupLinks, TableStateRow, errorState } from './states';
import { useScopedKeys } from '@/modules/apps/window/scoped-keys';

/**
 * M04 Overview in GladOS's card grid (W11 §5.1, research 01 §10): Touches,
 * New leads and Converted stacked, and Revenue at 1 : 2 : 1; Pipeline beside
 * the insight hero; Links and Channels half and half. Every card keeps its
 * place in every state and carries its own (master §3.3): a dot-digit dash
 * for a number with no source, Not configured with Set up inside the card,
 * and a real 0 once a source is live (W11-09 to W11-12).
 */

const CRM = CRM_SLUGS as readonly string[];
const TRAKYO = [TRAKYO_SLUG] as const;
const LOADING: CardMeta = { state: 'ready', setup: null, error: null };

const nc = (m: CardMeta | undefined) => m?.state === 'not_configured';

/** "+3 vs previous period", "Not recorded" before there's a window to compare. */
function VsPrevious({ d, id }: { d: { value: number | null; recorded: boolean } | undefined; id: string }) {
  if (!d || !d.recorded || d.value === null) return <Badge variant="outline" data-testid={`funnel-vs-${id}`}>Not recorded</Badge>;
  const v = d.value;
  return (
    <Badge variant="outline" data-testid={`funnel-vs-${id}`}>
      {`${v > 0 ? '+' : v < 0 ? '' : '+'}${v} vs previous period`}
    </Badge>
  );
}

function CardShell({ layout, testId, depends, meta, className, children }: { layout: string; testId: string; depends?: readonly string[]; meta: CardMeta; className?: string; children: React.ReactNode }) {
  return (
    <Card
      padding="sm"
      className={`flex h-full min-h-0 min-w-0 flex-col gap-3 ${className ?? ''}`}
      data-layout={layout}
      data-testid={testId}
      data-depends={depends?.join(' ')}
      data-state={meta.state}
    >
      {children}
    </Card>
  );
}

// ---- Row 1 ----

function TouchesCard({ o }: { o: Overview | undefined }) {
  const { params, set } = useFunnelParams();
  const c = o?.cards.touches;
  const meta = c?.meta ?? LOADING;
  const series = params.series;
  const fmt = (at: string) => new Date(`${at}T00:00:00Z`).toLocaleDateString('en-US', params.grain === 'monthly' ? { month: 'short', timeZone: 'UTC' } : { month: 'short', day: 'numeric', timeZone: 'UTC' });
  let body: React.ReactNode;
  if (!c) body = <Skeleton shape="well" height={150} />;
  else if (nc(meta)) body = <LineChart label="Touches" data={[]} x="at" series={[{ key: 'count', label: 'Touches' }]} state="unconfigured" height={96} />;
  else if (series === 'stages') {
    body = c.recorded ? (
      <LineChart
        label="Journeys at each stage"
        data={c.stage_points.map((p) => ({ at: fmt(p.at), ...p.counts }))}
        x="at"
        series={STAGES.map((key) => ({ key, label: STAGE_LABEL[key] }))}
        height={150}
      />
    ) : (
      <Small data-testid="funnel-trend-not-recorded">Not recorded. The daily counts start at 00:10 UTC after a source is live.</Small>
    );
  } else {
    body = (
      <LineChart
        label="Touches"
        curve="step"
        data={c.points.map((p) => ({ at: fmt(p.at), count: p.count }))}
        x="at"
        series={[{ key: 'count', label: 'Touches' }]}
        height={150}
        emptyText="No touches in the last 6 months"
      />
    );
  }
  return (
    <CardShell layout="funnel.touches" testId="funnel-touches" depends={CRM} meta={meta}>
      <SectionHeader as="h3" size={22} title="Touches" caption={series === 'stages' ? 'Journeys at each stage' : 'The last six months'} />
      <div className="flex flex-wrap gap-2">
        <ToggleGroup size="sm" value={[series]} onValueChange={(v) => v[0] && set({ series: v[0] === 'touches' ? undefined : (v[0] as FunnelSearch['series']) })} aria-label="Series">
          <ToggleGroupItem value="touches">Touches</ToggleGroupItem>
          <ToggleGroupItem value="stages">Stages</ToggleGroupItem>
        </ToggleGroup>
        <ToggleGroup size="sm" value={[params.grain]} onValueChange={(v) => v[0] && set({ grain: v[0] as FunnelSearch['grain'] })} aria-label="Grain">
          <ToggleGroupItem value="monthly">Monthly</ToggleGroupItem>
          <ToggleGroupItem value="weekly">Weekly</ToggleGroupItem>
        </ToggleGroup>
      </div>
      <div className="min-h-0">{body}</div>
      {meta.state === 'empty' && series === 'touches' ? <Small data-testid="funnel-touches-none">No touches in the last 6 months</Small> : null}
      <CardStateNote meta={meta} slugs={CRM} sentence="Connect a CRM to count its touches." />
    </CardShell>
  );
}

function CountCardView({ id, o }: { id: 'new_leads' | 'converted'; o: Overview | undefined }) {
  const navigate = useNavigate();
  const { params } = useFunnelParams();
  const c = o?.cards[id];
  const meta = c?.meta ?? LOADING;
  const title = id === 'new_leads' ? 'New leads' : 'Converted';
  const stage: Stage = id === 'new_leads' ? 'first_touch' : 'converted';
  const columns = WEEKDAYS.map((d, i) => ({ id: String(i), label: d, value: c?.by_weekday[i] ?? null, title: `${WEEKDAY_NAMES[i]}: ${c?.by_weekday[i] == null ? 'no data' : c.by_weekday[i]}` }));
  const median = id === 'converted' && o ? o.cards.converted.median_days_to_convert : null;
  return (
    <CardShell layout={id === 'new_leads' ? 'funnel.new-leads' : 'funnel.converted'} testId={`funnel-${id === 'new_leads' ? 'new-leads' : 'converted'}`} depends={CRM} meta={meta} className="xl:flex-row xl:gap-5">
      <div className="flex min-w-0 flex-col gap-2 xl:w-[44%]">
        <div className="flex items-center justify-between gap-2">
          <span className="text-body text-g-ink">{title}</span>
          {nc(meta) ? (
            <Badge variant="outline">Not configured</Badge>
          ) : (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`Open the journeys at ${STAGE_LABEL[stage]}`}
              data-testid={`funnel-${id}-open`}
              onClick={() => void navigate({ to: '/funnel/journeys', search: { stage, ...(params.sample ? { sample: 1 as const } : {}) } })}
            >
              <ArrowUpRight />
            </Button>
          )}
        </div>
        {c ? <DotNumber value={c.count ?? null} label={title} size={5} /> : <Skeleton className="h-9 w-20" />}
        {nc(meta) ? (
          <Muted>Connect a CRM to count them.</Muted>
        ) : meta.state === 'empty' ? (
          <Small data-testid={`funnel-${id}-none`}>None in this range</Small>
        ) : id === 'converted' && median != null ? (
          <Small data-testid="funnel-median">Median {median} days to convert</Small>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-1 flex-col justify-between gap-2">
        <DotMatrix label={`${title} by weekday`} columns={columns} rows={5} compact state={!c ? 'loading' : nc(meta) ? 'unconfigured' : 'ready'} />
        <div className="flex flex-wrap items-center gap-2">
          {nc(meta) ? (
            <SetupLinks slugs={CRM} />
          ) : c ? (
            <>
              {c.peak ? (
                <Badge variant="outline" data-testid={`funnel-peak-${id}`}>
                  Peak {WEEKDAY_NAMES[c.peak.weekday]}, {c.peak.count}
                </Badge>
              ) : null}
              <VsPrevious d={c.vs_previous} id={id} />
            </>
          ) : null}
        </div>
        {meta.state === 'partial' || meta.state === 'error' ? <CardStateNote meta={meta} slugs={CRM} sentence="" /> : null}
      </div>
    </CardShell>
  );
}

function RevenueCardView({ o }: { o: Overview | undefined }) {
  const c = o?.cards.revenue;
  const meta = c?.meta ?? LOADING;
  const total = c?.total.amount_cents ?? null;
  const lanes = c?.lanes;
  const max = Math.max(1, total ?? 0);
  const bar = (label: string, v: number | null | undefined) => (
    <Bar key={label} label={label} value={v == null ? null : v} max={max} valueLabel={v == null ? undefined : cents(v, c?.total.currency)} />
  );
  return (
    <CardShell layout="funnel.revenue" testId="funnel-revenue" depends={CRM} meta={meta}>
      <SectionHeader as="h3" size={22} title="Revenue" caption="Converted in the period" />
      {c ? (
        <div className="flex flex-col gap-1">
          <BigNumber size="title" value={total == null ? null : cents(total, c.total.currency)} data-testid="funnel-revenue-total" />
          {c.other_currencies.map((x) => (
            <Small key={x.currency} data-testid="funnel-revenue-other">
              Plus {cents(x.amount_cents, x.currency)}, not converted
            </Small>
          ))}
          {c.delta != null ? <Delta cur={1 + c.delta} prev={1} window="previous period" data-testid="funnel-revenue-delta" /> : null}
        </div>
      ) : (
        <Skeleton className="h-10 w-32" />
      )}
      <div className="flex flex-col gap-3" data-testid="funnel-revenue-lanes">
        {bar('Organic', lanes?.organic)}
        {bar('Ads', lanes?.ads)}
        {bar('CRM inbound', lanes?.crm_inbound)}
      </div>
      {c && c.closed_count != null ? (
        <Small data-testid="funnel-revenue-closed">{`${c.closed_count} closed in the period, split by how each deal entered.`}</Small>
      ) : null}
      <CardStateNote meta={meta} slugs={CRM} sentence="Connect a CRM to read what closed." />
    </CardShell>
  );
}

// ---- Row 2 ----

const JUMP_VIEWS = HEADER_TABS.map((t) => ({ id: `view:${t.id}`, label: t.label }));
const JUMP_STAGES = STAGES.map((s) => ({ id: `stage:${s}`, label: STAGE_LABEL[s] }));
const JUMP = [...JUMP_STAGES, ...JUMP_VIEWS];

/** W11-03: "Type / to jump to a stage or a view": a stage opens Journeys at it; a view opens that tab. */
function JumpField() {
  const navigate = useNavigate();
  const { params } = useFunnelParams();
  const scoped = useScopedKeys();
  const box = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const onKey = scoped((e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('input, textarea, select, [contenteditable="true"]') || t.isContentEditable)) return;
      const input = box.current?.querySelector('input');
      if (!input) return;
      e.preventDefault();
      input.focus();
    });
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [scoped]);
  const keep = params.sample ? { sample: 1 as const } : {};
  return (
    <div ref={box} data-testid="funnel-jump">
      <Combobox
        items={JUMP.map((j) => j.id)}
        value={null}
        itemToStringLabel={(v: string) => JUMP.find((j) => j.id === v)?.label ?? v}
        onValueChange={(v) => {
          const id = v ? String(v) : '';
          if (id.startsWith('stage:')) void navigate({ to: '/funnel/journeys', search: { ...keep, stage: id.slice(6) as Stage } });
          const t = HEADER_TABS.find((x) => `view:${x.id}` === id);
          if (t) void navigate({ to: t.href, search: 'focus' in t ? { ...keep, focus: t.focus } : keep });
        }}
      >
        <ComboboxInput size="sm" placeholder="Type / to jump to a stage or a view" aria-label="Jump to a stage or a view" />
        <ComboboxContent>
          {(v: string) => (
            <ComboboxItem key={v} value={v}>
              {v.startsWith('stage:') ? `Stage: ${JUMP.find((j) => j.id === v)?.label}` : JUMP.find((j) => j.id === v)?.label}
            </ComboboxItem>
          )}
        </ComboboxContent>
      </Combobox>
    </div>
  );
}

/** Go's leak stage as the column to draw in the accent; no leak named, none drawn. */
function leakIndex(c: Overview['cards']['pipeline']): number | null {
  const i = c.leak_stage == null ? -1 : c.stages.findIndex((s) => s.stage === c.leak_stage);
  return i < 0 ? null : i;
}

function PipelineCardView({ o }: { o: Overview | undefined }) {
  const { params, set } = useFunnelParams();
  const navigate = useNavigate();
  const c = o?.cards.pipeline;
  const meta = c?.meta ?? LOADING;
  const caption = c && c.active != null && c.stalled != null ? `${c.active} active · ${c.stalled} stalled` : 'Every journey from first touch to converted';
  return (
    <CardShell layout="funnel.pipeline" testId="funnel-pipeline" depends={CRM} meta={meta}>
      <SectionHeader
        as="h3"
        size={22}
        title="Pipeline"
        caption={caption}
        action={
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
        }
      />
      <div className="flex min-h-0 flex-1 flex-col justify-center" data-testid="funnel-pipeline-stages">
        {!c ? (
          <Skeleton shape="well" height={240} />
        ) : nc(meta) ? (
          <CardStateNote meta={meta} slugs={CRM} title="No journeys yet." sentence="Connect a CRM and the funnel fills itself." centred />
        ) : (
          <FunnelStep
            label="Pipeline"
            layout="columns"
            leak={leakIndex(c)}
            height={170}
            stages={c.stages.map((s, i) => ({ id: s.stage, label: s.label, count: s.count, conversion: i === 0 ? undefined : s.conv_from_prev === null ? null : s.conv_from_prev / 100 }))}
            formatConversion={pctOneDecimal}
            onSelect={(s) => void navigate({ to: '/funnel/journeys', search: { stage: s.id as Stage, ...(params.sample ? { sample: 1 as const } : {}) } })}
          />
        )}
      </div>
      {c && !nc(meta) && c.closed_lost ? <Small data-testid="funnel-closed-lost-note">Closed Lost: {c.closed_lost} excluded</Small> : null}
      {meta.state === 'partial' || meta.state === 'error' ? <CardStateNote meta={meta} slugs={CRM} sentence="" /> : null}
      <JumpField />
    </CardShell>
  );
}

function InsightCardView({ o }: { o: Overview | undefined }) {
  const navigate = useNavigate();
  const { params } = useFunnelParams();
  const c = o?.cards.insight;
  const meta = c?.meta ?? LOADING;
  const pct = c?.converted_pct == null ? null : `${Math.round(c.converted_pct * 100)}%`;
  const go = (focus: 'push' | 'save') => void navigate({ to: '/funnel', search: { focus, ...(params.sample ? { sample: 1 as const } : {}) } });
  return (
    <CardShell layout="funnel.insight" testId="funnel-insight" depends={CRM} meta={meta}>
      <Small>Converted, all active journeys</Small>
      {c ? <DotNumber value={pct} label="Converted" size={6} /> : <Skeleton className="h-12 w-24" />}
      {nc(meta) ? <span className="text-body text-g-ink">Nothing to read yet</span> : null}
      <Card variant="raised" padding="sm" className="mt-auto flex flex-col gap-3" data-testid="funnel-insight-callout">
        {nc(meta) ? (
          <CardStateNote meta={meta} slugs={CRM} sentence="Connect Attio or GoHighLevel and this card starts reading the pipeline." />
        ) : c ? (
          <>
            <span className="text-body text-g-ink" data-testid="funnel-leak-text">
              {c.leak_text ?? 'No leak to name yet: no stage has a conversion figure.'}
            </span>
            <div className="flex flex-wrap gap-2">
              <Chip size="compact" pressed={false} count={c.push_total ?? undefined} onPressedChange={() => go('push')} data-testid="funnel-chip-push">
                Push now
              </Chip>
              <Chip size="compact" pressed={false} count={c.save_total ?? undefined} onPressedChange={() => go('save')} data-testid="funnel-chip-save">
                Save now
              </Chip>
            </div>
          </>
        ) : (
          <Skeleton lines={2} />
        )}
        {meta.state === 'partial' || meta.state === 'error' ? <CardStateNote meta={meta} slugs={CRM} sentence="" /> : null}
      </Card>
    </CardShell>
  );
}

// ---- Row 3 ----

function LinksCardView({ o }: { o: Overview | undefined }) {
  const c = o?.cards.links;
  const meta = c?.meta ?? LOADING;
  return (
    <CardShell layout="funnel.links" testId="funnel-links" depends={TRAKYO} meta={meta}>
      <SectionHeader as="h3" size={22} title="Links" caption={`Top content by clicks${c?.period ? `, Trakyo's last ${c.period.replace('d', ' days')}` : ''}`} />
      {nc(meta) ? (
        <CardStateNote meta={meta} slugs={TRAKYO} sentence="Connect Trakyo to see which content gets the clicks, bookings and revenue." />
      ) : (
        <Table>
          <TableCaption hidden>Top content by clicks</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>Content</TableHead>
              <TableHead numeric>Clicks</TableHead>
              <TableHead numeric>Bookings</TableHead>
              <TableHead numeric>Revenue</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!c ? (
              <TableStateRow colSpan={4} sentence="Reading Trakyo" />
            ) : c.items.length === 0 ? (
              <TableStateRow colSpan={4} sentence="No clicks in this window." />
            ) : (
              c.items.map((l) => (
                <TableRow key={l.label} data-testid="funnel-link-row">
                  <TableCell>{l.label}</TableCell>
                  <TableCell numeric>{countText(l.clicks)}</TableCell>
                  <TableCell numeric>{countText(l.bookings)}</TableCell>
                  <TableCell numeric>{l.revenue_cents == null ? 'Not tracked' : cents(l.revenue_cents)}</TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      )}
      {meta.state === 'error' ? <CardStateNote meta={meta} slugs={TRAKYO} sentence="" /> : null}
    </CardShell>
  );
}

function ChannelsCardView({ o }: { o: Overview | undefined }) {
  const c = o?.cards.channels;
  const meta = c?.meta ?? LOADING;
  const crmOnly = c?.source === 'crm';
  return (
    <CardShell layout="funnel.channels" testId="funnel-channels-card" depends={crmOnly ? [...CRM, ...TRAKYO] : TRAKYO} meta={meta}>
      <SectionHeader as="h3" size={22} title="Channels" caption={crmOnly ? 'New leads by first touch, from the CRM' : 'Leads, bookings and revenue by first touch'} />
      {nc(meta) ? (
        <CardStateNote meta={meta} slugs={TRAKYO} sentence="Connect Trakyo to split leads, bookings and revenue by channel." />
      ) : (
        <Table>
          <TableCaption hidden>Channels by first touch</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>Channel</TableHead>
              <TableHead numeric>Leads</TableHead>
              <TableHead numeric>Bookings</TableHead>
              <TableHead numeric>Revenue</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!c ? (
              <TableStateRow colSpan={4} sentence="Reading the sources" />
            ) : c.items.length === 0 ? (
              <TableStateRow colSpan={4} sentence="No new leads in this range." />
            ) : (
              c.items.map((ch) => (
                <TableRow key={ch.channel} data-testid="funnel-channel-row">
                  <TableCell>{ch.channel}</TableCell>
                  <TableCell numeric>{countText(ch.leads)}</TableCell>
                  <TableCell numeric>{ch.bookings == null ? 'Not tracked' : countText(ch.bookings)}</TableCell>
                  <TableCell numeric>{ch.revenue_cents == null ? 'Not tracked' : cents(ch.revenue_cents)}</TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      )}
      {meta.state === 'partial' && meta.setup ? (
        <CardStateNote meta={{ state: 'not_configured', setup: meta.setup, error: null }} slugs={TRAKYO} sentence="Bookings and revenue come from Trakyo." />
      ) : null}
      {meta.state === 'error' ? <CardStateNote meta={meta} slugs={TRAKYO} sentence="" /> : null}
    </CardShell>
  );
}

/** The grid itself, in every state: `o` undefined is the first load (skeletons in each card). */
function OverviewGrid({ o }: { o: Overview | undefined }) {
  return (
    <div className="flex flex-col gap-5" data-testid="funnel-overview" data-state={o?.state ?? 'loading'}>
      {o ? <PartialBanner partial={o.partial} /> : null}
      <section className="grid gap-5 xl:h-[392px] xl:grid-cols-[271fr_562fr_271fr]" aria-label="This period">
        <TouchesCard o={o} />
        <div className="grid min-h-0 min-w-0 gap-5 xl:grid-rows-2" data-layout="funnel.leads">
          <CountCardView id="new_leads" o={o} />
          <CountCardView id="converted" o={o} />
        </div>
        <RevenueCardView o={o} />
      </section>
      <section className="grid gap-5 xl:h-[459px] xl:grid-cols-[853fr_271fr]" aria-label="Pipeline">
        <PipelineCardView o={o} />
        <InsightCardView o={o} />
      </section>
      <section className="grid gap-5 lg:grid-cols-2 xl:h-[450px]" aria-label="Links and channels">
        <LinksCardView o={o} />
        <ChannelsCardView o={o} />
      </section>
    </div>
  );
}

function OverviewContext({ o }: { o: Overview }) {
  const p = o.cards.pipeline;
  useScreenContext({
    title: 'Funnel overview',
    summary:
      o.state === 'not_configured'
        ? 'No CRM is set up, so the funnel has no journeys to read.'
        : `Period ${o.period}, lane ${o.lane}. Stages: ${p.stages.map((s) => `${s.label} ${s.count ?? 'no data'}`).join(', ')}.${o.sample ? ' Sample data.' : ''}`,
    selectedIds: [...o.attention.push_now.map((a) => a.id), ...o.attention.save_now.map((a) => a.id)],
    quickActions: [{ label: 'Who to push', prompt: 'Who should I push today, and why?' }],
  });
  return null;
}

// ---- Push now and Save now (W11-06) ----

function AttentionTab({ kind }: { kind: 'push' | 'save' }) {
  const { params } = useFunnelParams();
  const q = useInfiniteQuery(attentionQuery(kind, params.sample));
  const first = q.data?.pages[0];
  useSources(first?.sources ?? (q.error instanceof FunnelError ? q.error.sources : undefined));
  const items: AttentionItem[] = q.data?.pages.flatMap((p) => p.items) ?? [];
  const meta = first?.meta;
  const title = kind === 'push' ? 'Push now' : 'Save now';
  const caption =
    kind === 'push'
      ? 'Hot journeys still moving: likelihood 70 or more, not fading. Freshest first, then likelihood.'
      : 'Journeys fading toward the archive. Likelihood first, then the quietest.';
  useScreenContext({ title: `Funnel ${title}`, summary: first ? `${first.total ?? 'No'} journeys in ${title}.` : `Loading ${title}.`, selectedIds: items.map((i) => i.id) });
  return (
    <Card padding="sm" className="flex flex-col gap-3" data-testid={`funnel-${kind}-now`} data-layout="funnel.attention" data-depends={CRM.join(' ')}>
      <SectionHeader as="h3" size={22} title={title} caption={caption} />
      {q.error ? (
        errorState(q.error) === 'rate_limited' ? (
          <RateLimited error={q.error as FunnelError} onRetry={() => void q.refetch()} />
        ) : (
          <FailedState error={q.error} />
        )
      ) : (
        <Table>
          <TableCaption hidden>{title}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Stage</TableHead>
              <TableHead>Days quiet</TableHead>
              <TableHead>Likelihood</TableHead>
              <TableHead>Why</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {!first ? (
              <TableStateRow colSpan={6} sentence="Reading the CRMs" />
            ) : meta?.state === 'not_configured' ? (
              <TableStateRow colSpan={6} meta={meta} slugs={CRM} sentence="Connect a CRM and this list fills itself." />
            ) : items.length === 0 ? (
              <TableStateRow colSpan={6} sentence="Nobody right now." />
            ) : (
              items.map((j) => (
                <TableRow key={j.id} data-testid="funnel-attention-item" data-journey={j.id}>
                  <TableCell>{j.name}</TableCell>
                  <TableCell>{STAGE_LABEL[j.stage as Stage]}</TableCell>
                  <TableCell>{daysQuiet(j.days_quiet)}</TableCell>
                  <TableCell>{likelihoodText(j.likelihood)}</TableCell>
                  <TableCell>{j.reason}</TableCell>
                  <TableCell>
                    {j.crm_url ? (
                      <Button size="sm" variant="ghost" render={<a href={j.crm_url} target="_blank" rel="noreferrer" />} aria-label={`Open ${j.name} in the CRM`}>
                        <ExternalLink /> Open
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      )}
      {q.hasNextPage ? (
        <Button variant="outline" size="sm" className="self-center" busy={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()} data-testid="funnel-attention-more">
          Show more
        </Button>
      ) : null}
    </Card>
  );
}

/** `/funnel` (W11 §5.1), and its Push now and Save now tabs (?focus=push|save). */
export function OverviewScreen() {
  const { params } = useFunnelParams();
  if (params.focus) return <AttentionTab kind={params.focus} key={`${params.focus}-${params.sample ? 's' : 'l'}`} />;
  return <OverviewGridScreen />;
}

function OverviewGridScreen() {
  const { params } = useFunnelParams();
  const q: OverviewQuery = { period: params.period as OverviewQuery['period'], grain: params.grain, compare: params.compare, lane: params.lane };
  const overview = useQuery({ ...overviewQuery(q, params.sample), placeholderData: (prev) => prev });
  useSources(overview.data?.sources ?? (overview.error instanceof FunnelError ? overview.error.sources : undefined));
  if (overview.error && !overview.data) {
    return errorState(overview.error) === 'rate_limited' ? (
      <RateLimited error={overview.error as FunnelError} onRetry={() => void overview.refetch()} />
    ) : (
      <FailedState error={overview.error} />
    );
  }
  return (
    <>
      {overview.data ? <OverviewContext o={overview.data} /> : null}
      <OverviewGrid o={overview.data} key={params.sample ? 's' : 'l'} />
    </>
  );
}
